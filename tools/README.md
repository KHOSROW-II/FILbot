# Developer tools

## Web dashboard code tools

The authenticated dashboard has a separate **Code tools** workspace. It exposes a
fixed allowlist of supported utilities from this directory; it does not accept
script paths, shell commands, or arbitrary arguments from the browser. Each
utility has a dedicated page. Log verification, recovery previews and cleanup
previews are read-only in the web interface. Full test-suite execution is
disabled while the live bot is running.

The **Decrypt player profiles** page uses the running server's exact host and
port and the existing profile encryption keys. It shows stored profiles that
can be matched to usernames from the social-memory roster or current online
players, and also permits manual username entry. Encrypted profile filenames
are HMAC-derived, so there is no safe way to reconstruct player names from the
encrypted filenames alone. The utility reads source encrypted files without
modifying them. Its result may contain private messages or sensitive
self-disclosed data; only export it when necessary and protect the downloaded
JSON.

## Decrypt encrypted player profiles

The developer-only profile export utility reads the existing per-server files in
`data/player-profiles/<server-scope>/` and writes decrypted JSON. It uses the
same AES-256-GCM, HKDF-SHA-256, server scope, HMAC filename derivation and profile
schema validation as the runtime store.

The three environment variables must match the keys used when the profiles were
written:

- `FILBOT_PROFILE_ENCRYPTION_KEY` (16 hexadecimal characters)
- `FILBOT_PROFILE_DECRYPTION_KEY_1` (32 hexadecimal characters)
- `FILBOT_PROFILE_DECRYPTION_KEY_2` (32 hexadecimal characters)

They can be loaded from the project `.env` file or supplied in the process
environment. Do not generate replacement keys to open existing files.

Example for the same host and port used by the bot:

```bash
node tools/decrypt-player-profiles.js \\
  --host mc.example.com \\
  --port 25565 \\
  --player Alice
```

You can request multiple players by repeating `--player`, or provide one
Minecraft username per line with `--players-file ./players.txt`. Blank lines
and lines beginning with `#` are ignored. Usernames are required because profile
filenames are HMAC-derived and intentionally do not disclose the player name.
A player listed as missing may have no profile, or the host, port, or encryption
keys may differ from the values used when that profile was created.

By default, the JSON document is written to standard output. To create a
restricted export file that will not overwrite an existing path:

```bash
node tools/decrypt-player-profiles.js --host mc.example.com --port 25565 \\
  --players-file ./players.txt --output ./private-profiles.json
```

The output contains private profile information, including stored messages and
potentially sensitive self-disclosed details. Protect it accordingly. The tool
does not modify, rename, delete, or re-encrypt the source `.json.enc` files.
It refuses symlinked profile paths, unsafe file permissions, oversized files,
invalid keys, authentication failures, and invalid profile schemas.

For the npm shortcut, use `npm run profiles:decrypt -- --host HOST --player USER`.


## Emergency AI player-profile recovery

The authenticated **Code tools → Emergency profile recovery** utility can rebuild a selected
player's encrypted semantic profile from that player's offline chat log when normal
profile observation was unavailable. It reads only
`data/offline-logs/<lowercase-player>.jsonl` for the currently configured host and
port, keeps at most 32 eligible messages, rejects records for another player or
server, and skips messages containing credential or payment-card patterns and locally
recognized personal disclosures; contextual disclosures not caught by local
rules may still be sent for semantic privacy classification.

The dashboard requires an explicit confirmation because eligible public chat
messages are sent to the configured AI provider. The request uses the running
bot's provider pool, model limits, rate limits and durable token budget. The
result is merged through the live encrypted profile store; it does not start a
second profile-store writer or modify/delete the original offline log. The
profile store's AES-GCM encryption keys must be configured and the AI usage
manager must be available. The recovered facts are evidence-backed; one or two
messages are not enough to create inferred psychology or social-behavior traits.
The selected player's offline log must already exist. Enable capture before the
conversation with the dashboard command `offline logs on` (or rely on the
configured automatic quota-triggered logging policy). This recovery tool cannot
reconstruct messages that were never written to `data/offline-logs/`.



## Local throttled proxy checks

Run `node tools/proxy-pool-check.js --target host:port --input proxies.txt`.
The target must exactly match `FILBOT_ALLOWED_SERVERS` in the project `.env`.
The input file contains one explicit proxy URL per line. This tool performs
status-only checks and sends no Minecraft login attempts.

The default throttle is 100 checks followed by 60 seconds idle, matching the
dashboard Proxy Pool. Configure the pause with
`FILBOT_PROXY_POOL_CHECK_IDLE_MS`. Only test servers and proxies you own or
are explicitly authorized to use; throttling does not make unauthorized scans permissible.
