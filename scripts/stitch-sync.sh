#!/usr/bin/env bash
# Pull the portal design (screens + design system) from Stitch into design/stitch/.
# Requires: `stitch` CLI (npm i -g @google/stitch) authenticated via `stitch login`
# or STITCH_API_KEY env var. Never commit API keys.
set -euo pipefail
PROJECT="${STITCH_PROJECT_ID:-8484477096318547387}"
OUT="$(cd "$(dirname "$0")/.." && pwd)/design/stitch"
mkdir -p "$OUT"

# Discover all screens in the project; known ids get readable folder names, new ones get a slug of their label.
stitch get project "$PROJECT" --json --no-cache > "$OUT/project.json"
python3 -I - "$OUT/project.json" > "$OUT/.screens" <<'PY'
import json, re, sys, unicodedata
NAMES = {
  "node_16840107154202765920": "home-desktop",      "node_4536656314438779348": "home-mobile",
  "node_11431716808894827282": "game-desktop",      "node_7847398802313269575": "game-mobile",
  "node_9044551001991175133": "profile-desktop",    "node_16570798398626248184": "profile-mobile",
  "node_116396253686185425": "browse-desktop",      "node_6111367141257230858": "browse-mobile",
  "node_16199903329148879304": "login-desktop",     "node_9100157300482287563": "login-mobile",
  "node_16874533137910833766": "ad-overlay-desktop","node_17272883101188201249": "ad-overlay-mobile",
  "node_14850993356221433433": "studio-desktop",    "node_7449685538632781435": "studio-mobile",
  "node_581303820245956570": "admin-qa-desktop",    "node_3693621091673214215": "admin-qa-mobile",
  "node_8291233617338251558": "register-desktop",   "node_11689607417756744593": "register-mobile",
  "node_16843892775948255463": "forgot-password-desktop", "node_6378960864445147149": "forgot-password-mobile",
  "node_8970256790779550737": "studio-upload-desktop", "node_1481072218549132868": "studio-upload-mobile",
  "node_15364137007538439957": "studio-game-desktop", "node_4396866684118181283": "studio-game-mobile",
  "node_1017645845464435286": "sdk-docs-desktop",   "node_10798635208217877134": "sdk-docs-mobile",
}
def slug(label):
    label = label.split("—", 1)[-1].replace("đ", "d").replace("Đ", "D")
    label = unicodedata.normalize("NFKD", label).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")
for s in json.load(open(sys.argv[1]))["data"]["screenInstances"]:
    if s["type"] == "SCREEN_INSTANCE":
        print(s["id"], NAMES.get(s["id"], slug(s["label"])))
PY

while read -r id name; do
  mkdir -p "$OUT/$name"
  stitch download screen "$id" --project "$PROJECT" --html --output "$OUT/$name" -q
done < "$OUT/.screens"

stitch find design-system --project "$PROJECT" --json > "$OUT/design-system.json"

python3 -I - "$OUT" <<'PY'
import json, re, glob, os, sys, base64, hashlib
out = sys.argv[1]
d = json.load(open(f"{out}/design-system.json"))
m = json.loads(d["data"]["items"][0]["designSystem"]["manifestJson"])
open(f"{out}/DESIGN.md", "w").write(m["designMd"])
json.dump({"tokens": m["tokens"], "identity": m["identity"]}, open(f"{out}/tokens.json", "w"), ensure_ascii=False, indent=2)
os.makedirs(f"{out}/components", exist_ok=True)
for c in m["components"]:
    with open(f"{out}/components/{c['name'].lower()}.html", "w") as f:
        for v in c.get("variants", []):
            f.write(f"<!-- variant: {v.get('name')} -->\n{v.get('html','')}\n\n")
# Strip inline base64 images (raw files are 2-10MB) and extract them as reference assets.
os.makedirs(f"{out}/images", exist_ok=True)
for p in glob.glob(f"{out}/*/node_*.html"):
    if p.endswith(".stripped.html"):
        continue
    s = open(p).read()
    def repl(mo):
        mime, data = mo.group(1), mo.group(2)
        ext = mime.split("/")[1].replace("jpeg", "jpg").split("+")[0]
        name = hashlib.sha1(data.encode()).hexdigest()[:12] + "." + ext
        path = f"{out}/images/{name}"
        if not os.path.exists(path):
            open(path, "wb").write(base64.b64decode(data))
        return f"../images/{name}"
    s2 = re.sub(r"data:(image/[a-z+.-]+);base64,([A-Za-z0-9+/=]+)", repl, s)
    open(p.replace(".html", ".stripped.html"), "w").write(s2)
    print(f"{os.path.relpath(p, out)}: {len(s)//1024}KB -> {len(s2)//1024}KB")
PY
echo "Synced Stitch project $PROJECT into $OUT"
