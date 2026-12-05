#!/usr/bin/env bash
set -euo pipefail
umask 077

validate_only=0
if [ "${1:-}" = --validate-only ]; then
  validate_only=1
  shift
fi

if [ "$#" -lt 6 ] || [ "$#" -gt 7 ]; then
  echo 'Usage: sudo bootstrap-vps.sh [--validate-only] <env-file> <portal-cert> <portal-key> <game-cert> <game-key> <deploy-public-key> [docker-rpm-directory]' >&2
  exit 2
fi
if [ "$validate_only" = 0 ] && [ "$(id -u)" != 0 ]; then
  echo 'Bootstrap requires root' >&2
  exit 1
fi
env_file=$1
portal_cert=$2
portal_key=$3
game_cert=$4
game_key=$5
ssh_key=$6
root=/opt/gp
for source in "$env_file" "$portal_cert" "$portal_key" "$game_cert" "$game_key" "$ssh_key"; do
  [ -s "$source" ] || { echo 'A required bootstrap file is missing or empty' >&2; exit 1; }
done

read_env_value() {
  local file=$1 key=$2 line value=''
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    case "$line" in
      "${key}="*) value=${line#*=} ;;
    esac
  done < "$file"
  if [[ $value =~ ^\'([^\']*)\'[[:space:]]*$ ]]; then
    value=${BASH_REMATCH[1]}
  elif [[ $value =~ ^\"([^\"]*)\"[[:space:]]*$ ]]; then
    value=${BASH_REMATCH[1]}
  else
    value=${value%%[[:space:]]#*}
    value=${value#"${value%%[![:space:]]*}"}
    value=${value%"${value##*[![:space:]]}"}
  fi
  printf '%s' "$value"
}

valid_hostname() {
  [[ $1 =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]]
}

cert_dns_sans() {
  openssl x509 -in "$1" -noout -text </dev/null 2>/dev/null | awk '
    /^[ \t]+X509v3 extensions:[ \t]*$/ { in_ext = 1; next }
    in_ext && /^[ \t]+X509v3 Subject Alternative Name:/ { in_san = 1; next }
    in_san {
      if ($0 ~ /^[ \t]+(DNS|IP Address|IP|URI|email|DirName|othername|RID):/) {
        line = $0
        gsub(/^[ \t]+|[ \t\r]+$/, "", line)
        n = split(line, parts, /,[ \t]*/)
        for (i = 1; i <= n; i++) {
          if (parts[i] ~ /^DNS:/) {
            print tolower(substr(parts[i], 5))
          }
        }
      } else {
        in_san = 0
      }
    }
  '
}

validate_cert_pair() {
  local label=$1 cert=$2 key=$3 mode=$4 host=$5
  if ! openssl x509 -in "$cert" -noout -checkend 0 </dev/null >/dev/null 2>&1; then
    echo "$label certificate is invalid or expired" >&2
    exit 1
  fi
  local cert_public key_public
  cert_public=$(openssl x509 -in "$cert" -noout -pubkey </dev/null 2>/dev/null || true)
  key_public=$(openssl pkey -in "$key" -pubout </dev/null 2>/dev/null || true)
  if [ -z "$cert_public" ] || [ "$cert_public" != "$key_public" ]; then
    echo "$label certificate and key do not match" >&2
    exit 1
  fi
  local sans wildcard=''
  sans=$(cert_dns_sans "$cert")
  if [ "$mode" = exact ]; then
    local parent=${host#*.}
    if [[ $parent == *.* ]]; then
      wildcard="*.$parent"
    fi
    if ! printf '%s\n' "$sans" | grep -Fxq -- "$host" &&
       { [ -z "$wildcard" ] || ! printf '%s\n' "$sans" | grep -Fxq -- "$wildcard"; }; then
      echo "$label certificate SANs do not cover $host" >&2
      exit 1
    fi
  else
    wildcard="*.$host"
    if ! printf '%s\n' "$sans" | grep -Fxq -- "$wildcard"; then
      echo "$label certificate SANs do not cover $wildcard" >&2
      exit 1
    fi
  fi
}

portal_host=$(read_env_value "$env_file" PORTAL_HOST | tr '[:upper:]' '[:lower:]')
game_domain=$(read_env_value "$env_file" GAME_DOMAIN | tr '[:upper:]' '[:lower:]')
valid_hostname "$portal_host" || { echo 'PORTAL_HOST is missing or invalid in env file' >&2; exit 1; }
valid_hostname "$game_domain" || { echo 'GAME_DOMAIN is missing or invalid in env file' >&2; exit 1; }

validate_cert_pair 'Portal' "$portal_cert" "$portal_key" exact "$portal_host"
validate_cert_pair 'Game' "$game_cert" "$game_key" wildcard "$game_domain"

ssh-keygen -lf "$ssh_key" >/dev/null
[ "$(awk 'END{print NR}' "$ssh_key")" = 1 ] && grep -Eq '^ssh-ed25519 [A-Za-z0-9+/=]+' "$ssh_key" || {
  echo 'Provide one dedicated Ed25519 public key' >&2; exit 1;
}
if [ "$validate_only" = 1 ]; then
  echo "Validated bootstrap inputs for $portal_host and *.$game_domain."
  exit 0
fi
if ! command -v docker >/dev/null; then
  [ "$#" = 7 ] && [ -d "$7" ] || { echo 'Docker is missing. Supply the approved offline RPM directory.' >&2; exit 1; }
  command -v yum >/dev/null
  rpms=("$7"/*.rpm)
  [ -f "${rpms[0]}" ] || { echo 'No Docker RPMs found' >&2; exit 1; }
  yum --disablerepo='*' localinstall -y "${rpms[@]}"
  systemctl enable --now docker
fi
docker info >/dev/null
docker compose version
if ss -H -ltn 'sport = :2443' | grep -q . && ! docker ps --filter label=com.docker.compose.project=gp --filter label=com.docker.compose.service=caddy --quiet | grep -q .; then
  echo 'TCP 2443 is already in use outside the gp stack' >&2
  exit 1
fi
if ! id deploy >/dev/null 2>&1; then useradd --create-home --shell /bin/bash deploy; fi
usermod -aG docker deploy
install -d -m 750 -o deploy "$root" "$root/releases"
install -d -m 700 -o deploy "$root/certs"

copy_once() {
  if [ -e "$2" ]; then
    cmp -s "$1" "$2" || { echo "Existing file differs: $2" >&2; exit 1; }
  else
    install -m 600 -o deploy "$1" "$2"
  fi
}
copy_once "$env_file" "$root/.env.production"
copy_once "$portal_cert" "$root/certs/portal.pem"
copy_once "$portal_key" "$root/certs/portal-key.pem"
copy_once "$game_cert" "$root/certs/game.pem"
copy_once "$game_key" "$root/certs/game-key.pem"
deploy_home=$(getent passwd deploy | cut -d: -f6)
install -d -m 700 -o deploy "$deploy_home/.ssh"
authorized=$deploy_home/.ssh/authorized_keys
temp=$(mktemp "$deploy_home/.ssh/.gp-authorized.XXXXXXXX")
trap 'rm -f "$temp"' EXIT
if [ -f "$authorized" ]; then cat "$authorized" > "$temp"; fi
entry="restrict $(cat "$ssh_key")"
if ! grep -Fxq "$entry" "$temp"; then printf '\n%s\n' "$entry" >> "$temp"; fi
chown deploy "$temp"
chmod 600 "$temp"
mv -f "$temp" "$authorized"
echo 'GP release directories and deploy access are ready.'
