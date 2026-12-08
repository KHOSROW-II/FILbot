# Structured diagnostics — work in progress

**Phase 8.2.3 is not complete.** Logging is enabled by default and the session and movement adapters now route through the shared structured logger, with bounded file size and event count. The segment naming and recovery model, comprehensive live-follow guarantees, full producer instrumentation, and further long-history validation still require work. Historical legacy files retain their original privacy risks; they may contain server addresses, player references, kick reasons and other sensitive data. Protect and review the entire log directory. Do not rely on this logger as a complete audit trail.

Logging defaults to `./logs`. Set `FILBOT_LOG_ROOT` to an owner-controlled directory; it takes precedence over the legacy `FILBOT_STRUCTURED_LOG_DIR`. For example:

```sh
FILBOT_LOG_ROOT=./logs ./start --host example.org
```

The server must still be explicitly allowed through `FILBOT_ALLOWED_SERVERS`. In the local dashboard, `logging status` reports active files, thresholds, queue depth/bytes, drops, last write, rotation count and last error; `logging level movement DEBUG` changes one running process's level. These commands are local operator commands, not player-chat commands. The default level and queue/size/count/retention bounds can be configured with the documented `FILBOT_LOG_*` environment variables in `.env.example`. The default threshold is INFO.

Events are JSON Lines with UTC timestamp, severity, subsystem, stable event name, random application/session/trace/operation IDs where available, sequence, bounded context and a sanitized error. Severity is TRACE, DEBUG, INFO, WARN, ERROR or FATAL. AsyncLocalStorage carries a trace through the currently instrumented chat/provider and dashboard/memory-command paths. Follow requests and path updates use a shared movement trace. A new connection gets a new session ID; reconnect retains the application logger.

The manager uses independent bounded queues and asynchronous files in each subsystem directory. Enqueueing is not durable: an event can be evicted, rejected or lost before writing. `flush()` synchronizes active files and relevant directories and rejects with `LOG_FLUSH_FAILED` when writes/sync fail or newly observed accepted events were lost. Status distinguishes accepted, rejected, written, synchronized and lost-or-uncertain counts; these are process-local observations, not a persistent ledger. A later successful flush cannot restore lost records. Shutdown attempts a bounded flush.

Rotation on day/size/event thresholds seals a synchronized segment using a unique identity and sidecar, without truncating its source. A bounded background queue compresses and verifies; failures preserve sources for inspection. Startup attempts limited owner-aware recovery of stale local writers, including some partial-tail and interrupted publication states. Validated raw/gzip duplicates may be selected once in a timeline; originals and quarantine artifacts are preserved in several recovery cases. Missing sealed metadata can be separately reconstructed with unknown original seal time. These are not a general, fully crash-resumable transaction system: ambiguous, foreign, invalid or repeated claims and other conditions can require manual inspection, and not every transition has fault coverage.

Automatic retention no longer deletes archives, including expired v1 and pre-segment historical archives. Normal sealing, compression and some recovery operations still unlink paths after checks; Node does not offer inode-conditional unlink, so these checks are not race-free against path replacement. Do not share the log root with untrusted processes. Neither process termination tests nor synchronization calls prove hardware power-loss safety.

The event serializer uses an allowlist of numeric, boolean and enumerated fields; movement records also use a bounded nested schema. Arbitrary text, unknown objects, chat, prompts and response bodies are discarded. Exception messages are replaced with `[redacted]`; only selected application filenames and line numbers are retained. This avoids relying on a regex to catch every secret but limits error diagnosis. IDs are random rather than usernames. This policy does **not** sanitize existing legacy log files, dashboard display, server logs, provider logs or external data. Do not send passwords or private data through chat. No verbose content logging is currently offered.

## Current investigation examples

- **Disconnect:** find `CONNECTION_ATTEMPT`, `CONNECTION_ACCEPTED`, `PLAYER_SPAWNED`, `CONNECTION_ERROR`, `CONNECTION_KICKED` and `CONNECTION_ENDED` in `minecraft/connection/` segments, filtered by session ID. Raw server address and kick/error text are intentionally omitted. Reconnect scheduling/delay and authenticated failure detail are not yet covered.
- **AI:** find `AI_REQUEST_QUEUED`, `AI_REQUEST_DISPATCHED`, `AI_REQUEST_RETRY_SCHEDULED`, `AI_REQUEST_CANCELLED_*`, `AI_REQUEST_PROVIDER_SETTLED`, `AI_USAGE_SETTLEMENT_FAILED`, and `AI_PROVIDER_CIRCUIT_OPEN` in `ai/requests/` segments. The provider registry also records `REQUEST_STARTED`, `REQUEST_COMPLETED` and `REQUEST_FAILED`. Provider, request category, safe lifecycle state, timing and reported token counts are recorded; prompts, responses, player names, API keys and request IDs are not. Model discovery (`/api/tags`) remains an operator-only non-generation call outside the request manager; some message-ignore and pre-conversation filtering reasons are not logged.
- **Movement:** join `FOLLOW_REQUESTED`, `PATH_UPDATED` and `GOAL_REACHED` by trace ID across `gameplay/movement/` and `gameplay/pathfinding/`. This does not yet capture all movement, cancellation, position, recovery or gameplay paths.
- **Database:** `INITIALIZATION_STARTED`, `INITIALIZATION_COMPLETED` and `INITIALIZATION_FAILED` appear in `storage/database-*`; `OPERATOR_REQUEST_STARTED`/`FINISHED` are in `storage/memory-*` and share a trace with the dashboard command. Transaction, mirror, recovery and per-operation commit outcomes are not yet instrumented.

