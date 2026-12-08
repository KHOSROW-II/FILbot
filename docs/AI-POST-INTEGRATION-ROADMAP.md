# AI post-integration roadmap — Phase 8.2.5

**Baseline:** Phase 8.2.4 was merged into `main` by PR #46 at merge commit `f2fd12b8aeb4549a5d28af825d7b845b15aa909a`; PR #50 merged baseline test corrections at `5bdad3ed1aeca2fd4e0969e3ae89679d93394f19`. Neither merge implements durable rate windows. This document describes work still outstanding; it is not evidence that CI, a live provider, or a Minecraft server has been verified.

## Verified baseline

The merged implementation already includes:

- A process-scoped request manager injected into all four production generation paths: player conversation, follow advisor, craft agent, and auto-agent goal selection. The `ai test` inference command also uses the manager.
- Durable SQLite usage reservations and settlements, daily UTC aggregate hydration, bounded request scheduling, per-minute global/provider request and estimated-token windows, provider circuit breakers, bounded HTTP 429 retries with `Retry-After`, cancellation and coordinated shutdown.
- Explicit model context limits. Unknown model context sizes are not guessed; AI generation remains unavailable until the selected exact model tag has verified limits configured.
- Operator controls: `ai requests`, `ai usage`, `ai history`, `ai limits`, `ai pause`, `ai resume`, and `ai cancel REQUEST_ID`.
- Privacy boundaries that keep prompts, responses, raw chat, credentials and player identifiers out of the usage ledger.
- Player-linked persistent memory, proactive greetings and player self-service memory remain disabled.

Do not recreate, replace, or bypass these systems. First inspect the current `main` branch and current tests, because later commits may have changed the baseline.

## Outstanding limitations confirmed by the merged PR

1. **Verification:** the merge itself does not prove CI passed. The merged work has not been validated against a live Minecraft server, a real remote AI provider, actual power loss, or the user's local machine.
2. **Provider rate windows:** only per-minute request and estimated-token limits exist. Rate-window and circuit-breaker state is process-local and resets after restart.
3. **Ledger retention:** the SQLite ledger has no automatic archival or retention policy. It rejects new reservations at its one-million-row safety cap. Operators currently have to archive/replace the ledger manually.
4. **Pricing:** there is no monetary cost calculator or built-in pricing catalogue. Token counts are not money.
5. **Token estimation:** the default UTF-8 byte-based estimator is not an exact tokenizer and is not guaranteed to be an upper bound. Strict budgets limit estimated reservations, not guaranteed final provider billing.
6. **Provider administration:** Ollama `ai models` / `/api/tags` discovery is a direct operator-only non-generation request. It is not scheduled, token-accounted, or circuit-broken by the generation request manager. It must remain distinct from billable generation accounting.
7. **Tool execution:** provider transport may expose tool calls, but no general model-controlled tool execution router is connected. Do not silently add unrestricted tool execution.
8. **Generic observation:** `src/ai/bot-observation.js` remains a generic helper not consumed by production callers; existing agents intentionally build narrower observations.
9. **Separate unfinished phases:** Phase 8.2.3 structured logging is still incomplete. Player-linked memory and social features are intentionally paused pending trustworthy identity binding. Do not mix those feature changes into this phase.

## Agent execution prompt

Use the prompt below as the next implementation assignment. The next coding phase should be split into reviewable PRs; do not attempt a giant rewrite.

