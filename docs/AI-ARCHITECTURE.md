# FILbot agent and AI integration

## Implemented scope

The runtime has follow, inventory crafting, tree-log collection, an experimental `obtain_wooden_pickaxe` progression, and opt-in AI conversations with players. `auto` can select the wooden-pickaxe progression. Automated breaking and placement require the explicit command-line flag `--allow-world-changes` (off by default), in addition to the connection allowlist and actual operator permission in the region. Neither flag proves permission or detects claims. An unexplained action failure pauses the agent for inspection. Do not use this on unapproved terrain.

Offline `default` never contacts a provider. `hybrid` selects from feasible objectives using the configured model with deterministic fallback. The progression's individual actions remain deterministic and validated. `assisted` requires separate approval of the objective and each step; the observed state and planned action are rechecked.

## Quick start

Use a server where automation is authorized, and set the exact allowlist as described in the README. For offline following:

```bash
export FILBOT_ALLOWED_SERVERS="mc.example.net:25565"
./start --host mc.example.net --agent default --goal follow:Alice
```

For an OpenAI-compatible service (endpoint and model are examples; the service must implement chat completions):

```bash
export FILBOT_ALLOWED_SERVERS="mc.example.net:25565"
export FILBOT_AI_API_KEY="your-key-from-a-secret-store"
./start --host mc.example.net --agent hybrid --goal follow:Alice \
  --ai-provider openai-compatible --ai-model YOUR_MODEL \
  --ai-base-url https://YOUR_PROVIDER/v1 --ai-api-key-env FILBOT_AI_API_KEY
```

Ollama is the default AI provider. It uses `http://127.0.0.1:11434/api/chat`, requires no key, and never pulls models automatically. Install a model separately (for example `ollama pull MODEL`), then run:

```bash
./start --host mc.example.net --agent hybrid --goal craft:stick:8 --ai-model MODEL
```

Without a model, use `--agent default` and omit `--ai-model`; canned replies remain available. To enable generated public-chat conversation independently of gameplay mode, add `--chat-mode ai --ai-model MODEL`. AI chat can also be toggled with `ai chat ai|canned|off` in the dashboard. Unsupported goals, including `survival` and stone-pickaxe progression, fail validation rather than pretending to run. The runtime can switch goals when no inventory operation is in flight.

Gameplay advice sends bounded structured observations: follow status, target visibility and distance, movement mode, path status, or craft objective and supported inventory counts. Those observations omit player names, raw chat, server hostname, coordinates, and credentials. Separately, when `--chat-mode ai` is enabled, a message explicitly mentioning the bot, or a narrowly recognized follow-up to a recently attempted question when optional social memory is enabled, is sent to the configured conversation model along with the observed game mode and bounded online-player count. Only vanilla public-chat translation `chat.type.text` is accepted for AI chat; unknown plugin formats and private chat are ignored. The sender's username as metadata and unrelated server chat are omitted; the addressed message text itself is forwarded and may contain names or other details the player typed. Conversation history is bounded, per-player and memory-only; `ai chat clear` removes it. The optional structured store is separate and is not removed by that command. An external provider can process the addressed message, so use local Ollama unless you explicitly accept an external endpoint's data handling. The existing follow command itself can send `/tpa PLAYER` to the Minecraft server.

## Runtime commands

- `agent status` / `agent plan`: mode, goal, current state and last action.
- `agent goal auto|collect_logs|obtain_wooden_pickaxe|follow:PLAYER|craft:stick:N|craft:crafting_table:N|none`: switch objectives. `collect_logs` stops after one verified pickup.
- `agent skills`: show registered craft skills on a craft run.
- `agent mode default|llm|hybrid|assisted`: change mode. AI modes require a model configured at startup.
- `agent pause` / `agent stop`: cancel pending advice and stop follow owned by the agent. An inventory craft already in progress cannot be interrupted mid-click; its inventory lock remains held until Mineflayer finishes.
- `agent resume`: resume decisions. `agent approve` executes a pending assisted proposal after checking current state.
- `ai status`, `ai provider`, `ai provider ollama`, `ai models`, `ai test`, `ai reload`: inspect, select local Ollama, list models, test availability or reload the configured adapter. Model discovery/health checks apply to Ollama only.
- `ai chat status|off|canned|ai|clear`: inspect or change the player conversation mode and clear its short-term local history.

