#!/bin/sh
# Generate the Blossom configuration from the bundle's environment, then run
# the upstream server. The only writable paths are /data (SQLite + blobs) and
# /tmp (this generated file), so the container can stay read-only.
set -eu

mkdir -p /data/.deno
# Seed the writable cache from the image's build-time cache on first start.
if [ -d /deno-dir ] && [ -z "$(ls -A /data/.deno 2>/dev/null)" ]; then
  cp -R /deno-dir/. /data/.deno/ 2>/dev/null || true
fi

max_upload="${BLOSSOM_MAX_UPLOAD_BYTES:-104857600}"
image_expiration="${BLOSSOM_IMAGE_EXPIRATION:-1 month}"
video_expiration="${BLOSSOM_VIDEO_EXPIRATION:-1 week}"
other_expiration="${BLOSSOM_OTHER_EXPIRATION:-1 week}"
title="${BLOSSOM_LANDING_TITLE:-Blossom}"
allowed_pubkeys="${BLOSSOM_ALLOWED_PUBKEYS:-}"
mirror_enabled="${BLOSSOM_MIRROR_ENABLED:-true}"
list_enabled="${BLOSSOM_LIST_ENABLED:-false}"
media_enabled="${BLOSSOM_MEDIA_ENABLED:-false}"
landing_enabled="${BLOSSOM_LANDING_ENABLED:-true}"
report_enabled="${BLOSSOM_REPORT_ENABLED:-true}"
remove_no_owners="${BLOSSOM_REMOVE_WHEN_NO_OWNERS:-false}"
dashboard_enabled="${BLOSSOM_DASHBOARD_ENABLED:-true}"
dashboard_auth="${BLOSSOM_DASHBOARD_AUTH:-nip98}"
dashboard_username="${BLOSSOM_DASHBOARD_USERNAME:-admin}"
dashboard_password="${BLOSSOM_DASHBOARD_PASSWORD:-}"
dashboard_admins="${BLOSSOM_DASHBOARD_ADMINS:-}"
dashboard_admins_file="${BLOSSOM_DASHBOARD_ADMINS_FILE:-/run/ncc/admins.json}"
# Fall back to the node operator identity so ncc:// addressing works without
# a second setting. NCC_OPERATOR_PUBKEY is a public key.
ncc_npub="${BLOSSOM_NCC_NPUB:-${NCC_OPERATOR_PUBKEY:-}}"
ncc_service="${BLOSSOM_NCC_SERVICE:-blossom}"

case "$max_upload" in
  ''|*[!0-9]*) echo 'BLOSSOM_MAX_UPLOAD_BYTES must be a positive integer' >&2; exit 2 ;;
esac
if [ "$max_upload" -le 0 ]; then
  echo 'BLOSSOM_MAX_UPLOAD_BYTES must be a positive integer' >&2
  exit 2
fi
for value in "$image_expiration" "$video_expiration" "$other_expiration"; do
  case "$value" in
    ''|*[!A-Za-z0-9._\ -]*) echo 'Blossom retention values may only contain letters, digits, spaces, dots and dashes' >&2; exit 2 ;;
  esac
done
case "$title" in
  ''|*[!A-Za-z0-9._\ -]*) echo 'BLOSSOM_LANDING_TITLE may only contain letters, digits, spaces, dots and dashes' >&2; exit 2 ;;
esac
for flag in "$mirror_enabled" "$list_enabled" "$media_enabled" "$landing_enabled" "$report_enabled" "$remove_no_owners" "$dashboard_enabled"; do
  case "$flag" in
    true|false) ;;
    *) echo "Blossom boolean flags must be true or false (got: $flag)" >&2; exit 2 ;;
  esac
done

case "$dashboard_username" in
  ''|*[!A-Za-z0-9._@-]*) echo 'BLOSSOM_DASHBOARD_USERNAME may only contain letters, digits, dots, at signs, underscores and dashes' >&2; exit 2 ;;
esac

# Build the auth method list: basic and/or nip98, deduplicated, as a YAML
# flow sequence. NIP-98 is the patched image's npub sign-in.
dashboard_auth_items=""
dashboard_auth_seen=""
for method in $(printf '%s' "$dashboard_auth" | tr ',' ' '); do
  case "$method" in
    basic|nip98) ;;
    *) echo "BLOSSOM_DASHBOARD_AUTH must contain basic and/or nip98 (got: $method)" >&2; exit 2 ;;
  esac
  case ",$dashboard_auth_seen," in
    *",$method,"*) continue ;;
  esac
  dashboard_auth_seen="${dashboard_auth_seen:+$dashboard_auth_seen,}$method"
  dashboard_auth_items="${dashboard_auth_items:+$dashboard_auth_items, }$method"
done
if [ -z "$dashboard_auth_items" ]; then
  echo 'BLOSSOM_DASHBOARD_AUTH must contain at least one of basic or nip98' >&2
  exit 2
fi
dashboard_auth_yaml="[$dashboard_auth_items]"

