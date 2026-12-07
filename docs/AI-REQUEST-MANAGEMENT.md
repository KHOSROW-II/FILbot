# AI request management — implementation in progress

**Phase 8.2.4 is not complete.** Existing application generation is not yet governed by a central request manager or persistent token ledger. Do not rely on token budgets, usage totals, request rate limiting, retries or circuit breakers until integration and recovery have been completed and tested. Player-linked persistent memory and proactive social features remain paused.

## Dependency audit (before implementation)

The checked-out application tree matches the tree at main merge `af310fe4c27495e5984ee3514ddb1403493ea8f0`. The working tree also contains incomplete, uncommitted Phase 8.2.3 structured-logging work; it is not part of main and is being preserved.

```
Minecraft chat → player-conversation.js → registry.generate
Follow agent → follow-advisor.js → registry.generate
Craft agent → craft-agent.js → registry.generate
Auto agent goal selection → auto-agent.js → registry.generate
Auto agent child craft → craft-agent.js → registry.generate
                         ↓
                  ProviderRegistry
                    ↙        ↘
      OpenAI-compatible      Ollama /api/chat
```

All four production generation call sites use the process-owned registry built in `src/scripts/connect.js`. Profile compilation supplies a system prompt to player conversation; it does not make an AI request. Progression and gather agents use deterministic skills and do not independently generate. `ai models` and `ai test` call Ollama's `listModels()` (`/api/tags`) through `registry.get`; these are non-generation network operations that still need independent lifecycle and rate considerations. No other production generation endpoint or direct provider `generate` call was found. Tests deliberately call adapters and registries directly as provider-contract tests.

Today each caller implements its own timeout and cancellation: conversation tracks per-session pending requests, follow advisor races a timeout, and craft/auto agents abort a local controller and fall back on failure. Ollama also has a provider-local timeout. `reloadAgentProvider()` suspends the agent and replaces the registry's provider map; an already-dispatched registry request captured its adapter before the replacement, while queued requests do not yet exist. Reconnect clears player-conversation state but does not replace the process-owned registry. Application shutdown clears conversation and shuts down the agent; it has no central AI queue or usage-ledger flush.

Both adapters return `promptTokens` and `completionTokens` when available; Ollama additionally returns `totalDurationNs`. These values have not historically been centrally reconciled or persisted. Prompt, response and credential data must never be written to a usage ledger.

## Remaining requirements

A bounded, fair, process-scoped request manager must mediate **all** four generation call sites and coordinate a separate token manager and durable non-player usage ledger. It must conservatively handle uncertain provider billing after dispatch, provider reload, cancellation, retries, model context limits, aggregate limits across restarts and ledger failure. The existing independent caller timeouts must not accidentally release reservations while a provider could still process a request. Operator management, bounded shutdown and actual application integration tests are also required. Until then, no usage or budget enforcement is claimed.

## Experimental components, not application-integrated

- `token-manager.js` separates provider-reported counts from unknown and estimated usage, estimates bounded input using UTF-8 byte counts plus overhead, tracks bounded in-memory reservations and reconciles unknown dispatched usage conservatively. A pluggable tokenizer may supply an exact count. Byte counts are only a heuristic; they are not proof of an upper bound, provider billing, or model context. UTC daily aggregates are in memory only. Strict mode intentionally rejects every reservation until durable accounting is integrated. The bounded in-memory duplicate detector and aggregate buckets can fill and then reject work; this is not a production retention strategy.
- `request-manager.js` is a candidate bounded scheduler with global/per-model concurrency, priority aging, context pruning that preserves system and latest user messages, queued cancellation and conservative active-slot retention if a provider ignores abort. It requires explicitly supplied model limits; it does not invent context sizes. Timeouts after dispatch are uncertain, and there is no automatic retry. It does not yet implement configurable rate windows, circuit breakers, persistent usage reconciliation, or a graceful active-request shutdown period. It is not used by the application.
- `usage-ledger.js` and its SQLite worker are an experimental separate operational ledger, not social memory. It accepts only bounded whitelisted metadata, stores durable reservations/settlements in a versioned database, and rejects conflicting replay. A reservation left pending after termination remains visible rather than being silently released. It owns a cooperative directory lock; no automatic stale-lock deletion or recovery from corrupt files occurs. The worker/queue are not connected to the scheduler or budget manager. There is no aggregate hydration, bounded retention policy, migration beyond schema version 1 or production recovery workflow yet. Do not use it as a complete billing ledger.

The candidate scheduler, token manager and SQLite ledger are independently testable but **do not yet cooperate**. No application request passes through them; no usage dashboard or configuration is provided. Current provider results, errors and timeouts therefore retain their previous behavior. The remaining work includes admission/ledger atomicity, rate and token windows, configurable budgets and pricing, provider health and safe retry policy, cancellation/reload races, durable reconciliation and recovery, operator controls, shutdown integration and actual tests of all application callers. Never put prompts, responses, API keys, private chat or player identifiers into usage records.