## Remaining blockers before completion

Full producer instrumentation (including storage worker, JSON mirror, gameplay and detailed chat/privacy), trace coverage, safe globally enforced storage budget, complete retention/crash recovery and a thorough privacy audit remain outstanding. Some compression, rotation and recovery termination tests exist, but they do not cover every transition or filesystem. Existing tests use actual local files and a dashboard subprocess but do not prove live Minecraft, a real AI provider or power-loss behavior. Do not open a release PR or mark the phase complete until all acceptance criteria have been verified.

### Addressed chat identity diagnostics

In AI chat mode the local bot event panel reports the resolved online username,
UUID, identity-resolution source, message length, routing outcome and delivery
status. It does **not** add the player's unredacted message to that event log;
the existing chat panel still displays server chat normally. Structured log
files use their existing allowlist and do not persist the username, UUID or raw
message. A `system_chat_roster_resolved` name is a best-effort match against the
current server player list, not proof of who authored the message; it permits
only a one-off response and cannot authorize player-linked conversation history,
persistent memory, privacy changes or proactive contact. Server operators and
proxies can spoof formatted system chat. A `player_chat_packet` identity is also
server-supplied and must not be interpreted as globally authenticated account
ownership.

## Read-only incident timeline (partial implementation)

The range reader can combine current structured files and, when explicitly
requested, legacy session and movement files. It is not a complete audit trail;
live follow is not yet implemented for this command.

```sh
npm run logs:range -- --from '2026-12-08T20:00:00+01:00' --to '2026-12-08T21:00:00+01:00'
npm run logs:range -- --subsystem minecraft.chat,ai.requests --min-level WARN
npm run logs:range -- --session 0123456789abcdef0123456789abcdef
npm run --silent logs:range -- --trace 0123456789abcdef0123456789abcdef --format jsonl
npm run logs:range -- --operation 0123456789abcdef0123456789abcdef --output incident.jsonl
npm run logs:range -- --from '2026-12-08T20:00:00' --to '2026-12-08T21:00:00' --timezone Europe/Stockholm
npm run logs:status
```

`--root` or `FILBOT_LOG_ROOT` selects the read root (default `./logs`); this
setting also configures application writers. `--include-legacy` opts in
to reading the older files. Legacy files may contain private or identifying
information. Human output omits context unless `--context` is specified; by default JSONL and human context use an allowlist. `--unsafe-raw` explicitly exports stored fields, including potential secrets. Treat exported timelines as sensitive. Output files
are created exclusively and cannot be inside the source log root. The reader
never changes source files; `--help` lists implemented options.

Ranges use `[from, to)`. Timestamps must have an ISO offset unless an IANA
`--timezone` is supplied. Ambiguous fall-back times and nonexistent spring
forward times are rejected; use an explicit offset to disambiguate. Sources
must be individually timestamp-ordered: a clock rollback or corrupted order
fails the command rather than producing a misleading timeline. Malformed and
oversized lines are skipped and counted; incomplete final lines are reported.
Gzip files are streamed. The k-way merge uses up to 32 input streams and secure
temporary merge files outside the log root; the default discovery cap is 16,384
files, configurable with `FILBOT_LOG_MAX_ARCHIVE_FILES` up to 100,000. The reader
fails explicitly rather than silently omitting files. Diagnostics go to
stderr. Use `npm run --silent logs:range` for machine-readable stdout, so npm does not add its command banner. `logs:status` is an offline disk inventory, **not** live queue, drop or
write-error status; use local dashboard `logging status` for the running logger.


## Live structured follow (best effort)

`npm run logs:follow` follows active structured JSONL files in multiple
subsystem directories. It starts at the end of files already present; supply
`--since` to scan existing active files from the beginning with a time filter.
New active files are read from their beginning. Archives are not followed.
`--level` is a minimum severity, case-insensitive; `--session`, `--trace`,
`--event`, `--since`, `--until`, `--json`, `--pretty`, `--root`, and
`--poll-interval` are supported. Times use an inclusive start and exclusive end.

