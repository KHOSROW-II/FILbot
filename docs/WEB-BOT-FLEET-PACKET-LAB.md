# Web dashboard: multiple bots and Packet Lab

The authenticated Web Control Dashboard adds Bot sessions, Packet Lab and (in Dashboard-First mode) a Dashboard settings workspace:

- **Bot sessions** in the sidebar: normal mode keeps the primary FILbot process and adds up to seven extra processes; Dashboard-First mode creates up to eight sessions with no preconfigured primary. Select a row to route status, chat, logs, commands and Packet Lab to that bot. Each bot has a separate Mineflayer process, a persistent per-server/per-username private auth store under `data/fleet/`, and an isolated structured-log directory. Removing and re-adding the same bot identity reuses its auth store. The gear button edits settings by gracefully stopping and restarting only that bot process.
- **Packet Lab**: choose the protocol stage (`auto`, `login`, `configuration` or `play`), pick from packet names discovered from the selected bot version, or type a custom protocol name. Build a schema template, generate a fixed-size payload, use the restricted shell-like generator, or load a JSON file for validation and sending. Large JSON payloads stay in browser memory instead of being rendered in the editor.


## Dashboard-First mode

Start the control plane without opening a Minecraft connection:

```bash
./start --dashboard-base
```

On Windows PowerShell, use:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 --dashboard-base
```

Open the dashboard at the configured `FILBOT_WEB_DASHBOARD_HOST` and `FILBOT_WEB_DASHBOARD_PORT` (defaults: `127.0.0.1:8765`). With no panel password configured on loopback, use the temporary Owner code printed by the launcher. Set a strong `FILBOT_WEB_DASHBOARD_PASSWORD` before binding to a non-loopback interface.

There is no primary bot in this mode. Add the first bot from the sidebar, then manage all sessions from the panel. **Dashboard settings** stores exact authorized `host:port` targets and default Minecraft version, auto-auth options and agent flags. Settings are persisted in `data/dashboard-base/settings.json` with private file permissions. Removing an authorized endpoint is rejected while a managed bot session still uses it; stop or remove those sessions first so they cannot silently keep reconnecting under a revoked allowlist. The primary bot stores its credentials in `data/auth-data.json`; dashboard-managed bot credentials remain isolated in `data/fleet/<identity>/auth-data.json`. A previous root-level `auth-data.json` is migrated into `data/` on launch, with a private archive kept only when an older and a newer store both exist. Secrets are never returned by the settings API.

The environment file remains the source for deployment-level secrets such as AI API keys and `FILBOT_WEB_DASHBOARD_PASSWORD`. Those secrets are intentionally not displayed or editable in the browser. The dashboard can control supported per-bot agent flags, but it does not expose arbitrary shell commands or arbitrary environment mutation.

## Adding a bot

The bot form accepts a Minecraft host, port, username, version, auto-auth attempt count, optional force-auth mode, and additional agent flags. A server must be explicitly present in `FILBOT_ALLOWED_SERVERS`; the manager checks the exact normalized host and port before starting a process.

Examples of agent flags:

```text
--profile man --chat-mode ai --ai-provider ollama --ai-model qwen2.5:7b --ai-base-url http://127.0.0.1:11434 --social-mode off
```

Only recognized agent options are accepted. Values may be quoted; they are parsed as arguments and never passed through a shell. When AI chat is enabled, `--ai-model` and `--ai-base-url` must be available either from the inherited environment or from the flags supplied here. `--auth-password` is not accepted as an extra flag. When auto-auth and force-auth are enabled, a configured `FILBOT_AUTH_PASSWORD` from the parent deployment environment may be inherited by the child process. No password is shown in the browser.

The primary process keeps its current settings. Extra bots inherit the deployment environment, but can override supported agent options in the form. They do not start their own dashboard or terminal UI. Chat, logs, status and operator commands are routed independently. The deeper Tools, AI-context, Code tools, Files, Logs and Backups pages remain attached to the primary process.

### Editing a bot

Use the gear control beside a bot in the sidebar. The editor loads that session's current host, port, username, version, auth options and agent flags. Saving validates the full configuration against the current exact server allowlist, stops the old process and starts a replacement. Connection identity settings cannot be applied safely to a running Mineflayer process. The replacement gets a new dashboard session ID; when the server and username stay the same, its private auth store is reused.

### Protocol packet catalog

Packet names are enumerated from the selected bot version's serverbound protocol definition for the chosen connection state. The list is an aid, not a bypass: Mineflayer's live protocol serializer remains the final authority and rejects an unknown packet or invalid field layout. The catalog also displays the top-level field names and simple field types for each packet. Complex ProtoDef types remain editable JSON and may require version-specific data. Custom names can still be typed manually.

## Packet Lab

### JSON file loading and large payload handling

The **Upload JSON** control reads the selected file as raw bytes in the browser. The file name and declared MIME type are not trusted. The loader rejects empty files, files over 26 MiB, UTF-8 BOMs, invalid UTF-8 byte sequences, invalid JSON syntax and non-object top-level values. It then applies the Packet Lab JSON structure limits (512 nodes, nesting depth 8, 64 object fields and 64 items per array) and binary Base64 marker checks. JSON has no universal binary magic signature; the check is strict UTF-8 decoding followed by JSON parsing and the Packet Lab object/structure checks.

Small JSON objects (up to 256 KiB) are placed in the editor. Larger objects remain in browser memory and are not copied into a giant textarea, avoiding the DOM/editor cost that previously made the panel sluggish or unresponsive. The file is not sent to the dashboard host just by selecting it; its parsed object is submitted only when the user chooses **Send once** or **Start stream**. A large payload still has to be serialized into the authenticated Packet Lab request at send time, and the sender's existing per-packet, rate and cumulative stream limits remain authoritative.

### Advanced packet generator

**Generate packet** now has three modes:

- **Protocol schema** builds a version-aware field skeleton for the selected packet. Required fields are included; optional fields are omitted.
- **Fixed-size payload** repeats a configured pattern to an exact byte size. The size can be expressed in bytes, KiB or MiB, and the input pattern can be UTF-8 text, hexadecimal bytes or Base64 bytes. The target JSON field can be selected.
- **Shell-like script** generates text or binary input through a restricted in-browser interpreter. It supports simple variable assignment, `repeat COUNT TEXT`, `printf` (only `%s`, `%d`, `%x`, `%X` and `%%`), `echo` and `emit`. Scripts are limited to 32 KiB and 64 lines; generated output is capped at 20,000,000 bytes.

This is deliberately **not an operating-system shell**. Pipelines, redirection, command substitution, process execution, environment access and arbitrary commands are not supported. Executing user-provided Bash from an authenticated web panel would amount to remote command execution on the FILbot host. The constrained interpreter allows custom repeat/format generation without granting that access.

The sender calls Mineflayer's protocol client's `write(packetName, payload)` method while the selected bot is in `login`, `configuration` or `play` state. A TCP socket must exist first; a probe cannot be sent before the connection is established. The `login` stage becomes available only after Mineflayer has submitted its normal `login_start` packet containing the configured username/profile. The sender also requires a non-empty username and server endpoint from the selected bot session and reports both with each send. Once the protocol advances to `configuration` or `play`, the server has advanced past login. The UI status separates TCP connectivity, protocol state and identity submission. `auto` selects the current state; an explicit stage must match the client's live state. The protocol serializer validates packet names and version-specific fields and performs normal framing/encryption. This is not a raw TCP frame editor; unsupported packet names and invalid layouts are rejected. Identity and handshake packets remain owned by Mineflayer; identity spoofing is not supported. JSON bodies may include binary fields using a single-key object such as `{"$bytesBase64":"AAECAw=="}`; the marker is converted to a Node.js `Buffer` before serialization. Base64 must be canonical, and decoded binary fields are capped at 20,000,000 bytes; the enclosing estimated packet-size limit includes the decoded binary length, packet name and serialization overhead.

Current hard bounds:

| Setting | Untrusted destinations | Trusted destinations |
|---|---:|---:|
| Estimated custom packet size | 20,000,000 bytes | 20,000,000 bytes |
| Estimated byte rate | 128–2,000,000 bytes/sec | 128–20,000,000 bytes/sec |
| Packet rate | 1–20 packets/sec | 1–1,000 packets/sec |
| Stream duration | 1–30 seconds | 1–30 seconds |
| Cumulative reconnect wait (resumable mode) | Not available | Up to 120 seconds |
| Total packets per stream | 1–50 | 1–5,000 |
| Total bytes per stream | 1 KiB–256 KiB | 1 KiB–128 MiB |

Elevated rates are opt-in. List exact authorized IP addresses and/or domain names (without ports) in a comma-separated environment variable:

```dotenv
FILBOT_PACKET_LAB_TRUSTED_IPS=127.0.0.1,192.168.1.10,mc-test.example.net
```

The target must match one listed host and use a valid port. IPv6 targets must use bracket notation, for example `[::1]:25565`. Matching is exact (domain names are case-insensitive); CIDRs, URLs, wildcards, paths and entries containing ports are rejected.

**Dangerous override:** setting the variable to `0.0.0.0` by itself enables trusted limits for every IP address and domain name. Do not combine it with other entries. This is not a network bind address; it is an explicit all-target allowlist override. Use it only in an isolated environment where every reachable target is authorized. If the variable is empty, remote limits apply to all targets. The check is enforced in the sender itself, not just in the browser UI.

| Payload complexity | Bound |
|---|---:|
| JSON nesting | 8 levels |
| JSON nodes | 512 |
| Object fields / array items | 64 each |

Reconnect-resilient mode is available only for an explicitly trusted target. It keeps the stream controller alive in the bot process, pauses all writes while the Minecraft connection is unavailable, and resumes on the replacement Mineflayer connection after the configured protocol stage and login identity are ready. It does not keep a second socket open or transmit while disconnected. Packet count and cumulative-byte budgets are never reset by reconnects; the stream's 1–30 second duration counts active connected time, with a maximum cumulative reconnect wait of 120 seconds. If the reconnect wait expires, the stream stops.

The byte estimate is calculated from the JSON payload plus packet name and a small overhead allowance. The HTTP dashboard accepts packet request bodies up to 28 MiB to accommodate JSON wrapping and Base64 expansion for binary fields up to the 20 MB per-packet limit. It is not a measurement of the actual encoded/compressed/encrypted wire frame. Both byte and packet rates are enforced over a rolling one-second window. Each stream has independent duration, packet-count and cumulative-byte ceilings; the stream stops when any budget is reached, the bot disconnects, or packet serialization fails.

Use Packet Lab only against servers where you own the environment or have explicit permission to perform protocol testing. A valid packet can still trigger server-side actions, disconnect a client, or expose bugs. Start with a low rate and a harmless packet supported by the exact Minecraft protocol version. Never use it to flood public servers, evade limits, or bypass verification.

## Coordinated Packet Worker Pool

Packet Lab also provides a coordinated worker pool over **2–4 existing, already-connected sessions**. In the standard dashboard, the primary bot can be combined with additional Bot Fleet sessions; in Dashboard-First mode, all worker choices are Bot Fleet sessions. The coordinator does not create connections, spoof identities, keep shadow sockets alive or reconnect sessions on the operator's behalf. Each worker must have a distinct username on the target server and be in the same live Minecraft protocol stage.

The worker pool accepts a concrete server host only when that exact host is listed in `FILBOT_PACKET_LAB_TRUSTED_IPS`. The chosen workers must use the same host and port, have connected TCP/protocol clients, submitted identities, and trusted Packet Lab scope. For example, to test an explicitly authorized server:

```dotenv
FILBOT_PACKET_LAB_TRUSTED_IPS=mc-test.example.net
```

You may list multiple exact IP addresses or domain names separated by commas. Do not include ports in this variable. Wildcard trust-all entries such as `0.0.0.0`, `::` or `*` are not accepted by the coordinated worker pool; the target host must match an explicit entry. This does **not** impose a `127.0.0.1`-only restriction.

The coordinator divides the requested limits between workers before starting any stream. The dashboard exposes up to **80 packets/sec**, **2,000,000 bytes/sec**, **30 seconds**, **2,000 packets total** and **8 MiB total** as its configurable aggregate ceilings, with at most four workers. The server validates each worker against the sender's own limits as well. The coordinator estimates the packet size before starting and rejects a configuration when each worker's allocated rate or cumulative byte budget cannot accommodate one packet; the error reports the minimum aggregate value required. A partial start failure triggers a stop request to every selected worker.

All selected workers begin streaming in parallel. If one connection drops, that worker stops contributing and the remaining already-connected workers continue within their pre-allocated portions of the original aggregate budget. The coordinator does not increase survivor rates or spawn a new session. This means the pool can continue without waiting for a replacement login, but it does **not** promise a sub-100-ms reconnect or guarantee that the original throughput is maintained after a worker is lost. Use **Emergency stop pool** to send a stop request to every worker.

The pool always disables per-worker reconnect-resume mode and will not replace an already-running standalone Packet Lab stream on a selected worker. Its failover model is concurrent ready workers, not reconnect persistence. Every pool ends when a duration or cumulative budget is reached, when all workers stop, or when the operator triggers emergency stop.

## Operational notes

- Stopping/removing an extra bot terminates its child process; the primary session is not removed from this sidebar.
- The manager allows at most eight sessions including the primary process.
- All bot-management and packet endpoints require an authenticated dashboard session.
- The dashboard should remain on loopback or behind HTTPS and a strong `FILBOT_WEB_DASHBOARD_PASSWORD`.
- The manager and packet sender are process-local. Restarting the primary process stops all extra bot sessions and any active packet stream.

## Packet identity and connection phases

A server cannot receive a packet before a TCP connection exists. For a normal Minecraft login, Mineflayer performs the handshake and submits the bot's configured username through the protocol's login-start flow. Packet Lab then permits selected protocol-serializer writes in the active `login`, `configuration` or `play` state. The client must be in the requested stage; `handshake`, `login_start` and encryption identity/control packets are not user-overridable. The UI displays the selected bot identity so a probe is attributable to that session.

This makes login-stage testing possible without pretending packets can be sent before the network connection. It does not provide raw TCP crafting, identity spoofing, handshake bypass, or unbounded packet throughput.


## Bot Fleet Overview and connection status

The dashboard Overview is a Fleet-level workspace. It summarizes every configured session and lets the operator select a bot without leaving Overview. The sidebar and Overview session list use the same status colors:

- **Green:** connected to Minecraft and in the play state.
- **Yellow:** starting, connecting, reconnecting or stopping.
- **Red:** offline, stopped or blocked pending operator action.

The selected session card shows its server, username, uptime, ping, visible player count, health/food, dimension, position and protocol state. Connection diagnostics show the last disconnect reason, retry mode and remaining delay. Fleet totals show connected, connecting and offline session counts. Detailed movement controls and movement telemetry do not belong on Overview; use the relevant specialist workspace instead.

## Reconnect classification and retry policy

Reconnect decisions are based on the kick or connection failure cause rather than one universal linear timer:

| Cause | Automatic behavior |
| --- | --- |
| GameUp temporary login rate limit with a countdown | Wait for the parsed server countdown plus a 1-second safety margin |
| GameUp temporary login rate limit without a countdown | Use the conservative 10 minute 1 second fallback |
| Ban, blacklist, permanent block, whitelist/network denial or rejected credentials | Pause automatic retries and require operator intervention |
| Outdated client/server or protocol mismatch | Pause automatic retries until the configured version is corrected |
| Anti-bot or human-verification challenge | Pause automatic retries pending the verification step |
| Duplicate/excessive session | Retry after 30 seconds |
| Server full | Retry after 15 seconds |
| Server restart / maintenance / temporarily unavailable | Retry after 30 seconds |
| Unclassified transient kick or setup failure | Capped exponential backoff: 1, 2, 4, 8, 16, 32, then 60 seconds |

Serialized JSON Minecraft chat components are decoded before kick classification. Persian and Arabic-Indic countdown digits are normalized. The dashboard status includes the current reconnect mode, next-attempt timestamp, remaining delay and most recent disconnect reason. A successful login resets the transient retry streak. Manual `.reconnect` and `.restart` clear an automatic retry block after the operator has addressed its cause.

A server-provided retry countdown is treated as authoritative. FILbot does not intentionally retry before that interval expires. A client cannot guarantee the server will accept the next login after the countdown; network latency, DNS, authentication and subsequent server-side policy can still prevent reconnection.

## Secondary dashboard account and section permissions

FILbot supports one optional secondary account. It has no username: enter its password in the same login field used by the primary account. The primary account continues to use `FILBOT_WEB_DASHBOARD_PASSWORD` (or the temporary Owner code on loopback when no primary password is configured). The secondary password is read only by the server from its environment and is never returned by an API or displayed in the browser.

```dotenv
FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD=replace-with-a-unique-password-of-at-least-16-bytes
FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR=true
```

With `FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR=true`, the secondary account is read-only. It can view data and capability descriptions, but every state-changing HTTP request is rejected by the backend, not merely disabled in JavaScript. The `GET /api/backup` archive-generation endpoint is also blocked for Visitor sessions. Logout remains available. The UI disables action buttons and form controls and marks them with the circled-slash (`⊘`) symbol. Navigation and bot-session selection remain enabled so the account can inspect permitted areas.

Set Visitor to `false` (the default) to give the secondary account normal control access, subject to the section restrictions below.

Disable selected sections for the secondary account:

```dotenv
FILBOT_WEB_DASHBOARD_SECONDARY_DISABLED_SECTIONS=packets,tools,files
FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGE=This section is not enabled for this account.
FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGES='{"packets":"Packet Lab access is disabled.","tools":"Tool controls are restricted for this account."}'
```

Supported section IDs:

| Section ID | Dashboard area |
| --- | --- |
| `bot-sessions` | Bot sessions in the sidebar |
| `overview` | Overview |
| `console` | Console |
| `logs` | Logs |
| `tools` | Tools |
| `ai-context` | AI context |
| `developer-tools` | Code tools |
| `packets` | Packet Lab |
| `dashboard-settings` | Dashboard settings |
| `files` | Data & files |
| `backups` | Backups |

`FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGE` is the fallback notice (1–500 characters). The optional `FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGES` is a JSON object keyed by section ID; each value must be a string of 1–500 characters. A section's specific message takes priority over the fallback. When a disabled section is opened, its content is replaced with the configured notice. Its API routes return HTTP 403 with code `SECTION_DISABLED` and the same message. Thus UI hiding does not grant access to restricted backend routes.

Security behavior:

- The secondary password must be 16–1024 UTF-8 bytes and must differ from the primary dashboard password or temporary Owner code.
- Login uses the existing per-client failure tracking and lockout.
- Sessions use the existing random, HttpOnly, SameSite=Strict cookie and eight-hour sliding expiration.
- Visitor mode denies every non-read HTTP method except logout, plus the backup-generation GET route.
- The browser reloads after successful login so cached UI or data from a previous account cannot remain visible after switching accounts.
- The primary account is unaffected by secondary-account section restrictions.
- Section notices are inserted as plain text, not HTML.