# Optional static admin keys for NIP-98. The bundle normally supplies the live
# list through adminsFile instead; this is for one-off testing or a fallback.
dashboard_admins_items=""
for pk in $(printf '%s' "$dashboard_admins" | tr ',' ' '); do
  pk_clean="$(printf '%s' "$pk" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
  [ -n "$pk_clean" ] || continue
  if ! printf '%s' "$pk_clean" | grep -Eq '^(npub1[02-9ac-hj-np-z]{20,}|[0-9a-f]{64})$'; then
    echo "BLOSSOM_DASHBOARD_ADMINS must contain 64-char hex pubkeys or npubs (got: $pk_clean)" >&2
    exit 2
  fi
  dashboard_admins_items="${dashboard_admins_items:+$dashboard_admins_items, }\"$pk_clean\""
done
dashboard_admins_yaml="[$dashboard_admins_items]"

case "$dashboard_admins_file" in
  '') ;;
  /*) case "$dashboard_admins_file" in *[!A-Za-z0-9._/-]*) echo 'BLOSSOM_DASHBOARD_ADMINS_FILE must be an absolute path' >&2; exit 2 ;; esac ;;
  *) echo 'BLOSSOM_DASHBOARD_ADMINS_FILE must be empty or an absolute path' >&2; exit 2 ;;
esac

if [ -n "$ncc_npub" ] && ! printf '%s' "$ncc_npub" | grep -Eq '^(npub1[02-9ac-hj-np-z]{20,}|[0-9a-f]{64})$'; then
  echo "BLOSSOM_NCC_NPUB must be empty, a 64-char hex pubkey, or an npub (got: $ncc_npub)" >&2
  exit 2
fi
if ! printf '%s' "$ncc_service" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$'; then
  echo "BLOSSOM_NCC_SERVICE must be a valid NCC service id (got: $ncc_service)" >&2
  exit 2
fi
ncc_npub="$(printf '%s' "$ncc_npub" | tr '[:upper:]' '[:lower:]')"

# The password lands in a double-quoted YAML scalar. Refuse control
# characters (a newline would break the document) and escape backslashes and
# quotes. An empty value makes Blossom generate a random password at startup
# and log it to stdout.
dashboard_password_yaml='""'
if [ -n "$dashboard_password" ]; then
  password_length="$(printf '%s' "$dashboard_password" | wc -c)"
  password_printable_length="$(printf '%s' "$dashboard_password" | LC_ALL=C tr -cd ' -~' | wc -c)"
  if [ "$password_length" -ne "$password_printable_length" ]; then
    echo 'BLOSSOM_DASHBOARD_PASSWORD must be printable ASCII without control characters' >&2
    exit 2
  fi
  dashboard_password_escaped="$(printf '%s' "$dashboard_password" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
  dashboard_password_yaml="\"${dashboard_password_escaped}\""
fi

require_pubkey_rule="false"
pubkeys_yaml=""
if [ -n "$allowed_pubkeys" ]; then
  require_pubkey_rule="true"
  pubkeys_yaml="      pubkeys:"
  old_ifs="$IFS"
  IFS=','
  for pk in $allowed_pubkeys; do
    pk_clean="$(printf '%s' "$pk" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
    [ -n "$pk_clean" ] || continue
    case "$pk_clean" in
      *[!0-9a-f]*) echo "BLOSSOM_ALLOWED_PUBKEYS must contain 64-char hex pubkeys (got: $pk_clean)" >&2; exit 2 ;;
    esac
    if [ "${#pk_clean}" -ne 64 ]; then
      echo "BLOSSOM_ALLOWED_PUBKEYS must contain 64-char hex pubkeys (got length ${#pk_clean})" >&2
      exit 2
    fi
    pubkeys_yaml="${pubkeys_yaml}
        - \"${pk_clean}\""
  done
  IFS="$old_ifs"
fi

cat > /tmp/ncc-blossom.yml <<EOF
# Generated by the NCC Server Blossom image. Edit BLOSSOM_* env instead.
port: 3000
host: 0.0.0.0

database:
  path: /data/sqlite.db

storage:
  backend: local
  local:
    dir: /data/blobs
  removeWhenNoOwners: ${remove_no_owners}
  rules:
    - type: "image/*"
      expiration: "${image_expiration}"
${pubkeys_yaml:+${pubkeys_yaml}
}    - type: "video/*"
      expiration: "${video_expiration}"
${pubkeys_yaml:+${pubkeys_yaml}
}    - type: "*"
      expiration: "${other_expiration}"
${pubkeys_yaml:+${pubkeys_yaml}
}

upload:
  enabled: true
  requireAuth: true
  requirePubkeyInRule: ${require_pubkey_rule}
  maxSize: ${max_upload}

mirror:
  enabled: ${mirror_enabled}
  requireAuth: true

delete:
  requireAuth: true

list:
  enabled: ${list_enabled}

media:
  enabled: ${media_enabled}

prune:
  initialDelayMs: 60000
  intervalMs: 30000
  batchSize: 1000

landing:
  enabled: ${landing_enabled}
  title: "${title}"
  showStats: true

report:
  enabled: ${report_enabled}

dashboard:
  enabled: ${dashboard_enabled}
  auth: ${dashboard_auth_yaml}
  username: "${dashboard_username}"
  password: ${dashboard_password_yaml}
  admins: ${dashboard_admins_yaml}
  adminsFile: "${dashboard_admins_file}"

ncc:
  npub: "${ncc_npub}"
  service: "${ncc_service}"

network:
  trustedProxies:
    - 127.0.0.1
  clientIpHeader: x-forwarded-for
EOF

exec deno task start /tmp/ncc-blossom.yml
