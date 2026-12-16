# FILbot

FILbot is a Mineflayer-based Minecraft bot with a Blessed terminal dashboard.

## Requirements

- Linux or macOS (the installer uses Bash).
- Internet access for the first installation.
- Node.js 22.13 or newer. The installer can install Node.js 22 through NVM when the available Node.js is too old.
- A Minecraft Java server where bot automation is permitted and a username accepted by that server.
- An explicit `FILBOT_ALLOWED_SERVERS` allowlist entry for each server FILbot or its diagnostic tool may contact.

## Data policy and player notice

Each operator must review `DATA_POLICY.txt` and acknowledge it for their own deployment. For Railway or another environment-managed deployment, set `FILBOT_DATA_POLICY_ACKNOWLEDGED=true` in that deployment's private Variables after reviewing the policy; do not commit an uncommented acknowledgement to the public repository. The public policy file must remain present and readable. For a local standalone installation, the alternative is to replace `[REPLACE WITH TRUE]` with a standalone line containing exactly `TRUE` in the local policy file. If neither acknowledgement method is used, the launcher refuses to start a live bot session. This operator acknowledgement does not replace player consent or any legal notice required by applicable law. Before collecting player data, publish `SERVER_NOTICE.txt` at a visible place such as spawn and fill in the operator contact and retention details. Keep encryption keys out of Git.

## Quick start

### Linux and macOS

Clone the repository, enter it, and run the installer:

```bash
git clone https://github.com/KHOSROW-II/FILbot.git
cd FILbot
bash ./install.sh
```

Configure the exact server endpoint you are authorized to use automation on, then start the bot:

```bash
export FILBOT_ALLOWED_SERVERS="mc.example.net:25565"
./start --host mc.example.net --port 25565 --username FILbot --version 1.20.4
```

### Dashboard-First mode

To start without choosing a Minecraft server or bot on the command line, run:

```bash
./start --dashboard-base
```

Open the authenticated web dashboard, add exact authorized server endpoints in **Dashboard settings**, then create the first bot from the sidebar. The panel stores its non-secret settings under `data/dashboard-base/settings.json`. AI provider keys and the dashboard password remain in the private `.env` file and are never exposed in browser settings. See [Dashboard-First and Packet Lab documentation](docs/WEB-BOT-FLEET-PACKET-LAB.md).

For Railway and other hosted Node deployments, `npm start` launches Dashboard-First mode automatically. It binds to `0.0.0.0` and uses the platform-provided `PORT` when available; local `npm start` remains on `127.0.0.1:8765`. The original command-line Minecraft launcher remains available as `npm run start:bot -- --host HOST` or directly through `./start --host HOST`. On Railway, set `FILBOT_DATA_POLICY_ACKNOWLEDGED=true` in the service's **Variables** after reviewing `DATA_POLICY.txt`, and set a strong `FILBOT_WEB_DASHBOARD_PASSWORD` before exposing the service.

### Windows 10/11 (PowerShell)

Open PowerShell in the folder where you want FILbot installed:

```powershell
git clone https://github.com/KHOSROW-II/FILbot.git
Set-Location FILbot
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

The Windows installer checks for Node.js 22.13+ and Git for Windows. When either is missing, it uses `winget` to install Node.js LTS or Git; install those tools manually from their official sites when `winget` is unavailable. It installs the locked npm dependencies and creates `.env` from `.env.example` only when `.env` does not already exist.

Edit `.env` before connecting: replace the example `FILBOT_ALLOWED_SERVERS` entry with the exact host and port you are authorized to use, and configure a working AI provider/API key when using AI mode. Review `DATA_POLICY.txt` and replace `[REPLACE WITH TRUE]` with a standalone `TRUE` line only after accepting the policy. Publish `SERVER_NOTICE.txt` for players before collecting player data. The installer does not accept the policy or configure server permissions.

Start the bot from PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 --host mc.example.net --port 25565 --username FILbot --version 1.20.4
```