```text
You are the coding agent for KHOSROW-II/FILbot.

MISSION
Continue from the current latest main branch after PR #46 ("Integrate AI request orchestration and durable token accounting"). Implement and verify the remaining AI request-management work without reimplementing already-merged Phase 8.2.4 functionality.

NON-NEGOTIABLE BASELINE
1. Fetch and inspect the current main HEAD before changing anything. Do not assume the merge SHA above is still HEAD.
2. Read:
   - docs/AI-REQUEST-MANAGEMENT.md
   - docs/AI-ARCHITECTURE.md
   - src/ai/request-manager.js
   - src/ai/token-manager.js
   - src/ai/usage-ledger.js and src/ai/usage-ledger-worker.js
   - src/scripts/connect.js
   - src/agents/config.js and start
   - all request-manager, token-manager, usage-ledger, player-conversation, follow-advisor, craft-agent, auto-agent and provider tests.
3. Preserve the existing public APIs and operator commands unless a tested migration is necessary.
4. Do not create a second request manager, second token ledger, parallel queue, or another provider registry. Extend the existing process-scoped manager and durable ledger.
5. Do not remove the explicit model-context requirement. Never guess a model's context length, maximum output, pricing, tokenizer, or provider limits.
6. Keep player-linked memory, proactive greetings and self-service memory disabled. Do not relax identity checks.
7. Do not add prompt, response, raw chat, credentials, usernames, player IDs, or other player-linked data to usage records or structured diagnostics.
8. No general-purpose model-controlled tool execution, arbitrary commands, filesystem operations, or gameplay actions. Provider tool-call transport is not authorization.
9. Keep work on a new branch based on latest main. Never push directly to main and never auto-merge. Open a draft PR only after implementation and tests are genuinely complete.

PHASE 0 — VERIFY CURRENT BASELINE
- Run npm ci, npm run check and npm test on the current checkout.
- Record exact Node/npm versions, exact commands, test counts, durations and exit codes.
- Inspect GitHub Actions for the merge commit and latest main. If CI is queued or unavailable, state that explicitly; do not mark it green.
- Fix only verified regressions caused by the latest merged changes. Add a regression test for every fix.
- Do not claim a live-provider/Minecraft test unless it was actually performed.

PHASE 1 — DURABLE RATE-WINDOW ACCOUNTING
- Extend the existing SQLite usage ledger with the minimum indexed metadata required to reconstruct provider/global request and estimated-token windows after process restart.
- Do not persist prompts, model output, chat text, credentials, usernames or player identity.
- Define precise UTC/window-boundary semantics, clock rollback handling, late settlement behavior, pending reservation treatment and bounded queries.
- Preserve the existing per-minute admission semantics. Add configurable hourly/daily windows only if the schema and runtime can enforce them without silently undercounting.
- Reserve rate capacity before provider dispatch. A ledger failure, conflict or ambiguous transaction must fail closed; never dispatch a request whose accounting reservation is uncertain.
- Prevent multi-process races with the existing directory/database ownership model. Do not assume an in-process mutex protects two processes.
- Test restart hydration, exact window boundaries, UTC rollover, clock rollback, duplicate replay, concurrent writers, late settlements, unknown usage, queue-full cases and worker failure.

PHASE 2 — SAFE LEDGER ARCHIVAL AND RETENTION
- Design archival before writing deletion code. Never silently delete rows or silently reset the database at the one-million-row limit.
- Add an operator-controlled export/archive flow with a versioned schema, checksums, atomic temporary-file write + fsync + rename, owner-only permissions and verification before any pruning.
- Preserve pending/indeterminate reservations. Do not remove current-day rows required for budget checks, unresolved rows, or rows that cannot be proven to be safely archived.
- Define restore/verification behavior and recovery instructions for corrupted, partial, duplicated or interrupted archives.
- Add explicit dry-run/status output before any destructive action. Require a deliberate confirmation token for pruning.
- Test interruption at every archive/prune boundary, including process termination, disk-full/write failures, checksum mismatch, duplicate archive import and concurrent process access.
- If safe archival cannot be guaranteed, keep fail-closed behavior and document manual operator recovery rather than deleting data.

PHASE 3 — CONFIGURABLE PRICING (NO INVENTED DEFAULTS)
- Add a versioned, explicit operator-supplied pricing configuration per exact provider/model identifier.
- Represent input and output prices separately and define currency, unit (for example per 1M tokens), effective date, and source/verification metadata.
- Do not embed guessed or stale provider prices. Missing, ambiguous, expired or unsupported prices must produce "cost unknown", not zero.
- Calculate estimated and provider-reported cost separately. Mark estimates as estimates and never present them as exact charges.
- Ensure token/cost ledger records remain free of prompts and player identifiers.
- Test decimal precision, rounding, overflow, missing price, model alias mismatch, currency mismatch, pricing changes over time, partial usage and unknown provider usage.
- Keep cost display disabled or clearly "unknown" until the operator configures a verified price table.

PHASE 4 — PROVIDER ADMINISTRATION REQUESTS
- Audit `ai models`, Ollama `/api/tags`, health checks and any provider metadata calls.
- Add bounded concurrency, timeout, cancellation, provider-health/backoff and diagnostic behavior for these operator-only requests.
- Do not count model-list or health probes as generated tokens or billable generation reservations.
- Keep a strict separation between generation admission/accounting and control-plane provider administration. Reuse shared primitives where appropriate, but do not fake a chat completion to represent a metadata request.
- Ensure a hanging `ai models` call cannot block dashboard input, reconnect, shutdown or generation work.
- Add tests for cancellation, timeout, malformed/oversized model lists, unsupported provider endpoints and provider reload races.

PHASE 5 — TOKENIZER/ESTIMATOR CONTRACT
- Introduce or refine a pluggable per-provider/model token-counting interface.
- Only label counts exact when they come from a verified tokenizer compatible with the exact model/version and request format.
- Keep UTF-8 byte estimation explicitly marked as estimated; never call it an upper bound.
- Add conservative configurable margins only as operator settings; do not imply that margins prove billing limits.
- Model context admission must still fail closed when explicit model limits are missing.
- Test Unicode, structured messages, system overhead, tool schemas, model aliases, tokenizer exceptions and tokenizer/version mismatch.

PHASE 6 — STATUS, OPERATIONS AND DOCUMENTATION
- Extend existing `ai requests`, `ai usage`, `ai history`, and `ai limits` output only where new fields are supported by reliable data.
- Add minimal operator controls for ledger health, archive readiness and unknown-cost status; do not add player-chat controls.
- Ensure diagnostics use an allowlist and never include request content or credentials.
- Document startup, failure, backup, archive, restore, pricing setup, restart semantics, limits and manual recovery.
- Update README and AI docs to reflect what is actually implemented; explicitly mark unverified functionality.

TESTING AND ACCEPTANCE
- Add deterministic unit tests and real temporary SQLite integration tests; include independent-process contention and fault injection.
- Run npm run check and npm test on the final branch and report exact outcomes.
- Add app-level tests proving all four generation paths still use the same request manager, and administrative provider calls use the separate bounded control-plane path.
- Verify no direct production generation path bypasses the existing manager.
- Verify no new path writes prompts, responses, player identifiers or secrets to disk.
- Test startup/shutdown with a healthy ledger, unavailable ledger, stuck worker, provider ignoring AbortSignal, pending reservation, and SIGTERM.
- Do not state that live Minecraft, a real provider, actual power-loss safety, or production billing has been verified unless tested in that real environment.
- Open a draft PR based on the latest main only after all automated checks pass. Include changed files, migration notes, test commands and explicit limitations. Do not merge it.

DELIVERY
Return:
1. Findings from the current-main audit.
2. Exact scope implemented and explicitly deferred.
3. Files changed and rationale.
4. Test commands, counts and exit codes.
5. Remaining risks, recovery instructions and any live tests not performed.
6. Draft PR URL.
```

