# Blossom media server

The bundle runs a [Blossom](https://github.com/hzrd149/blossom-server) server as
the `blossom` NCC service. It stores content-addressed blobs and serves them at
`https://<PUBLIC_IPV4>:8445/<sha256>` (or over its onion address).

The image is built from the pinned upstream
`ghcr.io/hzrd149/blossom-server:6.5.0` by `container/blossom/Containerfile`.
`container/blossom/entrypoint.sh` generates the config from environment
variables and keeps the container read-only outside `/data` and `/tmp`.

## Defaults

| Setting | Default |
| --- | --- |
| Public TLS port | `8445` (`BLOSSOM_TLS_PORT`) |
| Loopback backend | `127.0.0.1:3240` |
| Tor target | `18045` (`TOR_BLOSSOM_PORT`) |
| Data directory | `/var/lib/blossom` (`BLOSSOM_DATA_DIR`) |
| Service ID | `blossom` |
| Upload auth | BUD-11 kind 24242 required |
| Upload cap | 100 MB (`BLOSSOM_MAX_UPLOAD_BYTES`) |
| Caddy body cap | 100 MB (`BLOSSOM_BODY_MAX_SIZE`) |
| Retention | images 1 month, video 1 week, other 1 week |
| Landing page | enabled |
| Admin dashboard | enabled at `/admin`, NIP-98 npub sign-in (Basic fallback) |
| `ncc://` descriptors | off (`BLOSSOM_NCC_NPUB` enables them) |

The data directory contains `sqlite.db` and `blobs/`. Back it up with the rest of
the node state.

## Uploads

Uploads use the standard Blossom BUD-02/BUD-11 flow:

```sh
# The auth event is a kind 24242 event with at least a "t" and "expiration" tag.
curl --insecure -X PUT \
  -H "Authorization: Nostr <base64url-json-24242-event>" \
  -H "Content-Type: image/png" \
  --data-binary @image.png \
  https://<PUBLIC_IPV4>:8445/upload
```

The operator key and any other Nostr key can upload by default. To make the
server invite-only, edit `container/blossom/entrypoint.sh` to set
`upload.requirePubkeyInRule: true` and add pubkey-scoped storage rules, or mount
your own `config.yml` and override the entrypoint.

The default rules allow all types: images for one month, video and everything
else for one week. If you replace the list with narrower rules, it also becomes
a MIME allowlist: a file whose type matches no rule is rejected with HTTP 415.

## Public domain and nsite use

The IP endpoint uses the bundle's self-signed certificate. NCC Browser can open
`ncc://<npub>/blossom/` and ncc-search ignores the certificate when it reads
blobs, but ordinary browsers and nsite clients expect a trusted certificate.

For external use, add a public domain to the `blossom` service from **Installed
→ Domain** in the admin panel. Caddy obtains a trusted certificate and keeps the
domain in Blossom's absolute descriptor URLs. Then either:

- use `https://<domain>` directly as a Blossom server, or
- add it to `NCC_NSITE_BLOSSOM_SERVERS` in `.env` and recreate the sidecar so
  **Admin → Nsites** stores new builds on this node:

```sh
NCC_NSITE_BLOSSOM_SERVERS=https://blossom.example.com
sudo docker-compose -p ncc-bundle up -d --force-recreate sidecar
```

Do not put the raw `https://<PUBLIC_IPV4>:8445` URL in
`NCC_NSITE_BLOSSOM_SERVERS`: the published nsite manifest would advertise a
self-signed server that normal clients reject.

## Admin dashboard

The bundled image enables Blossom's own admin console at `/admin`. Open it at
`https://<PUBLIC_IPV4>:8445/admin`, through the Blossom onion address, a public
domain assigned to the service, or `ncc://<npub>.blossom/admin`.

Sign-in uses **the same Nostr admin keys as the NCC panel** (NIP-98/NIP-07 or a
NIP-46 bunker signer). The node-agent polls the sidecar's admin list every
`NCC_ADMIN_LIST_INTERVAL_MS` (30 seconds by default), writes it to
`${NCC_ADMIN_LIST_DIR}/admins.json`, and Blossom mounts that directory
read-only at `/run/ncc`. Adding or removing an admin in **Admin → Admins** takes
effect without restarting Blossom.

| Setting | Default |
| --- | --- |
| `BLOSSOM_DASHBOARD_ENABLED` | `true` |
| `BLOSSOM_DASHBOARD_AUTH` | `nip98` (`basic` can be added) |
| `BLOSSOM_DASHBOARD_ADMINS` | empty (static fallback) |
| `BLOSSOM_DASHBOARD_ADMINS_FILE` | `/run/ncc/admins.json` |
| `BLOSSOM_DASHBOARD_USERNAME` | `admin` |
| `BLOSSOM_DASHBOARD_PASSWORD` | empty (random password for Basic) |

NIP-98 sign-in is built into the release image: `container/blossom/Containerfile`
clones the pinned upstream `v6.5.0` source and applies
`patches/blossom-ncc-admin.patch`. The pre-fork `ncc-server-blossom` image
ignored `auth`, `adminsFile` and `ncc`, so it kept using HTTP Basic Auth; pin
`BLOSSOM_IMAGE` to a release that includes the patch. Regenerate the patch
from the `ncc-admin-nostr` branch when that code changes.

For the Basic fallback, add `basic` to `BLOSSOM_DASHBOARD_AUTH` and set
`BLOSSOM_DASHBOARD_PASSWORD`. With an empty password, Blossom generates a
random 20-character one each time the container starts and prints it to the
log:

```sh
sudo docker compose -p ncc-bundle logs blossom | grep 'password auto-generated'
```

`BLOSSOM_DASHBOARD_ADMINS` accepts a comma-separated list of hex keys or npubs
as a static fallback if the synced node list is unavailable.

Set `BLOSSOM_DASHBOARD_ENABLED=false` to turn the console off. The console is
Blossom's own surface, not the NCC admin panel: it exposes content, inventory
and sanitized configuration views, and can delete blobs and moderate reports.
Deployment configuration (limits, retention, rules) stays env-managed through
`BLOSSOM_*` settings.

With NIP-98 the signature binds the method, URL and body, so delete and
moderation actions work from `ncc://` as well as HTTPS. With the Basic fallback,
use the direct HTTPS endpoint or a public domain: the upstream origin guard
rejects mutations from an `ncc://` page.

### ncc:// media URLs

Set `BLOSSOM_NCC_NPUB` (or leave it unset to reuse `NCC_OPERATOR_PUBKEY`) to make
blob descriptor `url` fields use `ncc://<npub>.<service>/…`. NCC Browser then
loads media through its protocol handler. `BLOSSOM_NCC_SERVICE` defaults to
`blossom`. Leave the npub empty to keep ordinary HTTPS descriptors for clients
that do not understand `ncc://`.

## Growth

Blossom is disk-backed. Monitor `BLOSSOM_DATA_DIR`, lower the `BLOSSOM_*_EXPIRATION`
values, and let the prune loop run. The admin console can delete individual
blobs, but retention remains the primary bound on disk use.
