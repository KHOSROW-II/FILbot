# FILbot agent and AI integration

## Implemented scope

The runtime has follow, inventory crafting, tree-log collection, an experimental `obtain_wooden_pickaxe` progression, and opt-in AI conversations with players. `auto` can select the wooden-pickaxe progression. Automated breaking and placement require the explicit command-line flag `--allow-world-changes` (off by default), in addition to the connection allowlist and actual operator permission in the region. Neither flag proves permission or detects claims. An unexplained action failure pauses the agent for inspection. Do not use this on unapproved terrain.

Offline `default` never contacts a provider. `hybrid` selects from feasible objectives using the configured model with deterministic fallback. The progression's individual actions remain deterministic and validated. `assisted` requires separate approval of the objective and each step; the observed state and planned action are rechecked.

## Autonomous core and World Model

The default objective is now `auto`. With `--agent default`, the planner uses a deterministic offline policy and local skills; with `--agent hybrid`, the configured model ranks only the locally feasible candidate goals. It commits to a selected goal, executes guarded deterministic steps, verifies outcomes and re-evaluates after completion or a blocked result. It does not ask for per-step approval in either mode. `assisted` remains an explicit opt-in mode and is not the recommended autonomous configuration.

`src/cognition/world-model.js` maintains a bounded live model of the current region, sampled nearby block types, nearby entity classes, visible player sightings, bot vitals, inventory counts and recent structured game events. Coordinates are reduced to chunk regions for discovery summaries. The current model is session-aware and bounded; it is not a full map of the server or an authoritative source for unloaded chunks.

`src/cognition/experience-memory.js` stores typed skill/goal outcomes and discovered region summaries as bounded JSONL records in a server-scoped JSONL file under `data/agent-memory/` (owner-only permissions where supported). It intentionally excludes raw chat, credentials and player identities. The planner records skill and goal outcomes. Once a goal has at least three recorded attempts, its offline priority is adjusted by its observed success rate (bounded to ±10 points); the `hybrid` model also receives the bounded summaries when ranking feasible candidates. The planner does not rewrite its own source code or automatically promote arbitrary observations into executable skills. A learned pattern is advisory evidence, not proof that an action will always succeed.

Dashboard inspection: `agent world` shows the current World Model and `agent learning` shows persistent experience status and summarized skill outcomes. The local memory directory is ignored by Git.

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
  --ai-base-url https://YOUR_PROVIDER/v1 --ai-api-key-env FILBOT_AI_API_KEY \
  --ai-model-limits '{"YOUR_MODEL":{"context":8192,"maxInput":7000,"maxOutput":1024,"margin":128}}'
```

Ollama is the default AI provider. It uses `http://127.0.0.1:11434/api/chat`, requires no key, and never pulls models automatically. Install a model separately (for example `ollama pull MODEL`), then run:

```bash
./start --host mc.example.net --agent hybrid --goal craft:stick:8 --ai-model MODEL \
  --ai-model-limits '{"MODEL":{"context":8192,"maxInput":7000,"maxOutput":1024,"margin":128}}'
```

Without a model, use `--agent default` and omit `--ai-model`; canned replies remain available. AI agent modes and `--chat-mode ai` require `--ai-model-limits` with explicit `context`, `maxInput`, and `maxOutput` values for the exact provider model tag. FILbot never guesses model context sizes. AI chat also requires durable usage accounting to initialize successfully. Unsupported goals, including `survival` and stone-pickaxe progression, fail validation rather than pretending to run. The runtime can switch goals when no inventory operation is in flight.

Gameplay advice sends bounded structured observations: follow status, target visibility and distance, movement mode, path status, or craft objective and supported inventory counts. Those observations omit player names, raw chat, server hostname, coordinates, and credentials. Separately, when `--chat-mode ai` is enabled, a message explicitly mentioning the bot, or a narrowly recognized follow-up to a recently attempted question when optional social memory is enabled, is sent to the configured conversation model along with observed game mode, dimension, bounded online-player count, and up to eight recent server event types; event snapshots contain no player names or timestamps. Only vanilla public-chat translation `chat.type.text` is accepted for AI chat; unknown plugin formats and private chat are ignored. The sender's username as metadata and unrelated server chat are omitted; the addressed message text itself is forwarded and may contain names or other details the player typed. Conversation history is bounded, per-player and memory-only; `ai chat clear` removes it. The optional structured store is separate and is not removed by that command. An external provider can process the addressed message, so use local Ollama unless you explicitly accept an external endpoint's data handling. Chat tool calls are separate from prose generation: the model may choose only registered functions, while local code validates the sender, arguments, readiness and action-specific boundaries before invoking Mineflayer. Public chat actions are queued through the shared chat-send queue; a queued packet is not proof that the server accepted or executed it.

