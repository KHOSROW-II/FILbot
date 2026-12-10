# AI request management

**Phase 8.2.4 is merged into `main` (PR #46).** Its automated CI and live runtime verification must still be checked independently. Do not treat the merge or unit tests as evidence of live Minecraft/provider validation. Remaining post-integration work is tracked in [AI post-integration roadmap](AI-POST-INTEGRATION-ROADMAP.md).

## Runtime architecture

All four active production generation paths are routed through the process-scoped request manager:

```text
Player conversation ─────────┐
Follow-agent / follow advisor ┤
Craft-agent ─────────────────┤
Auto-agent goal selection ───┘
             |
             v
       AI Request Manager
       - admission / bounded queue
       - priority aging
       - model context checks
       - concurrency limits
       - per-minute rate limits
       - timeout / cancellation
       - controlled 429 retry
       - provider circuit breaker
             |
             v
        ProviderRegistry
          /          \
 OpenAI-compatible   Ollama
          |
          v
   Token Manager (single accounting facade)
   - conservative reservation / budgets
   - actual usage reconciliation
   - durable rate admission
   - usage status and history reads
          |
          v
  SQLite Usage Ledger
  - one bounded FIFO persistence queue
  - one SQLite worker / connection
  - durable reservation and settlement
  - durable rate-window events
  - daily aggregate hydration
```

The request manager, token manager and ledger are composed once per FILbot process and remain in place across Minecraft reconnects. Both configured providers share that same request path and accounting instance. Runtime consumers must use the token manager for reservation, settlement, durable rate admission, status and history; the raw ledger object is injected once and is not a second application-facing database client. The request queue schedules model work, while the ledger's bounded FIFO queue serializes SQLite operations; these are two different resource queues, not two database connections. Provider reload cancels active and queued requests before swapping the provider adapter map. Application shutdown stops admission, drains provider work, and closes the ledger only after outstanding accounting reservations have settled. A same-host stale lock is reclaimed only after its PID is verified absent under an exclusive recovery guard; live, foreign-host or unverifiable locks remain fail-closed for operator inspection.

## Four production generation paths

- Minecraft chat: `src/ai/player-conversation.js` → `requestManager.generate(..., {category: 'interactive_chat'})`
- Follow decisions: `src/agents/follow-agent.js` → `src/ai/follow-advisor.js` → request manager.
- Craft decisions: `src/agents/craft-agent.js` → request manager.
- Auto-agent goal selection: `src/agents/auto-agent.js` → request manager; child craft-agent receives the same manager.

The optional direct-registry branch in those small modules exists for isolated unit/provider-contract tests and compatibility fixtures. The application runtime injects a request manager into every production caller. Do not add a new production `registry.generate()` call outside the manager. The integration tests now inject a request-manager spy into each of the four consumers and assert that the direct registry path is not called.

Ollama model discovery (`/api/tags`) is a provider administration request, not a generation request; it remains a direct non-generation health/discovery operation.

## Other AI foundations: explicit connection status

The following repository components remain intentionally outside the current request-manager execution path. They must not be described as active runtime features:

- `ai/config.example.json` is a current-schema example, not an automatically loaded default. Copy it and pass `--agent-config ai/config.example.json` (or your copied path) to load it; CLI overrides environment variables, which override JSON values. Its default mode is `default` and chat mode is `canned`, so merely loading the sample does not enable AI generation. Replace `YOUR_EXACT_MODEL_TAG` and verify the actual model limits before switching to `--chat-mode ai` or an AI agent mode.
- `ai/prompts/default-system.md` is now loaded by `src/ai/profile-registry.js` and compiled as the shared safety/identity base for live player-chat personas. `src/ai/player-conversation.js` adds the addressed-message, context and strict JSON-reply contract. Follow, craft and auto-agent intentionally retain their narrower task-specific proposal prompts rather than reusing a public-chat prompt.
- `src/ai/bot-observation.js` exports a generic sanitized observation contract, but no current production caller consumes it. Follow advice builds its own follow-specific observation; auto-goal selection sends its validated candidate list and limited state directly. This helper is not a running global observation service.
- `src/social/server-observer.js` receives world-mode and player join/leave events. Its bounded snapshot is now passed into player chat as sanitized game mode/dimension and event-type context; it never exposes player names or timestamps. It remains in-memory only, with no persistent player-linked memory writes.
- Interactive player chat uses `src/ai/interaction-orchestrator.js` to present a compact live capability manifest first. The model may reply directly, request up to four capability schemas, or propose a low-sensitivity memory fact. Only requested schemas are sent in later rounds; the runtime rechecks authorization and executes at most one tool per decision. Full world inspection is deferred until `inspect_world` or `build_blocks` is activated.
- Memory proposals are accepted only for project, interest, language, or communication-style facts that are explicitly stated in the current message and supported by an exact quoted span. The async social-memory layer checks privacy patterns and allowed values again, suppresses duplicates, and stores accepted facts as provisional player claims. Personality, mood, medical, identity, and other sensitive inferences are not accepted through this path.
- The open-ended tool loop applies to addressed player chat only. Background follow, craft, and auto-agent flows remain separate task-specific decision paths; their world changes still pass through deterministic allowlisted agents and skills.
- Ollama `/api/tags` model discovery and the dashboard's `ai models` command remain direct operator-only non-generation requests. They use provider timeouts but are not scheduled, token-accounted or circuit-broken by the generation request manager. The dashboard's `ai test` command now submits a short real inference prompt through the shared request manager under the `maintenance` category, so queueing, token accounting, budgets, timeouts, rate limits and provider circuit-breaker behavior apply.
- The active persona profiles under `ai/profiles/` are loaded by `createProfileRegistry` and compiled into chat prompts. They are selected separately from the agent runtime settings in `ai/config.example.json`; neither mechanism creates a dynamic provider/plugin loader.

These exclusions are intentional, not silently connected. Adding a new generation consumer requires a runtime injection test and must use the shared manager.

## Structured diagnostics

The default-enabled AI diagnostics stream records queue admission, dispatch, retry scheduling, pre/post-dispatch cancellation, provider settlement, token-settlement failure, budget warning and provider circuit-open events. The logger applies a positive metadata allowlist: it does not persist prompts, model output, chat text, player names, API credentials or request IDs. Existing provider-registry request events continue to be written. See [logging diagnostics](LOGGING.md) for all retention and coverage limits.

## Installation environment

The bot and `tools/diagnose.js` load an optional `.env` from the repository root before reading application configuration or the authorized-server list. Copy `.env.example` to `.env` and restrict access, for example with `chmod 600 .env`. The loader warns when group or other users can read or modify the file; it does not change permissions. The file is ignored by Git. Keep API keys and other secrets out of `.env.example`.

Settings from explicit CLI arguments take precedence over inherited shell or service-manager variables, which take precedence over `.env`, then the agent JSON file and defaults. The environment file never overwrites a variable already present in the process environment, including an empty one. Use `.env` for installation-specific settings and CLI flags for one-time overrides.

The loader accepts `NAME=value`, optional `export`, comments, blank lines, single-quoted values and double-quoted values with `\n`, `\r`, `\t`, `\\` and `\"` escapes. An unquoted `#` begins a comment; quote values containing `#`. Multiline quoted values, duplicate names, unsupported escapes and malformed lines are rejected before any file values are applied. Environment files are data, not shell scripts: commands and variable expansion are not executed. A missing file is harmless. Errors identify a line number without printing its contents.

## Configuration: explicit model limits are required

The application intentionally does not guess model context sizes. Before enabling AI chat or an AI agent mode, configure the exact model identifier returned by the provider in the agent JSON configuration.

Illustrative example only (the numbers below are not recommendations and are not guaranteed limits for any real model):

```json
{
  "provider": "ollama",
  "model": "YOUR_EXACT_INSTALLED_MODEL_TAG",
  "baseUrl": "http://127.0.0.1:11434",
  "modelLimits": {
    "YOUR_EXACT_INSTALLED_MODEL_TAG": {
      "context": 8192,
      "maxInput": 7000,
      "maxOutput": 1024,
      "margin": 128
    }
  },
  "aiBudgetMode": "warn",
  "aiBudgets": {
    "global": {
      "total": 50000
    },
    "providers": {
      "ollama": {
        "total": 50000
      }
    }
  },
  "aiRateLimits": {
    "global": {
      "requestsPerMinute": 20,
      "tokensPerMinute": 100000
    },
    "providers": {
      "ollama": {
        "requestsPerMinute": 20,
        "tokensPerMinute": 100000
      }
    }
  },
  "aiUsageDir": "./data/ai-usage"
}
```

Replace the example model tag and limits with the model's real metadata. Incorrect context values can still cause provider-side context errors. Values are token counts, not characters.

Alternatively, pass model limits through the CLI JSON option:

```bash
./start --host HOST --username FILbot --version 1.20.4 \
  --ai-model YOUR_EXACT_MODEL_TAG \
  --ai-model-limits '{"YOUR_EXACT_MODEL_TAG":{"context":8192,"maxInput":7000,"maxOutput":1024,"margin":128}}'
```

The CLI example is illustrative; its model-limit numbers must be independently verified. Existing API credentials must continue to be supplied through the configured environment-variable mechanism, never inline in the config.

Rate limits may also be supplied as JSON with `--ai-rate-limits` or `FILBOT_AI_RATE_LIMITS`. CLI settings override environment settings, which override the JSON configuration file. For example (values are illustrative, not provider quotas):

```bash
./start --host HOST --username FILbot --version 1.20.4 \
  --ai-model YOUR_EXACT_MODEL_TAG \
  --ai-model-limits '{"YOUR_EXACT_MODEL_TAG":{"context":8192,"maxInput":7000,"maxOutput":1024,"margin":128}}' \
  --ai-rate-limits '{"global":{"requestsPerMinute":20,"tokensPerMinute":100000}}'
```

Or set `FILBOT_AI_RATE_LIMITS='{"global":{"requestsPerMinute":20,"tokensPerMinute":100000}}'`. Global limits apply across providers; optional provider-specific limits remain supported. An omitted rate limit is not a provider quota. The request manager uses a fast in-memory sliding-window cache and SQLite `rate_events` as the durable admission authority; the same rate window survives process restarts. Each admission is keyed by a request ID so its reserved token count can be reconciled after the provider reports actual usage.

### Separate request and conversation deadlines

`--ai-timeout` (`FILBOT_AI_TIMEOUT`) bounds each provider execution. `--ai-queue-timeout` (`FILBOT_AI_QUEUE_TIMEOUT`) independently bounds waiting for a scheduler slot or rate window. `--ai-turn-timeout` (`FILBOT_AI_TURN_TIMEOUT`) bounds the full multi-step conversation. These values are configured in `.env`; a long turn timeout does not extend an individual provider execution.

### GPT-OSS 120B on Groq

When the exact model ID `openai/gpt-oss-120b` is configured against `api.groq.com`, set its model limits explicitly through `FILBOT_AI_MODEL_LIMITS` in `.env`: the published model limits are 131072 context and 65536 max completion tokens. FILbot does not silently inject or override them. `FILBOT_AI_REASONING_EFFORT` (`low`, `medium`, `high`) is passed through only when configured. The Free-plan table lists 30 RPM, 1,000 RPD, 8,000 TPM and 200,000 TPD for GPT-OSS 120B. The `.env.example` uses the 30 RPM / 8,000 TPM local rate window and a warning budget of 200,000 model tokens/day. The default UTF-8 byte estimator is not the GPT-OSS tokenizer, so strict mode could under-use the daily allowance by overestimating prompts. The local scheduler does not currently enforce RPD; Groq enforces the 1,000 requests/day limit. The exact quota on the account Limits page is authoritative. The 131K context window is a model capability, not a promise that a Free-plan request can carry 131K tokens in one minute: the 8K TPM quota limits actual request throughput. The sample `.env` therefore caps `maxInput` at 5,800 estimated tokens and reserves up to 2,048 output tokens, keeping one request below the 8K local TPM window with a small margin. Larger old conversation turns are pruned to fit; a single oversized current request still needs to be shortened.

### Two-endpoint load balancing

The optional second endpoint is configured independently with `FILBOT_AI_SECONDARY_PROVIDER`, `FILBOT_AI_SECONDARY_MODEL`, `FILBOT_AI_SECONDARY_BASE_URL` and `FILBOT_AI_SECONDARY_API_KEY_ENV`. Both exact model IDs must have explicit entries in `FILBOT_AI_MODEL_LIMITS`. The second credential is read from its named environment variable; do not put a key in the URL or config file.

When a second endpoint is configured, all production generation consumers use one shared balancer. It chooses the endpoint with the fewest active plus queued requests, with a rotating tie-breaker. Both endpoints serve the same request types, prompts, conversation history and social-memory store; model selection is not split by task. The balancer clamps output-token requests to each endpoint's configured `maxOutput` and lets the request manager enforce that model's input/context limits.

When a second endpoint is enabled, provider IDs in the request ledger become `<provider>-primary` and `<provider>-secondary`. Provider-scoped token budgets and rate limits must use those IDs; global limits continue to apply to the combined pool. The dashboard's `ai requests` output includes a `loadBalancer` section with per-endpoint active/queued counts, model and availability without exposing URLs or credentials.

A 429, 502 or 503 response may fail over the same generation request to the other endpoint. Context-limit, provider-scoped local rate-limit and provider-scoped token-budget rejections can also be routed to the other endpoint when the rejection happens before provider dispatch. Ambiguous timeouts and connection failures are not replayed for the same prompt, because the first endpoint may already have processed and billed it; instead that endpoint enters a short cooldown so subsequent requests prefer the other endpoint. The request manager still owns each provider's separate circuit breaker and token reservation/settlement.

### Budget modes

- `off`: accounting and persistent usage records still operate, but token-budget warnings/enforcement are disabled.
- `warn`: records and warns as configured limits are approached/exceeded; requests continue.
- `strict`: rejects reservations that would exceed configured daily token budgets. Strict mode requires the durable SQLite ledger to initialize successfully **and at least one numeric budget cap**; an empty strict configuration is rejected during startup.

Budgets support global, provider, model and request-category scopes, with `input`, `output` and/or `total` caps. Only fields explicitly configured are limited. Strict mode is rejected at startup unless at least one numeric cap is configured; a zero cap is valid and blocks all usage in that scope.

The request manager reserves estimated input tokens plus the requested maximum output tokens before dispatch. After a successful provider response, provider-reported prompt and completion tokens replace both the daily budget reservation and the rolling TPM admission event in the in-memory cache and durable SQLite ledger. Failed or unknown-usage requests retain their conservative reservation. If a dispatched request has unknown usage, the reserved amount is retained conservatively. A request cancelled before dispatch is durably settled at zero usage. A post-dispatch cancellation remains `cancelled` in history and the ledger even if the provider later returns a response; reported usage is still recorded, and missing usage is counted as uncertain. Strict mode caps the estimated reservation at admission; because the default estimator is not guaranteed to be an upper bound and a provider can report more tokens than reserved, it is not a guaranteed hard cap on provider billing. When actual usage is reported, that amount is reflected in later same-day budget checks, but the request that exceeded the reservation may already have incurred the additional usage.

The default estimator uses a conservative character-class heuristic (ASCII characters and non-ASCII code points) with structural overhead. It is not a model tokenizer and is not guaranteed to be an upper bound; provider-reported token counts replace its reservation after a successful response. Distinguish all estimates from provider-reported numbers in operational decisions.

## Current controls and limits

Implemented:

- Queue, global concurrency, per-model concurrency and per-category capacity are configurable through `.env`.
- Priority aging across interactive chat, agent decisions, background and maintenance categories.
- Per-minute request and estimated-token rate windows, configurable globally and per provider through `.env`.
- Provider circuit breaker with closed/open/half-open states.
- Retry only for HTTP 429 responses carrying a valid `Retry-After` delay; maximum attempts are bounded.
- Per-request execution is bounded by `--ai-timeout`; time waiting for a scheduler slot or local rate window is independently bounded by `--ai-queue-timeout` (default 90 seconds). The request-wide deadline is their sum, while the complete interactive turn has its own `--ai-turn-timeout`. Queue timeout diagnostics identify whether a request was waiting for durable reservation persistence, model/global concurrency, a circuit breaker or a local rate window. `ai requests` exposes those reasons and configured capacity/rate limits. Active slots and reservations remain until an abort-ignoring provider promise actually settles.
- Model context admission using explicit `context`, `maxInput`, `maxOutput` and optional safety margin.
- Old conversation turns are pruned as complete turns to fit, while system messages and the latest user message are preserved. Tool history is rejected rather than silently altered.
- Persistent SQLite request reservations and settlements in a separate operational database. Prompt/response text, chat content, credentials and player identifiers are not written to the ledger.
- Dashboard inspection and controls:
  - `ai requests`
  - `ai usage`
  - `ai history`
  - `ai limits`
  - `ai pause` (aborts pending player-chat replies and pauses an AI-mode agent, preventing delayed public replies or silent offline fallback; completed in-memory history is preserved)
  - `ai resume` (restarts only an agent that `ai pause` itself paused; any later manual pause/control action, including `stop`, movement, Escape, GTUI or an AntiBot pause, revokes that ownership and keeps the agent stopped)
  - `ai cancel REQUEST_ID`

### Deliberate limitations

- Rate limiting currently covers per-minute request and estimated-token windows only. Hourly/daily provider request-rate windows are not implemented.
- The in-memory rate window and circuit-breaker cache are process-local. Rate-window events are also durably recorded in SQLite and survive restarts; circuit-breaker state resets on restart. The bounded event window fails closed at capacity rather than discarding still-live events. Daily token budgets are reconstructed from the persistent ledger in UTC.
- No model pricing catalogue or monetary cost calculation is implemented. Do not infer spend from token counts without current provider pricing and an independently verified price configuration.
- The optional two-endpoint balancer provides least-active routing, rotating tie-breaks, provider-specific circuit-breaker avoidance and bounded failover for explicit overload/unavailable responses. It deliberately does not replay ambiguous timeouts or connection failures.
- Automatic retries are intentionally narrow: only 429 with Retry-After. A timeout/network failure after dispatch is treated as potentially billed and is not retried automatically.
- The ledger retains request rows without automatic retention/pruning. It accepts at most 1,000,000 rows; after that, new reservations fail closed so the next restart can still validate the database within its bounded scan. Disk growth must be monitored and the operator must archive/replace the ledger before it reaches this limit; this is not automatic cleanup.
- The ledger uses a cooperative lock. On startup, a stale lock is reclaimed automatically only when its recorded hostname matches the current host, its PID is valid and demonstrably absent, and an exclusive recovery guard is acquired. Live, foreign-host, malformed, changed or otherwise unverifiable locks are never removed automatically. A reserved row left by a crash is retained as potentially billed usage for the UTC day recorded on that row; older-day rows remain visible in history but do not consume the current day's budget. Startup initialization has a 30-second default deadline; if the worker does not settle, it is terminated before the lock can be released. A timeout during initial schema creation may leave an incomplete database, so the next start fails closed and requires operator inspection rather than replacing the file.
- Database corruption or an uncertain transaction requires operator inspection; there is no automatic reconstruction of the accounting ledger.
- The queue and in-memory reporting history are bounded; the SQLite history is the durable record.
- Token estimates do not guarantee provider billing accuracy or exact context sizing.

- Context-limit recovery may compact prior complete chat turns while retaining the current request. The interactive path stores completed action results as bounded text notes rather than provider tool-call transcripts, so prior chat turns remain eligible for safe pruning.
- Interactive chat uses a text-only JSON planner and sends no native provider function schemas. The reply/action envelope is parsed and checked against the application capability catalog; authorization and execution remain application-side. Provider-format errors may trigger one no-action text fallback; tool-call generation errors are no longer part of the normal interactive path.

## Verification status

Automated tests use mocked providers and real temporary SQLite files. They cover reservations, settlements, usage hydration after restart, pre-dispatch cancellation, queue scheduling, retries and fault behavior. These tests do not establish live provider behavior, live Minecraft behavior or actual power-loss durability.

Check GitHub Actions for the merge commit and current `main` before treating this phase as CI-verified. A separate local/server smoke test is still required before enabling AI on a real Minecraft connection. See [AI post-integration roadmap](AI-POST-INTEGRATION-ROADMAP.md) for the next implementation assignment and remaining limitations.

Player-linked social memory remains policy-limited. The new model-proposal path persists only directly evidenced, low-sensitivity facts in four categories; it does not enable unrestricted profile writing or arbitrary self-service memory access. Proactive greetings remain separately governed by social-mode and opt-out policy.


## Live server context connection

The bounded server observer now supplies a small sanitized context to player conversations: game mode, dimension, a bounded online-player count, and up to eight recent event types (`join`, `leave`, `game_mode_changed`, `dimension_changed`). Event snapshots contain no usernames or timestamps and are cleared on connection end, kick and reconnect. Ordinary player chat receives only this bounded observer summary and no raw player list, coordinates, inventory, server address or unrelated chat text. A full local world snapshot (which may include location, inventory, nearby players and blocks) is fetched only after the model explicitly activates the authorized `inspect_world` capability; it is not attached to greetings by default. The observer remains in-memory, while eligible social facts and conversation history use the separate server-scoped memory store.


## Text-planned action orchestration

Interactive chat no longer sends native provider function schemas. The model receives a compact capability catalog and returns one of two JSON envelopes:

- A normal reply: `{"version":1,"reply":"..."}`
- An action plan: `{"version":1,"tool":"exact_tool_name","arguments":{...}}`

The application checks the selected name against the current Agent Core capability set, validates arguments, rechecks identity and authorization, executes at most one action, and feeds a compact action-result note into the next text-only decision. Capability activation and low-sensitivity memory proposals use the same JSON plan protocol. Provider-native `tool_calls` and `role:tool` messages are not used in this interactive path, avoiding provider-specific tool-call parsing and allowing safe history pruning between action rounds.

This is not a permission shortcut: the model cannot create capabilities, and a JSON plan alone never grants authorization. A rejected or malformed plan is not executed. Action results remain bounded, explicitly marked as untrusted evidence, and are rechecked before a player-facing success claim.


### Direct capability selection in text-planned turns

The text planner's local allowlist must match the complete, bounded capability catalog shown in the prompt. Agent Core now exposes all capabilities returned by the per-player runtime catalog (up to 12 game tools, plus internal routing and memory tools) to its local validator. The model may select a game action directly on the first decision round; it does not have to call `request_capabilities` first. The routing tool remains available for compatibility, but is no longer a prerequisite. Agent Core accepts up to 16 definitions to cover this bounded catalog, validates every argument against the selected local JSON Schema, and the game-tool runtime independently rechecks authorization and execution constraints.
