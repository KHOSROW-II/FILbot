<<<<<<< HEAD
# MCPTool Terminal Dashboard

A replacement `connect.js` with:
- Left pane: server chat messages.
- Right upper pane: bot/server state (connection, ping when exposed, player count, health, food, position, dimension, held item).
- Right lower pane: bot lifecycle and diagnostic logs.
- Bottom input: persistent command box.
- Command history with Up/Down.
- Escape releases movement; Ctrl+C exits.

## Important integration note

This ZIP is based on the public `zxcursed0/MCPTool` `src/scripts/connect.js` and `src/scripts/utils.js` interface. It replaces only `src/scripts/connect.js`; it does not overwrite `utils.js` or other MCPTool files.

The dashboard uses `blessed`. Existing MCPTool dependencies such as `mineflayer` remain provided by the project.

## Install on Ubuntu

From your MCPTool directory:

```bash
cd ~/MCPTool

# Backup the existing script
cp src/scripts/connect.js src/scripts/connect.js.backup

# Extract this ZIP somewhere, then copy its replacement script:
cp /path/to/mcptool-dashboard/src/scripts/connect.js src/scripts/connect.js

# Install the dashboard dependency in the MCPTool project
npm install blessed@^0.1.81

# Syntax check
node --check src/scripts/connect.js
```

If you extracted the ZIP into `~/Downloads/mcptool-dashboard`, the copy command is:

```bash
cp ~/Downloads/mcptool-dashboard/src/scripts/connect.js ~/MCPTool/src/scripts/connect.js
```

## Run

Use the same MCPTool launcher / Python wrapper you used before. Its Node arguments must remain:

```text
<host> <port> <username> <version> <spaces>
```

For a direct test from the MCPTool folder:

```bash
node src/scripts/connect.js mc.gameup.ir 25565 bahramBot 1.20.4 0
```

If your MCPTool wrapper launches the script automatically, use that wrapper instead of running the direct command.

## Commands in the bottom input

```text
chat cat11
cmd spawn
.move forward
.move left
stop
.players
.plugins
.file filename.txt
.help
.exit
```

- `chat cat11` sends `cat11` as a chat message.
- `cmd spawn` sends `/spawn`.
- Plain text without a command prefix is also sent as chat.
- `.move <direction>` toggles a movement key. `stop` releases all movement keys.
- `.plugins` only checks tab-completion suggestions. It cannot guarantee a complete plugin list.
- `.file` reads `MCPTool/files/<filename>` and sends non-empty lines with a delay.

## Network diagnostic

From the MCPTool folder:

```bash
node tools/diagnose.js mc.gameup.ir 25565
```

If you extracted the ZIP outside the repository, run it from the extracted folder:

```bash
node tools/diagnose.js mc.gameup.ir 25565
```

This tests DNS resolution and TCP reachability only. It does not attempt to bypass source-IP restrictions.

## Interpreting connection failures

- `ENOTFOUND`: DNS lookup failed.
- `ECONNREFUSED`: a TCP reject was received; it does not identify why.
- `ETIMEDOUT`: no TCP response before timeout; filtering, routing, or an offline service are all possible.
- `EHOSTUNREACH` / `ENETUNREACH`: routing or reachability problem.
- TCP connects, then Mineflayer receives `kicked`: the TCP path works; rejection happened later in the Minecraft/proxy/login path.

A client cannot change the source IP of a TCP connection merely by changing Mineflayer code. A server-side IP/ASN rule is enforced before or during network admission. For an owned server, compare a connection from the VPS with one from a home connection, then correlate timestamps with the network edge and Minecraft/proxy logs. A bot-side error alone cannot prove an ASN block.

## Limitations

- This version intentionally connects directly; it does not include proxy rotation or source-IP evasion.
- Status fields are limited to data Mineflayer actually exposes. It cannot magically read private server configuration, hidden plugin lists, or arbitrary server metrics.
- Chat event formatting is shown as plain text to keep the TUI stable.
- This package has syntax-checked JavaScript; a live login test against your server has not been performed here.


## Updated dashboard behavior

- The bottom-right panel records bot-originated actions and lifecycle/errors only. Other players joining/leaving refresh the status panel but do not create log entries.
- Log lines are compacted to one line and use short severity labels. Blessed uses the terminal's current cell font; it cannot assign a smaller font to only one panel. Change the terminal emulator font size to affect all panels, or use compact log output.
- Ctrl+C is handled by the Blessed screen, command textbox, and SIGINT/SIGTERM handlers. Shutdown releases movement controls, quits Mineflayer, and restores the terminal.
=======
# FILbot
>>>>>>> e96d35147a10bc39e39d772e7aac9b2dc9447fd0