Manual `stop`, Escape, `.move`, `.follow`, `.unfollow`, and GTUI attachment pause the agent; use `agent resume` to resume. The agent refuses to take over active manual movement or an attached GTUI viewer. No action occurs while the Minecraft movement lifecycle is suspended, the bot is not ready, or a detected auth challenge is active. Pending decisions are cancelled on lifecycle suspension, mode/goal changes and shutdown. Kicks do not trigger a reconnect.

## Configuration

Flags supported by `./start`: `--agent`, `--goal`, `--allow-world-changes`, `--chat-mode`, `--agent-config`, `--ai-provider`, `--ai-model`, `--ai-base-url`, `--ai-api-key-env`, `--ai-timeout`, and `--decision-interval`. For the accepted ranges and defaults run `./start --help`.

`--allow-world-changes` is a command-line-only explicit opt-in; it is not enabled by configuration files or environment variables. Other settings use CLI > environment > JSON file > defaults. File keys are `mode`, `goal`, `chatMode`, `provider`, `model`, `baseUrl`, `apiKeyEnv`, `timeoutMs`, and `intervalMs`. Select a file with `--agent-config` or `FILBOT_AGENT_CONFIG`. Environment equivalents are `FILBOT_AGENT`, `FILBOT_AGENT_GOAL`, `FILBOT_CHAT_MODE`, `FILBOT_AI_PROVIDER`, `FILBOT_AI_MODEL`, `FILBOT_AI_BASE_URL`, `FILBOT_AI_API_KEY_ENV`, `FILBOT_AI_TIMEOUT`, and `FILBOT_DECISION_INTERVAL`. Unknown file fields are rejected. These settings are separate from the older inactive `ai/config.example.json` foundation.

Do not put keys in the config file, base URL or command-line arguments. `--ai-api-key-env` is the **name** of an environment variable. If specified, it must exist. Keys are sent only in the authorization header; redirects are rejected. HTTPS is required when a key is used with a non-loopback endpoint. A keyless HTTP endpoint is allowed when explicitly configured. Endpoint operators and intermediaries may see requests. The provider response is bounded and raw responses and credentials are not logged by the agent.

## Design and extension

`src/agents/follow-agent.js` implements a nonblocking single-flight decision loop, a deterministic fallback, proposal approval, cancellation, action gating, and ownership tracking. Its host interface delegates actual follow/repath/stop operations to the existing runtime. `src/ai/follow-advisor.js` creates a compact observation and accepts only exact versioned JSON such as `{"version":1,"action":"continue"}`. The follow executor rechecks readiness and ownership after the asynchronous request; requests cannot send packets or call the bot directly. Repath requests are throttled.

`src/ai/provider-registry.js` remains the common adapter interface. `src/ai/providers/ollama.js` implements native chat, JSON output, optional tool-call transport, `/api/tags` discovery and health checks, cancellation, bounded responses and timeouts. Model tool calls are not executed by the gameplay agents. `src/ai/providers/openai-compatible.js` implements chat completions via Node's `fetch`. Gameplay agents use strict JSON text and never execute model tool calls. `src/ai/player-conversation.js` uses the same provider registry for mention-triggered player chat, compiles the active persona into its system prompt, keeps a bounded in-memory history per sender, and accepts only a versioned short-text reply. No chat model output is routed into gameplay skills or raw server commands. An adapter may be registered in code, but there is no dynamic provider plugin CLI.