The Windows launcher accepts the same connection, authentication, agent, profile, and AI options as the Unix launcher. Use `--check`, `--diagnose`, or `--help` in the same way. Dashboard-First mode is available in PowerShell too:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 --dashboard-base
```

The Unix installer (run with `bash ./install.sh`):
1. Checks the operating system and required commands.
2. Selects Node.js 22 or installs it with the pinned NVM installer if needed.
3. Installs the dependencies declared in `package.json`.
4. Checks JavaScript syntax and verifies that the installed Mineflayer data supports the requested Minecraft version (the default check is 1.20.4).
5. Makes the `start` launcher executable.

The installer does not configure or bypass server-side access controls.

## Dashboard secondary account

The web dashboard supports an optional second password-only account (no username field). Configure `FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD` with a unique password of at least 16 bytes. Set `FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR=true` to make it strictly read-only; the server rejects action requests even when called outside the browser. The interface disables controls and marks them with the circled-slash symbol. You can also disable selected sections for only this account using `FILBOT_WEB_DASHBOARD_SECONDARY_DISABLED_SECTIONS`, with a global fallback notice and optional per-section notices. See [Dashboard secondary account and section permissions](docs/WEB-BOT-FLEET-PACKET-LAB.md#secondary-dashboard-account-and-section-permissions) for all section IDs and JSON examples.

## Launcher flags

```text
./start --host HOST [--port PORT] [--username NAME] [--version VERSION] [--spaces N] [--auto-auth [N]] [--force-auth login|register]
./start --dashboard-base
./start --help
./start --check
./start --diagnose [--host HOST] [--port PORT]
```

| Flag | Default | Description |
|---|---|---|
| `--dashboard-base` | off | Start the web control plane without a primary bot; configure authorized servers and create all bot sessions in the dashboard |
| `--host` | required unless `--dashboard-base` | Minecraft server hostname or IP |
| `--port` | `25565` | Minecraft server port |
| `--username` | `FILbot` | Bot username |
| `--version` | `1.20.4` | Minecraft Java protocol version |
| `--spaces` | `0` | Compatibility argument retained for the original launcher |
| `--auto-auth [N]` | off; N defaults to `2` | Enable evidence-driven login/register automation. N controls repeated password arguments (`1`–`10`) only when registration is explicitly requested. |
| `--auto-login [N]` | off; N defaults to `2` | Alias for `--auto-auth` |
| `--force-auth login\|register` | off | Requires `--auto-auth`. Waits 5 seconds after first spawn, then sends the selected command once regardless of stored account classification or chat prompts. `login` uses the saved password; `register` reuses the saved password or generates one if none exists. An explicit AntiBot challenge still pauses the command. |
| `--check` | — | Check Node.js, dependencies, and Minecraft data without connecting |
| `--diagnose` | — | Run DNS and TCP reachability checks only for an allowlisted endpoint |
| `--help` | — | Show usage |

### Server authorization allowlist (required)

FILbot and `--diagnose` refuse to contact a server unless its exact hostname/IP and port are in `FILBOT_ALLOWED_SERVERS`. The variable is a comma-separated list; a missing port means `25565`. Hostname matching is case-insensitive, and IPv6 endpoints with a port use `[address]:port`. Wildcards and CIDR ranges are not supported. An unset or empty variable denies all connections. Bot connections go directly to the configured host and port; implicit Minecraft SRV discovery is intentionally disabled so it cannot redirect the connection to a different endpoint. For an SRV-based server, configure and allowlist its destination hostname and port explicitly.

```bash
export FILBOT_ALLOWED_SERVERS="mc.example.net:25565,localhost:25565,[::1]:25565"
```

Only list servers where you have permission to use automated clients. This is an operator-maintained client-side guard; it does not establish server permission or override server policies. `./start --check` remains available without an allowlist because it makes no server connection.

Enable evidence-based automatic authentication with:

```bash
./start --host mc.example.net --username FILbot --auto-auth 2
```

For any of the examples below, first ensure `FILBOT_ALLOWED_SERVERS` includes that exact host and port and that automation is permitted there. For servers that do not send login/register prompts, force one specific action five seconds after the bot's first spawn:

```bash
# Force login using the password already stored for this username in data/auth-data.json
./start --host mc.example.com --port 25565 --username tikaBot --version 1.20.4 --auto-auth --force-auth login

