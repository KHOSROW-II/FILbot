# FILbot agent and AI integration

## Implemented scope

The current runtime has a follow agent and an **inventory-only crafting slice**, not a general Minecraft player. With `follow:PLAYER`, offline `default` mode uses the existing `.follow` implementation, including its startup `/tpa`, proximity control, Pathfinder and trail recovery. With `craft:stick:N` or `craft:crafting_table:N` (N is 1–64), it uses supported logs already in its inventory to craft planks and then the requested item using the 2×2 inventory crafting grid. It verifies the result against Mineflayer's observed inventory, which can be optimistic and is not a guarantee that the server accepted the operation. Without a goal it is idle. It cannot gather, mine, place blocks, use crafting tables, craft tools, fight, eat, or manage inventory space. Existing manual dashboard commands remain available.

The `llm` and `hybrid` modes currently behave alike: they ask the selected model for limited follow advice or the next already-planned inventory-crafting step, and fall back to the offline policy on errors, invalid responses or timeout. They are not general-purpose strategic planners. Follow `wait` leaves the current follow state unchanged; it is not an emergency stop. `assisted` requires `agent approve` for each proposal, including fallback proposals; proposals expire after 30 seconds and are checked again before execution. Only the owner-configured objective is allowed; model output cannot select another player, arbitrary recipes, commands, or block changes.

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

The bot needs supported logs or planks already in inventory. Without a model, use `--agent default` and omit `--ai-model`. Unsupported goals, including `survival`, fail validation rather than pretending to run. Switching between follow and craft goal types requires restarting the bot.

The agent sends a compact observation to the configured model endpoint. Follow advice contains follow status, target visibility and distance, movement mode, and path status. Craft advice includes the objective and counts of supported logs, planks, sticks, and crafting tables. Neither contains player names, raw chat, server hostname, coordinates, or credentials. An external provider can still log the request and infer activity. Do not configure a provider unless you consent to sending it that data. The existing follow command itself can send `/tpa PLAYER` to the Minecraft server.

## Runtime commands

- `agent status` / `agent plan`: mode, goal, current state and last action.
- `agent goal follow:PLAYER` or `agent goal none`: set or clear a follow objective. On a craft run only `none` is supported; restart to choose another craft objective.
- `agent skills`: show registered craft skills on a craft run.
- `agent mode default|llm|hybrid|assisted`: change mode. AI modes require a model configured at startup.
- `agent pause` / `agent stop`: cancel pending advice and stop follow owned by the agent. An inventory craft already in progress cannot be interrupted mid-click; its inventory lock remains held until Mineflayer finishes.
- `agent resume`: resume decisions. `agent approve` executes a pending assisted proposal after checking current state.
- `ai status`, `ai provider`, `ai provider ollama`, `ai models`, `ai test`, `ai reload`: inspect, select local Ollama, list models, test availability or reload the configured adapter. Model discovery/health checks apply to Ollama only.

Manual `stop`, Escape, `.move`, `.follow`, `.unfollow`, and GTUI attachment pause the agent; use `agent resume` to resume. The agent refuses to take over active manual movement or an attached GTUI viewer. No action occurs while the Minecraft movement lifecycle is suspended, the bot is not ready, or a detected auth challenge is active. Pending decisions are cancelled on lifecycle suspension, mode/goal changes and shutdown. Kicks do not trigger a reconnect.

## Configuration

Flags supported by `./start`: `--agent`, `--goal`, `--agent-config`, `--ai-provider`, `--ai-model`, `--ai-base-url`, `--ai-api-key-env`, `--ai-timeout`, and `--decision-interval`. For the accepted ranges and defaults run `./start --help`.

Settings precedence is CLI > environment > JSON file > defaults. File keys are `mode`, `goal`, `provider`, `model`, `baseUrl`, `apiKeyEnv`, `timeoutMs`, and `intervalMs`. Select a file with `--agent-config` or `FILBOT_AGENT_CONFIG`. Environment equivalents are `FILBOT_AGENT`, `FILBOT_AGENT_GOAL`, `FILBOT_AI_PROVIDER`, `FILBOT_AI_MODEL`, `FILBOT_AI_BASE_URL`, `FILBOT_AI_API_KEY_ENV`, `FILBOT_AI_TIMEOUT`, and `FILBOT_DECISION_INTERVAL`. Unknown file fields are rejected. These settings are separate from the older inactive `ai/config.example.json` foundation.