```sh
npm run --silent logs:follow -- --subsystem movement,chat --level warn --pretty
npm run --silent logs:follow -- --trace 0123456789abcdef0123456789abcdef --json
npm run logs:movement -- --help
```

Pretty output omits context. JSON output uses an allowlist by default; `--unsafe-raw` explicitly outputs stored fields. Protect either output: event names and correlation IDs can be sensitive.
Partial records are buffered with a 256 KiB line cap. Malformed and oversized
records are reported and skipped. Polling tracks inode and offset, drains a
previously opened file after rename, and detects visible truncation or changed checkpoint bytes. This is
not a durable event stream: files that appear and disappear between polls, or
truncate and regrow beyond the old offset between polls, can be missed. It also
cannot replay rotated gzip files, guarantee cross-process ordering, or infer
writer queue losses. Inspect historical data with `logs:range`; the existing
movement-specific report is now `logs:movement` (or `node tools/follow-log.js`).
The directory entry cap is 16,384 per subsystem and at most 1,024 open files;
errors are reported on stderr. SIGINT and SIGTERM stop following.

## Offline verification, recovery and storage inventory

```sh
npm run --silent logs:verify -- --root ./logs
npm run --silent logs:recover -- --root ./logs
npm run --silent logs:recover -- --root ./logs --apply
npm run --silent logs:cleanup -- --root ./logs --dry-run
```

Verify checks supported managed active, recovered, v1 sealed and gzip files. It verifies record identity and hashes where metadata exists; a partial active file fails verification even if a recovered prefix also verifies. It is not a consistent snapshot under concurrent writes and does not verify unmanaged, legacy or orphaned artifacts. Recover is
read-only by default; `--apply` invokes the same limited recovery machinery as
startup and may create, link or unlink managed recovery artifacts. Use only an
owner-controlled root and inspect status first. Cleanup defaults to dry-run (`--dry-run` is explicit); it reports deterministic per-v1-archive validation and retention/quota decisions as JSON on stdout. It retains every candidate: even a verified duplicate cannot be conditionally unlinked by inode. `--apply` reports unsupported and exits nonzero, never deletes. The decision report is not a durable audit journal. These tools
produce JSON and errors on stderr; exit 2 indicates failure or unresolved work.

`logs:status` also reports `storageBudget`, a bounded recursive best-effort
logical-byte inventory (including unrecognized files, ownership records,
quarantine, metadata and staging), deduplicated by device and inode. It does
not follow symlinks; their presence, errors or entry/depth caps mark the scan
incomplete. It is not an atomic snapshot and cannot account for concurrent
changes, filesystem block allocation, or files outside the root. `totalBytes`
above this object has the older, narrower meaning. `FILBOT_LOG_MAX_TOTAL_BYTES`
and `FILBOT_LOG_RESERVED_FREE_BYTES` configure advisory reporting for offline status/cleanup. If either is nonzero, direct structured-logger creation and explicit recovery apply **fail closed** before creating artifacts because atomic multi-process quota reservation is not implemented. The application catches that specific failure and continues with a non-writing degraded logger: all records are rejected, bounded rejection counts appear in `logging status`, and stderr warns once. This does not enforce a quota over existing files or other processes and is not operational quota admission. `availableBytes` is a statfs estimate; `recoverableBytes` is null (unknown), and reservedFreeBytes is a requested threshold, not capacity actually reserved. Logical file size deduplicated by inode is not physical allocated-block accounting or reflink deduplication. There is no automatic quota cleanup.

## Privacy and producer audit boundaries

The structured serializer uses a positive allowlist before serialization.
Tests exercise fake passwords, API keys, tokens and authorization values through
active files, gzip, generated partial-tail recovery artifacts, and selected CLI
outputs. Recovery deliberately copies existing bytes unchanged: historical or
corrupt inputs can contain secrets, including in quarantine and journals that
reference paths. Legacy logs and the dashboard/chat displays are not sanitized
by the structured logger. Range and JSON follow export allowlisted fields by default; this is data minimization, not a guarantee that untrusted event names or IDs contain no secrets. Use `--unsafe-raw` only deliberately. Large timeline merges create owner-only temporary files outside the log root containing unsanitized source records, which are removed on normal completion; interruptions can leave them behind. The movement report also reads historical data without this export sanitization. Secure access to the entire root and exported output.
This is not verification of every producer, external provider or legacy path.

Startup/shutdown, connection/authentication, reconnect, chat/commands, AI,
selected player/security, movement/pathfinding, dashboard and database/memory
have partial events. Craft start and finish milestones now enter the inventory
subsystem without item names or inventory content. Other inventory operations,
social lifecycle, configuration, mirror transactions, recovery events and
cross-subsystem traces are incomplete. The concurrent trace test verifies the
logger's async context for synthetic sessions, not end-to-end production
correlation across detached workers or reconnects.
