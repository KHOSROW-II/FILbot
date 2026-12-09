'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createInteractionOrchestrator } = require('../src/ai/interaction-orchestrator');

function tool(name, description, properties = {}) {
  return { type: 'function', function: { name, description,
    parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } } };
}

test('initial interaction exposes a compact capability manifest, not the underlying function schemas', () => {
  const orchestrator = createInteractionOrchestrator();
  const actor = { sender: 'Alice', playerMessage: 'hi' };
  const full = [
    tool('inspect_world', 'Read full player inventory, nearby blocks, coordinates and current state.'),
    tool('follow_me', 'Follow the sender using the safe pathfinder.')
  ];
  const manifest = orchestrator.initialize(actor, full);
  const initial = orchestrator.capabilities(actor);
  assert.deepEqual(manifest.map(item => item.name), ['inspect_world', 'follow_me']);
  assert.deepEqual(initial.map(item => item.function.name), ['request_capabilities', 'inspect_world', 'follow_me']);
  assert.match(initial[0].function.description, /inspect_world/);
  assert.match(initial[0].function.description, /follow_me/);
  assert.equal(initial[0].function.parameters.properties.capabilities.items.type, 'string');
  assert.equal(Object.hasOwn(initial[0].function.parameters.properties.capabilities, 'maxItems'), false);
  assert.equal(actor.observeRequested, false);
});

test('the model can activate only a bounded subset, after which only selected full schemas are exposed', async () => {
  const orchestrator = createInteractionOrchestrator({ maxCapabilities: 2 });
  const actor = { sender: 'Alice', playerMessage: 'where are you?' };
  orchestrator.initialize(actor, [
    tool('inspect_world', 'Read current world state.'),
    tool('follow_me', 'Follow the sender.'),
    tool('build_blocks', 'Build a safe structure.')
  ]);
  const outcome = await orchestrator.execute('request_capabilities', {
    capabilities: ['inspect_world'], reason: 'The user asked for current location.'
  }, actor);
  assert.equal(outcome.handled, true);
  assert.equal(outcome.result.status, 'ok');
  assert.equal(actor.observeRequested, true);
  const enabled = orchestrator.capabilities(actor);
  assert.deepEqual(enabled.map(item => item.function.name), ['request_capabilities', 'inspect_world', 'follow_me', 'build_blocks']);
  assert.equal(enabled.find(item => item.function.name === 'inspect_world').function.description, 'Read current world state.');
  const denied = await orchestrator.execute('request_capabilities', {
    capabilities: ['run_server_command'], reason: 'Try an unavailable tool.'
  }, actor);
  assert.equal(denied.result.reason, 'capability_not_available');
});

test('capability activation is idempotently bounded and cannot escalate permissions', async () => {
  const orchestrator = createInteractionOrchestrator({ maxCapabilities: 1 });
  const actor = { sender: 'Alice', playerMessage: 'do two things' };
  orchestrator.initialize(actor, [tool('follow_me', 'Follow.'), tool('inspect_world', 'Inspect.')]);
  const result = await orchestrator.execute('request_capabilities', {
    capabilities: ['follow_me', 'inspect_world'], reason: 'Need both.'
  }, actor);
  assert.equal(result.result.reason, 'capability_budget_exceeded');
  assert.deepEqual(actor.activeCapabilityNames, []);
  assert.equal((await orchestrator.execute('run_server_command', {}, actor)).handled, false);
});

test('memory proposals require current-message evidence and are passed to the policy layer', async () => {
  const saved = [];
  const orchestrator = createInteractionOrchestrator({
    proposeMemory: async proposal => { saved.push(proposal); return { status: 'saved' }; }
  });
  const actor = { sender: 'Alice', playerMessage: "I'm building a castle" };
  orchestrator.initialize(actor, []);
  const tools = orchestrator.capabilities(actor);
  assert.deepEqual(tools.map(item => item.function.name), ['propose_memory']);
  const result = await orchestrator.execute('propose_memory', {
    category: 'player_project', content: 'castle', evidence: "I'm building a castle"
  }, actor);
  assert.equal(result.result.operation, 'memory_proposal_saved');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].sender, 'Alice');
  assert.equal(saved[0].content, 'castle');

  const forged = await orchestrator.execute('propose_memory', {
    category: 'player_project', content: 'secret base', evidence: 'I built a secret base'
  }, actor);
  assert.equal(forged.result.reason, 'evidence_not_in_current_message');
  assert.equal(saved.length, 1);
});

test('memory proposals are unavailable for proactive initiative turns and are bounded per interaction', () => {
  const orchestrator = createInteractionOrchestrator({ proposeMemory: async () => ({ status: 'saved' }), maxMemoryProposals: 1 });
  const actor = { sender: 'Alice', playerMessage: 'I like building', initiative: true };
  orchestrator.initialize(actor, []);
  assert.deepEqual(orchestrator.capabilities(actor), []);
});
