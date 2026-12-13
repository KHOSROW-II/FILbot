# Web dashboard: multiple bots and Packet Lab

The authenticated Web Control Dashboard adds two operator workspaces:

- **Bot sessions** in the sidebar: keep the primary FILbot process and add up to seven additional processes. Select a row to route status, chat, logs and operator commands to that bot. Each extra bot has a separate Mineflayer process, a persistent per-server/per-username private auth store under `data/fleet/`, and an isolated structured-log directory. Removing and re-adding the same bot identity reuses its auth store.
- **Packet Lab**: choose a protocol packet name, provide its JSON object body, set the approximate byte budget per second and packet count per second, then send once or start/stop a repeating sender.

## Adding a bot

The bot form accepts a Minecraft host, port, username, version, auto-auth attempt count, optional force-auth mode, and additional agent flags. A server must be explicitly present in `FILBOT_ALLOWED_SERVERS`; the manager checks the exact normalized host and port before starting a process.

Examples of agent flags:

```text
--profile man --chat-mode ai --ai-provider ollama --ai-model qwen2.5:7b --ai-base-url http://127.0.0.1:11434 --social-mode off
```

Only recognized agent options are accepted. Values may be quoted; they are parsed as arguments and never passed through a shell. When AI chat is enabled, `--ai-model` and `--ai-base-url` must be available either from the inherited environment or from the flags supplied here. `--auth-password` is not accepted as an extra flag. When auto-auth and force-auth are enabled, a configured `FILBOT_AUTH_PASSWORD` from the parent deployment environment may be inherited by the child process. No password is shown in the browser.

The primary process keeps its current settings. Extra bots inherit the deployment environment, but can override supported agent options in the form. They do not start their own dashboard or terminal UI. Chat, logs, status and operator commands are routed independently. The deeper Tools, AI-context, Code tools, Files, Logs and Backups pages remain attached to the primary process.

## Packet Lab

The sender calls Mineflayer's protocol client's `write(packetName, payload)` method while the selected bot is in Minecraft `play` state. The protocol serializer still validates the packet name and its version-specific fields and performs normal packet framing/encryption. This is not a raw TCP frame editor; unsupported packet names and invalid field layouts are rejected. JSON bodies may include binary fields using a single-key object such as `{"$bytesBase64":"AAECAw=="}`; the marker is converted to a Node.js `Buffer` before serialization. Base64 must be canonical, and decoded binary fields are capped at 2,000,000 bytes (the enclosing estimated packet-size limit is usually tighter).

Current hard bounds:

| Setting | Bound |
|---|---:|
| Extra bot sessions | 7 (8 total including primary) |
| Estimated custom packet size | 2,000,000 bytes |
| Estimated byte rate | 128–2,000,000 bytes/sec |
| Packet rate | 1–20 packets/sec |

The packet-count ceiling is deliberately limited to 20 packets/sec. It is not raised to millions of packets per second, which would turn the feature into a packet-flooding tool. The packet-rate ceiling is separate from the byte-rate ceiling; both are enforced over a rolling one-second window.
| JSON nesting | 8 levels |
| JSON nodes | 512 |
| Object fields / array items | 64 each |

The byte estimate is calculated from the JSON payload plus packet name and a small overhead allowance. The HTTP dashboard accepts packet request bodies up to 2,100,000 bytes to accommodate JSON wrapping around the bounded payload. It is not a measurement of the actual encoded/compressed/encrypted wire frame. The sender enforces the configured estimated byte and packet limits over a rolling one-second window; changing rate settings does not clear recent sends. A stream is stopped when the bot disconnects or packet serialization fails.

Use Packet Lab only against servers where you own the environment or have explicit permission to perform protocol testing. A valid packet can still trigger server-side actions, disconnect a client, or expose bugs. Start with a low rate and a harmless packet supported by the exact Minecraft protocol version. Never use it to flood public servers, evade limits, or bypass verification.

## Operational notes

- Stopping/removing an extra bot terminates its child process; the primary session is not removed from this sidebar.
- The manager allows at most eight sessions including the primary process.
- All bot-management and packet endpoints require an authenticated dashboard session.
- The dashboard should remain on loopback or behind HTTPS and a strong `FILBOT_WEB_DASHBOARD_PASSWORD`.
- The manager and packet sender are process-local. Restarting the primary process stops all extra bot sessions and any active packet stream.
