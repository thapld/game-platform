#!/usr/bin/env bash
set -euo pipefail
umask 077

if [ "$#" -lt 4 ] || [ "$#" -gt 5 ]; then
  echo 'Usage: sudo bootstrap-vps.sh <env-file> <origin-cert> <origin-key> <deploy-public-key> [docker-rpm-directory]' >&2
  exit 2
fi
[ "$(id -u)" = 0 ] || { echo 'Bootstrap requires root' >&2; exit 1; }
env_file=$1
cert=$2
key=$3
ssh_key=$4
root=/opt/gp
for source in "$env_file" "$cert" "$key" "$ssh_key"; do
  [ -s "$source" ] || { echo 'A required bootstrap file is missing or empty' >&2; exit 1; }
done
openssl x509 -in "$cert" -noout -checkend 0
cert_public=$(openssl x509 -in "$cert" -noout -pubkey)
key_public=$(openssl pkey -in "$key" -pubout)
[ "$cert_public" = "$key_public" ] || { echo 'Origin certificate and key do not match' >&2; exit 1; }
ssh-keygen -lf "$ssh_key" >/dev/null
[ "$(awk 'END{print NR}' "$ssh_key")" = 1 ] && grep -Eq '^ssh-ed25519 [A-Za-z0-9+/=]+' "$ssh_key" || {
  echo 'Provide one dedicated Ed25519 public key' >&2; exit 1;
}
if ! command -v docker >/dev/null; then
  [ "$#" = 5 ] && [ -d "$5" ] || { echo 'Docker is missing. Supply the approved offline RPM directory.' >&2; exit 1; }
  command -v yum >/dev/null
  rpms=("$5"/*.rpm)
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
copy_once "$cert" "$root/certs/origin.pem"
copy_once "$key" "$root/certs/origin-key.pem"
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