# Force registration; reuses the saved password if present, otherwise generates and stores one
./start --host mc.example.com --port 25565 --username sukaBot --version 1.20.4 --auto-auth 2 --force-auth register
```

`--force-auth` depends on `--auto-auth` and accepts only `login` or `register`. It sends exactly one forced command per connection after five seconds from the first spawn. Normal prompt-based command dispatch is disabled in force mode, but messages are still observed so explicit success/failure evidence can update the account state. A detected AntiBot challenge cancels the forced command. Do not use `register` for an account you know is already registered unless you deliberately want to test the server's response.

When the server explicitly requests registration, FILbot generates an 8–12 character password and sends `/register <password>` by default; `--auto-auth 2` sends two copies of the same password. Counts from 1 to 10 are accepted. A previously confirmed registered account is never auto-registered: it logs in only after an explicit login-required prompt. A server that does not expose an authentication prompt receives no automatic auth command. Silence, spawn, respawn, dimension changes, kicks, and disconnects never trigger registration or prove success. The primary bot stores credentials and evidence per account in `data/auth-data.json`; dashboard-managed bot credentials are isolated at `data/fleet/<identity>/auth-data.json`. Server behavior observations are stored in a separate per-server profile, which also records player counts as context only; population is never treated as proof of authentication or as an automatic register/login trigger. Both auth locations are excluded from Git and restricted to owner read/write permissions where supported. An existing root-level `auth-data.json` is migrated into `data/` on the next launch. If both old and new primary files exist, their account records are merged, the newest per-account record wins, and the previous root file is archived privately inside `data/`. Passwords are stored in plaintext so the bot can reuse them; protect these files and do not share them.

Authentication prompt detection uses explicit server messages and conservative AntiBot challenge patterns. When a challenge is detected, authentication automation pauses without interacting with or attempting to solve the challenge. The command words can be customized with `FILBOT_LOGIN_COMMAND` and `FILBOT_REGISTER_COMMAND` environment variables. If an account is already registered but no password is saved, FILbot reports that it cannot log in automatically; it does not guess or reset the password. Legacy `pending_registration` records migrate to `unknown`, because sending a command is not proof of successful registration.

Run the unit tests with `npm test`; `npm run check` also checks the authentication engine and tests.

The legacy positional form is also supported:

```bash
./start mc.example.net 25565 FILbot 1.20.4 0
```

## Authentication architecture

The evidence-driven authentication design, state model, AntiBot pause behavior, migration rules, and acceptance tests are documented in [docs/AUTH-ARCHITECTURE.md](docs/AUTH-ARCHITECTURE.md). The design intentionally does not register on silence or infer registration success from a generic kick/respawn.

## Dashboard commands

- `chat <message>` — send a public chat message.
- `cmd <command>` — send a server command (a leading slash is added).
- `.move <direction>` — toggle forward/back/left/right/jump/sprint/sneak.
- `stop` — release all movement controls.
- `.players` — show players currently known to Mineflayer.
- `.follow <player>` — Requests `/tpa <player>` immediately when the per-target and server cooldowns allow, then continues A* pathfinding while the target is visible (routing around obstacles, using safe jumps/parkour, and mirroring sprinting). If an acquired target disappears, the bot recovers along its recorded trail before the 60-second lost-target TPA fallback; after sustained lack of ground progress it can try a later recorded waypoint without modifying blocks. If the target appears to be airborne for a sustained period and the server has granted this Creative bot `mayFly`, it sends the vanilla flight toggle and applies that client-side toggle for local physics; later server ability updates and position corrections remain authoritative. Target airborne status is a heuristic, not a server-provided flight flag or a claim of vanilla-client equivalence. The bot never fabricates flight permission, directly teleports or writes movement velocity, or breaks/places blocks; any server-side teleport depends on the recipient accepting the TPA request.
- `.unfollow` — stop following.
- `.item <name> [count] [slot]` — put an item into a slot in Creative mode; default slot is 36 (first hotbar slot).
- `.plugins` — query tab-completion suggestions; this is not a guaranteed plugin list.
- `.file <filename>` — send non-empty lines from `files/<filename>` with a delay.
- `.help` — show commands.
- `restart` / `.restart` — force a fresh Minecraft connection even when the bot is already disconnected.
- `.exit` — disconnect and exit.

Plain text is sent as public chat. Ctrl+C disconnects and exits. Tab is handled directly by the Blessed input widget (so it is not inserted as whitespace). It completes local dashboard commands and arguments such as `.move`, `.follow`, and `.file`. When the input starts with `/`, or after `cmd /` or `/cmd /`, it requests command and argument suggestions from the Minecraft server through Mineflayer. Direct slash input follows normal Minecraft client syntax (for example, `/creative` or `/gamemode creative`); the server must expose suggestions for them to appear. Repeated Tab cycles through returned matches. Up/Down navigate command history. Both `cmd <command>` and `/cmd <command>` send a server command. Use `.disconnect` to disconnect from Minecraft while keeping the FILbot process and web panel running; `.reconnect` reconnects without exiting the process. Unexpected connection endings retry indefinitely with 1-second linear backoff (1s, 2s, 3s, …). GameUp temporary login-timeout kicks use the server-provided countdown; if it is missing, FILbot waits 10 minutes and 1 second. Permanent-ban kicks are deliberately not retried automatically. `restart` / `.restart` cancels a pending retry and requests a fresh connection after one second whether the old socket is connected or already closed.

## Web control panel and ambient motion

The local web control panel starts with the bot process by default:

- Open `http://127.0.0.1:8765` on the same machine.
- Sign in with the six-digit Owner code printed in the terminal for that run.
- Five failed codes lock that client out for 15 minutes; sessions expire after eight hours.
- The panel shows connection/player/vitals/position telemetry, can enable or stop ambient movement, lists approved runtime data files for download, and creates a compressed backup archive.
- Backups include `logs/structured`, `data/offline-logs`, `data/ai-usage`, `data/agent-memory`, encrypted `data/player-profiles`, and `social-memory` data when present. They deliberately exclude `.env`, API keys, and plaintext `data/auth-data.json` and per-bot auth stores under `data/fleet/`.

Ambient movement is optional and disabled by default. Enable it only on servers where automation is explicitly permitted. When enabled, it waits a newly randomized 20–40 seconds between cycles; each cycle makes a clearly visible head turn and then walks briefly toward a random point inside a 5-block radius around the position where Ambient movement was enabled. The radius is checked during movement and the bot stops before the edge; if an external teleport takes it far away, the local roam center is reset. Walking and head rotation use Mineflayer's normal controls and physics, not direct position changes or custom movement packets. It pauses if the bot is following, under manual movement control, pathfinding, in a vehicle, or not ready. Walking is skipped while airborne or in liquid.

Configure these values in `.env`:

```dotenv
FILBOT_AMBIENT_MOTION_ENABLED=false
FILBOT_AMBIENT_MOTION_MIN_INTERVAL_MS=20000
FILBOT_AMBIENT_MOTION_MAX_INTERVAL_MS=40000
FILBOT_AMBIENT_MOTION_MIN_STEP_MS=800
FILBOT_AMBIENT_MOTION_MAX_STEP_MS=1600
FILBOT_AMBIENT_MOTION_RADIUS_BLOCKS=5
FILBOT_AMBIENT_MOTION_LOOK_MS=900
FILBOT_AMBIENT_MOTION_LOOK_YAW=1.1
FILBOT_AMBIENT_MOTION_LOOK_PITCH=0.3

FILBOT_WEB_DASHBOARD_ENABLED=true
FILBOT_WEB_DASHBOARD_HOST=127.0.0.1
FILBOT_WEB_DASHBOARD_PORT=8765
# Optional elevated Packet Lab stress limits for a bot targeting exactly 127.0.0.1:
# This variable accepts only this one literal IP; no other address or hostname is allowed.
# FILBOT_PACKET_LAB_TRUSTED_IPS=127.0.0.1
# For a public bind (for example 0.0.0.0), set a private password with 16–1024 bytes:
# FILBOT_WEB_DASHBOARD_PASSWORD=YOUR_LONG_RANDOM_PASSWORD
```