## Independent player profiles and chat context

Encrypted player profiles are managed by a separate background pipeline under `data/player-profiles/`. The existing profile categories and encrypted storage are retained, including personal disclosures, psychological/self-description data, inferred interaction patterns, personal memories and other profile fields. The ordinary interactive-chat prompt never receives the player's encrypted profile, its semantic facts, or its personal/psychological fields; chat preparation also does not decrypt the profile on every mention-triggered request.

Profile analysis is a separate `profile_analysis` request category. It keeps the request manager's highest priority and reserved queue capacity. Public messages that pass the existing profile filters receive monotonically increasing IDs. The encrypted profile stores a durable `lastAnalyzedMessageId`; each analysis request sends only the next unprocessed batch (up to 12 messages), not the same rolling history on every chat turn. The cursor advances only after a valid response and successful profile-store update. Failed requests/storage retain the pending messages and retry with bounded backoff. Existing profile files are migrated when read.

To keep chat and profile extraction on different services, configure `FILBOT_AI_PROFILE_ANALYSIS_ENDPOINT=<endpoint-id>` (or `--ai-profile-analysis-endpoint <endpoint-id>`). The ID must match an entry in `FILBOT_AI_ENDPOINTS`, and that endpoint's exact model must have an explicit `FILBOT_AI_MODEL_LIMITS` entry. When set, profile-analysis requests are restricted to that endpoint; a failure does not fall through to the chat endpoint pool. When unset, the normal configured endpoint pool is used. Offline profile recovery uses the same selector.

The authenticated dashboard's **AI context** page contains independent switches for conversation history, social memory, game state, gameplay capabilities and bot affect. They control only what is attached to ordinary interactive-chat requests; they do not stop public-chat observation, local profile storage, or the independent profile-analysis pipeline. Settings persist in `data/ai/chat-context-settings.json`. Player profile payload is permanently excluded from this page's chat switches and cannot be enabled for interactive chat. The bot's own persona/system instructions and the current addressed message remain part of the ordinary chat request.

## Chat tool boundary

The tool catalog is selected for the current addressed message rather than broadcasting every capability on every turn. Read-only tools can inspect the bot's bounded world state and inventory, list online players and visible rank metadata, locate an online player, find nearby blocks, and query server-provided command suggestions. Suggestions are informational only and are never executed.

Ordinary player tools are available to any online player whose sender identity is resolved from the incoming chat message. They are scoped to the requesting player or to a bounded, explicit target: follow the requester, stop only a follow currently targeting that requester, look at them, and navigate to coordinates within 64 blocks using the installed pathfinder. In Creative mode, a bounded build tool can place up to 64 whitelisted full-cube blocks in the small area around the bot; it does not break or replace blocks.

Three additional public chat actions are deliberately narrow:
- `request_tpa` sends only `/tpa <requesting-player>` for the player who addressed the bot. It does not expose arbitrary command execution.
- `send_player_message` sends one short, user-requested public message to one online player. It rejects commands and multiline text, respects target opt-outs, and applies a per-target cooldown.
- `greet_highest_ranked_player` reads scoreboard/tab/chat rank prefixes and sends one short greeting only when every online player's rank is known and the rank labels can be ordered. Unknown rank coverage causes the action to stop rather than guess.

Built-in rank priorities cover common labels such as `SUPREME`, `HELPER`, `VIP` and `MEMBER`. Server-specific ordering can be supplied with `FILBOT_RANK_PRIORITY=SUPREME=900,HELPER=700,MEMBER=100`. These numbers are an operator-configured ordering, not a permission check or a fact obtained from the server. Unknown labels are not assigned an invented priority.

