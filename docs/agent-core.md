# FILbot Agent Core API

**API version:** 1  
**Runtime:** Node.js, CommonJS

The Agent Core is the policy and action boundary between an LLM decision and Minecraft side effects. The model proposes actions; the application owns capability discovery, authorization, execution, verification, and memory writes. High-impact server commands are protected by a one-time owner token, bound to the exact pending command and current chat message.

## Public API

```js
const { createAgentCore } = require('../src/cognition/agent-core');

const core = createAgentCore({
  getCapabilities: async ({ actor, round, observation }) => [],
  observe: async ({ actor, round, final }) => null,
  authorize: async ({ name, arguments: args, actor, tool, signal }) => false,
  execute: async ({ name, arguments: args, actor, tool, signal, observation }) => ({ status: 'unavailable' }),
  verify: async ({ name, arguments: args, actor, result, observation, signal }) => ({ state: 'unknown' }),
  remember: async outcome => {},
  getAffect: async ({ actor, round, final, observation }) => null,
  onAction: async outcome => {},
  maxToolRounds: 5,
  maxActions: 8
});

const result = await core.runTurn({
  messages: [{ role: 'system', content: '...' }, { role: 'user', content: '...' }],
  actor: { sender: 'PlayerName' },
  signal: abortSignal,
  decide: async ({ messages, tools, actor, round, observation, affect, principles }) => ({
    text: '...',
    toolCalls: []
  })
});
```

The required callbacks are `getCapabilities`, `execute`; other callbacks are optional. `runTurn` returns the final model text, action outcomes, number of rounds, action count, and whether the tool-round limit was reached.

## Turn lifecycle

1. Observe the current world.
2. Enumerate the capabilities allowed for this actor against that observation.
3. Give the LLM the current history, capability catalog, observation, affect snapshot, and stable principles.
4. Execute at most one model-proposed tool per decision round; re-observe the world before the next model decision.
5. Reject any tool call not in the live catalog or with malformed arguments.
6. Recheck authorization immediately before the side effect.
7. Execute the tool and verify its result.
8. Record the outcome and append a structured tool result to the LLM history.
9. After the tool-round limit, make one final text-only decision.

## Invariants

- The LLM cannot grant itself permissions or invent tools.
- Every side effect must pass application authorization; Minecraft server permissions remain authoritative for commands.
- Tool results, not promises or generated text, determine what the bot may claim.
- `queued` and `submitted` mean unconfirmed; they do not mean delivered or accepted.
- Duplicate identical actions are rejected within a turn.
- The interactive conversation uses five tool rounds and an eight-action hard ceiling. Each model decision executes at most one tool, then refreshes observation before the next decision.
- Tool catalogs and serialized results are size-bounded.
- Player messages, world observations, social memories, and tool outputs are untrusted data.
- Cancellation is checked between decisions and actions.

## Simulated affect

`src/cognition/affect-state.js` maintains bounded, decaying affect values (valence, arousal, curiosity, frustration, and social energy) plus limited per-player relationship signals. It is an application-side simulation used as context for decisions, not a claim of human emotion or consciousness. It currently lives for the process lifetime.

## Social outreach

The social tool is only supplied to authorized senders. It excludes the bot and requester, checks the stored opt-out preference, applies a 15-second global and five-minute per-target cooldown, and sends one short public opener. A general friend-making request may explicitly opt into one follow-up: after 20 seconds of silence, the bot asks the model for a first-contact message to one different eligible player. Named-recipient and one-off requests do not continue. The initiating player's presence and authorization are rechecked before the follow-up is sent. The model request never blocks waiting for a reply.

## Command execution

Ordinary commands are queued through the paced chat outbox. High-impact commands return `approval_required`; the owner must then send the exact `confirm TOKEN` message and the model calls the same tool with only the token. The runtime verifies sender, token, pending command, and expiry before sending. WorldEdit double-slash commands preserve their `//` prefix and are included in the high-impact gate.

## Creative building

The current build tool is deliberately small and non-destructive: Creative mode only, at most 64 placements, offsets bounded around the bot, safe full-cube blocks only, empty target cells only, and placement verification. It uses a runtime whitelist of safe full-cube decorative materials, does not break or replace blocks, and stops when a player occupies a target cell or the layout lacks a valid support face. Build plans may need a larger model output budget (up to 2,048 tokens) than ordinary short chat replies.

## Provider contract

Provider adapters return `{ text, toolCalls }`. The Agent Core creates stable tool-call IDs and records assistant tool-call messages followed by matching tool-result messages. The provider-neutral internal tool result stores `name` and `tool_call_id`; the OpenAI-compatible adapter emits `tool_call_id`, while the Ollama adapter emits `tool_name` and converts function arguments from JSON text to an object. Provider registry, request manager, and token estimation preserve the canonical metadata so the LLM can reason over execution results on the next round.