`src/skills/registry.js` validates skills, holds resource locks until operations settle, and handles timeout/cancellation. `src/skills/inventory-crafting.js` implements one restricted skill, `craft_item`, and the deterministic recipe-step selector. Both offline and model-advised craft decisions go through this same skill. The agent stops after three repeated failures without an inventory change. Crafting uses Mineflayer `recipesFor` and `craft` and compares observed inventory before and after. Mineflayer cannot cancel an in-flight craft sequence; cancellation prevents later steps but does not undo the ongoing clicks. Do not interact with the inventory during such a sequence.

## Limitations

The wooden-pickaxe chain has been tested only in a deterministic simulation, not on a real Minecraft server. Stone gathering and a stone-pickaxe objective are not implemented. There is no general resource collector, full tool selection/durability policy, combat, healing, persistent checkpoints, or complete hazard detection. Player conversation handles explicit bot mentions and narrowly scoped follow-ups in recognized vanilla public chat. Optional proactive return greetings are described below; it does not handle private messages or arbitrary group discussion. Existing inventory and block observations may be optimistic; no authoritative inventory sync is claimed. Phase 5 is not complete without live gameplay validation.

## Experimental profile and auto-goal slice

`profile-registry.js` validates the five built-in profiles and any non-overriding
JSON profiles in the optional custom directory. In `canned` mode the runtime
uses short, rate-limited bot-identifying canned replies. In `ai` mode the
conversation engine compiles the selected persona prompt and uses it only for
public-chat wording, never for gameplay authorization. Custom profile files
are trusted local configuration, not server messages. The AI responder is
mention-triggered, does not ingest unrelated chat, and fails closed on invalid
model output, timeout or provider failure.

`goal-catalog.js` can propose the wooden-pickaxe progression, table/stick
inventory crafting and log collection. The runner commits to one objective and
re-evaluates each step against the current inventory and world. It remembers a
station during the session, checks whether it is still present, and does not
blindly repeat a placement after an interruption. Missing resources or safe
placement leave the objective waiting. Ambiguous action failure pauses the
auto runner instead of silently trying another world-changing goal.

`resource-host.js` uses bounded tree discovery, Pathfinder and Mineflayer dig;
`crafting-host.js` checks a candidate support/air/hazard area and uses
`bot.placeBlock`. Mineflayer's installed `bot.craft(recipe, count, tableBlock)`
opens its own crafting window, verifies its type and closes it; the progression
does not open a competing window. The common skill registry retains locks until
underlying actions settle, even after timeout/cancellation. Placing and
inventory-click sequences are not safely cancellable once started. If an
underlying API never settles, its lock can remain held indefinitely.

The table tool skill supports wooden and stone pickaxes, axes and shovels when
materials and a real table are available; only wooden-pickaxe progression is
exposed as an objective. Tree gathering is limited to supported overworld logs;
quantity-based gathering is internal, not a general `collect_resource` command.
Inventory recipes include version-supported logs, wood, stems, hyphae, bamboo
blocks and their stripped variants. The test suite checks mappings against
Minecraft 1.20.4 data.

`test/progression-integration.test.js` runs the production hosts and skill
executor with a simulated world, inventory, movement, block updates and crafting
window, using actual 1.20.4 block and recipe data. It covers an empty inventory
through equipping the pickaxe and next-goal selection. This is **not** a live
Minecraft server or proof of server acceptance. No real model or server was
available for this phase. The system cannot identify region ownership or safely
infer all hazards; human operators must authorize and supervise its area.

## Historical: experimental social memory foundation (partial Phase 7)

The current runtime overrides described in Phase 8.2.1 below take precedence over this historical description.

`--social-memory-dir DIR` (also `FILBOT_SOCIAL_MEMORY_DIR` or JSON `socialMemoryDir`) explicitly enables persistence; the default is disabled. The endpoint hash uses the normalized host and port after the existing authorization check, not an identity guarantee or encryption. Use separate directories where account or administrative separation matters. Names are exact and case-sensitive; there is no reliable UUID binding, and names can be reused/spoofed on some servers. Do not use this memory as authentication or authorization. There is no player-initiated deletion because identity is not reliably authenticated here.