The Tools page in the authenticated dashboard provides an independent `Owner only` / `Public` access mode for every registered tool, in addition to its Enabled/Disabled switch. `run_server_command` defaults to `Owner only`; changing it to `Public` deliberately lets any player whose chat is accepted by the runtime ask the bot to execute a Minecraft command using the bot account's own server permissions. This does not grant console access or permissions the bot account does not already have, but it can be dangerous when the bot is OP. Other tools default to `Public`, preserving their existing bounded behavior; the access selector can restrict any of them to the authenticated Owner. Disabled tools remain unavailable regardless of access mode. These access and enabled settings are process-local and return to defaults after restart. `--owner-only`, `FILBOT_OWNER_ONLY=true`, or JSON `ownerOnly: true` is a broader global restriction and takes precedence over per-tool Public settings: it restricts player-chat handlers to the one-time authenticated Owner for the current process. The Owner must send `@<bot username> code: <six-digit-code>` after startup. Before authentication, all player-originated chat/actions are ignored (but remain visible in the dashboard); server-originated authentication prompts and server status messages continue to be processed. Server command suggestions remain public and read-only. Every command request is checked again in local code; a server-side permission rejection remains possible.

Invalid, unavailable, stale or failed actions are not described as successful. A `queued` result means the outgoing queue accepted the message; it does not prove delivery, teleport acceptance, or command execution.

## Runtime commands

- `agent status` / `agent plan`: mode, goal, current state and last action.
- `agent world`: inspect the bounded current World Model, recent events and discovered regions.
- `agent learning`: inspect local experience-store health and aggregate skill outcomes.
- `agent goal auto|collect_logs|obtain_wooden_pickaxe|follow:PLAYER|craft:stick:N|craft:crafting_table:N|none`: switch objectives. `collect_logs` stops after one verified pickup.
- `agent skills`: show registered craft skills on a craft run.
- `agent mode default|llm|hybrid|assisted`: change mode. AI modes require an exact `modelLimits` entry for the configured model and initialized durable usage accounting.
- `agent pause` / `agent stop`: cancel pending advice and stop follow owned by the agent. An inventory craft already in progress cannot be interrupted mid-click; its inventory lock remains held until Mineflayer finishes.
- `agent resume`: resume decisions. `agent approve` executes a pending assisted proposal after checking current state.
- `ai status`, `ai provider`, `ai provider ollama`, `ai models`, `ai test`, `ai reload`: inspect, select local Ollama, list models or reload the configured adapter. `ai models` queries Ollama `/api/tags` directly; `ai test` performs a short real inference through the shared request manager and is subject to request limits and usage accounting.
- `ai requests`, `ai usage`, `ai history`, `ai limits`: inspect the request queue, persistent usage, recent ledger records, and configured model/budget/rate limits.
- `ai pause`, `ai resume`, `ai cancel REQUEST_ID`: control request admission and cancellation. Active cancellation retains token reservations until provider work settles.
- `ai chat status|off|canned|ai|clear`: inspect or change the player conversation mode and clear its short-term local history. AI mode requires ready storage and explicit model limits.

Manual `stop`, Escape, `.move`, `.follow`, `.unfollow`, and GTUI attachment pause the agent; use `agent resume` to resume. The agent refuses to take over active manual movement or an attached GTUI viewer. No action occurs while the Minecraft movement lifecycle is suspended, the bot is not ready, or a detected auth challenge is active. Pending decisions are cancelled on lifecycle suspension, mode/goal changes and shutdown. Kicks do not trigger a reconnect.

## Configuration

Flags supported by `./start`: `--agent`, `--goal` (default: `auto`), `--allow-world-changes`, `--chat-mode`, `--agent-config`, `--ai-provider`, `--ai-model`, `--ai-base-url`, `--ai-api-key-env`, `--ai-timeout`, `--ai-model-limits`, `--ai-budget-mode`, `--ai-usage-dir`, and `--decision-interval`. For accepted ranges and defaults run `./start --help`.