## Recommended order

Do not combine all phases into one PR. First get CI green and verify the merged baseline. Then implement durable rate-window semantics and the ledger archive design in separate PRs. Pricing and provider administration can follow. Keep tokenizer work separate because inaccurate token estimates can undermine both context admission and strict budget expectations.

## Explicit non-goals

This roadmap does not authorize enabling player-linked memory, autonomous social behavior, a general tool router, automatic provider fallback, arbitrary gameplay actions, or silent ledger cleanup.

## Baseline test corrections

The post-PR #46 baseline included stale test fixtures: agent manager stubs lacked
pause status, a provider configuration test omitted the now-required model
limits, and some scheduler tests assumed a single event-loop turn was enough for
reservation/dispatch. The UTC rollover assertion also checked the previous day
after advancing the clock. These tests now exercise the existing contracts and
wait for observable state; no production rate-window behavior changed. Passing
these tests does not establish durable rate windows or complete Phase 8.2.5.

## Durable rate-window work in progress

The real-SQLite regression in `test/durable-rate-window.test.js` demonstrates
that the current process-local global request limit can be exceeded after
restart. It is expected to fail until the durable admission path is implemented;
this is not a completed feature. No production admission logic has changed.

Migration from the existing version-1 ledger needs special care: its request
rows do not contain dispatch times or one row per retry. Reconstructing exact
recent attempt history from those rows would silently undercount. The migration
must instead establish a persisted, rollback-safe conservative transition period
or fail closed until an operator can establish safe continuity. It must retain
token-usage rows and the existing exclusive directory lock.

The eventual scheduler must also keep a pending SQLite admission distinct from
an active provider call, recheck cancellation and deadlines after that admission
settles, reserve each retry separately, and count an uncertain committed event
conservatively. Shutdown must wait for in-flight accounting. These are design
constraints, not guarantees of the current implementation.
