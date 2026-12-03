# AI Agent Integration (NIP-98 + MCP)

`ncc-server` allows external AI agents—such as **Claude Code**, **Codex**, **Hermes**, and **Antigravity (Agy)**—to check node health and perform bounded remediations safely without granting SSH root access, Docker socket access, or the node operator private key.

## Security Model

Each AI agent uses its own Nostr keypair (`npub`/`nsec`) and authenticates every request with **NIP-98 (`kind 27235`)**:

| Role | Allowed Capabilities | Blocked Capabilities |
| :--- | :--- | :--- |
| `agent:diagnose` | Read service health, host metrics, published records, sanitized logs, image & upgrade status | All mutations (`403 Forbidden`) |
| `agent:remediate` | All `agent:diagnose` reads + `restart` (5-min per-service cooldown), `republish`, `prune` (`keepPrevious: true` forced) | Admins, identity rotation, visibility/encryption, settings, domains, full upgrades (`403 Forbidden`) |

- **Private key isolation**: The agent's `nsec` stays on your workstation (or in a NIP-46 signer). The server only stores the agent's `npub` and role.
- **Private service isolation**: Keys with `agent:*` roles are excluded from `includeAdmins` private service encryption.
- **Log sanitization**: When an `agent:*` key reads `/ncc-api/services/:id/logs`, the sidecar caps output (200 lines / 32 KiB), strips ANSI/control sequences, and redacts `nsec1...`, `Bearer` tokens, and env secrets.

## Setup

### 1. Generate an agent keypair on your workstation

```sh
cd /path/to/ncc-server
npm --prefix mcp install
node mcp/ncc-mcp-bridge.mjs init --target "ncc://<operator-npub>/admin/"
```

This prints a fresh `npub` (to register on the server) and `nsec` (to keep in your local MCP config), along with ready-to-paste snippets for Claude Code, Antigravity, Codex, and Hermes.

### 2. Register the agent `npub` on `ncc-server`

- **Admin Panel UI**: Open **Admins** → paste the agent `npub` → select **Agent (diagnose)** or **Agent (remediate)** → click **Add agent**.
- **Server CLI**:
  ```sh
  sudo make bundle-add-agent NPUB=npub1... ROLE=agent:diagnose
  ```

Revoking an agent key from **Admins** takes effect immediately.

### 3. `ncc://` & Direct Transport Options

`NCC_TARGET` in your MCP config supports:
- `ncc://<operator-npub>/admin/` — resolves the live endpoint from Nostr relays (kind `30058`/`30059`), supports NIP-44 private `admin` locators (if the agent `npub` is explicitly listed as a recipient), and pins the TLS certificate fingerprint from the signed Nostr record.
- `https://<PUBLIC_IPV4>:8448` — direct admin listener (set `NCC_TLS_PIN=<sha256>` to pin the self-signed certificate).
- `http://127.0.0.1:8081` — over an SSH tunnel (`ssh -L 8081:127.0.0.1:8081 operator@server`).

### 4. Optional Skill (`ncc-server-ops`)

Copy or symlink `skills/ncc-server-ops/SKILL.md` into your agent's skills directory (e.g., `~/.agents/skills/ncc-server-ops/` or `~/.claude/skills/ncc-server-ops/`) so the agent follows the safe diagnostic & escalation workflow.

## Linux Distribution (`npack` & Flatpak)

- **`npack` (Nostr-native CLI package)**:
  - Stage and pack: `make mcp-npack` (produces `mcp/dist/ncc-mcp-0.1.0.npk` with `mcp/ncc-mcp.svg`).
  - Publish using the same Nostr Navigator (`ncc-browser`) publisher key: `NPACK_NSEC=nsec1... npack publish mcp/dist/ncc-mcp-0.1.0.npk`.
  - Users install with `npack install <publisher-npub>:ncc-mcp` and point their MCP config at `ncc-mcp`.
- **Flatpak (`dev.ncc.Mcp`)**:
  - Build locally: `flatpak-builder --user --install --force-clean build-dir mcp/packaging/flatpak/dev.ncc.Mcp.yml`.
  - In MCP configs, set `command` to `flatpak` and `args` to `["run", "--env=NCC_TARGET=...", "--env=NCC_AGENT_NSEC=...", "dev.ncc.Mcp"]`.
