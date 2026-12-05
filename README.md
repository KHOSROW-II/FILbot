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
./start --host HOST [--port PORT] [--username NAME] [--version VERSION] [--spaces N] [--auto-auth]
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
| `--spaces` | `0` | Compatibility argument retained for the original launcher |\n| `--auto-auth` | off | Automatically responds to common `/login` and `/register` prompts; generates and stores a random password when registration is requested |\n| `--auto-login` | off | Alias for `--auto-auth` |
| `--check` | — | Check Node.js, dependencies, and Minecraft data without connecting |
| `--diagnose` | — | Run DNS and TCP reachability checks only |
| `--help` | — | Show usage |

Enable automatic authentication with:\n\n```bash\n./start --host mc.example.net --username FILbot --auto-auth\n```\n\nWhen the server asks for registration, FILbot generates an 8–16 character password and stores the username, server, password, and status in `auth-data.json`. When the server asks for login and a saved password exists, it sends `/login`. The file is local, excluded from Git, and restricted to owner read/write permissions where supported. Passwords are stored in plaintext so the bot can reuse them; protect this file and do not share it.\n\nAutomatic detection depends on the authentication plugin's chat messages and the common `/login` and `/register` command syntax. If an account is already registered but no password is saved, FILbot reports that it cannot log in automatically; it does not guess or reset the password.\n\nThe legacy positional form is also supported:

```bash
./start mc.example.net 25565 FILbot 1.20.4 0
```

## Dashboard commands

- `chat <message>` — send a public chat message.
- `cmd <command>` — send a server command (a leading slash is added).
- `.move <direction>` — toggle forward/back/left/right/jump/sprint/sneak.
- `stop` — release all movement controls.
- `.players` — show players currently known to Mineflayer.
- `.plugins` — query tab-completion suggestions; this is not a guaranteed plugin list.
- `.file <filename>` — send non-empty lines from `files/<filename>` with a delay.
- `.help` — show commands.
- `.exit` — disconnect and exit.

Plain text is sent as public chat. Escape stops movement; Ctrl+C disconnects and exits.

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
