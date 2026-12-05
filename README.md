# FILbot

FILbot is a Mineflayer-based Minecraft bot with a Blessed terminal dashboard.

## Requirements

- Linux or macOS (the installer uses Bash).
- Internet access for the first installation.
- Node.js 22 or newer. The installer can install Node.js 22 through NVM when the available Node.js is too old.
- A Minecraft Java server and a username accepted by that server.

## Quick start

Clone the repository, enter it, and run the installer:

```bash
git clone https://github.com/KHOSROW-II/FILbot.git
cd FILbot
npm run setup
```

Then start the bot:

```bash
./start --host mc.example.net --port 25565 --username FILbot --version 1.20.4
```

The installer (run with `npm run setup` or `bash ./install.sh`):
1. Checks the operating system and required commands.
2. Selects Node.js 22 or installs it with the pinned NVM installer if needed.
3. Installs the dependencies declared in `package.json`.
4. Checks JavaScript syntax and verifies that the installed Mineflayer data supports the requested Minecraft version (the default check is 1.20.4).
5. Makes the `start` launcher executable.

The installer does not configure or bypass server-side access controls.

## Launcher flags

```text
./start --host HOST [--port PORT] [--username NAME] [--version VERSION] [--spaces N] [--auto-auth [N]] [--key-control]
./start --help
./start --check
./start --diagnose [--host HOST] [--port PORT]
```

| Flag | Default | Description |
|---|---|---|
| `--host` | required | Minecraft server hostname or IP |
| `--port` | `25565` | Minecraft server port |
| `--username` | `FILbot` | Bot username |
| `--version` | `1.20.4` | Minecraft Java protocol version |
| `--spaces` | `0` | Compatibility argument retained for the original launcher |
| `--auto-auth [N]` | off; N defaults to `2` | Auto-login with a saved password or register with N copies of the generated password (`1`–`10`); e.g. `/register pass pass` |
| `--auto-login [N]` | off; N defaults to `2` | Alias for `--auto-auth` |
| `--key-control` | off | Enable WASD/Space movement when the command input is empty; press F6 to toggle keyboard movement mode |
| `--check` | — | Check Node.js, dependencies, and Minecraft data without connecting |
| `--diagnose` | — | Run DNS and TCP reachability checks only |
| `--help` | — | Show usage |

Enable automatic authentication with:

```bash
./start --host mc.example.net --username FILbot --auto-auth 2 --key-control
```

When the server asks for registration, FILbot generates an 8–12 character password and sends `/register <password>` by default; `--auto-auth 2` sends `/register <password> <password>`, while `--auto-auth 1` sends one password argument. Counts from 1 to 10 are accepted. If the JSON record already marks the account as registered and stores a password, the bot prefers `/login <password>` rather than registering again. Credentials are stored with the username, server, and status in `auth-data.json`. The file is local, excluded from Git, and restricted to owner read/write permissions where supported. Passwords are stored in plaintext so the bot can reuse them; protect this file and do not share it.

Automatic detection depends on the authentication plugin's chat messages and the common `/login` and `/register` command syntax. The command words can be customized with `FILBOT_LOGIN_COMMAND` and `FILBOT_REGISTER_COMMAND` environment variables. If an account is already registered but no password is saved, FILbot reports that it cannot log in automatically; it does not guess or reset the password.

The legacy positional form is also supported:

```bash
./start mc.example.net 25565 FILbot 1.20.4 0
```

## Dashboard commands

- `chat <message>` — send a public chat message.
- `cmd <command>` — send a server command (a leading slash is added).
- `.move <direction>` — toggle forward/back/left/right/jump/sprint/sneak.
- `.keycontroll [on|off]` — toggle keyboard movement with WASD and Space; F6 is also available.
- `stop` — release all movement controls.
- `.players` — show players currently known to Mineflayer.
- `.follow <player>` — follow a currently visible player using simple steering (not obstacle-aware pathfinding).
- `.unfollow` — stop following.
- `.item <name> [count] [slot]` — put an item into a slot in Creative mode; default slot is 36 (first hotbar slot).
- `.plugins` — query tab-completion suggestions; this is not a guaranteed plugin list.
- `.file <filename>` — send non-empty lines from `files/<filename>` with a delay.
- `.help` — show commands.
- `.exit` — disconnect and exit.

Plain text is sent as public chat. Escape stops movement; Ctrl+C disconnects and exits. With `--key-control`, WASD and Space toggle movement while the input box is empty; F6 toggles keyboard movement mode so you can type freely. Tab completes local dashboard commands, and after `cmd /` it requests server command suggestions. Repeated Tab cycles through returned matches. Up/Down navigate command history.

## Network diagnostic

```bash
./start --diagnose --host mc.example.net --port 25565
```

This checks DNS resolution and TCP reachability only. A successful TCP connection does not prove that Minecraft login will succeed. It does not attempt proxy rotation, source-IP evasion, or bypassing server restrictions.

## Updating

```bash
git pull --ff-only
npm install
```

## Troubleshooting

- **Unsupported protocol version:** run `./start --check`, then `npm install`. Confirm that the selected version is supported by the installed Mineflayer/minecraft-data packages.
- **Node.js engine warning:** use Node.js 22 or newer. Run `bash ./install.sh` again; it will select the project Node version when NVM is installed.
- **Permission denied for ./start:** run `chmod +x start` or rerun the installer with `bash ./install.sh`.
- **Connection timeout/refused:** verify the hostname, port, server status, routing, and server-side network rules.

## Project structure

```text
FILbot/
├── install.sh
├── start
├── package.json
├── .nvmrc
├── src/scripts/connect.js
├── tools/diagnose.js
└── files/
```