`--allow-world-changes` is a command-line-only explicit opt-in; it is not enabled by configuration files or environment variables. Copy `ai/config.example.json` and pass it with `--agent-config ai/config.example.json` (or a copied path) to use the current agent settings example. It defaults to deterministic mode and canned chat; AI generation remains opt-in. Other settings use CLI > environment > JSON file > defaults. Agent JSON file keys include `mode`, `goal`, `chatMode`, `provider`, `model`, `baseUrl`, `apiKeyEnv`, `timeoutMs`, `intervalMs`, `modelLimits`, `aiBudgetMode`, `aiBudgets`, `aiRateLimits`, and `aiUsageDir`. Select a file with `--agent-config` or `FILBOT_AGENT_CONFIG`. Environment equivalents include `FILBOT_AGENT`, `FILBOT_AGENT_GOAL`, `FILBOT_CHAT_MODE`, `FILBOT_AI_PROVIDER`, `FILBOT_AI_MODEL`, `FILBOT_AI_BASE_URL`, `FILBOT_AI_API_KEY_ENV`, `FILBOT_AI_TIMEOUT`, `FILBOT_AI_MODEL_LIMITS`, `FILBOT_AI_BUDGET_MODE`, `FILBOT_AI_USAGE_DIR`, and `FILBOT_DECISION_INTERVAL`. `aiBudgets` and `aiRateLimits` are configured in the JSON file. Unknown file fields are rejected. The older `ai/config.example.json` is a legacy placeholder and is not read by the application.

Do not put keys in the config file, base URL or command-line arguments. `--ai-api-key-env` is the **name** of an environment variable. If specified, it must exist. Keys are sent only in the authorization header; redirects are rejected. HTTPS is required when a key is used with a non-loopback endpoint. A keyless HTTP endpoint is allowed when explicitly configured. Endpoint operators and intermediaries may see requests. The provider response is bounded and raw responses and credentials are not logged by the agent.

## Design and extension

`src/agents/follow-agent.js` implements a nonblocking single-flight decision loop, a deterministic fallback, proposal approval, cancellation, action gating, and ownership tracking. Its host interface delegates actual follow/repath/stop operations to the existing runtime. `src/ai/follow-advisor.js` creates a compact observation and accepts only exact versioned JSON such as `{"version":1,"action":"continue"}`. The follow executor rechecks readiness and ownership after the asynchronous request; requests cannot send packets or call the bot directly. Repath requests are throttled.

`src/ai/provider-registry.js` remains the common adapter interface. All production text-generation calls are routed through the process-scoped Request Manager described in [AI request management](AI-REQUEST-MANAGEMENT.md). `/api/tags` model discovery is an operator-only non-generation call and intentionally does not reserve tokens.

`src/skills/registry.js` validates skills, holds resource locks until operations settle, and handles timeout/cancellation. `src/skills/inventory-crafting.js` implements one restricted skill, `craft_item`, and the deterministic recipe-step selector. Both offline and model-advised craft decisions go through this same skill. The agent stops after three repeated failures without an inventory change. Crafting uses Mineflayer `recipesFor` and `craft` and compares observed inventory before and after. Mineflayer cannot cancel an in-flight craft sequence; cancellation prevents later steps but does not undo the ongoing clicks. Do not interact with the inventory during such a sequence.

## Limitations

The World Model and experience memory are bounded foundations, not a complete server map, general causal learner or automatically generated skill compiler. They observe only information available to the connected client. The wooden-pickaxe chain has been tested only in a deterministic simulation, not on a real Minecraft server. Stone gathering and a stone-pickaxe objective are not implemented. There is no general resource collector, full tool selection/durability policy, combat, healing, persistent checkpoints, or complete hazard detection. Player conversation handles explicit bot mentions and narrowly scoped follow-ups in recognized vanilla public chat. Optional proactive return greetings are described below; it does not handle private messages or arbitrary group discussion. Existing inventory and block observations may be optimistic; no authoritative inventory sync is claimed. Phase 5 is not complete without live gameplay validation.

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

The former synchronous JSON implementation used an owner-only temporary file and migrated v0 `facts` on its next write; it had neither a cross-process lock nor directory fsync. The active SQLite-based implementation, commands and recovery behavior are described below; in particular, `clear` does not reset corrupt storage.

The external provider receives the current addressed public message, bounded same-player in-memory history, game mode, player count, and at most eight relevant enumerated social facts; server-wide clan claims can originate with another player but are sent without the source name. The addressed message itself can contain personal data or secrets: do not put sensitive information in chat. Prompt instructions do not guarantee that a model will obey privacy, truthfulness or safety constraints. Existing dashboard/session logs and server logs are independent of this memory store and may contain chat; inspect their settings and retention. Ollama can be local; an OpenAI-compatible endpoint can transmit this context externally under that provider's retention policy.