The authenticated web dashboard includes a remote console, live server chat and bot logs, status, file downloads, and data backups. The **Bot sessions** workspace manages independent Mineflayer processes; the normal mode supports seven additional bots (eight including the primary), while Dashboard-First mode supports eight bot sessions without a preconfigured primary. **Packet Lab** builds protocol packets from a packet name, JSON body and connection stage (`login`, `configuration` or `play`), with bounded byte-rate and packet-rate controls. The dashboard's `--dashboard-base` mode lets the operator configure exact authorized server targets and default bot settings from the browser before creating any bot. Packet Lab uses the normal protocol serializer and never emits packets before a TCP connection exists. Higher Packet Lab test rates (up to 20 MB/s and 1,000 packets/sec) are enabled only by `FILBOT_PACKET_LAB_TRUSTED_IPS=127.0.0.1` and only when the selected bot target is exactly `127.0.0.1:<port>`; the code rejects every other IP or hostname. These local runs are bounded by duration and cumulative packet/byte budgets. See [docs/WEB-BOT-FLEET-PACKET-LAB.md](docs/WEB-BOT-FLEET-PACKET-LAB.md) for the controls and limits. Set `FILBOT_WEB_DASHBOARD_PASSWORD` in the deployment's private environment before binding to a public interface such as `0.0.0.0`; it must contain 16–1024 bytes and is compared without being logged or displayed. When this variable is configured, it replaces the six-digit Owner code for web-panel login. The Owner code remains a separate Minecraft Owner-authentication credential.

The **Code tools** workspace exposes a fixed allowlist of utilities from `tools/`, each with its own page. It includes a profile-decryption page with a known-profile selector and manual username entry, plus read-only log diagnostics, network checks, and configuration utilities. The profile export contains private player data; see [tools/README.md](tools/README.md) for its limitations and handling notes.

The Blessed interface is automatically disabled when the process has no interactive TTY (as is typical for Railway). The remote web console remains available. Keep public access behind Railway HTTPS and use a unique secret. Downloadable offline chat records contain player messages and should be handled as sensitive data.

## Network diagnostic

```bash
./start --diagnose --host mc.example.net --port 25565
```

This checks DNS resolution and TCP reachability only, and only for a server in `FILBOT_ALLOWED_SERVERS`. A successful TCP connection does not prove that Minecraft login will succeed. It does not attempt proxy rotation, source-IP evasion, or bypassing server restrictions.

## Updating

```bash
git pull --ff-only
npm ci
```

The repository tracks `package-lock.json`. Run `npm ci` from the repository root after updating. If npm reports that no lockfile exists, first check `git branch --show-current`, `git status --short`, and `git ls-files package-lock.json`; the current `main` branch contains a lockfile. Do not generate a replacement lockfile just to hide a stale or incomplete checkout.

## Troubleshooting

- **Unsupported protocol version:** run `./start --check`, then `npm install`. Confirm that the selected version is supported by the installed Mineflayer/minecraft-data packages.
- **Node.js engine warning:** use Node.js 22.13 or newer. Run `bash ./install.sh` again; it will select the project Node version when NVM is installed.
- **Permission denied for ./start:** run `chmod +x start` or rerun the installer with `bash ./install.sh`.
- **Connection timeout/refused:** verify the hostname, port, server status, routing, and server-side network rules.

## GTUI: 3D terminal renderer (primary)

FILbot includes a first-person 3D voxel renderer that attaches to the running Mineflayer bot and draws nearby loaded server blocks directly in the terminal:

```bash
./GTUI.sh
```

GTUI attaches to the already-running Mineflayer bot and renders its loaded server chunks in the terminal. Start `./start --host HOST` in one terminal, wait for the bot to spawn, then run `./GTUI.sh` in a second terminal. Terminals supporting Kitty keyboard events get true simultaneous held-key controls; older terminals get predictable short single-direction pulses without diagonals. The view uses a four-corner perspective frustum and terminal-reported cell dimensions to correct stretching; set `GTUI_CELL_ASPECT=0.625` before launch if the terminal does not report its cell size. X stops immediately, arrows turn the bot's actual view, nearby player/mob markers and names are overlaid, Space jumps, R sprints, F sneaks, and Q/Esc detaches and releases all controls. The viewer refuses to run when no spawned FILbot session is active. See [docs/GTUI-PROTOTYPE.md](docs/GTUI-PROTOTYPE.md).

Run its tests with `npm test`; `npm run check` also validates the GTUI source and launcher.
## Project structure

```text
FILbot/
├── install.sh
├── start
├── install.ps1
├── start.ps1
├── package.json
├── .nvmrc
├── src/scripts/connect.js
├── tools/diagnose.js
└── files/
```