The narrowly enumerated schema records player interest/language, limited clan claims/questions, and observed own game mode/dimension with IDs, source, confidence, confirmation flag, timestamps and review deadlines (typically 30 days; newer player preferences and interaction topics use 365 days). Expired facts are excluded from normal retrieval, not automatically erased. Claims remain provisional even if repeated; conflicting claims are retained and flagged. A 512-record/512 KiB limit evicts oldest records. Unsupported free text and sensitive attributes are not accepted by the store. The system does not infer server rules or plugin behavior from claims. Only Mineflayer's `game`, `playerJoined`, `playerLeft`, and recognized public `chat` events feed the foundation; bounded join/leave summaries remain in process memory. The clan question is the only implemented curiosity topic, and session-only follow-up eligibility ends after three configured chat cooldown periods or disconnect; only enumerated clan answers and refusals qualify. It does not resume unmentioned follow-ups after restart.

Files are written to an owner-only temporary file, fsynced and atomically renamed; the v0 reader migrates the prior `facts` envelope on the next write. Invalid, oversized or corrupt input fails closed and disables writes; `ai memory clear CONFIRM` preserves the bad file with a `.corrupt-*` suffix before resetting. There is no multi-process writer lock or directory fsync: do not share a directory among concurrent FILbot processes, and atomic replacement is not a guarantee against every power-loss scenario. Back up and protect this directory yourself. `ai memory status|list` inspects it; `ai memory forget PLAYER CONFIRM`, `ai memory clear CONFIRM`, and `ai memory export CONFIRM` require local operator input. Exports and corrupt backups are separate sensitive files that are **not** deleted by forget/clear; delete them, logs, backups, and external provider records separately when required.

The external provider receives the current addressed public message, bounded same-player in-memory history, game mode, player count, and at most eight relevant enumerated social facts; server-wide clan claims can originate with another player but are sent without the source name. The addressed message itself can contain personal data or secrets: do not put sensitive information in chat. Prompt instructions do not guarantee that a model will obey privacy, truthfulness or safety constraints. Existing dashboard/session logs and server logs are independent of this memory store and may contain chat; inspect their settings and retention. Ollama can be local; an OpenAI-compatible endpoint can transmit this context externally under that provider's retention policy.

This was **not full Phase 7**: generalized questions, player self-service deletion, reliable player identity, operator-configured trusted sources, structured gameplay intent proposals and policy-routed player requests are not implemented. A limited opt-in proactive return greeting was added in the partial Phase 8 slice below. No chat action is routed to skills. Existing operator-directed goals and their safety policies remain unchanged. Tests use simulated events and a mock provider, not a live server or model.

## Historical: experimental relationship and initiative slice (partial Phase 8)

The current profile is compiled into each model prompt. Its tone, humor, style, language and length influence generation; they do not grant permissions. The provider is instructed to answer identity questions honestly without frequent disclaimers, and a small set of direct English identity questions is answered deterministically. Model adherence, humor, naturalness and truthful action claims are not guaranteed by text prompting or mock tests.

The existing store now accepts one explicitly stated active project from `castle`, `house`, `farm`, `village` and `base` (e.g. `FILbot I'm building a castle`). A later supported project statement replaces the former project, as does a later language preference for the old preference. There is no free-text summary or general project extraction. Project/interests and distinct attempted conversation topics have 365-day review times when newly written/refreshed, not indefinite retention; earlier records retain their existing deadlines. At most three topic types are recorded after an eligible local send attempt. Familiarity is `unknown`, `newly_met`, or `familiar` based on distinct recognized topics, not raw message count. It is a limited conversational hint, **not** proof of friendship, collaboration, verified delivery, or mutual feelings. Repeated identical messages cannot advance familiarity. Relationship context is supplied only for the current player; server and player scopes remain separate.

