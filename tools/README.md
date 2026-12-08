# Developer tools

## Decrypt encrypted player profiles

The developer-only profile export utility reads the existing per-server files in
\`data/player-profiles/<server-scope>/\` and writes decrypted JSON. It uses the
same AES-256-GCM, HKDF-SHA-256, server scope, HMAC filename derivation and profile
schema validation as the runtime store.

The three environment variables must match the keys used when the profiles were
written:

- \`FILBOT_PROFILE_ENCRYPTION_KEY\` (16 hexadecimal characters)
- \`FILBOT_PROFILE_DECRYPTION_KEY_1\` (32 hexadecimal characters)
- \`FILBOT_PROFILE_DECRYPTION_KEY_2\` (32 hexadecimal characters)

They can be loaded from the project \`.env\` file or supplied in the process
environment. Do not generate replacement keys to open existing files.

Example for the same host and port used by the bot:

\`\`\`bash
node tools/decrypt-player-profiles.js \\
  --host mc.gameup.ir \\
  --port 25565 \\
  --player Alice
\`\`\`

You can request multiple players by repeating \`--player\`, or provide one
Minecraft username per line with \`--players-file ./players.txt\`. Blank lines
and lines beginning with \`#\` are ignored. Usernames are required because profile
filenames are HMAC-derived and intentionally do not disclose the player name.
A player listed as missing may have no profile, or the host, port, or encryption
keys may differ from the values used when that profile was created.

By default, the JSON document is written to standard output. To create a
restricted export file that will not overwrite an existing path:

\`\`\`bash
node tools/decrypt-player-profiles.js --host mc.gameup.ir --port 25565 \\
  --players-file ./players.txt --output ./private-profiles.json
\`\`\`

The output contains private profile information, including stored messages and
potentially sensitive self-disclosed details. Protect it accordingly. The tool
does not modify, rename, delete, or re-encrypt the source \`.json.enc\` files.
It refuses symlinked profile paths, unsafe file permissions, oversized files,
invalid keys, authentication failures, and invalid profile schemas.

For the npm shortcut, use \`npm run profiles:decrypt -- --host HOST --player USER\`.