Do not put keys in the config file, base URL or command-line arguments. `--ai-api-key-env` is the **name** of an environment variable. If specified, it must exist. Keys are sent only in the authorization header; redirects are rejected. HTTPS is required when a key is used with a non-loopback endpoint. A keyless HTTP endpoint is allowed when explicitly configured. Endpoint operators and intermediaries may see requests. The provider response is bounded and raw responses and credentials are not logged by the agent.

## Design and extension

`src/agents/follow-agent.js` implements a nonblocking single-flight decision loop, a deterministic fallback, proposal approval, cancellation, action gating, and ownership tracking. Its host interface delegates actual follow/repath/stop operations to the existing runtime. `src/ai/follow-advisor.js` creates a compact observation and accepts only exact versioned JSON such as `{"version":1,"action":"continue"}`. The follow executor rechecks readiness and ownership after the asynchronous request; requests cannot send packets or call the bot directly. Repath requests are throttled.

`src/ai/provider-registry.js` remains the common adapter interface. `src/ai/providers/ollama.js` implements native chat, JSON output, optional tool-call transport, `/api/tags` discovery and health checks, cancellation, bounded responses and timeouts. Model tool calls are not executed by the current agents. `src/ai/providers/openai-compatible.js` implements chat completions via Node's `fetch`. The active agents use strict JSON text, not automatic capability detection or native tool calls. An adapter may be registered in code, but there is no dynamic provider plugin CLI. Persona profiles and the generic observation contract remain available but are not yet connected to the active agent.

`src/skills/registry.js` validates skills, holds resource locks until operations settle, and handles timeout/cancellation. `src/skills/inventory-crafting.js` implements one restricted skill, `craft_item`, and the deterministic recipe-step selector. Both offline and model-advised craft decisions go through this same skill. The agent stops after three repeated failures without an inventory change. Crafting uses Mineflayer `recipesFor` and `craft` and compares observed inventory before and after. Mineflayer cannot cancel an in-flight craft sequence; cancellation prevents later steps but does not undo the ongoing clicks. Do not interact with the inventory during such a sequence.

## Limitations

The skill registry currently contains only inventory crafting and is not a general gameplay skill library. There is no survival goal, collection, mining, navigation skill, tools/armor crafting, behavior tree, GOAP, combat, world model, persistent memory, capability detection, model-driven tool execution, cost accounting, retry/backoff, circuit breaker, prompt profile selector, or gameplay benchmark. `llm` and `hybrid` are currently equivalent. The deterministic test harness completes a multi-step inventory crafting objective using real 1.20.4 recipe data; it does not simulate inventory network confirmation. Tests also use a local mock Ollama endpoint. Neither proves behavior on a live Minecraft server or with a real model. This is not completion of Phase 2.

## Experimental profile and auto-goal slice

`profile-registry.js` validates the five built-in profiles and any non-overriding
JSON profiles in the optional custom directory. Its communication prompt is
separate from action selection and is not sent to a provider in this slice.
The runtime uses only short, rate-limited, bot-identifying canned chat replies;
profile descriptions and IDs, but not private prompts, are displayed locally.
Custom profile files are trusted local configuration, not server messages.

`goal-catalog.js` proposes only craft-table and craft-sticks objectives whose
first supported inventory recipe is currently available. The auto runner
commits to a selected objective through verified steps, uses the existing craft
agent and skill registry, then observes and selects again. Priority favors a
crafting table. Unchanged-inventory failures are bounded and suppressed until
inventory changes; memory and suppression are bounded and session-only. Low
health/hunger, unavailable observations, nearby observed mobs, following, and
manual control suspend optional goals; this is deliberately not a full hazard
or survival model. There are no gathering, placement, combat, healing, or
pathfinding skills for auto to invoke. The model sees a small feasible catalog,
not a command interface, and its exact versioned JSON selection is checked
again against current state. In assisted mode the objective and each craft
step are separately approved, time-limited and observation-checked. The
underlying Mineflayer craft cannot be cancelled; the inventory lock remains
held until it settles, including during cancellation and goal switches.

The deterministic recipe test exercises observation through repeated selection,
planning, execution and local inventory verification with real Minecraft recipe
data; it does not simulate server acceptance. Real model, real Minecraft
server, authoritative inventory synchronization, persistent checkpoints,
complete environment/danger perception, richer conversations and autonomous
survival/gather/build capabilities remain unimplemented or unvalidated.
