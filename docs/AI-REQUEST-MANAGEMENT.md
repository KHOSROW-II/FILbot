# AI request management — implementation in progress

**Phase 8.2.4 is not complete.** All production generation paths now pass through a process-scoped bounded request scheduler. Its token estimates and settlements are still process-local; the SQLite usage ledger is not connected, and there is no durable budget or billing enforcement. Request windows, circuit breakers, retry policy, operator controls and recovery remain unfinished. Player-linked persistent memory and proactive social features remain paused.

## Dependency audit (before implementation)

The checked-out application tree matches the tree at main merge `af310fe4c27495e5984ee3514ddb1403493ea8f0`. The working tree also contains incomplete, uncommitted Phase 8.2.3 structured-logging work; it is not part of main and is being preserved.

```
Minecraft chat → player-conversation.js ─┐
Follow agent → follow-advisor.js ────────────┤
Craft agent → craft-agent.js ────────────────┤→ managed registry
Auto agent goal selection → auto-agent.js ───┤       ↓
Auto agent child craft → craft-agent.js ─────┘  request manager
                                                    ↓
                                             ProviderRegistry
                                               ↙        ↘
                                  OpenAI-compatible    Ollama /api/chat
```

All four production generation paths use the stable managed facade created in `src/scripts/connect.js`; the facade sends requests to one process-owned scheduler, whose invoke callback calls the underlying ProviderRegistry. Player chat is tagged `interactive_chat`; agent work defaults to `agent_decision`. Profile compilation supplies a system prompt to player conversation; it does not make an AI request. Progression and gather agents use deterministic skills and do not independently generate. `ai models` and `ai test` call Ollama's `listModels()` (`/api/tags`) through `registry.get`; these are non-generation network operations that still need independent lifecycle and rate considerations. No other production generation endpoint or direct provider `generate` call was found. Tests deliberately call adapters and registries directly as provider-contract tests.

Callers still maintain local timeouts and cancellation controllers, but their signals now feed the shared scheduler. The scheduler bounds the queue at 32, active requests at 4 globally and 2 per provider/model pair, and queue/execution/overall deadlines. A provider that ignores abort retains its active slot and reservation until its promise settles. Provider reload cancels queued/active jobs before replacing the adapter map. Reconnect keeps the process-owned scheduler; application shutdown stops admission, cancels work and waits up to five seconds. The SQLite usage ledger is not yet part of this lifecycle.

Both adapters return `promptTokens` and `completionTokens` when available; Ollama additionally returns `totalDurationNs`. These values have not historically been centrally reconciled or persisted. Prompt, response and credential data must never be written to a usage ledger.

## Remaining requirements

A bounded, fair, process-scoped request manager must mediate **all** four generation call sites and coordinate a separate token manager and durable non-player usage ledger. It must conservatively handle uncertain provider billing after dispatch, provider reload, cancellation, retries, model context limits, aggregate limits across restarts and ledger failure. The existing independent caller timeouts must not accidentally release reservations while a provider could still process a request. Operator management, bounded shutdown and actual application integration tests are also required. Until then, no usage or budget enforcement is claimed.

## Experimental components, not application-integrated

- `token-manager.js` is now called by the active scheduler. It separates provider-reported counts from unknown and estimated usage, estimates bounded input using UTF-8 byte counts plus overhead, tracks bounded in-memory reservations and reconciles unknown dispatched usage conservatively. The application sets `budgetMode: 'off'`; no warning or enforcement budget is active. A pluggable tokenizer may supply an exact count. Byte counts are only a heuristic; they are not proof of an upper bound, provider billing, or model context. UTC daily aggregates are in memory only and disappear on restart. The bounded duplicate detector and aggregate buckets can fill and then reject work; this is not a production retention strategy.
- `request-manager.js` is now the process-level scheduler behind the managed registry facade. It bounds global/per-model concurrency and queue size, applies category priority/aging, supports queued and active cancellation, and retains an active slot if a provider ignores abort. Explicit model limits enable context pruning while preserving system and latest user messages. The application currently supplies no model limit map, so this slice does not claim model-specific context enforcement. Timeouts after dispatch are uncertain, and there is no automatic retry. Configurable rate windows, circuit breakers and durable reconciliation are still absent.
- `usage-ledger.js` and its SQLite worker are an experimental separate operational ledger, not social memory. It accepts only bounded whitelisted metadata, stores durable reservations/settlements in a versioned database, and rejects conflicting replay. A reservation left pending after termination remains visible rather than being silently released. It owns a cooperative directory lock; no automatic stale-lock deletion or recovery from corrupt files occurs. The worker/queue are not connected to the scheduler or budget manager. There is no aggregate hydration, bounded retention policy, migration beyond schema version 1 or production recovery workflow yet. Do not use it as a complete billing ledger.

The request manager and token manager now cooperate in-process, but the SQLite usage ledger remains separate and **is not used by application requests**. There is no usage dashboard or accounting configuration. Provider calls are queued and concurrency-bounded; token estimates and settlements are volatile and must not be treated as durable totals. Remaining work includes admission/ledger atomicity, rate and token windows, configurable budgets and pricing, provider health and safe retry policy, cancellation/reload race testing, durable reconciliation and recovery, operator controls, explicit model-context configuration and application-level tests against a live provider and Minecraft server. Never put prompts, responses, API keys, private chat or player identifiers into usage records.

## Interim application integration (scheduler slice)

The application now uses `src/ai/managed-provider-registry.js` as a stable facade. The player-conversation, follow-advisor, craft-agent and auto-agent paths all receive that facade; no production generation call should bypass it. The scheduler uses a bounded queue (32), four global active slots, two active requests per provider/model pair, and the existing per-caller AbortSignals. Provider reload cancels pending work before swapping the provider map. Shutdown stops admission and waits at most five seconds for provider promises to settle.

`request-manager.js` can run without a model-context map. In that case it still enforces queue/concurrency/deadline bounds and uses the token estimator's hard input-size bounds, but it does **not** claim a model-specific context window or prune history. Explicitly configured model limits retain fail-closed behavior for unknown model names. Current application configuration does not yet expose model context sizes.

`token-manager.js` is active with `budgetMode: off` for process-local reservations and conservative accounting of unknown dispatched usage. Counts are lost on process restart and must not be presented as a durable usage total. `usage-ledger.js` remains unused by the application; there is no budget enforcement, rate limiting, cross-restart reconciliation or billing guarantee. These features remain blocked until the asynchronous reservation/settlement protocol is integrated and fault-tested.
