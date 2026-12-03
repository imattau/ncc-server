#!/usr/bin/env bash
set -Eeuo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ -f "$PROJECT_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$PROJECT_DIR/.env"
  set +a
fi

BASE_HTTP="${BASE_HTTP:-http://127.0.0.1:8080}"
PUBLIC_IPV4="${PUBLIC_IPV4:-127.0.0.1}"
BASE_HTTPS="${BASE_HTTPS:-https://localhost:8443}"
RELAY_HTTPS="${RELAY_HTTPS:-https://localhost:${RELAY_TLS_PORT:-8444}/relay/}"
BLOSSOM_HTTPS="${BLOSSOM_HTTPS:-https://localhost:${BLOSSOM_TLS_PORT:-8445}}"
DITTO_HTTPS="${DITTO_HTTPS:-https://localhost:${DITTO_WEB_TLS_PORT:-8446}}"
# Same origin/port for both -- see container/Caddyfile's comment on the
# search block for why the API can't be a separate host/port.
SEARCH_UI_HTTPS="${SEARCH_UI_HTTPS:-https://localhost:${SEARCH_TLS_PORT:-8447}}"
SEARCH_API_HTTPS="${SEARCH_API_HTTPS:-$SEARCH_UI_HTTPS}"
ADMIN_PANEL_HTTPS="${ADMIN_PANEL_HTTPS:-https://localhost:${ADMIN_PANEL_TLS_PORT:-8448}}"

check() {
  local label="$1" url="$2"; shift 2
  local code host port
  local -a curl_args=(--silent --show-error --output /dev/null --write-out '%{http_code}' --max-time 10)
  if [[ "$url" =~ ^https://([^/:]+):([0-9]+) ]]; then
    host="${BASH_REMATCH[1]}"
    port="${BASH_REMATCH[2]}"
    [[ "$host" != localhost ]] || curl_args+=(--resolve "${host}:${port}:127.0.0.1")
  fi
  code="$(curl "${curl_args[@]}" "$@" "$url")"
  [[ "$code" == 200 ]] || { echo "$label: HTTP $code" >&2; return 1; }
  echo "$label: HTTP $code"
}

check 'IP HTTP test app route' "$BASE_HTTP/"
check 'Blossom HTTPS landing route' "$BLOSSOM_HTTPS/" --insecure
check 'Ditto HTTPS web route' "$DITTO_HTTPS/" --insecure
check 'ncc-search HTTPS UI route' "$SEARCH_UI_HTTPS/" --insecure -H "Host: $PUBLIC_IPV4"
check 'ncc-search HTTPS API route' "$SEARCH_API_HTTPS/search?q=a" --insecure -H "Host: $PUBLIC_IPV4"
check 'Admin panel HTTPS route' "$ADMIN_PANEL_HTTPS/admin" --insecure
check 'Ditto WSS NIP-11 route' "$RELAY_HTTPS" --insecure -H 'Accept: application/nostr+json'
./scripts/compose-bundle.sh ps
