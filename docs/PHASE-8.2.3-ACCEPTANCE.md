# Phase 8.2.3 acceptance evidence (incomplete)

This is an evidence inventory, not a claim of completion. The checkout is a
shallow clone; searches included available Git history, repository docs and
tests, merged PRs and their descriptions (including PR #62), PR comments, and
GitHub issue bodies. PR #60 explicitly says the REC mapping was unavailable.
The definitions below could not be recovered; numbering is not inferred from
code. Restore the original specification before assigning them pass/fail.

| Original ID | Exact definition | Assessment |
|---|---|---|
| REC-01 | Unavailable | Not assessable |
| REC-02 | Unavailable | Not assessable |
| REC-03 | Unavailable | Not assessable |
| REC-04 | Unavailable | Not assessable |
| REC-05 | Unavailable | Not assessable |
| REC-06 | Unavailable | Not assessable |
| REC-07 | Unavailable | Not assessable |
| REC-08 | Unavailable | Not assessable |
| REC-09 | Unavailable | Not assessable |
| REC-10 | Unavailable | Not assessable |
| REC-11 | Unavailable | Not assessable |
| REC-12 | Unavailable | Not assessable |
| REC-13 | Unavailable | Not assessable |
| REC-14 | Unavailable | Not assessable |
| REC-15 | Unavailable | Not assessable |
| REC-16 | Unavailable | Not assessable |
| REC-17 | Unavailable | Not assessable |
| REC-18 | Unavailable | Not assessable |

## Current request, assessed separately (not a substitute mapping)

| Capability | Assessment | Evidence / missing work |
|---|---|---|
| Preserve checkout | Partial | Initial backup verified against manifest; separate continuation snapshot in ignored `tmp/`. No reset/clean/branch change. |
| Global budget | Fail | `log-storage-budget.js` is a bounded best-effort logical inventory. Nonzero budget or reserved-free setting refuses the ordinary logger and recovery apply; the application uses a non-writing degraded logger with rejection counters (`test/log-degraded-logger.test.js`). No atomic reservation, physical block/ref-link accounting or enforcement across other processes. |
| Cleanup | Partial | `log-cleanup-plan.js` validates recognized v1 archives and emits deterministic stdout decisions. Every candidate is retained; inode-conditional unlink and a durable audit journal are unavailable. Historical files are untouched by retention. |
| Recovery transactions | Partial | Partial-tail journal has explicit accepted transitions and fsync; tests cover several publication and SIGKILL boundaries. The state machine does not cover all seal/archive/retention/reconstruction operations; interrupted takeovers can need manual inspection. |
| Privacy | Partial | Structured positive allowlist and fake-secret test across generated active/gzip/recovery artifacts and selected CLIs. Copied historical/corrupt input may contain secrets. Legacy outputs, external providers and every producer not fully audited. |
| Producers and trace | Partial | Lifecycle, connection/auth, chat, AI, movement, dashboard and database have selected events; craft milestones added. Synthetic concurrent trace isolation tested. Inventory, social, configuration, storage/recovery and production cross-worker tracing incomplete. |
| CLI | Partial | Seven commands exist and have help. Follow is polling/best-effort; verify checks supported active/recovered/v1 sealed/gzip (`test/log-storage-admin.test.js`), cleanup never deletes, recover only supported cases. Full malformed-input, exit-code and memory-bound validation for every CLI remains incomplete. |
| Historical retention | Pass for tested preservation | Pre-segment archive tests assert old bytes remain across startup, periodic retention and rotation; no historical deletion policy. Automatic retention now preserves even v1 archives. |
| Durability | Partial | `flush()` reports loss/sync errors. Selected child SIGKILL fault tests do not prove power-loss safety or protect against malicious same-UID processes/path replacement. |
| Baseline test | Fail | `test/durable-rate-window.test.js:20` reproduced before this continuation and documents the separate unimplemented durable AI request rate window. |

## Operational coverage and gaps

| Area | Evidence | Not established |
|---|---|---|
| Quota | `src/diagnostics/log-storage-budget.js`; `test/log-cleanup-safety.test.js` and `test/log-degraded-logger.test.js` cover inventory and fail-closed behavior. | No cross-process reservation, hard quota, reconciled capacity or maintenance coordination. |
| Cleanup | `src/diagnostics/log-cleanup-plan.js`; `test/log-cleanup-safety.test.js` checks owner, claims, duplicate and corruption. | No quarantine-first deletion transaction or durable decision journal; no reclaim or automatic retention. |
| Recovery | `src/diagnostics/segment-tail-recovery.js`; `test/log-segment-storage.test.js` exercises selected SIGKILL boundaries; descriptor metadata and sequence checks in `test/log-storage-admin.test.js`. | No shared journal for sealing, archiving or cleanup; some takeovers fail closed. No power-loss validation. |
| Range / follow | `tools/logs-range.js`, `tools/logs-follow.js`; `test/log-timeline.test.js`, `test/logs-follow-live.test.js` cover filtering, rotation and default export allowlists. | Temporary merges may contain raw records; event names and IDs are not secret-proof; follow can miss unobserved rotations. |
| Verify | `tools/logs-admin.js`, `test/log-storage-admin.test.js` cover supported active, partial-tail recovered, archive and corrupted/wrong-subsystem data. | Live writes can make a scan inconsistent; unknown and orphaned artifacts are not fully verified. |
| Status / recover / cleanup | `test/log-storage-admin.test.js`, `test/unified-logging-progress.test.js`. | Status is a non-atomic estimate; recovery is partial; cleanup apply refuses deletion. |
| Movement report | `tools/follow-log.js`; `test/follow-log.test.js`. | Reads up to 100 MiB as a whole and may expose legacy fields. |

## Producer and trace audit

| Producer | Current evidence | Remaining gap |
|---|---|---|
| Startup/shutdown | `src/scripts/connect.js`: `APP_START`, `APPLICATION_SHUTDOWN`. | Some initialization and error outcomes lack traces. |
| Connection/auth/reconnect | `src/scripts/connect.js`, `src/diagnostics/session-logger.js`; dashboard subprocess test in `test/structured-logger.test.js`. | Complete authentication/reconnect correlation is unverified. |
| Chat/commands/security | `src/social/ai-chat-router.js`, `src/scripts/connect.js`; `test/log-timeline.test.js`. | Ignore paths, player interaction, legacy dashboard display and privacy coverage remain incomplete. |
| AI request lifecycle | `src/ai/request-manager.js`, `src/ai/provider-registry.js`; `test/log-timeline.test.js`. | Worker and detached-task correlation is not complete; no real-provider test. |
| Social | `src/social/ai-chat-router.js` emits selected routing/privacy events. | Server observation, social state and initiative are not fully instrumented. |
| Movement/pathfinding | `src/diagnostics/movement-logger.js`, `src/scripts/connect.js`; `test/logs-follow-live.test.js`. | No complete path/recovery lifecycle trace; sampled, not every packet. |
| Inventory/crafting | `src/diagnostics/agent-events.js`; `test/log-privacy-trace-integration.test.js`. | Only craft milestones, not all inventory or world actions. |
| Dashboard/configuration | `src/scripts/connect.js` emits `COMMAND_RECEIVED`. | Configuration changes and outcomes are incomplete. |
| Storage/recovery/logger | database/memory initialization and counters in existing logger/status. | Worker transactions, mirror/recovery lifecycle and persistent drop accounting are incomplete. |
| Concurrency / nested traces | `test/log-privacy-trace-integration.test.js`, `test/log-timeline.test.js`. | Synthetic async contexts are not a production-wide trace proof. |
