# Structured diagnostics — work in progress

**Phase 8.2.3 is not complete.** Logging is enabled by default and the session and movement adapters now route through the shared structured logger, with bounded file size and event count. The segment naming and recovery model, live follow, full producer instrumentation, and further long-history validation still require work. Historical legacy files retain their original privacy risks; they may contain server addresses, player references, kick reasons and other sensitive data. Protect and review the entire log directory. Do not rely on this logger as a complete audit trail.

Logging defaults to `./logs`. Set `FILBOT_LOG_ROOT` to an owner-controlled directory; it takes precedence over the legacy `FILBOT_STRUCTURED_LOG_DIR`. For example:

```sh
FILBOT_LOG_ROOT=./logs ./start --host example.org
```

The server must still be explicitly allowed through `FILBOT_ALLOWED_SERVERS`. In the local dashboard, `logging status` reports active files, thresholds, queue depth/bytes, drops, last write, rotation count and last error; `logging level movement DEBUG` changes one running process's level. These commands are local operator commands, not player-chat commands. The default level and queue/size/count/retention bounds can be configured with the documented `FILBOT_LOG_*` environment variables in `.env.example`. The default threshold is INFO.

Events are JSON Lines with UTC timestamp, severity, subsystem, stable event name, random application/session/trace/operation IDs where available, sequence, bounded context and a sanitized error. Severity is TRACE, DEBUG, INFO, WARN, ERROR or FATAL. AsyncLocalStorage carries a trace through the currently instrumented chat/provider and dashboard/memory-command paths. Follow requests and path updates use a shared movement trace. A new connection gets a new session ID; reconnect retains the application logger.

The manager has independent per-subsystem bounded queues and asynchronous files under `application/`, `minecraft/`, `ai/`, `gameplay/`, `storage/`, `administration/` and `security/`. An individual file is created only when that subsystem emits an event. Queues of at least four events reserve a small portion of event and byte capacity for ERROR/FATAL. An overflow evicts an older lower-severity queued event when possible or drops the incoming event; drops are counted, and lost ERROR/FATAL events use a minimal stderr fallback. Write failures degrade only the logger and are visible in status. Shutdown attempts a five-second flush; the existing memory manager is closed first. This is an ordinary file-write flush, not a guarantee of disk durability.

Rotation occurs on the next write after the UTC day changes or the active file reaches the configured byte or event limit (application defaults 10 MiB or 10,000 events). Compression streams into an owner-only temporary gzip and publishes it without overwriting an archive before truncating the original. Each subsystem has its own bounded queue and file. This is not yet the requested immutable segmented-file architecture: compression still blocks that subsystem's writer, a crash between publishing an archive and truncating its source can produce duplicates, and interrupted segment recovery is not implemented. Existing active files from crashed applications are left untouched. Retention of recognized archives now runs on startup and periodically (application default 30 days); it does not scan historical legacy archive layouts. No power-loss guarantees are claimed.

The event serializer uses an allowlist of numeric, boolean and enumerated fields; movement records also use a bounded nested schema. Arbitrary text, unknown objects, chat, prompts and response bodies are discarded. Exception messages are replaced with `[redacted]`; only selected application filenames and line numbers are retained. This avoids relying on a regex to catch every secret but limits error diagnosis. IDs are random rather than usernames. This policy does **not** sanitize existing legacy log files, dashboard display, server logs, provider logs or external data. Do not send passwords or private data through chat. No verbose content logging is currently offered.

## Current investigation examples

- **Disconnect:** find `CONNECTION_ATTEMPT`, `CONNECTION_ACCEPTED`, `PLAYER_SPAWNED`, `CONNECTION_ERROR`, `CONNECTION_KICKED` and `CONNECTION_ENDED` in `minecraft/connection/connection-<application-id>.jsonl`, filtered by session ID. Raw server address and kick/error text are intentionally omitted. Reconnect scheduling/delay and authenticated failure detail are not yet covered.
- **AI:** find `AI_REQUEST_QUEUED`, `AI_REQUEST_DISPATCHED`, `AI_REQUEST_RETRY_SCHEDULED`, `AI_REQUEST_CANCELLED_*`, `AI_REQUEST_PROVIDER_SETTLED`, `AI_USAGE_SETTLEMENT_FAILED`, and `AI_PROVIDER_CIRCUIT_OPEN` in `ai/requests/ai-<application-id>.jsonl`. The provider registry also records `REQUEST_STARTED`, `REQUEST_COMPLETED` and `REQUEST_FAILED`. Provider, request category, safe lifecycle state, timing and reported token counts are recorded; prompts, responses, player names, API keys and request IDs are not. Model discovery (`/api/tags`) remains an operator-only non-generation call outside the request manager; some message-ignore and pre-conversation filtering reasons are not logged.
- **Movement:** join `FOLLOW_REQUESTED`, `PATH_UPDATED` and `GOAL_REACHED` by trace ID across `gameplay/movement/` and `gameplay/pathfinding/`. This does not yet capture all movement, cancellation, position, recovery or gameplay paths.
- **Database:** `INITIALIZATION_STARTED`, `INITIALIZATION_COMPLETED` and `INITIALIZATION_FAILED` appear in `storage/database-*`; `OPERATOR_REQUEST_STARTED`/`FINISHED` are in `storage/memory-*` and share a trace with the dashboard command. Transaction, mirror, recovery and per-operation commit outcomes are not yet instrumented.

## Remaining blockers before completion

Full application instrumentation (including storage worker, JSON mirror, gameplay, detailed chat/privacy and error lifecycle), trace coverage, configurable performance sampling, configuration exposure, complete retention/crash recovery, compression/rotation failure injection, bounded-shutdown failure injection and a thorough privacy audit of all remaining diagnostic producers remain outstanding. Existing tests use actual local files and a dashboard subprocess but do not prove live Minecraft, a real AI provider or power-loss behavior. Do not open a release PR or mark the phase complete until all acceptance criteria have been verified.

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
Gzip files are streamed. The k-way merge uses up to 32 input streams and secure
temporary merge files outside the log root; the default discovery cap is 16,384
files, configurable with `FILBOT_LOG_MAX_ARCHIVE_FILES` up to 100,000. The reader
fails explicitly rather than silently omitting files. Diagnostics go to
stderr. Use `npm run --silent logs:range` for machine-readable stdout, so npm does not add its command banner. `logs:status` is an offline disk inventory, **not** live queue, drop or
write-error status; use local dashboard `logging status` for the running logger.
