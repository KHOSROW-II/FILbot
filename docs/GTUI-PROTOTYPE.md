# GTUI: 3D terminal renderer prototype

GTUI attaches to the already-running FILbot Mineflayer session over a local Unix socket. It renders blocks sampled from the bot's loaded server world and sends movement/look controls back to that same bot. It does not create a second Minecraft connection.

## Current prototype

- Live voxel snapshots sampled from Mineflayer's loaded chunks around the bot, plus incremental block updates.
- Nearby players, mobs and other entities are projected into the view with short name labels.
- A perspective camera with yaw and pitch.
- Per-subpixel ray casting through a voxel grid using 3D DDA traversal.
- A depth-correct nearest-block result for every ray.
- Face lighting, a sky gradient and distance fog.
- Two vertical perspective samples per terminal cell, encoded as Unicode
  half-block (`▀`) glyphs with truecolor foreground and background. Large
  terminal sizes use a reduced internal ray grid expanded to the full viewport.
- Live camera position/yaw/pitch taken from the Mineflayer bot entity. Movement is sent to Mineflayer controls; server movement and physics determine the resulting position.
- On terminals with Kitty keyboard support, W/A/S/D are true held keys with independent press/release events, so simultaneous movement works. On legacy terminals, each W/A/S/D press produces a short single-direction pulse; diagonals are intentionally disabled there. X releases all controls immediately.
- Log and status widgets disable Blessed's automatic wrapping; each panel is wrapped manually against its own measured inner width, including wide Unicode characters.
- Keyboard-only camera control with the arrow keys, plus a viewport that fills the terminal dimensions. No mouse tracking or mouse capture is enabled.
- Adaptive internal sampling on large terminals to preserve the full-screen layout without unbounded ray-count growth.

## Run

Set `FILBOT_ALLOWED_SERVERS` to the exact server endpoint where you are permitted to use automation, then start FILbot in one terminal and wait for its spawn event:

    export FILBOT_ALLOWED_SERVERS="HOST:25565"
    ./start --host HOST [--port PORT] [--username NAME]

A server not listed in this allowlist is refused before FILbot connects.

Then, from the same repository checkout, attach GTUI in a second terminal:

    ./GTUI.sh

GTUI refuses to start when no live spawned FILbot session owns the local socket. Press X to stop movement immediately, or Q/Esc to detach (the bridge releases all controls). GTUI requests Kitty keyboard event reporting (press/repeat/release) where supported, and restores the terminal's previous keyboard mode on exit. On legacy terminals the renderer uses short movement pulses instead of pretending it can detect key-up events. Entity markers use P for players, M for mobs and e for other entities, followed by a short name label.

Controls:

- W/A/S/D: hold simultaneously when Kitty keyboard support is available; otherwise each key sends a short single-direction pulse.
- X: immediately release all movement controls
- Space: jump
- R: sprint
- F: sneak
- Arrow keys: smoothly rotate the camera while key-repeat events arrive (Left/Right turn; Up/Down look vertically)
- Mouse: not used; the terminal view is keyboard-controlled
- Q or Escape: exit

## Architecture

- src/gtui/voxel-world.js: voxel storage, 3D DDA ray traversal and player collision.
- src/gtui/renderer.js: perspective camera rays, adaptive sampling, shading,
  fog and Unicode half-block encoding.
- src/gtui/test-scene.js: deterministic offline test world, retained for renderer unit tests.
- src/gtui/index.js: live IPC client, key mapping, TTY input and terminal frame loop.
- src/gtui/input-map.js: explicit WASD-to-Mineflayer movement mapping.
- src/gtui/keyboard-input.js: Kitty keyboard event parser and legacy key pulse fallback.
- src/gtui/movement-controller.js: multi-key hold mode and single-axis pulse fallback.
- src/gtui/viewport.js: four-corner frustum interpolation and terminal-cell aspect correction.
- src/gtui/bot-bridge.js: local Unix socket server, Mineflayer block snapshots, state updates and validated controls.
- GTUI.sh: launcher.

The bridge is local-only and mode-restricted to the current user. It exposes only bot pose, health/food, a bounded block snapshot, block updates, and validated movement/look commands. It never exposes authentication passwords or server credentials. The world snapshot is bounded around the bot and refreshed after chunk changes or when the bot moves toward the edge of the current view.

