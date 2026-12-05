#!/usr/bin/env bash
set -euo pipefail
umask 077

root=${GP_DEPLOY_ROOT:-/opt/gp}
project=gp
images=ghcr.io/thapld/game-platform
health=(curl --fail --silent --show-error --retry 5 --retry-delay 2 --connect-timeout 5 --max-time 15)
overrides=()
if [ "${GP_DEPLOY_MODE:-production}" = local ]; then
  project=${GP_DEPLOY_PROJECT:?Set the isolated gp-smoke project}
  [[ $project =~ ^gp-smoke-[a-f0-9]+$ ]] && [ "$root" != /opt/gp ] || exit 2
  images=gp-release
  origin=${GP_DEPLOY_ORIGIN:?Set the HTTPS smoke origin}
  [[ $origin =~ ^https://play\.local\.test:([0-9]+)$ ]] || exit 2
  health+=(--noproxy '*' --resolve "play.local.test:${BASH_REMATCH[1]}:127.0.0.1" --cacert "${GP_DEPLOY_CERT:?Set the smoke certificate}")
  overrides=(-f "${GP_DEPLOY_OVERRIDE:?Set the smoke Compose override}")
else
  [ "$root" = /opt/gp ] || exit 2
  origin=https://play.demover.site
fi

action=deploy
if [ "${1:-}" = --rollback ]; then
  action=rollback
  shift
fi
valid_sha() { [[ $1 =~ ^[0-9a-f]{40}$ ]]; }
[ "$#" = 1 ] && valid_sha "$1" || { echo "Usage: deploy.sh [--rollback] <40-character commit SHA>" >&2; exit 2; }
target=$1

state=$root/release-state
release_file() { printf '%s/releases/%s/docker-compose.prod.yml' "$root" "$1"; }
lock=$root/.deploy-lock
if ! mkdir "$lock"; then echo "Another deployment is active at $lock" >&2; exit 1; fi
trap 'rmdir "$lock"' EXIT

export GP_ENV_FILE=$root/.env.production
if [ "${GP_DEPLOY_MODE:-production}" != local ]; then
  export GP_TLS_DIR=$root/certs CADDY_PORT=2443 CADDY_BIND=0.0.0.0
fi
[ -r "$GP_ENV_FILE" ] || { echo "Missing deployment environment file" >&2; exit 1; }
tls_dir=${GP_TLS_DIR:-}
if [ -z "$tls_dir" ]; then
  tls_dir=$(awk '/^GP_TLS_DIR=/{v=substr($0, index($0,"=")+1)} END{gsub(/^['\''"]|['\''"]$/, "", v); print v}' "$GP_ENV_FILE")
fi
for tls_file in portal.pem portal-key.pem game.pem game-key.pem; do
  [ -r "$tls_dir/$tls_file" ] || { echo "Missing TLS file: $tls_file" >&2; exit 1; }
done

compose() {
  local sha=$1
  shift
  GP_WEB_IMAGE="${images}-web:sha-$sha" GP_SERVER_IMAGE="${images}-server:sha-$sha" \
    docker compose --project-name "$project" --env-file "$GP_ENV_FILE" -f "$(release_file "$sha")" ${overrides[@]+"${overrides[@]}"} "$@"
}

write_state() {
  local temp
  temp=$(mktemp "$root/.release-state.XXXXXXXX")
  printf '%s\n%s\n' "$1" "$2" > "$temp"
  mv -f "$temp" "$state"
}

check_health() {
  "${health[@]}" "$origin/api/health" >/dev/null
}

dump_unhealthy_logs() {
  local sha=$1
  shift
  local ps_out matched=0 svc state health_status
  compose "$sha" ps -a "$@" >&2 || true
  ps_out=$(compose "$sha" ps -a --format '{{.Service}}|{{.State}}|{{.Health}}' "$@" 2>/dev/null || true)
  while IFS='|' read -r svc state health_status; do
    [ -n "$svc" ] || continue
    if [ "$state" != running ] || { [ -n "$health_status" ] && [ "$health_status" != healthy ]; }; then
      matched=1
      printf '=== Logs for %s (state=%s health=%s) ===\n' "$svc" "$state" "${health_status:-none}" >&2
      compose "$sha" logs --no-color --tail 40 "$svc" >&2 || true
    fi
  done <<< "$ps_out"
  if [ "$matched" -eq 0 ]; then
    compose "$sha" logs --no-color --tail 20 "$@" >&2 || true
  fi
}

restore() {
  compose "$1" up -d --remove-orphans --wait --wait-timeout 180 --no-deps api web worker game-edge caddy &&
    check_health
}

current=
previous=
if [ -f "$state" ]; then
  current=$(sed -n '1p' "$state")
  previous=$(sed -n '2p' "$state")
  valid_sha "$current" && { [ -z "$previous" ] || valid_sha "$previous"; } || exit 1
fi

if [ "$action" = rollback ]; then
  [ "$current" = "$target" ] || { echo "The active release does not match the rollback request" >&2; exit 1; }
  if [ -z "$previous" ]; then
    compose "$target" stop api web worker game-edge caddy
    rm -f "$state"
    echo 'Stopped the first release after smoke failure. No previous release exists.'
    exit 0
  fi
  restore "$previous"
  write_state "$previous" "$current"
  printf 'Rolled back to %s\n' "$previous"
  exit 0
fi

[ -r "$(release_file "$target")" ] && [ -r "$root/releases/$target/Caddyfile" ] || {
  echo "Release bundle is incomplete" >&2; exit 1;
}
if [ "$target" = "$current" ]; then
  check_health
  printf 'Release %s is already active\n' "$target"
  exit 0
fi

if [ "${GP_DEPLOY_MODE:-production}" = local ]; then
  docker image inspect "${images}-web:sha-$target" "${images}-server:sha-$target" >/dev/null
else
  compose "$target" pull
fi
if ! compose "$target" up -d --wait --wait-timeout 150 postgres redis rustfs; then
  dump_unhealthy_logs "$target" postgres redis rustfs
  exit 1
fi

start_release() {
  compose "$target" run --rm -T --no-deps migrate &&
    compose "$target" up -d --remove-orphans --wait --wait-timeout 180 --no-deps api web worker game-edge caddy &&
    { [ -n "$current" ] || {
      compose "$target" exec -T api ./node_modules/.bin/tsx src/catalog/seed.ts &&
      compose "$target" exec -T game-edge ./node_modules/.bin/tsx src/seed.ts;
    }; } &&
    check_health
}

if start_release; then
  write_state "$target" "$current"
  printf 'Deployed %s\n' "$target"
else
  echo "Release $target failed." >&2
  dump_unhealthy_logs "$target" api web worker game-edge caddy
  if [ -n "$current" ]; then
    restore "$current" && printf 'Restored %s\n' "$current" || echo "Automatic rollback failed" >&2
  else
    compose "$target" stop api web worker game-edge caddy || true
  fi
  exit 1
fi