Persian/Arabic-script chat, log and status text is automatically rendered as Finglish to keep terminal cell widths predictable. English usernames, commands and IDs remain unchanged; the original server message is not modified internally.


The chat panel displays server-provided Minecraft color and formatting via Mineflayer's ChatMessage ANSI output. Finglish conversion preserves those style spans; other dashboard panels remain plain text. Panel refreshes are throttled to reduce event-loop load, and keep-alive timeout logs include packet-age and event-loop-delay diagnostics.


Use `clean` (or `.clean`) in the dashboard command input to clear the visible chat/events and reset the display without disconnecting the bot.


Dashboard cleanup now avoids duplicate input focus entries. Panel content viewports are static and non-scrollable, and Ctrl+C is handled both through Blessed's key events and raw stdin for reliable shutdown.


## AI integration foundation

FILbot now starts with an early autonomous `auto` objective planner. Offline mode uses deterministic goal selection and local Mineflayer skills; `--agent hybrid` adds model-assisted goal selection without handing the model direct packet or world access. The first World Model tracks the current game state, nearby blocks/entities/players and bounded chunk observations. A local experience store retains verified skill outcomes and discovered region summaries across restarts in a server-scoped JSONL file under `data/agent-memory/`. This is the foundation of autonomy, not yet a general-purpose agent: supported objectives and skills remain limited, and survival recovery, broad exploration, combat and general plugin skills are not implemented. Optional `llm`, `hybrid`, and `assisted` gameplay modes and `--chat-mode ai` use the configured model (local Ollama by default); OpenAI-compatible endpoints remain available. No provider is contacted by default. AI chat exposes request-scoped local tools for world/inventory inspection, online-player/rank lookup, player/block search, following and looking at the requesting player, bounded coordinate navigation, and small Creative-mode builds. It also supports a public requester-only `/tpa` action and short targeted public messages with opt-out and cooldown checks. A rank-aware greeting tool can message the highest-ranked online player only when visible rank coverage is complete; server-specific ordering is configurable with `FILBOT_RANK_PRIORITY`. By default, ordinary tools are available to any player whose chat identity is resolved, while raw arbitrary server-command execution requires the authenticated Owner. Use `--owner-only` or `FILBOT_OWNER_ONLY=true` to restrict all player-chat responses and chat-initiated actions to the one-time authenticated Owner for that process; other players' messages remain visible in the dashboard but are ignored by bot interaction handlers. Commands are sent as the bot account with its normal server permissions, not as console or OP. Queued actions are not proof of server acceptance. See [docs/AI-ARCHITECTURE.md](docs/AI-ARCHITECTURE.md) for the action boundaries, flags, runtime commands, privacy, and limitations.

### Experimental autonomous gathering, crafting and personalities

**World changes are disabled by default.** `--allow-world-changes` explicitly
opts into automated log breaking and crafting-table placement. Use it only on a
server **and in a region** where you are authorized to modify blocks. The
connection allowlist, nearby leaves, and the opt-in flag do not prove ownership
or bypass server claims. Refusal or an unexplained action failure pauses the
agent for inspection.

```sh
./start --help
# Example only: replace with your authorized endpoint and area.
FILBOT_ALLOWED_SERVERS="example.org:25565" ./start --host example.org \
  --agent default --goal obtain_wooden_pickaxe --allow-world-changes
```

`--goal auto` is now the default. It continually chooses among currently
implemented feasible objectives, completes one, then re-evaluates the world
instead of stopping after a single objective. `--goal obtain_wooden_pickaxe`
runs the experimental progression explicitly: gather tree logs, craft planks,
sticks and a table, place or reuse a nearby table, craft a pickaxe with the
3×3 table recipe, then equip and check it. `--goal collect_logs` collects one
verified log. Use `--agent hybrid` to let the configured model rank feasible
goals; the model cannot invent skills or bypass the local action validators. Without the opt-in, existing inventory crafting and use of an
already available table remain possible, but autonomous breaking and placing
are blocked. The table placement search requires nearby air, solid full-block
support, and no detected local hazards; it cannot guarantee a safe area or
recognize protection claims.

The autonomous core exposes `agent world` and `agent learning` in the dashboard.
World observations are bounded to nearby loaded data; region summaries and typed
skill outcomes are stored locally under `data/agent-memory/` and excluded from
Git. They contain no raw chat or account credentials. Player sightings remain
session memory and are not written to the experience file.

This progression has a deterministic simulated integration test, **not a
live-server gameplay test**. Mineflayer's local inventory can be optimistic;
a local verification is not proof of server acceptance. The bot does not yet
gather stone, manage inventory space, fight, eat, or autonomously progress to a
stone pickaxe. A blocked or cancelled Mineflayer crafting/placement operation
may be non-cancellable; its lock stays held until the underlying operation
settles, which may require reconnecting if it hangs.

`--profile` (or `FILBOT_PROFILE`) selects one of the built-in characters:
`default`, `man`, `boy`, `cool-boy`, `cool-girl`, or `russian-man`.
Each profile defines not just traits and tone, but social style, conversation
rhythm, disagreement style, emotional expression, humor, initiative, signature
behaviors, failure modes to avoid, and short voice-calibration examples.
The profile compiler passes these instructions to both the normal conversation
prompt and the compact context-limit fallback, so the selected character is not
silently lost when the provider needs a shorter prompt. `--profile-dir` /
`FILBOT_PROFILE_DIR` loads additional validated JSON files named after their
unique IDs; use a built-in profile as a template. Character initiative affects
how the bot behaves within an active request; it never grants permission to
send unsolicited messages or bypass tool, account, or server permissions.
Profiles affect communication only and never authorize or choose gameplay
skills.