## Rendering model

Each terminal cell uses two vertical camera-ray samples. The upper sample is
written as the foreground color and the lower sample as the background color
of the `▀` glyph. Standard terminal cells share one font size across the whole terminal; Blessed cannot change the font size for only one box. GTUI therefore uses compact labels and strict per-panel wrapping rather than fake smaller glyphs.

The renderer builds its view frustum from the four screen corners and interpolates a ray for each terminal pixel. It queries character-cell pixel dimensions via CSI 16 t to correct aspect ratio, with a 1:2 cell fallback when that query is unsupported. If a terminal does not answer, set `GTUI_CELL_ASPECT` to cell width divided by cell height (for example `GTUI_CELL_ASPECT=0.625 ./GTUI.sh`). It retains an 8192-sample ray budget for CPU frame-time control; terminal rendering is CPU-bound, not GPU accelerated.

The 3D view is produced before any terminal glyph is chosen. Perspective
projection and voxel ray traversal determine which 3D block is visible at each
sample. The half-block glyph is only the final display encoding.

This first live milestone renders loaded blocks and follows the real bot. It does not yet render other entities, player skins, animated block-breaking, inventories, or all Minecraft UI elements. The terminal
window itself must be maximized by the desktop environment; GTUI uses all cells
reported by the active terminal and switches to its alternate screen buffer.

## Persian chat display

The dashboard converts Persian/Arabic-script text to readable Finglish before rendering chat, logs and status rows. It uses common-word pronunciation overrides (for example `khoobi`, `mikham`, `khahesh`), contextual rules for `و`, `ی`, final `ه`, and the common `خوا` sequence, plus Arabic/Persian keyboard normalization. Latin usernames, commands, IDs and server text remain unchanged. This is a practical display romanizer rather than a formal linguistic transliteration; the raw Mineflayer message remains unchanged for authentication and protocol handling.


## Server-formatted chat and network diagnostics

The chat panel uses Mineflayer's `ChatMessage.toAnsi()` output to preserve colors and text styles sent by the server, then romanizes text spans without removing SGR formatting. Only safe SGR color/style sequences are accepted; other terminal control sequences are discarded. The logs and status panels remain plain text.

Dashboard panel updates are coalesced and only the recent render window is wrapped on each frame to reduce synchronous terminal work. The bot connection also records inbound packet/keep-alive timestamps and event-loop delay. When the protocol client reports a 30-second keep-alive timeout, the log now includes those measurements to distinguish a stalled local event loop from a stale server/network path; the timeout itself is not extended or suppressed.


## Terminal-safe Mineflayer errors

Mineflayer's built-in error logger is disabled with `hideErrors: true` and `logErrors: false`, because its default `console.log(error)` writes outside Blessed and corrupts the command-input row. The dashboard's own `bot.on('error')` handler remains enabled and reports network errors inside BOT EVENTS / LOGS. An `ECONNRESET` still means the TCP connection was reset; the UI fix does not claim to repair a remote/network reset.


## Dashboard clean command

Type `clean`, `.clean`, `clear` or `.clear` in COMMAND INPUT to clear the visible chat and BOT EVENTS / LOGS panels, reset command history, clear pending panel redraws, clear the terminal backing buffer and redraw all panel borders and live status. It does not disconnect the bot, reset authentication, delete session logs from disk, or erase world/server state.


## Clean, focus and panel rendering fix

The `clean` command no longer calls `input.focus()`: the submit handler has already restored input focus, and calling it again pushes the same textbox onto Blessed's focus history a second time. This could leave repeated focus entries and duplicate input reads on later submissions.

Panel content viewports are now plain non-scrollable boxes with no keyboard or mouse capture and no scrollbar. Their zero offsets rely on Blessed's own automatic border padding, so the content viewport starts exactly at the parent frame's inner edge. The command history and visible panels are cleared without creating a second focus entry.

Ctrl+C is handled at the Program keypress level, the focused input listener, raw stdin byte `0x03`, and SIGINT/SIGTERM. The shutdown guard makes multiple detections idempotent.