This was **not full Phase 7**: generalized questions, player self-service deletion, reliable player identity, operator-configured trusted sources, structured gameplay intent proposals and policy-routed player requests are not implemented. A limited opt-in proactive return greeting was added in the partial Phase 8 slice below. At the time this historical slice was written, no chat action was routed to skills. The bounded chat tool layer described earlier is a later addition and does not expose arbitrary skill execution. Existing operator-directed goals and their safety policies remain unchanged. Tests use simulated events and a mock provider, not a live server or model.

## Historical: experimental relationship and initiative slice (partial Phase 8)

The current profile is compiled into each model prompt. Its identity summary, personality traits, communication style, initiative/risk preferences, speech settings, prompt instructions, `neverDo`, and `requiresApproval` boundaries are included; they shape public text only and do not grant permissions, tools, proactive-send authority or gameplay capability. The provider is instructed to answer identity questions honestly without frequent disclaimers, and a small set of direct English identity questions is answered deterministically. Model adherence, humor, naturalness and truthful action claims are not guaranteed by text prompting or mock tests.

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

On initiative, the model receives the target username, the return-event label, observed mode/player count, the current player's bounded matching project/interests, limited familiarity, the active persona and any bounded same-player in-process conversation history. This differs from ordinary conversation, where the sender username is omitted as metadata. A response is public, so any project mentioned can be seen by others; do not enable proactive mode for data that should not be announced publicly. Other existing log, export, backup and provider retention caveats still apply. That historical runtime used synchronous `fsync` and rename; the current storage design is described below.

Phase 8 is **not complete**: there is no verified shared-experience memory, friendship progression, general group chat, generalized questions/learning, trusted-source configuration, authenticated player deletion, or gameplay-intent-to-skill execution. The later bounded chat-tool layer can invoke only its explicitly registered low-impact local actions; it does not expose the general skill catalog or arbitrary server commands. A model can still fabricate text despite the instructions. The new end-to-end tests use simulated join events and a mock provider; they are not live Minecraft or real-model validation.

The expanded record categories reuse the v1 envelope and load existing Phase 7 files. Older Phase 7-only executables do not recognize the new categories and will reject such files; back up memory before downgrading rather than clearing the reported fault.

## Session identity binding and privacy safety (partial Phase 8.2.1)

**Current runtime behavior overrides the earlier historical Phase 7/8 descriptions.** Persistent personal memory retrieval and player-driven writes, proactive greetings, follow-ups and player self-service operations remain paused. Configuring `--social-mode` does not override this pause. The observer uses bounded in-process observations without automatically writing the legacy store; local operator inspection, export, exact-legacy-name forget and clear remain available. There is no identity migration or automatic account reassignment. Backups, exports, logs and provider-held data are independent of local deletion.

`--social-identity-policy disabled|session` (default `disabled`), `FILBOT_SOCIAL_IDENTITY_POLICY`, or JSON `socialIdentityPolicy` controls only bounded **in-process** chat history. CLI overrides environment, which overrides JSON. In disabled mode, addressed one-off AI responses have no history. With `session`, Mineflayer 4.39.0 emits `message(jsonMsg, position, sender, verified)`, then `messagestr`, whose internal pattern listener synchronously emits `chat(username, message, translation, jsonMsg)`. The adapter matches the identical object once using weak references, not a time/text queue; it requires the vanilla `chat.type.text` format, player chat position, a valid sender UUID uniquely matching the **current** `bot.players` entry and its name, and a current resolver-issued identity context. Unavailable sender metadata can produce a history-free one-off; malformed, unmatched or ambiguous UUIDs and `verified: false` are rejected. System, private, custom and self messages never acquire session history. Duplicate metadata or replay of the same object fails closed.

The player list is server-supplied. Its UUIDs, names, and even signed chat verification do **not** establish account ownership, online mode, proxy trust or authenticity of server-supplied keys. Identity assurance is `session_bound`, distinct from `verified` versus `unsigned_or_unknown` signature status; no `server_asserted` or authenticated-account assurance is implemented. The underlying minecraft-protocol 1.68.0 flag is not a clean invalid-signature indicator: some protocol paths emit `false` for unsigned, modified, unavailable-key or unverifiable messages as well as failed validation; older versions can report `false` for all chat. We reject `false` rather than claiming it proves a bad signature. This can disable AI chat on compatible-looking servers. Missing/unknown signatures do not assert verification. No proxy-trust option or account association exists.

