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
| Admin dashboard | disabled |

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

## Growth

Blossom is disk-backed. Monitor `BLOSSOM_DATA_DIR`, lower the `BLOSSOM_*_EXPIRATION`
values, and let the prune loop run. The Blossom admin dashboard is disabled by
default; enable it in a custom config only if you need its moderation UI.
