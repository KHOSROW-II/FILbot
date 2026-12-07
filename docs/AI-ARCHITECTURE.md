# FILbot agent and AI integration

## Implemented scope

The current runtime is an **initial follow-only agent**, not a general Minecraft player. With an explicit `follow:PLAYER` goal, the offline `default` mode uses the existing `.follow` implementation, including its startup `/tpa`, proximity control, Pathfinder and trail recovery. Without a goal the agent is idle. It does not collect, mine, craft, build, fight, eat, manage inventory, or decide its own goals. Existing manual dashboard commands remain available.

The `llm` and `hybrid` modes currently have the same narrow follow-advice behavior: they ask an OpenAI-compatible chat-completions endpoint for `continue`, `repath`, or `wait`, and fall back to the offline follow policy on errors, invalid responses or timeout. `wait` means leave the current follow state unchanged; it is not an emergency stop. `assisted` mode requires `agent approve` for each proposal, including fallback proposals. These modes are not general-purpose strategic planners. Only the owner-configured follow target may be used; model output cannot select another player, execute commands, or change blocks.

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

For a local compatible service that does not require a key:

```bash
./start --host mc.example.net --agent llm --goal follow:Alice \
  --ai-model YOUR_LOCAL_MODEL --ai-base-url http://localhost:11434/v1
```

The agent sends a compact, allowlisted follow observation to the configured model endpoint. This contains follow status, target visibility and distance, movement mode, and path status, but not player names, raw chat, server hostname, coordinates, inventory, or credentials. An external provider can still log the request and infer activity. Do not configure a provider unless you consent to sending it that data. The existing follow command itself can send `/tpa PLAYER` to the Minecraft server.

## Runtime commands

- `agent status` / `agent plan`: mode, goal, current state and last action.
- `agent goal follow:PLAYER` or `agent goal none`: set or clear the objective.
- `agent mode default|llm|hybrid|assisted`: change mode. AI modes require a provider configured at startup.
- `agent pause` / `agent stop`: cancel pending advice and stop follow owned by the agent.
- `agent resume`: resume decisions. `agent approve` executes a pending assisted proposal after checking current state.
- `ai status` / `ai providers`: show current provider configuration status without printing the key or URL.

Manual `stop`, Escape, `.move`, `.follow`, `.unfollow`, and GTUI attachment pause the agent; use `agent resume` to resume. The agent refuses to take over active manual movement or an attached GTUI viewer. No action occurs while the Minecraft movement lifecycle is suspended, the bot is not ready, or a detected auth challenge is active. Pending decisions are cancelled on lifecycle suspension, mode/goal changes and shutdown. Kicks do not trigger a reconnect.

## Configuration

Flags supported by `./start`: `--agent`, `--goal`, `--agent-config`, `--ai-provider`, `--ai-model`, `--ai-base-url`, `--ai-api-key-env`, `--ai-timeout`, and `--decision-interval`. For the accepted ranges and defaults run `./start --help`.

Settings precedence is CLI > environment > JSON file > defaults. File keys are `mode`, `goal`, `provider`, `model`, `baseUrl`, `apiKeyEnv`, `timeoutMs`, and `intervalMs`. Select a file with `--agent-config` or `FILBOT_AGENT_CONFIG`. Environment equivalents are `FILBOT_AGENT`, `FILBOT_AGENT_GOAL`, `FILBOT_AI_PROVIDER`, `FILBOT_AI_MODEL`, `FILBOT_AI_BASE_URL`, `FILBOT_AI_API_KEY_ENV`, `FILBOT_AI_TIMEOUT`, and `FILBOT_DECISION_INTERVAL`. Unknown file fields are rejected. These settings are separate from the older inactive `ai/config.example.json` foundation.

Do not put keys in the config file, base URL or command-line arguments. `--ai-api-key-env` is the **name** of an environment variable. If specified, it must exist. Keys are sent only in the authorization header; redirects are rejected. HTTPS is required when a key is used with a non-loopback endpoint. A keyless HTTP endpoint is allowed when explicitly configured. Endpoint operators and intermediaries may see requests. The provider response is bounded and raw responses and credentials are not logged by the agent.

## Design and extension

`src/agents/follow-agent.js` implements a nonblocking single-flight decision loop, a deterministic fallback, proposal approval, cancellation, action gating, and ownership tracking. Its host interface delegates actual follow/repath/stop operations to the existing runtime. `src/ai/follow-advisor.js` creates a compact observation and accepts only exact versioned JSON such as `{"version":1,"action":"continue"}`. The follow executor rechecks readiness and ownership after the asynchronous request; requests cannot send packets or call the bot directly. Repath requests are throttled.

`src/ai/provider-registry.js` remains the common adapter interface: `generate(request)` receives a model, messages, limits and an AbortSignal, and returns `{text, model?, usage?}`. `src/ai/providers/openai-compatible.js` implements chat completions via Node's `fetch`, without native tool calling. The server must support JSON text output. An adapter may be registered in code, but there is no dynamic provider plugin CLI. Persona profiles and the generic observation contract remain available but are not yet connected to the active agent.

## Limitations

There is no general skill registry, behavior tree, GOAP, combat/survival/resource/crafting/building automation, world model, persistent memory, model capability registry, native tools, cost accounting, retry/backoff, circuit breaker, prompt profile selector, benchmark runner, or persistent objectives. The follow agent does not prove task completion or guarantee a reachable path. An external model has only a tiny influence on follow behavior, and `llm` and `hybrid` are currently equivalent. Tests cover local simulated behavior and a local HTTP endpoint; they do not establish gameplay performance on a live Minecraft server. This implementation is a foundation for, not completion of, the larger autonomous-agent architecture.
