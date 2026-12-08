# Vanilla Client Behavior Runtime

## Goal

FILbot should behave consistently with a normal Minecraft client across the protocol lifecycle, world simulation, movement and interactions. The implementation must be version-aware and should use Mineflayer's existing protocol and physics code wherever that code already models vanilla behavior. Custom code is added only for observable gaps, not to create a second competing physics engine.

This is a general client-compatibility effort. It is not coupled to a particular anti-bot plugin or server implementation.

## Server authorization scope

FILbot and its DNS/TCP diagnostic refuse to contact servers outside the operator-maintained `FILBOT_ALLOWED_SERVERS` exact-host/port allowlist. An unset list denies all outbound Minecraft server connections. The allowlist is not evidence of permission; operators must only add servers where automation is permitted. FILbot does not disguise automation or bypass server restrictions.

## Current dependency baseline

The committed lockfile currently resolves:

- Mineflayer 4.39.0
- minecraft-protocol 1.68.0
- prismarine-physics 1.11.1
- prismarine-world 3.7.0
- prismarine-entity 2.6.0

Use npm ci for repeatable comparisons. A dependency update can change packet names, protocol-state handling or physics behavior and should be tested as a separate change.

## Native Mineflayer behavior

The Mineflayer 4.39.0 source already contains important client-side behavior:

- A 50 ms physics loop backed by prismarine-physics.
- Simulation against the loaded world and block data before updating movement.
- Server position/rotation handling, teleport confirmation and the required position response.
- Periodic position/flying updates and movement/look packet selection.
- Physics suspension during login, death, respawn, mounting and configuration transitions, with reactivation after the server's position update.
- Version-dependent packet handling, including configuration-state and newer player-input behavior.

Relevant upstream implementation: PrismarineJS/mineflayer, tag 4.39.0, especially lib/plugins/physics.js, lib/plugins/game.js and lib/plugins/health.js.

Therefore the initial implementation explicitly enables Mineflayer physics (physicsEnabled: true, maxCatchupTicks: 4) and measures its behavior. It does not replace the physics engine or inject fabricated movement packets.

## Runtime diagnostics in FILbot

src/behavior/vanilla-client.js attaches to the Mineflayer bot and its protocol client. It records:

- Protocol state transitions and Mineflayer lifecycle events.
- Inbound packet names from the protocol client's packet event.
- Outbound packet names by observing calls to the protocol client's write method.
- Physics tick counts, movement/forced-movement counts, position, velocity, ground state and whether a block is available at the sampled position.
- A bounded recent event trace.

Every inbound and outbound packet name is now streamed to a per-session JSONL file, along with protocol state, elapsed time, lifecycle events, socket lifecycle, physics samples, kick/error details and session metadata. Packet payloads, chat contents, authentication values and player-specific data are not stored. The in-memory ring buffer remains bounded; the file log preserves the full session timeline.

Use .behavior to print the summary and .behavior trace 30 to show a longer recent event sequence. Each connection creates a private file under `logs/session-<timestamp>.jsonl` (directory mode 0700, file mode 0600). The dashboard prints the relative file path at startup. JSONL entries have UTC timestamps and monotonically increasing sequence numbers, so they can be sorted and diffed. The logger records packet names plus a bounded structural summary of parsed fields: field names, scalar numeric/boolean values, array/object shapes, string lengths, and binary lengths. Only a small allowlist of non-secret protocol identifiers (channel, locale, brand, dimension) retains string values. Text, chat, credentials, tokens, signatures, profiles and binary payload contents are excluded. Outbound entries represent calls into the protocol client's write method, not proof that the remote server received the packet. Inbound entries represent decoded packet events emitted by minecraft-protocol, not raw socket frames.

When a session closes, a final summary record is written before the end record. It contains elapsed duration, inbound/outbound totals, top packet names, event-kind counts and the last 12 packet events. This makes the failure phase and packet timeline easier to inspect without retaining raw packet bodies.

The instrumentation uses Mineflayer's internal _client object because the public API does not expose a complete packet lifecycle trace. This is intentionally isolated in one module and should be revalidated when Mineflayer is upgraded.

## Implementation stages

### Stage 1 — Baseline visibility

Completed in this branch:

- Explicitly enable Mineflayer's native physics engine.
- Observe protocol-state transitions and inbound/outbound packet names.
- Measure physics activity and world availability.
- Add an in-terminal diagnostic command.
- Add unit tests for event ordering, counters, bounded history and cleanup.

### Stage 2 — Differential client harness

Next:

1. Run FILbot and a standard Java client against the same controlled test server and protocol version.
2. Collect equivalent, payload-redacted packet timelines and server-side event logs.
3. Align traces by connection phase and compare ordering, missing packets and timing ranges.
4. Save reproducible fixtures for protocol transitions and movement cases.

The reference client must be an ordinary, unmodified client. Tests should use a server and accounts controlled by the operator.

### Stage 3 — Physics and world parity

Compare Mineflayer's simulated position, velocity, collision and ground state against the reference client in repeatable worlds. Cover unloaded chunks, partial block shapes, slopes, fluids, knockback, status effects, teleportation and dimension changes.

Only implement custom calculations when a measured mismatch exists. Custom logic must be version-aware and covered by deterministic tests.

### Stage 4 — Interaction and vehicle parity

Compare ordinary interaction sequences, inventory changes, item use, player input, vehicles, death/respawn, and world transitions. Use Mineflayer's public methods first; isolate any protocol-specific adapter code behind version checks.

