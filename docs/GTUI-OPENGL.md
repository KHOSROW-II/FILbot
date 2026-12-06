# GTUI OpenGL engine

GTUI now has two separate front ends:

- `./GTUI.sh`: the legacy terminal renderer, retained as a fallback.
- `./GTUI-GL.sh`: the new SDL3 + OpenGL 3.3 Core desktop renderer.

## Hardware target

The engine requests an accelerated OpenGL 3.3 Core context. The renderer reports
the active GPU and OpenGL version on startup. It does not silently fall back to
a CPU software rasterizer if context creation fails.

The current renderer builds the demo voxel scene once, removes faces hidden by
adjacent blocks, uploads one static vertex buffer, and draws it as one batch.
The GPU performs projection, depth testing, directional lighting, and fog.
CPU work is limited to event handling, first-person movement/collision, building
the initial static mesh, and submitting the draw call.

This is deliberately conservative for legacy GPUs with 1 GB of VRAM. It avoids
large texture atlases, per-pixel CPU ray casting, and one draw call per block.

## Install on Ubuntu 26.04

```bash
sudo apt update
sudo apt install build-essential cmake pkg-config libsdl3-dev libgl-dev
```

Build and launch:

```bash
./GTUI-GL.sh
```

The launcher explicitly selects a native Linux C++ compiler. This prevents a
global Android NDK `CXX` setting from accidentally making the desktop renderer
a cross-compiled Android binary. To select a different native compiler:

```bash
GTUI_CXX_COMPILER=/usr/bin/clang++ ./GTUI-GL.sh --windowed
```

The launcher also clears an existing CMake build cache if its compiler differs
from the selected native compiler.

The desktop window opens fullscreen by default. Start windowed:

```bash
./GTUI-GL.sh --windowed
```

Toggle fullscreen at runtime with F11.

## Controls

- W/A/S/D: move
- Mouse: first-person camera look using SDL relative mouse mode
- Space: jump
- Left Shift: sprint
- Left Ctrl: sneak
- F11: toggle fullscreen
- Escape: release mouse; press Escape again to quit
- Left click: recapture the mouse
- Q: quit

The camera uses relative mouse deltas. There is no mouse-wheel zoom and no
field-of-view change while looking around. The default field of view is fixed
at 70 degrees.

## Current milestone boundary

SDL3 is resolved using its CMake config package when present, with a fallback
to the `sdl3` pkg-config module for distributions that only provide that
metadata path.

This is the first native graphics milestone, not yet a live Minecraft viewer.
It renders a procedural voxel test scene to validate the SDL window, relative
mouse input, camera, OpenGL context, GPU mesh upload, depth buffer, and shader
pipeline. It does not yet read Mineflayer chunks, entities, block updates, or
player state.

## Planned integration boundary

The native renderer will remain separate from Mineflayer. The next integration
step is a versioned local IPC stream (Unix domain socket on Linux) where the
Node.js process publishes player state, chunk mesh updates, entities, and block
changes. The renderer will own GPU resources and consume compact chunk updates;
it will not move Minecraft protocol handling into C++.

The intended data flow is:

```text
Minecraft server
      |
  Mineflayer (Node.js)
      |  versioned local IPC
      v
GTUI native client (C++ / SDL3)
      |
  chunk mesh buffers + shaders
      v
AMD GPU / OpenGL
```

The terminal renderer and Mineflayer dashboard remain available while the
native client is developed. The existing `./start ...` dashboard can connect
and control Mineflayer without a desktop game window, but it is not yet the
same as a visual terminal Minecraft client. The procedural `./GTUI.sh`
renderer is also still offline. A live terminal terrain view with continuous
movement keys is planned as a separate backend, so headless Linux users will
not need to install or start a desktop GUI.