`--social-mode off|quiet|balanced|active` / `FILBOT_SOCIAL_MODE` / JSON `socialMode` selects the initiative level. Default is `off` to preserve existing behavior; `balanced` is the suggested opt-in. Memory, `--chat-mode ai`, and a configured model remain necessary. Only a recognized `playerJoined` event for a currently online player with a prior recognized topic and stored project/interest can trigger an attempt. It is dropped if the player is unavailable or recently active, if the bot is not ready, if a request is pending, or if that player opted out. A three-second delay rechecks these conditions; the request is aborted/ignored on disconnect and rechecked again before sending. There is no queue. The local send attempt is not proof that the server or player received it.

| Mode | Minimum since recognized or recent activity | Per-player return cooldown | Global attempt cooldown |
| --- | --- | --- | --- |
| off | disabled | disabled | disabled |
| quiet | 24 hours | 7 days | 1 hour |
| balanced | 6 hours | 24 hours | 15 minutes |
| active | 1 hour | 6 hours | 5 minutes |

Per-player successful send attempts are persisted. The global attempt cooldown and the bounded recent-public-activity map are process-local, so restarting resets them; failures also have a process-local per-player attempt cooldown. The handler observes only sender names and timestamps for recognized public chat, not the contents of unrelated messages. Unknown/private formats are not used. A project question may allow one recent unmentioned answer containing that exact supported project name, with a five-second turn-taking delay instead of the normal full conversation cooldown; unrelated public messages are not forwarded. This is not general group-conversation awareness.

A recognized direct `FILbot do not greet me` (also supported variants `don't greet me`, `stop greeting me`, `do not initiate conversations with me`, or `do not start conversations with me`) suppresses proactive contact immediately and persists an opt-out. It remains active during the process even if persistence fails. An opt-out may be spoofed on servers without reliable identity; it only suppresses contact and cannot grant privileges. Local `ai memory forget PLAYER CONFIRM` removes stored data including the opt-out, but the in-process suppression remains until restart. Player-initiated inspection, correction beyond the supported project/language replacement, deletion and full collection opt-out are not implemented because sender identity is not reliably authenticated. Dashboard `ai social status` and `ai social mode ...` change only the running process.

On initiative, the model receives the target username, the return-event label, observed mode/player count, the current player's bounded matching project/interests, limited familiarity, the active persona and any bounded same-player in-process conversation history. This differs from ordinary conversation, where the sender username is omitted as metadata. A response is public, so any project mentioned can be seen by others; do not enable proactive mode for data that should not be announced publicly. Other existing log, export, backup and provider retention caveats still apply. The memory store still uses synchronous `fsync` and rename in event handlers: nonblocking persistence, cross-process locking and robust crash-durability are **not yet implemented**.

Phase 8 is **not complete**: there is no verified shared-experience memory, friendship progression, general group chat, generalized questions/learning, trusted-source configuration, authenticated player deletion, or gameplay-intent-to-skill execution. The existing chat path never authorizes or invokes gameplay, and a model can still fabricate text despite the instructions. The new end-to-end tests use simulated join events and a mock provider; they are not live Minecraft or real-model validation.

The expanded record categories reuse the v1 envelope and load existing Phase 7 files. Older Phase 7-only executables do not recognize the new categories and will reject such files; back up memory before downgrading rather than clearing the reported fault.

## Session identity binding and privacy safety (partial Phase 8.2.1)

**Current runtime behavior overrides the earlier historical Phase 7/8 descriptions.** Persistent personal memory retrieval and player-driven writes, proactive greetings, follow-ups and player self-service operations remain paused. Configuring `--social-mode` does not override this pause. The observer uses bounded in-process observations without automatically writing the legacy store; local operator inspection, export, exact-legacy-name forget and clear remain available. There is no identity migration or automatic account reassignment. Backups, exports, logs and provider-held data are independent of local deletion.

