# Structured diagnostics — work in progress

**Phase 8.2.3 is not complete.** The opt-in logger runs alongside, not instead of, existing `SessionLogger` and `MovementLogger`. Those legacy files do not use this logger's privacy policy, format, bounds or retention; they can contain server addresses, player references, kick reasons and other potentially sensitive data. Protect and review the entire log directory. Do not rely on this experimental logger as a complete audit trail.

Set `FILBOT_STRUCTURED_LOG_DIR` to an owner-controlled directory to enable it. For example:

```sh
FILBOT_STRUCTURED_LOG_DIR=./logs/structured ./start --host example.org
```

The server must still be explicitly allowed through `FILBOT_ALLOWED_SERVERS`. In the local dashboard, `logging status` reports active files, thresholds, queue depth/bytes, drops, last write, rotation count and last error; `logging level movement DEBUG` changes one running process's level. These commands are local operator commands, not player-chat commands. Subsystem thresholds and queue/size/retention bounds are configurable through the manager's constructor, but application configuration for them is not yet implemented. The default threshold is INFO.

Events are JSON Lines with UTC timestamp, severity, subsystem, stable event name, random application/session/trace/operation IDs where available, sequence, bounded context and a sanitized error. Severity is TRACE, DEBUG, INFO, WARN, ERROR or FATAL. AsyncLocalStorage carries a trace through the currently instrumented chat/provider and dashboard/memory-command paths. Follow requests and path updates use a shared movement trace. A new connection gets a new session ID; reconnect retains the application logger.

The manager has independent per-subsystem bounded queues and asynchronous files under `application/`, `minecraft/`, `ai/`, `storage/` and `administration/`. An individual file is created only when that subsystem emits an event. An overflow evicts an older lower-severity queued event when possible or drops the incoming event; drops are counted, and lost ERROR/FATAL events use a minimal stderr fallback. Write failures degrade only the logger and are visible in status. Shutdown attempts a five-second flush; the existing memory manager is closed first. This is an ordinary file-write flush, not a guarantee of disk durability.

Rotation occurs on the next write after the UTC day changes or the active file reaches 20 MiB or 10,000 events (constructor configurable), and compresses the previous content to an owner-only gzip in `archive/` asynchronously. Recognized archives older than 14 days are deleted during rotation. **Retention is not yet complete:** an inactive subsystem may not rotate or clean up, and active files left after crashes are not automatically removed. Each application uses uniquely named active files to avoid cross-process write collisions. Compression currently reads one bounded log file into memory. Rotation/cleanup behavior has not been validated on all filesystems; keep separate disk quotas and retention controls. No automatic cleanup may delete an active file.

The new event serializer uses a small allowlist of numeric, boolean and enumerated fields, and discards arbitrary text, unknown objects, chat, prompts and response bodies. Exception messages are replaced with `[redacted]`; only selected application filenames and line numbers are retained. This avoids relying on a regex to catch every secret but limits error diagnosis. IDs are random rather than usernames. This policy does **not** sanitize existing legacy log files, dashboard display, server logs, provider logs or external data. Do not send passwords or private data through chat. No verbose content logging is currently offered.

## Current investigation examples

- **Disconnect:** find `CONNECTION_ATTEMPT`, `CONNECTION_ACCEPTED`, `PLAYER_SPAWNED`, `CONNECTION_ERROR`, `CONNECTION_KICKED` and `CONNECTION_ENDED` in `minecraft/connection-<application-id>.jsonl`, filtered by session ID. Raw server address and kick/error text are intentionally omitted. Reconnect scheduling/delay and authenticated failure detail are not yet covered.
- **AI:** find `AI_REQUEST_QUEUED`, `AI_REQUEST_DISPATCHED`, `AI_REQUEST_RETRY_SCHEDULED`, `AI_REQUEST_CANCELLED_*`, `AI_REQUEST_PROVIDER_SETTLED`, `AI_USAGE_SETTLEMENT_FAILED`, and `AI_PROVIDER_CIRCUIT_OPEN` in `ai/requests-<application-id>.jsonl`. The provider registry also records `REQUEST_STARTED`, `REQUEST_COMPLETED` and `REQUEST_FAILED`. Provider, request category, safe lifecycle state, timing and reported token counts are recorded; prompts, responses, player names, API keys and request IDs are not. Model discovery (`/api/tags`) remains an operator-only non-generation call outside the request manager; some message-ignore and pre-conversation filtering reasons are not logged.
- **Movement:** join `FOLLOW_REQUESTED`, `PATH_UPDATED` and `GOAL_REACHED` by trace ID across `minecraft/movement-*` and `minecraft/pathfinding-*`. This does not yet capture all movement, cancellation, position, recovery or gameplay paths.
- **Database:** `INITIALIZATION_STARTED`, `INITIALIZATION_COMPLETED` and `INITIALIZATION_FAILED` appear in `storage/database-*`; `OPERATOR_REQUEST_STARTED`/`FINISHED` are in `storage/memory-*` and share a trace with the dashboard command. Transaction, mirror, recovery and per-operation commit outcomes are not yet instrumented.

## Remaining blockers before completion

Full application instrumentation (including storage worker, JSON mirror, gameplay, detailed chat/privacy and error lifecycle), trace coverage, configurable performance sampling, configuration exposure, complete retention/crash recovery, compression/rotation failure injection, bounded-shutdown failure injection and a thorough privacy audit of the legacy loggers remain outstanding. Existing tests use actual local files and a dashboard subprocess but do not prove live Minecraft, a real AI provider or power-loss behavior. Do not open a release PR or mark the phase complete until all acceptance criteria have been verified.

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

The range reader can combine the existing structured files and, when explicitly
requested, legacy session and movement files. It does **not** migrate writers or
provide a complete audit trail. The session and movement writers still create
unbounded files, and live follow is not yet implemented for this command.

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
setting does not yet configure application writers. `--include-legacy` opts in
to reading the older files. Legacy files may contain private or identifying
information. Human output omits context unless `--context` is specified; JSONL
includes stored context. Treat exported timelines as sensitive. Output files
are created exclusively and cannot be inside the source log root. The reader
never changes source files; `--help` lists implemented options.

Ranges use `[from, to)`. Timestamps must have an ISO offset unless an IANA
`--timezone` is supplied. Ambiguous fall-back times and nonexistent spring
forward times are rejected; use an explicit offset to disambiguate. Sources
must be individually timestamp-ordered: a clock rollback or corrupted order
fails the command rather than producing a misleading timeline. Malformed and
oversized lines are skipped and counted; incomplete final lines are reported.
Gzip files are streamed. The k-way merge limits itself to 256 files and bounded
line buffers; it does not silently scan beyond that cap. Diagnostics go to
stderr. Use `npm run --silent logs:range` for machine-readable stdout, so npm does not add its command banner. `logs:status` is an offline disk inventory, **not** live queue, drop or
write-error status; use local dashboard `logging status` for the opt-in logger.