`--chat-mode` selects `off`, `canned` (the compatibility default), or `ai`.
AI mode responds only when a player explicitly mentions the bot in public chat.
It uses the selected profile, game mode, dimension, bounded online-player
count and up to eight recent server event types (without player names), plus a
short per-player in-memory conversation. The sender username as
metadata, server hostname, coordinates, inventory, credentials and unrelated
server chat are not sent to the model. The addressed message text itself is
sent to the configured model
endpoint; use local Ollama by default, or enable an external endpoint only when
you accept its data handling. Replies are validated plain text and cannot run
commands or game actions. AI conversations do not apply a per-player inbound cooldown before calling the model. Provider request-rate and concurrency limits still protect the configured endpoint pool. All outgoing chat passes through one bounded FIFO queue. The queue applies the global `FILBOT_CHAT_SEND_INTERVAL_MS` pacing and checks `FILBOT_CHAT_COOLDOWN` (10000–600000 ms) per player at send time. A reply that reaches dispatch while that player is still in cooldown is dropped from the queue rather than delayed or replaced with an error message. AI provider failures and timeouts are recorded only in internal diagnostics; they are never sent as public fallback replies. Pending messages are discarded on disconnect/reconnect.

```sh
# Mention-triggered AI conversation using an installed local Ollama model.
./start --host mc.example.net --agent default --chat-mode ai --ai-model YOUR_MODEL \
  --ai-model-limits '{"YOUR_MODEL":{"context":8192,"maxInput":7000,"maxOutput":1024,"margin":128}}'
# Dashboard runtime controls:
# ai chat status | ai chat ai | ai chat canned | ai chat off | ai chat clear
```

Dashboard commands include `ai chat [status|off|canned|ai|clear]`, `agent profile [list|show|set ID]`, `agent goal
[show|auto|collect_logs|obtain_wooden_pickaxe|follow:PLAYER|craft:stick:N|craft:crafting_table:N|none]`, `agent
status`, `agent goals`, `agent plan`, `agent explain`, `agent memory [clear]`,
`agent pause`, `agent resume`, `agent stop`, and `agent approve`. Memory is
bounded and session-only. Switching objectives is refused while an inventory
operation remains in flight. Pausing does not interrupt Mineflayer's underlying
inventory click; its lock is held until that operation settles.

In `default` mode decisions are deterministic and never call a provider.
`hybrid` asks the configured model to select only among currently feasible goal
IDs, then plans/executes deterministically. `llm` also asks the model to select
or wait on each already-planned craft step; the skill executor revalidates it.
`assisted` requires approval of the proposed goal **and each progression action**, including breaking and placement;
proposals expire after 30 seconds and are rechecked against the observation.
Invalid or unavailable model responses fall back to deterministic choices,
which still require approval in assisted mode. Local Ollama remains the default;
models are never downloaded automatically and there is no remote fallback.

### Asynchronous memory storage (Phase 8.2.2)

When `--social-memory-dir DIR` is set, the local operator's structured memory store uses **SQLite as the authority** and a revisioned JSON mirror. The memory manager owns one bounded FIFO queue and one directory-wide lock; SQLite runs on a worker thread. Persistent player-memory reads/writes, proactive greetings, player self-service and identity migration remain paused. This is not a social-feature activation.

```
Local dashboard → bounded memory queue → SQLite transaction → JSON mirror
```

Memory storage requires Node.js **22.13 or newer** with the experimental built-in `node:sqlite` module; no separate database service or npm native module is needed. Initialization happens asynchronously; memory commands fail safely until it completes. A valid legacy v0/v1 `<server-hash>.json` is imported transactionally into `<server-hash>.sqlite`, with a preserved `.legacy-<hash>.json` source and an import-intent file to resume interrupted imports. The primary JSON then becomes a v2 mirror with revision and generation timestamp. No username or identity reassignment occurs.

`ai memory status` shows readiness, queue, lock, database revision, mirror state and errors. `list`, `forget PLAYER CONFIRM`, `clear CONFIRM`, and `export CONFIRM` are local operator commands. A normal success means SQLite committed and the mirror reached its fsync/rename/directory-fsync boundary. If SQLite commits but mirror synchronization fails, the command reports **database committed, JSON pending**, and writes are disabled until recovery. Restart with the lock safely released: the manager verifies SQLite and rebuilds a missing, stale or malformed mirror, preserving mismatched JSON in a `.recovery-*` file. A corrupt database or a conflicting legacy file is never replaced automatically; stop and inspect backups. Exports and backups are separate files, not erased by forget or clear.

