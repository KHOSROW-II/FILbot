# GTUI: 3D terminal renderer prototype

GTUI attaches to the already-running FILbot Mineflayer session over a local Unix socket. It renders blocks sampled from the bot's loaded server world and sends movement/look controls back to that same bot. It does not create a second Minecraft connection.

## Current prototype

- Live voxel snapshots sampled from Mineflayer's loaded chunks around the bot, plus incremental block updates.
- A perspective camera with yaw and pitch.
- Per-subpixel ray casting through a voxel grid using 3D DDA traversal.
- A depth-correct nearest-block result for every ray.
- Face lighting, a sky gradient and distance fog.
- Two vertical perspective samples per terminal cell, encoded as Unicode
  half-block (`▀`) glyphs with truecolor foreground and background. Large
  terminal sizes use a reduced internal ray grid expanded to the full viewport.
- Live camera position/yaw/pitch taken from the Mineflayer bot entity. Movement is sent to Mineflayer controls; server movement and physics determine the resulting position.
- Latched keyboard movement (W/S set the forward axis, A/D set the strafe axis, X stops), so diagonal directions work even in terminals without key-release events.
- Keyboard-only camera control with the arrow keys, plus a viewport that fills the terminal dimensions. No mouse tracking or mouse capture is enabled.
- Adaptive internal sampling on large terminals to preserve the full-screen layout without unbounded ray-count growth.

## Run

Start FILbot in one terminal and wait for its spawn event:

    ./start --host HOST [--port PORT] [--username NAME]

Then, from the same repository checkout, attach GTUI in a second terminal:

    ./GTUI.sh

GTUI refuses to start when no live spawned FILbot session owns the local socket. Press X to stop movement, or Q/Esc to detach (the bridge releases all controls). Movement is intentionally latched because ordinary terminal input does not report physical key-release events: tap W and then A to keep moving diagonally, and press X to stop.

Controls:

- W: set forward; S: set backward; A: set left strafe; D: set right strafe. These directions stay active until changed; W then A produces a diagonal.
- X: stop all horizontal movement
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
- src/gtui/test-scene.js: deterministic procedural test world.
- src/gtui/index.js: TTY input, movement update and terminal frame loop.
- GTUI.sh: launcher.

The bridge is local-only and mode-restricted to the current user. It exposes only bot pose, health/food, a bounded block snapshot, block updates, and validated movement/look commands. It never exposes authentication passwords or server credentials. The world snapshot is bounded around the bot and refreshed after chunk changes or when the bot moves toward the edge of the current view.

## Rendering model

Each terminal cell uses two vertical camera-ray samples. The upper sample is
written as the foreground color and the lower sample as the background color
of the `▀` glyph. The renderer uses the real terminal aspect ratio; when the
viewport is too large for the ray budget, it lowers the internal sampling
resolution and expands the result to fill every terminal cell.

The 3D view is produced before any terminal glyph is chosen. Perspective
projection and voxel ray traversal determine which 3D block is visible at each
sample. The half-block glyph is only the final display encoding.

This first live milestone renders loaded blocks and follows the real bot. It does not yet render other entities, player skins, animated block-breaking, inventories, or all Minecraft UI elements. The terminal
window itself must be maximized by the desktop environment; GTUI uses all cells
reported by the active terminal and switches to its alternate screen buffer.