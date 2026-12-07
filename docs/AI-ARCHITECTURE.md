# FILbot agent and AI integration

## Implemented scope

The runtime has follow, inventory crafting, tree-log collection, and an experimental `obtain_wooden_pickaxe` progression. `auto` can select that progression. Automated breaking and placement require the explicit command-line flag `--allow-world-changes` (off by default), in addition to the connection allowlist and actual operator permission in the region. Neither flag proves permission or detects claims. An unexplained action failure pauses the agent for inspection. Do not use this on unapproved terrain.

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

Without a model, use `--agent default` and omit `--ai-model`. Unsupported goals, including `survival` and stone-pickaxe progression, fail validation rather than pretending to run. The runtime can switch goals when no inventory operation is in flight.

The agent sends a compact observation to the configured model endpoint. Follow advice contains follow status, target visibility and distance, movement mode, and path status. Craft advice includes the objective and counts of supported logs, planks, sticks, and crafting tables. Neither contains player names, raw chat, server hostname, coordinates, or credentials. An external provider can still log the request and infer activity. Do not configure a provider unless you consent to sending it that data. The existing follow command itself can send `/tpa PLAYER` to the Minecraft server.

## Runtime commands

- `agent status` / `agent plan`: mode, goal, current state and last action.
- `agent goal auto|collect_logs|obtain_wooden_pickaxe|follow:PLAYER|craft:stick:N|craft:crafting_table:N|none`: switch objectives. `collect_logs` stops after one verified pickup.
- `agent skills`: show registered craft skills on a craft run.
- `agent mode default|llm|hybrid|assisted`: change mode. AI modes require a model configured at startup.
- `agent pause` / `agent stop`: cancel pending advice and stop follow owned by the agent. An inventory craft already in progress cannot be interrupted mid-click; its inventory lock remains held until Mineflayer finishes.
- `agent resume`: resume decisions. `agent approve` executes a pending assisted proposal after checking current state.
- `ai status`, `ai provider`, `ai provider ollama`, `ai models`, `ai test`, `ai reload`: inspect, select local Ollama, list models, test availability or reload the configured adapter. Model discovery/health checks apply to Ollama only.

Manual `stop`, Escape, `.move`, `.follow`, `.unfollow`, and GTUI attachment pause the agent; use `agent resume` to resume. The agent refuses to take over active manual movement or an attached GTUI viewer. No action occurs while the Minecraft movement lifecycle is suspended, the bot is not ready, or a detected auth challenge is active. Pending decisions are cancelled on lifecycle suspension, mode/goal changes and shutdown. Kicks do not trigger a reconnect.

## Configuration

Flags supported by `./start`: `--agent`, `--goal`, `--allow-world-changes`, `--agent-config`, `--ai-provider`, `--ai-model`, `--ai-base-url`, `--ai-api-key-env`, `--ai-timeout`, and `--decision-interval`. For the accepted ranges and defaults run `./start --help`.

`--allow-world-changes` is a command-line-only explicit opt-in; it is not enabled by configuration files or environment variables. Other settings use CLI > environment > JSON file > defaults. File keys are `mode`, `goal`, `provider`, `model`, `baseUrl`, `apiKeyEnv`, `timeoutMs`, and `intervalMs`. Select a file with `--agent-config` or `FILBOT_AGENT_CONFIG`. Environment equivalents are `FILBOT_AGENT`, `FILBOT_AGENT_GOAL`, `FILBOT_AI_PROVIDER`, `FILBOT_AI_MODEL`, `FILBOT_AI_BASE_URL`, `FILBOT_AI_API_KEY_ENV`, `FILBOT_AI_TIMEOUT`, and `FILBOT_DECISION_INTERVAL`. Unknown file fields are rejected. These settings are separate from the older inactive `ai/config.example.json` foundation.

Do not put keys in the config file, base URL or command-line arguments. `--ai-api-key-env` is the **name** of an environment variable. If specified, it must exist. Keys are sent only in the authorization header; redirects are rejected. HTTPS is required when a key is used with a non-loopback endpoint. A keyless HTTP endpoint is allowed when explicitly configured. Endpoint operators and intermediaries may see requests. The provider response is bounded and raw responses and credentials are not logged by the agent.

## Design and extension

`src/agents/follow-agent.js` implements a nonblocking single-flight decision loop, a deterministic fallback, proposal approval, cancellation, action gating, and ownership tracking. Its host interface delegates actual follow/repath/stop operations to the existing runtime. `src/ai/follow-advisor.js` creates a compact observation and accepts only exact versioned JSON such as `{"version":1,"action":"continue"}`. The follow executor rechecks readiness and ownership after the asynchronous request; requests cannot send packets or call the bot directly. Repath requests are throttled.

`src/ai/provider-registry.js` remains the common adapter interface. `src/ai/providers/ollama.js` implements native chat, JSON output, optional tool-call transport, `/api/tags` discovery and health checks, cancellation, bounded responses and timeouts. Model tool calls are not executed by the current agents. `src/ai/providers/openai-compatible.js` implements chat completions via Node's `fetch`. The active agents use strict JSON text, not automatic capability detection or native tool calls. An adapter may be registered in code, but there is no dynamic provider plugin CLI. Persona profiles and the generic observation contract remain available but are not yet connected to the active agent.

`src/skills/registry.js` validates skills, holds resource locks until operations settle, and handles timeout/cancellation. `src/skills/inventory-crafting.js` implements one restricted skill, `craft_item`, and the deterministic recipe-step selector. Both offline and model-advised craft decisions go through this same skill. The agent stops after three repeated failures without an inventory change. Crafting uses Mineflayer `recipesFor` and `craft` and compares observed inventory before and after. Mineflayer cannot cancel an in-flight craft sequence; cancellation prevents later steps but does not undo the ongoing clicks. Do not interact with the inventory during such a sequence.

## Limitations

The wooden-pickaxe chain has been tested only in a deterministic simulation, not on a real Minecraft server. Stone gathering and a stone-pickaxe objective are not implemented. There is no general resource collector, full tool selection/durability policy, combat, healing, persistent checkpoints, complete hazard detection, generated conversation, or personality-to-model prompt pipeline. Existing inventory and block observations may be optimistic; no authoritative inventory sync is claimed. Phase 5 is not complete without live gameplay validation.

## Experimental profile and auto-goal slice

`profile-registry.js` validates the five built-in profiles and any non-overriding
JSON profiles in the optional custom directory. Its communication prompt is
separate from action selection and is not sent to a provider in this slice.
The runtime uses only short, rate-limited, bot-identifying canned chat replies;
profile descriptions and IDs, but not private prompts, are displayed locally.
Custom profile files are trusted local configuration, not server messages.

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
