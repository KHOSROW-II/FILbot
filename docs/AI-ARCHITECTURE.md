# FILbot AI integration foundation

## Status

This is an integration boundary, not an active AI feature. AI is disabled by default, no provider adapter is shipped, no network request is made, and FILbot does not require an LLM package to run.

## Components

- `ai/config.example.json` is the documented configuration shape. Keep `enabled` false until a provider and policy layer have been deliberately configured.
- `ai/profiles/*.json` contains versioned persona profiles. Identity, personality, behavior, speech, and action boundaries are separate fields.
- `ai/prompts/*.md` holds versioned prompt text independently from application code.
- `src/ai/persona-profile.js` validates profiles and compiles a system-prompt section.
- `src/ai/provider-registry.js` defines the common adapter boundary for multiple LLM providers. Each adapter implements `generate(request)` and returns `{ text, model?, usage? }`.

## Provider adapter contract

An adapter receives:

```js
{
  model: string | null,
  messages: [{ role: 'system' | 'user' | 'assistant' | 'tool', content: string }],
  temperature: number | null,
  maxOutputTokens: number | null,
  signal: AbortSignal | null
}
```

It returns a promise resolving to:

```js
{ text: string, model?: string, usage?: object }
```

A future OpenAI-compatible, Ollama, hosted, or local adapter can be registered without changing follow/pathfinding code. API keys belong in environment variables or a secret store, never in persona files or committed configuration.

## Planned runtime boundary

The intended flow is:

1. Gather a bounded snapshot of relevant Minecraft state and recent events.
2. Select a prompt set and an explicitly configured persona profile.
3. Ask the selected provider for a typed proposal.
4. Parse and validate the proposal against a finite action schema.
5. Pass allowed actions through a separate policy/rate-limit layer.
6. Require owner approval for destructive, irreversible, or externally visible operations.

Raw model output must never be passed directly to `bot.chat`, `bot.setControlState`, shell commands, filesystem writes, or authentication flows. Movement and safety-critical behavior remain deterministic and continue to work when AI is offline.

## Profiles and player data

Persona profiles describe how FILbot itself should communicate and prioritize behavior. They must not be used to invent psychological claims about real players. Any future player-specific profile or memory should be explicit, minimal, scoped to a server/session, inspectable, and deletable; do not silently infer sensitive traits or persist private chat by default.

## Current limitations

This foundation does not select or install an LLM, store conversation memory, generate actions, call a remote API, or change bot behavior. Those features need separate implementation and tests once the provider, data-retention model, and allowed action schema are decided.