Only one cooperating writer may use a directory. `.filbot-memory.lock` is never automatically removed as stale; after a crash, stop all possible writers, verify ownership and back up the directory before an operator removes it. If ownership is uncertain, do not remove it. Older versions and non-cooperating processes ignore this lock. `--memory-shutdown-timeout MS` (or `FILBOT_MEMORY_SHUTDOWN_TIMEOUT`, JSON `memoryShutdownTimeoutMs`) bounds shutdown to 1–120 seconds, default 10 seconds; timeouts report failure and can leave the lock behind. Reconnect does not close storage. Filesystem fsync cannot guarantee survival of every hardware or power failure. See [AI architecture](docs/AI-ARCHITECTURE.md) for recovery and limitations.

### Experimental session-only conversation continuity (Phase 8.2.1)

AI chat history is **off by default**. To opt in for a single connection, use `--social-identity-policy session`, `FILBOT_SOCIAL_IDENTITY_POLICY=session`, or JSON `socialIdentityPolicy: "session"` (CLI overrides environment, which overrides JSON). This is independent of `--social-memory-dir`; it does not read or write persistent personal memory. Only a vanilla public chat packet whose sender UUID matches exactly one current player-list entry can get a random per-connection history key. Missing sender metadata can still receive a history-free, addressed one-off response; ambiguous, malformed, unmatched or rejected signature metadata is dropped. A disconnect, chat-mode change or player leave clears the relevant history and pending work; a rejoin starts fresh.

This binds a message to **what the current server says**, not to an authenticated account. Server UUIDs and player-list names can be spoofed or reused, particularly offline or through proxies. The signature status does not establish server, key or account trust. Mineflayer/minecraft-protocol sometimes reports `verified: false` for unsigned, modified or unverifiable messages, not only a definitively invalid signature. FILbot conservatively drops these messages on the AI path, which can prevent AI replies on some server/protocol versions. Missing/unknown signature status is allowed only as session binding, never persistent authorization. No trusted-proxy switch or private player management is implemented.

Session history is bounded (up to 64 players and 8 messages each). A best-effort sensitive-text filter discards the affected history for common credentials and personal-data indicators, but cannot detect everything. **Do not share secrets or sensitive data in public chat:** current messages are sent to the configured provider and can appear in server/session logs; the provider and logs have independent retention. Recognized English and Persian privacy-management requests are intercepted with a denial and referral to the operator, not executed; the patterns are not a complete natural-language classifier.

### Experimental persistent social memory (partial Phase 7; player use paused)

Persistence is **off by default**. Player-linked memory retrieval and new player memories are currently paused because public chat cannot be reliably authenticated. Existing files remain available to the local operator. To open the existing store, add `--social-memory-dir ./social-memory` (or set `FILBOT_SOCIAL_MEMORY_DIR`); AI dialogue still separately requires `--chat-mode ai`, a configured provider/model, and explicit `--ai-model-limits` for that exact model. Example, after configuring the server allowlist:

```bash
./start --host mc.example.net --username FILbot --chat-mode ai --ai-model MODEL --social-memory-dir ./social-memory \
  --ai-model-limits '{"MODEL":{"context":8192,"maxInput":7000,"maxOutput":1024,"margin":128}}'
```

Only vanilla `chat.type.text` public chat is accepted for AI responses; custom/unknown formats and private messages are not handled. Previously, with memory enabled, a player could explicitly say e.g. `FILbot remember I like mining` or `FILbot remember I prefer Swedish`; only a short enumerated vocabulary is stored, not arbitrary text. That player-linked storage and clan-question follow-up are paused, and no player records are automatically associated by username. AI responses can still be wrong; neither chat nor model output grants permission or executes an action.

Local dashboard: `ai memory status`, `ai memory list`, `ai memory forget PLAYER CONFIRM`, `ai memory clear CONFIRM`, `ai memory export CONFIRM`. `ai chat clear` clears session conversation, not persistent memory. Player deletion also clears session conversations; it cannot remove separate exports, backups, logs, or provider-held data. The store uses endpoint-hashed files in the selected directory; the hash is not encryption. Protect that directory and any exports. Only `./social-memory/` is ignored by Git; paths chosen elsewhere need their own exclusion. See [AI architecture](docs/AI-ARCHITECTURE.md) for privacy and remaining Phase 7 gaps.

### Experimental returning-player interaction (partial Phase 8; paused)

Returning-player greetings and player-memory retrieval are currently **paused**, even if a proactive mode is configured, because the installed chat path cannot establish a trustworthy sender binding. The default is `off` for backward compatibility; `quiet`, `balanced`, and `active` remain configurable but cannot currently enable greetings. This is **not** general autonomous group chat. For example:

```bash
./start --host mc.example.net --username FILbot --chat-mode ai --ai-model MODEL \
  --ai-model-limits '{"MODEL":{"context":8192,"maxInput":7000,"maxOutput":1024,"margin":128}}' \
  --social-memory-dir ./social-memory --social-mode balanced
```

Previously FILbot could remember a limited player-stated project such as `FILbot I'm building a castle`, alongside supported interests. That automatic retrieval and greeting is paused. Project corrections through player chat are currently unavailable. Player self-service memory preferences are not available without reliable identity; proactive greetings are currently disabled for everyone.

Use `ai identity status` for assurance counts and `ai social status` or `ai social mode off|quiet|balanced|active` in the local dashboard. Configuring a mode does not enable greetings while identity is unverified. Mode changes there last only for the current process. Memory is still opt-in, and `ai memory forget PLAYER CONFIRM` deletes records associated with that exact legacy name; exports, backups and logs must be handled separately. It does not establish account ownership. See [AI architecture](docs/AI-ARCHITECTURE.md) for timing, privacy, and incomplete features.