### Stage 5 — Versioned compatibility

Keep protocol differences explicit. Do not assume packet order, packet availability or physics constants are identical across Minecraft versions. Each supported version should have a compatibility test set.

## Movement and physics audit (Java 1.20.4 target)

The audited target is Minecraft Java 1.20.4 (protocol 765, data version 3700). The historical movement trace does not identify the version negotiated by that session, so these findings must not be applied to the trace as if its version were known.

- Pathfinder 2.4.5's `fullStop()` previously zeroed horizontal velocity and could recenter the local entity position. FILbot applies a version-pinned patch during dependency installation and before tests, so stop and completed static or dynamic goals clear Pathfinder controls without taking over position or velocity. Dynamic follow goals stay active after controls are cleared; Mineflayer/prismarine-physics remain the owners of physics state.
- Mineflayer 4.39.0's remote `Entity.onGround` is initialized to `true` and is not updated by the remote entity-movement handlers. Follow-flight inference therefore treats it as unreliable and uses support-block sampling plus a sustained-airborne heuristic. Java does not expose another player's Creative flight ability as a direct flag; the heuristic can still confuse a long fall with flight and is not evidence of vanilla equivalence. For this reason, heuristic flight mirroring is disabled by default; only explicitly opt in with `--allow-creative-follow-flight` or `FILBOT_MIRROR_CREATIVE_FLIGHT=true` after server-specific validation.
- A flight toggle now sends a serverbound request without changing the local physics entity. Mineflayer physics follows the clientbound abilities state; follow steering waits for that state before using flight controls and records pending/rejected requests.
- Follow, manual movement, and GTUI controls are suspended across mount, death/respawn, and configuration transitions. After a suspension, movement resumes only after Mineflayer applies a position update in Play. Configuration-phase control releases are deferred so Play-only entity-action packets are not written in the wrong protocol state.
- For 1.20.4, `sendsClientTickEndPacket` is unsupported; the tick-end adapter remains feature-gated and sends no such packet.

A local protocol-peer integration test exercises the 1.20.4 handshake, teleport confirmation and abilities request/response. The peer is a test harness, not a vanilla server. No official-client differential run or live vanilla-server equivalence claim is made.

## Current limitations

Stage 1 is observability, not a full Java-client emulator. A Mineflayer bot does not reproduce every detail of the official client, its user input, rendering, resource loading, brand identity or every optional packet. The current trace cannot by itself prove why a server rejected a connection. A controlled comparison and server-side logs are required before attributing a failure to a specific packet or physics behavior.

Do not add random delays, random movement, fabricated packet sequences or client-brand impersonation as substitutes for protocol correctness.


## Deep protocol diagnostics

The deep diagnostics branch adds packet-shape summaries to the existing packet-name timeline. For each decoded inbound packet and each outbound write call, the JSONL event includes a bounded schema-like view of field names and types. Numeric and boolean fields remain visible; arbitrary strings are represented by their length. Only protocol identifier fields such as `channel`, `locale`, `brand`, `dimension` and bounded player `username` values retain their value; credentials, signatures and binary payloads remain redacted. The runtime also compares the `login_start` username with the username returned in the Login `success` packet and emits `diagnostic/login_username_mismatch` when they differ beyond case, which can reveal proxy-side name rewriting without changing client behavior. Binary values are represented by byte length only.

Interpret packet direction carefully: outbound means Mineflayer called `client.write()`; it does not prove successful delivery to the server. Inbound means minecraft-protocol emitted a decoded packet event. The instrumentation does not capture raw TCP frames, packet bodies, chat text or authentication material.

A final `kind: "summary"` JSONL record is written at shutdown. It reports packet totals and top packet names by direction, event-kind counts, session duration and the final 12 packet events. Compare sessions using the same server, Minecraft version, account state and network path. A single trace can identify where behavior diverges, but without server-side logs it cannot establish the server's internal rejection rule.


## Play-phase rejection diagnostics

The runtime marks the first transition into the Play protocol state and measures the time until a server kick. If a `kick_disconnect` arrives in Play, it writes a `diagnostic/play_window_summary` event containing elapsed time, inbound/outbound packet counts and top packet names observed during that window, plus whether common world-initialization packets (`login`, `respawn`, `position`, `update_view_position`, or `chunk_data`) were observed.

This summary is intended to distinguish rejection before world initialization from rejection after the client begins receiving world state. It does not infer the server's verification rule. Arbitrary kick-message text is no longer persisted by the behavior monitor; the component structure is summarized with text values redacted.

## Disconnect-reason diagnostics

For inbound protocol packets named `disconnect` or `kick_disconnect`, and for Mineflayer's `kicked` lifecycle event, the JSONL trace now includes a `disconnectReason` object. It extracts readable Minecraft text components (including nested `extra` and `with` components, JSON-encoded components, and typed NBT `compound`/`list`/`string` wrappers emitted by minecraft-protocol), records the text length, and caps retained text at 2,000 characters. The component structure is also summarized with the existing redaction rules.

This makes server-provided rejection messages visible for diagnosis, including disconnects during Login before the client reaches Configuration or Play. The trace still does not store passwords, access tokens, signatures, cookies, or binary packet bodies. Treat server-provided reason text as potentially sensitive: it is written to the local session log, whose directory and file permissions are restricted by the logger.
