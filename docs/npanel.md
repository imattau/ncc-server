# npanel (optional, no longer bundled)

npanel is no longer part of the default NCC-Server bundle. The default node now
uses **Blossom** for media storage and **Admin → Nsites** for nsite deployment.
The npanel image is still built and published as
`ghcr.io/imattau/ncc-server-npanel` for operators who want its multi-host nsite
gateway separately.

The upgrade removes the old default `ncc-bundle_npanel_1` container and deletes
its sidecar service record, but leaves `/var/lib/npanel` in place. An old
npanel locator can stay resolvable until its TTL expires.

A deliberate custom package under `custom-services/packages/npanel` keeps its
sidecar record through provisioning. Choose a public port other than Blossom's
8445.

## Standalone Compose sketch

Pick a public TLS port and loopback backend that do not collide with the bundle
(Blossom uses 8445 and 3240). This example keeps npanel on loopback only; put
your own TLS proxy in front of it.

```yaml
services:
  npanel:
    image: ghcr.io/imattau/ncc-server-npanel:latest
    user: "994:994"
    entrypoint: ["/bin/sh", "/usr/local/bin/npanel-entrypoint"]
    environment:
      DASHBOARD_HOST: "panel.example.com"
      NCC_PUBKEY: "<operator hex pubkey>"
      LOG_LEVEL: info
    ports:
      - "127.0.0.1:3200:3000"
      - "127.0.0.1:3201:3001"
    volumes:
      - /var/lib/npanel:/data
      - ./container/npanel/entrypoint:/usr/local/bin/npanel-entrypoint:ro
      - ./container/npanel/healthcheck:/usr/local/bin/healthcheck:ro
    restart: unless-stopped
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    tmpfs:
      - /tmp
```

The `entrypoint` and `healthcheck` files come from this repository. If you run
the image without the repository, copy those two files next to your Compose file
or use the upstream npanel image directly with its own configuration.

## Optional admin mirror

If you want the NCC admin panel to keep npanel users in step with the node admin
list, add these to the sidecar service in a Compose override:

```yaml
environment:
  NCC_NPANEL_URL: "http://127.0.0.1:3200"
  NCC_NPANEL_HOST: "panel.example.com"
  NCC_NPANEL_RECONCILE_MINUTES: "5"
```

`NCC_NPANEL_HOST` must match npanel's configured `dashboard_host`. Make the
operator key an npanel admin once:

```sh
docker compose -f <your-npanel-compose.yml> exec npanel \
  npanel --config /tmp/npanel.toml make-admin "$NODE_PUBKEY"
```

Without these variables the sidecar reports `configured: false` and skips the
mirror.
