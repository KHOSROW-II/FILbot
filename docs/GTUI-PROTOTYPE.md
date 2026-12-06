# GTUI: 3D terminal renderer prototype

GTUI is the first rendering experiment for FILbot. The goal is a genuine
first-person 3D voxel view represented by terminal glyphs, not a 2D map or a
decorative ASCII mock-up.

## Current prototype

- A procedural voxel scene with ground, trees, a gate, columns and stepped terrain.
- A perspective camera with yaw and pitch.
- Per-subpixel ray casting through a voxel grid using 3D DDA traversal.
- A depth-correct nearest-block result for every ray.
- Face lighting, a sky gradient and distance fog.
- Two vertical perspective samples per terminal cell, encoded as Unicode
  half-block (`▀`) glyphs with truecolor foreground and background. Large
  terminal sizes use a reduced internal ray grid expanded to the full viewport.
- First-person movement, collision checks, gravity, jumping and camera controls.
- Latched keyboard movement (W/S set the forward axis, A/D set the strafe axis, X stops), so diagonal directions work even in terminals without key-release events.
- Keyboard-only camera control with the arrow keys, plus a viewport that fills the terminal dimensions. No mouse tracking or mouse capture is enabled.
- Adaptive internal sampling on large terminals to preserve the full-screen layout without unbounded ray-count growth.

## Run

From the repository root:

    ./GTUI.sh

Press H to hide or show the control hint. Movement is intentionally latched because ordinary terminal input does not report physical key-release events: tap W and then A to keep moving diagonally, and press X to stop.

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

The renderer is deliberately separate from Mineflayer. The next integration step
is an adapter that exposes loaded Mineflayer blocks and the bot's position to
the voxel renderer, followed by routing GTUI input to Mineflayer controls. The
procedural scene remains useful as a renderer regression test.

## Rendering model

Each terminal cell uses two vertical camera-ray samples. The upper sample is
written as the foreground color and the lower sample as the background color
of the `▀` glyph. The renderer uses the real terminal aspect ratio; when the
viewport is too large for the ray budget, it lowers the internal sampling
resolution and expands the result to fill every terminal cell.

The 3D view is produced before any terminal glyph is chosen. Perspective
projection and voxel ray traversal determine which 3D block is visible at each
sample. The half-block glyph is only the final display encoding.

This first version still does not stream real server chunks, render entities,
animate block breaking, or reproduce the complete Minecraft client. The terminal
window itself must be maximized by the desktop environment; GTUI uses all cells
reported by the active terminal and switches to its alternate screen buffer.