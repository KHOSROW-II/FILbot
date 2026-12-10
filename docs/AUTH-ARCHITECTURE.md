# Authentication State Machine

## Goals

FILbot must never infer that an account is unregistered from silence, a timeout, a kick, a lobby spawn, or an unexplained world change. Authentication is evidence-driven and conservative.

## Components

- **AuthStore**: durable account credentials and account-level registration state.
- **AuthStateMachine**: deterministic decision engine. It is the only component allowed to request register/login actions.
- **SessionContext**: transient connection state, current dimension, spawn observations, and transfer candidates.
- **AntiBotDetector**: conservative detector for explicit server-side verification/challenge signals. Detection pauses authentication; it does not solve, evade, or interact with the challenge.
- **EvidenceJournal**: records why a state transition happened, without recording passwords or full sensitive chat payloads.
- **CommandGate**: serializes auth commands and enforces one in-flight command per session.

## Separate state domains

### Durable account state

- `unknown`: no reliable registration conclusion.
- `unregistered`: explicit server evidence says this account is not registered.
- `registration_pending`: a register command was sent; outcome is unresolved.
- `registered`: registration was explicitly confirmed, or confirmed by a configured trusted transfer rule.
- `credential_missing`: server says login is required but no local password is available.

Legacy `pending_registration` records must migrate to `unknown`, not to registered or unregistered. A sent command is not proof of success.

### Transient session state

- `connecting`
- `spawned`
- `auth_required`
- `authenticating`
- `authenticated`
- `antibot_check`
- `transfer_suspected`
- `disconnected`
- `unknown`

The account can be `registered` while a new session is `auth_required`. Do not store session authentication as a permanent account status.

## Evidence priority

Evaluate evidence in this order:

1. AntiBot/challenge evidence: enter `antibot_check`, cancel timers, clear queued auth commands, and send nothing.
2. Explicit successful login: session becomes `authenticated`.
3. Explicit successful registration: account becomes `registered`; session remains `auth_required` until a separate signal confirms that the session is logged in or the server clearly confirms entry.
4. Explicit login-required prompt: account becomes `registered` (the server is asking an existing account to authenticate); send login only if a password exists.
5. Explicit already-registered response: account becomes `registered`; send login only if a password exists.
6. Explicit not-registered/register-required prompt: account becomes `unregistered`; registration may be attempted once if auto-auth is enabled.
7. Transfer evidence after a registration attempt: mark `transfer_suspected`. A transfer is only strong confirmation when the server adapter can identify a trusted backend/route change or a configured, server-specific success signal. A generic respawn or dimension change is not enough by itself.
8. Timeout, disconnect, kick, socket error, or silence: outcome becomes `unknown`; never auto-register again as a consequence.

## Decision algorithm

```text
on every event:
    normalize event and collect evidence

    if AntiBotDetector says challenge_active:
        session = antibot_check
        cancel auth timers and queued commands
        return NO_ACTION

    if explicit_login_success:
        session = authenticated
        clear in_flight_command
        persist evidence
        return

    if explicit_registration_success:
        account = registered
        session = auth_required (unless the same explicit signal confirms access)
        clear in_flight_command
        persist
        return

    if explicit_login_prompt or explicit_already_registered:
        account = registered
        session = auth_required
        if password exists and no auth command is in flight:
            send exactly one /login
            session = authenticating
        else:
            account/session = credential_missing
        persist
        return

    if explicit_register_required:
        account = unregistered
        if auto_auth and no auth command is in flight:
            create password only if no password exists
            persist registration_pending BEFORE sending
            send exactly one /register
        persist
        return

    if transfer_or_respawn:
        update session context
        if registration_pending:
            record transfer_suspected evidence
            do not infer success from dimension/position alone
        return

    if timeout/kick/end/error:
        clear in-flight command and timers
        if account == registration_pending:
            account = unknown
        session = disconnected or unknown
        persist
        return

    otherwise:
        do nothing
```

## World and backend tracking

Mineflayer reliably exposes a dimension and entity position, but a dimension is not a Minecraft world identity. Many servers run multiple worlds in the same dimension, and proxy backends may be hidden from the client. Therefore:

- Record observed dimension, spawn position, first-spawn timestamp, and subsequent respawn transitions.
- Treat dimension/position changes as context signals, not proof of registration.
- Record a backend identifier only when the server actually exposes one through a supported plugin message or explicit server protocol.
- Keep a manually configured list of known lobby/backend or registration-transfer markers only when the server provides a reliable marker. `trustedRules.transferMarkers` accepts regular-expression strings and is never populated automatically.
- Never register merely because the bot is in a lobby or because a world name is unavailable.
- A server that does not require login is simply a session that reaches a stable spawned state without an auth prompt. Do not send any auth command.
- A configured transfer marker may confirm registration only when the marker is specific to that server and its meaning has been independently verified by the operator. It confirms the account state, not necessarily that the current session is authenticated.