`--social-identity-policy disabled|session` (default `disabled`), `FILBOT_SOCIAL_IDENTITY_POLICY`, or JSON `socialIdentityPolicy` controls only bounded **in-process** chat history. CLI overrides environment, which overrides JSON. In disabled mode, addressed one-off AI responses have no history. With `session`, Mineflayer 4.39.0 emits `message(jsonMsg, position, sender, verified)`, then `messagestr`, whose internal pattern listener synchronously emits `chat(username, message, translation, jsonMsg)`. The adapter matches the identical object once using weak references, not a time/text queue; it requires the vanilla `chat.type.text` format, player chat position, a valid sender UUID uniquely matching the **current** `bot.players` entry and its name, and a current resolver-issued identity context. Unavailable sender metadata can produce a history-free one-off; malformed, unmatched or ambiguous UUIDs and `verified: false` are rejected. System, private, custom and self messages never acquire session history. Duplicate metadata or replay of the same object fails closed.

The player list is server-supplied. Its UUIDs, names, and even signed chat verification do **not** establish account ownership, online mode, proxy trust or authenticity of server-supplied keys. Identity assurance is `session_bound`, distinct from `verified` versus `unsigned_or_unknown` signature status; no `server_asserted` or authenticated-account assurance is implemented. The underlying minecraft-protocol 1.68.0 flag is not a clean invalid-signature indicator: some protocol paths emit `false` for unsigned, modified, unavailable-key or unverifiable messages as well as failed validation; older versions can report `false` for all chat. We reject `false` rather than claiming it proves a bad signature. This can disable AI chat on compatible-looking servers. Missing/unknown signatures do not assert verification. No proxy-trust option or account association exists.

`identity.js` uses random session keys and a bounded player-list map. Player-list join/update/leave use the installed Mineflayer object and current UUID, not the formatted chat username as proof. Leave, changed name/UUID, reconnect, kick, shutdown and chat-mode changes invalidate or clear relevant state; late requests are aborted and rechecked before output. Targeted cleanup does not abort other players or reset the global chat cooldown. Player-object and UUID checks prevent a stale/missing-UUID leave from evicting a replacement. History is bounded to 64 players and 8 messages each, never persisted or shared across sessions. A best-effort filter discards history when common credential or sensitive-data indicators appear in the user text or reply; it is not comprehensive. Public messages still reach the provider as current input and may be logged. Never put secrets or sensitive information in chat.

A deterministic denial-only guard intercepts common English and Persian requests to inspect, erase, correct or change collection/proactive-contact preferences, including greetings and punctuation around mentions, before the model receives them. It never returns a memory dump, claims completion or performs the operation. Rate limits are bounded and per session or unbound sender, not global; clock rollback cannot bypass them. Unrecognized phrasing may still reach a model, and prompt instructions do not guarantee model truthfulness. There is no authenticated private transport or player deletion flow.

**Phase 8.2 remains incomplete.** Verified account ownership, trusted-proxy configuration, stable identity migration, authenticated player self-service, asynchronous persistence, write queue, flush/close lifecycle and concurrent-writer protection are not implemented. The legacy store still uses synchronous writes/fsync on local operator mutations and lacks a cross-process lock; do not share its directory concurrently. Tests exercise the installed Mineflayer chat/entity plugins with simulated protocol packets and a mock provider; they do not validate a live server, account authentication or a real model.


## Work in progress: isolated async memory engine (Phase 8.2.2)

`src/social/async-memory-store.js` is an **experimental independent engine**, not the active runtime store. `src/scripts/connect.js` still creates the synchronous `memory-store.js`; its dashboard operations and exports still block on disk and do not honor the new lock. Historical `social-context.js`, `initiative.js`, and `server-observer.js` expect the old synchronous interface and are dormant in the live personal-memory path. Do not substitute the new API without migrating and testing every caller and the process shutdown lifecycle. Phase 8.2.2 is incomplete; in particular there is no integrated async dashboard, corrupt-store clear/recovery workflow, read-only conflict mode, or controlled process shutdown integration. No player-linked persistent reads/writes, proactive greetings, identity migration or player self-service are enabled.

