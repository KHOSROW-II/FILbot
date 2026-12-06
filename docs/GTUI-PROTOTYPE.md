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
- A virtual framebuffer sampled at two horizontal by four vertical pixels for
  each terminal cell, then encoded as Unicode half-block (`▀`) glyphs with truecolor foreground and background. Two vertical ray samples are used per terminal cell for a fourfold reduction in ray count compared with the initial eight-sample renderer.
- First-person movement, collision checks, gravity, jumping and camera controls.
- SGR mouse look with wheel input ignored, plus a viewport that fills the terminal dimensions.
- Adaptive internal sampling on large terminals to preserve the full-screen layout without unbounded ray-count growth.

## Run

From the repository root:

    ./GTUI.sh

Press H to hide or show the control hint.

Controls:

- W/A/S/D: move
- Space: jump
- R: sprint
- F: sneak
- Mouse movement: rotate the camera (in terminals supporting SGR mouse tracking)
- Arrow keys: rotate the camera
- Q or Escape: exit

## Architecture

- src/gtui/voxel-world.js: voxel storage, 3D DDA ray traversal and player collision.
- src/gtui/renderer.js: perspective camera rays, shading, fog and Braille encoding.
- src/gtui/test-scene.js: deterministic procedural test world.
- src/gtui/index.js: TTY input, movement update and terminal frame loop.
- GTUI.sh: launcher.

The renderer is deliberately separate from Mineflayer. The next integration step
is an adapter that exposes loaded Mineflayer blocks and the bot's position to
the voxel renderer, followed by routing GTUI input to Mineflayer controls. The
procedural scene remains useful as a renderer regression test.

## Rendering model

A terminal cell is treated as an 8-sample virtual pixel group. Eight camera rays
are cast for each cell. The two vertically sampled colors are mapped directly to the foreground and background of a Unicode half-block glyph. On large terminals, the internal ray grid is reduced and expanded to the full output size.

The 3D view is produced before any terminal glyph is chosen. Perspective
projection and voxel ray traversal determine which 3D block is visible at each
sample. The half-block glyph is only the final display encoding.

This first version still does not stream real server chunks, render entities,
animate block breaking, or reproduce the complete Minecraft client. The terminal
window itself must be maximized by the desktop environment; GTUI uses all cells
reported by the active terminal and switches to its alternate screen buffer.