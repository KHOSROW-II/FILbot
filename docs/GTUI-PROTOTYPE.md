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
- Renewable movement leases: each W/A/S/D key-repeat renews that bot control briefly; it releases automatically after key-repeat stops. X releases all controls immediately, and diagonal movement works when the terminal reports both keys.
- Keyboard-only camera control with the arrow keys, plus a viewport that fills the terminal dimensions. No mouse tracking or mouse capture is enabled.
- Adaptive internal sampling on large terminals to preserve the full-screen layout without unbounded ray-count growth.

## Run

Start FILbot in one terminal and wait for its spawn event:

    ./start --host HOST [--port PORT] [--username NAME]

Then, from the same repository checkout, attach GTUI in a second terminal:

    ./GTUI.sh

GTUI refuses to start when no live spawned FILbot session owns the local socket. Press X to stop movement immediately, or Q/Esc to detach (the bridge releases all controls). The terminal does not provide key-up events, so each movement key-repeat renews a 1000 ms control lease; after repeats stop, movement expires automatically. Entity markers use P for players, M for mobs and e for other entities, followed by a short name label.

Controls:

- W/A/S/D: move the live bot; key-repeat renews a short control lease, allowing diagonals when both keys repeat.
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
- src/gtui/bot-bridge.js: local Unix socket server, Mineflayer block snapshots, state updates and validated controls.
- GTUI.sh: launcher.

The bridge is local-only and mode-restricted to the current user. It exposes only bot pose, health/food, a bounded block snapshot, block updates, and validated movement/look commands. It never exposes authentication passwords or server credentials. The world snapshot is bounded around the bot and refreshed after chunk changes or when the bot moves toward the edge of the current view.

## Rendering model

Each terminal cell uses two vertical camera-ray samples. The upper sample is
written as the foreground color and the lower sample as the background color
of the `▀` glyph. The renderer uses the real terminal aspect ratio and an 8192-sample ray budget for more detail. It still reduces sampling on very large terminals to protect CPU frame time; terminal rendering is CPU-bound, not GPU accelerated.

The 3D view is produced before any terminal glyph is chosen. Perspective
projection and voxel ray traversal determine which 3D block is visible at each
sample. The half-block glyph is only the final display encoding.

This first live milestone renders loaded blocks and follows the real bot. It does not yet render other entities, player skins, animated block-breaking, inventories, or all Minecraft UI elements. The terminal
window itself must be maximized by the desktop environment; GTUI uses all cells
reported by the active terminal and switches to its alternate screen buffer.