The prototype requires `await initialize()` before its asynchronous `put`, `list`, `forgetPlayer`, `clear`, `export`, `flush`, and `close` methods. `status()` is an immediate, non-sensitive snapshot. Accepted operations are serialized FIFO with at most 64 pending operations and 128 KiB of queued input; consecutive puts are batched in groups of at most 16. Saturation rejects new work with `MEMORY_QUEUE_FULL`; reads wait behind earlier accepted writes. A successful awaited mutation means its snapshot passed file fsync, atomic same-directory rename, and directory fsync, or was a no-op against the synchronized committed snapshot. This is a filesystem-dependent procedure, not a promise of survival under every power loss, controller cache or filesystem failure. A rename error is conservatively indeterminate (for example on network filesystems), and a successful rename followed by directory-sync failure reports `MEMORY_DURABILITY_UNKNOWN`; both retain the previous in-memory snapshot and stop subsequent operations. Other persistence failures also degrade the engine until it is closed and reopened. Queue wait and persistence totals are available in status; serialization itself still uses bounded synchronous CPU work.

The prototype reads the existing v0 `facts` and v1 `records` formats without identity reassignment or startup rewriting; an explicit successful mutation writes v1. Exports use unique exclusive mode-0600 files and are separate from the active store. Snapshot and lock files are restricted and no-follow opens are required; symbolic-link directory components, unsafe target types, hard-linked or group/world-accessible files and oversized snapshots are refused. Existing corrupt data is preserved and **cannot currently be cleared using this prototype**. Unknown orphan temporary files are left untouched; only the prototype's own pre-rename temporary files are eligible for cleanup.

The prototype acquires a per-server exclusive lock with PID, host, process start estimate and random token; it checks token and inode before operations and release. It never automatically breaks an existing lock, even if the PID or timestamp appears stale. If a lock remains after a crash, stop all possible writers, verify ownership and preserve a backup before an operator removes it manually; if ownership cannot be established, do not remove it. A timeout in `close` reports failure and leaves the lock in place until pending work settles. The token/inode checks protect cooperating writers, not malicious same-user changes or lock files manually replaced between checks. Earlier FILbot executables and the current active legacy store **ignore this lock**; they must never share a store with this prototype. No claim of protection against such writers is made.

Tests use actual temporary files and separate OS processes for lock contention, plus injected write, file-sync, rename and directory-sync errors. These tests cannot prove all filesystem, crash or power-loss behavior. Live Minecraft and real AI providers are not part of this storage validation.

### Preliminary SQLite worker (not integrated)

`src/social/storage/sqlite-worker.js` and `sqlite-client.js` are an isolated low-level experiment, not a memory manager or an active store. They use Node's experimental built-in `node:sqlite` (Node 22.13+ without the experimental flag) in a worker thread so SQLite's synchronous API does not run on the application event loop. No native npm dependency or separate database server is introduced. The client allows one outstanding request; it provides neither a second queue nor a separate lock. A future manager must acquire the existing prototype's lock, safely create/check the database file, decide explicit legacy import, and control startup, mirror recovery and shutdown before using it.

The worker validates the server scope and bounded structured records, runs `integrity_check`, checks an application/schema identifier, enforces foreign keys and a bounded busy timeout, uses SQLite `DELETE` journaling and `FULL` synchronous mode, and writes complete snapshots in transactions with prepared statements. Revision checks and the most recent operation ID prevent a stale or immediately repeated transaction from silently reapplying. An uncertain worker or commit outcome must be reopened and inspected; operation-ID history is not a general exactly-once ledger. Unexpected schema versions and unrelated, corrupt, missing, symlinked or insecure files fail closed. Tests use real SQLite files, a separate SQLite connection for busy/rollback scenarios, and the worker thread; none establishes crash/power-loss safety.

**No integrated SQLite/JSON architecture exists yet.** The active application still uses synchronous legacy JSON storage. The preliminary worker does not maintain or compare a JSON mirror, automatically or explicitly import legacy JSON, acquire locks, handle storage recovery or integrate the dashboard/lifecycle. In particular it must not be invoked as a second concurrent writer. PR #42 is merged; this remains incomplete follow-up work, not a completed Phase 8.2.2.