## AntiBot behavior

The detector should recognize explicit, configurable phrases and known challenge events, but avoid broad matches such as the word "verify" in ordinary chat. On a positive detection:

- pause all authentication automation;
- do not click, solve, answer, move, rotate, or otherwise interact with the challenge;
- do not treat challenge failure or kick as registration failure;
- resume only after the challenge is explicitly cleared or the operator reconnects.

This is a safety pause, not an AntiBot bypass.

## Retry and idempotency rules

- At most one auth command may be in flight per connection.
- No retry on silence.
- No retry on timeout, kick, or socket close.
- No automatic register retry after `registration_pending` becomes `unknown`.
- Login retry is permitted only after a fresh explicit login-required response and only if a configured retry policy allows it.
- A new connection gets a new session state but reuses durable account state.
- A command is persisted as pending before it is sent, so a crash cannot cause an accidental duplicate register on restart.

## Data model

```json
{
  "version": 2,
  "accounts": {
    "server.example:25565|BotName": {
      "host": "server.example",
      "port": 25565,
      "username": "BotName",
      "password": "<local secret>",
      "accountStatus": "unknown",
      "lastKnownWorld": {
        "dimension": "overworld",
        "spawn": { "x": 0, "y": 64, "z": 0 },
        "observedAt": "ISO-8601"
      },
      "evidence": [],
      "updatedAt": "ISO-8601"
    }
  }
}
```

Passwords must never appear in logs, evidence, errors, or Git. The local auth file must remain ignored and owner-readable only.

## Migration

- v1 `registered` and `already_registered` become v2 `accountStatus: registered`.
- v1 `pending_registration` becomes `accountStatus: unknown` with evidence `legacy_pending_unverified`.
- v1 `unregistered` remains `unregistered`.
- Preserve saved passwords; never print them during migration.
- A manually verified account may be marked registered by an explicit operator action, not by guessing from its old pending flag.

## Acceptance tests

1. Silence after spawn sends no command.
2. Registered account + login prompt sends one login, never register.
3. Registered account + no login prompt sends nothing.
4. Unknown account + explicit register-required prompt sends one register.
5. A second register prompt while a command is pending does not send another command.
6. Explicit registration success changes durable account state to registered.
7. Respawn/dimension change after register records transfer evidence but does not blindly confirm success.
8. An explicitly configured trusted transfer marker can confirm account registration; generic transfer evidence cannot.
8. Kick/end while registration is pending changes result to unknown and does not retry.
9. AntiBot detection cancels queued auth and sends no auth command.
10. AntiBot false positives are reduced by requiring contextual challenge patterns.
11. Two accounts on one server keep independent credentials and state.
12. A new session resets session state but preserves account state.
13. A server with no auth plugin receives no auth command.
14. No password is written to logs or evidence.


## Explicit forced authentication override

The launcher accepts `--force-auth login` or `--force-auth register` only when `--auto-auth` is enabled. It waits five seconds after the first `spawn` event and sends the selected command once, regardless of account classification or normal chat prompt detection. Login requires a saved password. Register reuses the saved password when present, otherwise it generates and stores one. The mode still observes server responses so explicit success/failure messages can update state, but it does not switch to the other command automatically. A detected AntiBot challenge always cancels the forced action.

## Player population telemetry

The server profile records the number of other visible players at first spawn and the lowest/highest observed counts during the session. This is contextual telemetry only. A low player count may be consistent with an authentication lobby, but it is not reliable proof of a separate auth world, successful login, or registration and never triggers an auth command.


## Owner-only chat test mode

Use `./start --owner-only` or set `FILBOT_OWNER_ONLY=true` to restrict incoming
player-chat processing to the current one-time authenticated Owner. The mode is
off by default. On startup, authenticate the intended Owner with the displayed
six-digit code using `@<botusername> code: <code>`. Until that succeeds,
player-authored messages are discarded except for the authentication attempt.
After authentication, messages are accepted only when both the Owner username
and UUID match the authenticated identity. Other players' messages are excluded
from canned replies, AI routing, social-memory observation, game-chat tools and
the chat panel. Proactive social outreach is disabled while this mode is active.

The Owner identity and one-time code are process-scoped. Restarting FILbot or
regenerating the code requires Owner authentication again. Server/system status
messages that cannot be bound to a player are still retained for normal
authentication and connection diagnostics.

## Owner-authorized server commands

A successful one-time Owner pairing is the authorization gate for `run_server_command`.
The runtime checks the current online player's username and UUID against the authenticated
Owner before exposing or executing that tool. Once that check passes, the Owner's explicit
command request is executed directly; no second per-command confirmation token is required,
including for high-impact or double-slash WorldEdit commands. Minecraft server permissions
remain authoritative, and a queued command is not proof that the server accepted or executed it.

The chat identity source (for example, a sender UUID resolved from the current player roster)
is separate from Owner authentication. A roster match alone never grants command permission.