`identity.js` uses random session keys and a bounded player-list map. Player-list join/update/leave use the installed Mineflayer object and current UUID, not the formatted chat username as proof. Leave, changed name/UUID, reconnect, kick, shutdown and chat-mode changes invalidate or clear relevant state; late requests are aborted and rechecked before output. Targeted cleanup does not abort other players. The per-player public-reply cooldown is enforced by the outbound chat queue, independently of model request processing, and is reset with the connection-scoped queue. Player-object and UUID checks prevent a stale/missing-UUID leave from evicting a replacement. History is bounded to 64 players and 8 messages each, never persisted or shared across sessions. A best-effort filter discards history when common credential or sensitive-data indicators appear in the user text or reply; it is not comprehensive. Public messages still reach the provider as current input and may be logged. Never put secrets or sensitive information in chat.

A deterministic denial-only guard intercepts common English and Persian requests to inspect, erase, correct or change collection/proactive-contact preferences, including greetings and punctuation around mentions, before the model receives them. It never returns a memory dump, claims completion or performs the operation. Rate limits are bounded and per session or unbound sender, not global; clock rollback cannot bypass them. Unrecognized phrasing may still reach a model, and prompt instructions do not guarantee model truthfulness. There is no authenticated private transport or player deletion flow.

**Phase 8.2 remains incomplete.** Verified account ownership, trusted-proxy configuration, stable identity migration and authenticated player self-service are not implemented. Storage infrastructure is described below and does not establish identity or authorization. Tests exercise the installed Mineflayer chat/entity plugins with simulated protocol packets and a mock provider; they do not validate a live server, account authentication or a real model.


## Async SQLite and JSON memory storage (Phase 8.2.2)

The active process creates `src/social/async-memory-store.js` only when the operator opts in with `--social-memory-dir`. Its process-wide initialization begins before the Minecraft connection, without waiting for disk on the event loop; local commands are rejected until ready. Reconnect does not recreate or close the store. The old synchronous implementation exists only as a test fixture for dormant historical social-module tests, not as an application storage API. Those dormant social modules explicitly reject the active async manager, and player-linked persistence, proactive greetings and authenticated player operations remain paused.

```
Local operator dashboard
        ↓
One bounded FIFO queue + directory lock
        ↓
SQLite worker transaction (authority)
        ↓
Atomic revisioned JSON mirror
```

`createAsyncMemoryStore` requires `await initialize()`; `put`, `get`, `list`, `forgetPlayer`, `clear`, `exportJSON`, `flush`, and `close` are asynchronous. `status()` is an immediate snapshot. SQLite uses Node's experimental built-in `node:sqlite` on a worker thread (Node 22.13+ without a flag), no database server or additional native npm module. It enables foreign keys, a 1000 ms busy timeout, DELETE journaling and FULL synchronous mode. Version 1 has a singleton `metadata` row (server scope, revision, update time, last operation ID and snapshot digest) and ordered `records` (ID, scope, category, player, content, source, confidence, confirmation flag, creation/confirmation/review times and position); unknown schemas, unexpected objects, invalid records, digest mismatches and failed integrity checks fail closed. No schema upgrade beyond initial version 1 is currently implemented. The worker's latest operation ID and revision prevent immediate replay or stale writes; they are not a distributed exactly-once ledger.

The queue defaults to at most 64 pending operations, 128 KiB of queued input and batches of at most 16 consecutive puts; constructor options can lower these bounds. FIFO reads wait behind accepted mutations; saturation rejects with `MEMORY_QUEUE_FULL`. A successful mutation returns `fully_synchronized` only after its SQLite transaction and JSON file fsync, rename, and directory fsync complete. A transaction that committed before a mirror failure returns `database_committed_json_pending`, retains the committed database state, and degrades the manager. A rename or directory-sync result can be indeterminate; no further operations are accepted until the store is reopened. A SQLite worker/commit uncertainty is also fail-closed and is not blindly retried. `status` shows pending/failed operations, byte and count limits, active batch, revision, database commit and mirror times, recovery, lock and error states. Queue wait/persistence timings are aggregate; bounded JSON serialization still uses CPU on the application thread.