### Experimental structured logging (incomplete)

Structured diagnostics are enabled by default under `./logs`; set `FILBOT_LOG_ROOT` to change the root and use the local dashboard command `logging status`. Session and movement adapters now write through the shared logger, but coverage, live follow and crash recovery remain incomplete. Historical logs are not sanitized. Treat all log directories as sensitive. See [logging diagnostics](docs/LOGGING.md) for current coverage, privacy limitations, and known gaps. Phase 8.2.3 is not complete.

### AI request and token management (Phase 8.2.4 merged; verification required)

Phase 8.2.4 has been merged into `main` via PR #46. All four production AI generation paths use the process-scoped request manager and separate SQLite usage ledger. The manager applies bounded queues/concurrency, explicit model context limits, per-minute request/token limits, provider circuit breakers, bounded HTTP 429 retries with Retry-After, cancellation and shutdown accounting. Daily token-budget usage is reconstructed from the persistent ledger in UTC.

**Before enabling AI generation, configure an exact provider model tag and its verified context limits** (`modelLimits`) in the agent JSON file or with `--ai-model-limits`. FILbot deliberately does not guess model context sizes. Without an explicit entry, requests are rejected safely. The example values in the detailed documentation are illustrative only; confirm actual limits for the installed model.

The dashboard provides `ai test` for a real, token-accounted inference check, `ai models` for Ollama model discovery, plus `ai requests`, `ai usage`, `ai history`, `ai limits`, `ai pause`, `ai resume`, and `ai cancel REQUEST_ID`. `ai pause` cancels pending public-chat replies and pauses an AI-mode agent to prevent delayed replies or silent offline fallback; `ai resume` only restarts an agent it paused itself; a later manual stop, movement, Escape, GTUI or AntiBot pause keeps the agent stopped.

Limitations: rate windows and circuit-breaker state reset on restart; only per-minute request/token windows are implemented; no monetary pricing calculation exists; only 429 with Retry-After is retried; usage estimates are byte-based rather than an exact model tokenizer; strict mode caps estimated reservations, not guaranteed final provider billing; ledger history currently has no automatic retention policy. Player-linked persistent memory and proactive social features remain disabled.

The merged implementation still requires CI verification and local/server smoke testing. No live Minecraft or real-provider validation is claimed. See [AI request management](docs/AI-REQUEST-MANAGEMENT.md) for configuration and [AI post-integration roadmap](docs/AI-POST-INTEGRATION-ROADMAP.md) for the next Agent assignment and remaining work.


### Authentication password override, post-login commands, and emergency locks

- `--auth-password PASSWORD` overrides the forced-auth password for this run and is rejected unless both `--auto-auth` and `--force-auth login|register` are present. FILbot does not print the password. Command-line arguments may still be visible to process inspectors on the host, so restrict host access.
- `--post-login-commands 'command1;command2'` queues up to 20 commands after explicit server confirmation of login or registration. `--post-login-delay SEC` sets the initial delay (default 5), and `--post-login-interval SEC` sets spacing (default 3). Actual spacing is never faster than the configured outgoing chat queue interval. If the server never confirms authentication, the queue does not run.
- `force-lock status` shows lock state. `force-lock chat|movement|ai|commands|actions|all` locks a subsystem; `force-lock unlock <section|all>` unlocks it. Locks are in-memory and reset on restart.


### Dashboard tool controls

The authenticated dashboard's **Tools** page can enable or disable each
Mineflayer capability independently. Use the per-tool switch to disable one
capability, or **Enable all** / **Disable all** for a global runtime change.
Disabled tools are removed from the AI's available-action list and direct
dashboard execution is rejected as well. The controls apply to the current
FILbot process only; after a restart every tool returns to the default
enabled state. Existing Owner authentication and emergency locks still apply.

### Conversation language and cool-girl profile

Persian (Farsi) is supported for both understanding and replies. The conversation layer follows the language used in the current message, and an explicit request such as “speak Persian” or “فارسی حرف بزن” keeps that preference for the player's current conversation. Asking to use the same language as the player returns to automatic language matching. The preference is session/conversation state and resets when the conversation is cleared or the bot restarts.

The `cool-girl` profile is tuned for short, relaxed and friendly public chat: natural English or colloquial Persian, minimal assistant-style filler, restrained situational humor, and no forced slang or flirtation. Replies are capped to a short output budget; detail is provided when the player explicitly asks for it.


### Offline chat logs

Use the operator console or the authenticated web dashboard command box:

- \`offline logs on\` — start recording incoming player chat to per-player JSONL files.
- \`offline logs off\` — stop recording immediately.
- \`offline logs status\` — show the active state and whether automatic daily-quota logging is configured.

Files are written under \`data/offline-logs/<player>.jsonl\` with owner-only permissions.
The command changes runtime state for the current process; it does not edit the
Railway environment or persist the manual override across restarts. Explicit
\`off\` also prevents the automatic quota-exhaustion handler from re-enabling
logging until the operator runs \`offline logs on\` again. Explicit \`on\` keeps
logging active after a daily quota reset. These files contain raw public chat
messages, so protect the deployment volume and disable logging when it is not
needed.

