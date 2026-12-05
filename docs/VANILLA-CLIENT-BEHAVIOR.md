# Vanilla Client Behavior Runtime

## Goal

FILbot should behave consistently with a normal Minecraft client across the protocol lifecycle, world simulation, movement and interactions. The implementation must be version-aware and should use Mineflayer's existing protocol and physics code wherever that code already models vanilla behavior. Custom code is added only for observable gaps, not to create a second competing physics engine.

This is a general client-compatibility effort. It is not coupled to a particular anti-bot plugin or server implementation.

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

Use .behavior to print the summary and .behavior trace 30 to show a longer recent event sequence. Each connection creates a private file under `logs/session-<timestamp>.jsonl` (directory mode 0700, file mode 0600). The dashboard prints the relative file path at startup. JSONL entries have UTC timestamps and monotonically increasing sequence numbers, so they can be sorted and diffed. The logger intentionally records packet names and safe metadata, never raw packet bodies.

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

## Current limitations

Stage 1 is observability, not a full Java-client emulator. A Mineflayer bot does not reproduce every detail of the official client, its user input, rendering, resource loading, brand identity or every optional packet. The current trace cannot by itself prove why a server rejected a connection. A controlled comparison and server-side logs are required before attributing a failure to a specific packet or physics behavior.

Do not add random delays, random movement, fabricated packet sequences or client-brand impersonation as substitutes for protocol correctness.