The primary files are `<server-hash>.sqlite` and `<server-hash>.json` within the selected directory, plus `.filbot-memory.lock`. The JSON v2 mirror has server scope, database revision, generation time, and deterministically ordered records. On startup a valid database is authoritative: missing, stale, malformed or mismatching mirrors are rebuilt, preserving mismatched files as `.recovery-*`. A valid v0 `facts` or v1 `records` JSON with no database is validated and imported transactionally; a durable import-intent and exact `.legacy-<sha256>.json` backup allow resuming a committed or uncommitted import without duplicate records. No records are silently reassigned or promoted. A legacy JSON conflicting with an established database fails for operator inspection; a v2 mirror alone is not automatically used to recreate a missing database. Invalid legacy data and corrupt or unsupported databases remain untouched and disable storage. Oversized/unsafe/symlinked inputs fail closed rather than being auto-recovered. If interrupted database schema creation leaves an unrecognizable file, retain all files and inspect manually; recovery never guesses or replaces it.

The directory-wide lock is exclusive and contains process/host metadata and a random token. Operations and release check its inode and token; uncertain ownership stops writes. No lock is broken automatically based on PID or age. After a crash, verify all writers are stopped, preserve a backup, and remove the lock manually only when ownership is certain; otherwise seek operator assistance. Older FILbot versions and non-cooperating processes ignore the lock and must not share the directory. No guarantee is made against malicious same-user races. Memory, temp, lock and export files use restrictive permissions; symlink directory components, unsafe target types and unsafe SQLite sidecars are refused. Endpoint hashes are not encryption. Exports, legacy backups, recovery files, logs and external-provider records are separate and are not deleted by `forget` or `clear`.

Dashboard `ai memory status|list|forget PLAYER CONFIRM|clear CONFIRM|export CONFIRM` is local-operator-only. Forget targets an exact legacy name, not authenticated account ownership. If the database is corrupt, `clear` does not overwrite it: stop the process, make a protected copy of the entire directory (including sidecars/backups), and use independent SQLite inspection or restore from a separately verified backup. There is no built-in JSON-to-SQLite recovery command and no automatic database recovery from JSON. For conflicting sources, stop the process and back up every file before independently inspecting the SQLite database, import intent, legacy backup and mirror; select a verified authoritative backup under operator control, and do not rename or remove any source until the decision and copies are secured. Restoring or rebuilding a database externally requires SQLite expertise and is not automated or tested as an operator procedure. Shutdown stops new operations, drains the queue, closes SQLite and releases the lock; `--memory-shutdown-timeout`, `FILBOT_MEMORY_SHUTDOWN_TIMEOUT` or JSON `memoryShutdownTimeoutMs` sets 1000–120000 ms (default 10000). A timeout or failure is reported with nonzero exit status, not as a successful flush. A forced exit can leave the lock and require manual inspection.

SQLite and JSON updates are **not** a distributed transaction. SQLite FULL synchronization and JSON file/directory synchronization depend on the operating system, filesystem, storage controller and hardware; they do not prove survival of every power loss. Tests use actual SQLite/JSON temporary files, separate-process lock contention, a killed process during mirror synchronization, injected I/O/transaction failures, and the real dashboard process with local failed connection attempts. They do not establish actual power-loss safety, live Minecraft-server behavior, real account authentication, or a real AI provider.

A local nonrepresentative smoke benchmark of 160 queued writes (four groups of 40; 12 batches) took 89.06 ms, with 78.37 ms aggregate persistence time, 956.12 ms summed queue wait, and 10.48 ms max/p99 event-loop delay at 10 ms sampling resolution. Hardware, filesystem, workload and scheduler materially affect these numbers; they are not a latency or durability guarantee.

## Experimental structured diagnostics (incomplete)

An opt-in structured logging manager is being integrated alongside the existing session and movement diagnostics; see [LOGGING.md](LOGGING.md) for its current coverage and limitations. This work does not change identity, memory or proactive-social policy. It does not yet replace legacy diagnostic files or provide full subsystem, storage-transaction and fatal-error coverage. Phase 8.2.3 remains incomplete.

## AI request orchestration

The draft integration branch must pass CI and local/provider runtime testing before it is treated as production-verified.


## Encrypted player profiles (current runtime)

The runtime keeps a separate encrypted profile for each exact Minecraft username
within the configured server scope. Files are stored under
\`data/player-profiles/<server-scope>/\`; the scope is derived from the configured
host and port, while the filename is an HMAC and does not reveal the username.
The profile payload is encrypted with AES-256-GCM using a key derived from all
three configured values:

- \`FILBOT_PROFILE_ENCRYPTION_KEY\`: 16 hexadecimal characters.
- \`FILBOT_PROFILE_DECRYPTION_KEY_1\`: 32 hexadecimal characters.
- \`FILBOT_PROFILE_DECRYPTION_KEY_2\`: 32 hexadecimal characters.

Keep these values stable and private across restarts and deployments. They must
be backed up separately from the profile files. Replacing or losing any of the
original values makes existing profile files undecryptable; generating new
values does not recover them. Missing keys disable profile storage. There is
no plaintext fallback. The per-server directory and files are restricted to
owner-only permissions where supported. Writes use a per-store lock, a
temporary encrypted file, file synchronization, atomic rename and directory
synchronization. A profile operation is serialized per player. Clear validates
the whole candidate set before deleting any profile; it refuses unsafe files
rather than partially clearing a set it cannot validate.

Profiles contain bounded social counters and message history, explicitly
recognized self-disclosures, and validated semantic facts. Public player chat
is observed from the normalized Mineflayer message event whenever the sender can
be resolved to a current player identity; the player does not need to mention
FILbot. Raw protocol echoes are not separately counted, so one visible message
does not create duplicate profile events. Private messages and messages without
a resolvable player identity are not treated as public profile evidence.

Repeated public messages remain separate events, while repeated personal facts
update their existing entry rather than growing duplicates. Known credentials, authentication secrets, payment-card numbers and
recognized explicit personal disclosures are excluded from the semantic
extraction message buffer. Explicit disclosures recognized by local rules are
stored directly inside the encrypted profile when supported. Other contextual
personal disclosures can be sent in the existing bounded background request so
the configured model can classify indirect references and return private
message indexes; no separate classifier request is made. This background
profile extraction runs independently from chat reply mode; it is debounced per
player, capped at one request per player per interval and globally
rate-limited, with only the latest 12 eligible messages sent per extraction. Profile extraction and offline profile recovery use the dedicated `profile_analysis` request class, which has higher queue priority than interactive chat and autonomous agent decisions. This is queue priority, not a bypass of provider rate limits, token budgets, or already-running requests.

The operator can enable `player analyzer full focus on` to enter profile-only mode. Public chat observation and extraction continue, while canned/AI chat replies, TPA-triggered actions, proactive social messages, and autonomous agent work are suppressed. `player analyzer full focus off` restores normal behavior; an agent that was already paused is not resumed automatically. Use `player analyzer full focus status` to inspect the mode and extractor backlog.

Repeated, non-clinical personality tendencies are stored in
`psychology.inferredTraits`, and repeated observable interaction patterns are
stored in `socialBehavior.patterns`. Each requires evidence from at least two
distinct messages. The extractor must not create mental-health diagnoses or
infer protected traits. Explicit self-descriptions remain separate in
`psychology.selfDescriptions`. Private facts are stored only inside the
encrypted profile. The public conversation context remains limited to
low-sensitivity facts such as interests, projects, preferences, languages and
experience; biographical memories, psychology, mood, contact details,
addresses and physical attributes are not copied from the encrypted profile
into ordinary chat context.

The authenticated Code tools workspace provides an emergency profile-recovery
action. It reads at most 32 eligible messages from the selected player's
`data/offline-logs/<player>.jsonl` file for the exact active server, asks for
explicit confirmation before sending them to the configured AI provider, and
merges validated facts through the already-open encrypted profile store. It
does not modify the source offline logs or open a second profile-store writer.


This separation is a privacy boundary, not account authentication. The profile
key is still based on the server scope and username; the current server roster
does not prove ownership of a Minecraft account. Do not treat stored profiles,
player names, UUIDs or the semantic facts as authentication or authorization.
The owner-only decrypt utility is a privileged local/dashboard operation and
its JSON output can contain private player information. Keep exports protected;
the utility never modifies the encrypted source files. A player-name selector
can only match names known from the current roster or stored social memory,
because HMAC filenames cannot be reversed. Manual username entry is required
when a stored profile is not in that candidate set.

