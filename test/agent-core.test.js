'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { CORE_API_VERSION, createAgentCore, validateJsonSchema } = require('../src/cognition/agent-core');

function tool(name = 'inspect_world') {
  return { type: 'function', function: { name, description: 'test', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } } };
}

test('Agent Core accepts six decision rounds for capability routing plus bounded action follow-up', () => {
  assert.doesNotThrow(() => createAgentCore({
    getCapabilities: () => [],
    execute: async () => ({ status: 'ok' }),
    maxToolRounds: 6,
    maxActions: 8
  }));
});

test('Agent Core returns tool observations to the model before producing a final answer', async () => {
  const calls = [], remembered = [];
  let generation = 0;
  const core = createAgentCore({
    getCapabilities: () => [tool()],
    observe: () => ({ gameMode: 'creative' }),
    execute: async input => ({ status: 'ok', value: input.name }),
    remember: item => remembered.push(item)
  });
  const result = await core.runTurn({
    messages: [{ role: 'system', content: 'core' }, { role: 'user', content: 'inspect' }],
    actor: { sender: 'Alice' },
    decide: async input => {
      calls.push(input);
      generation++;
      if (generation === 1) return { text: '', toolCalls: [{ name: 'inspect_world', arguments: {} }] };
      assert.equal(input.tools.length, 1);
      const assistant = input.messages.find(message => message.role === 'assistant' && message.tool_calls);
      const toolResult = input.messages.find(message => message.role === 'tool');
      assert.equal(assistant.tool_calls[0].function.name, 'inspect_world');
      assert.match(toolResult.content, /"value":"inspect_world"/);
      assert.equal(toolResult.tool_call_id, assistant.tool_calls[0].id);
      return { text: '{"version":1,"reply":"I checked the world."}', toolCalls: [] };
    }
  });
  assert.equal(CORE_API_VERSION, 1);
  assert.equal(result.text, '{"version":1,"reply":"I checked the world."}');
  assert.equal(result.actionCount, 1);
  assert.equal(result.outcomes[0].verification.state, 'verified');
  assert.equal(remembered.length, 1);
});

test('Agent Core refreshes observation before capabilities and passes it into tool execution', async () => {
  const order = [];
  let generation = 0;
  const core = createAgentCore({
    observe: async () => { order.push('observe'); return { tick: 2 }; },
    getCapabilities: async ({ observation }) => {
      order.push('capabilities:' + observation.tick);
      return [tool()];
    },
    execute: async ({ observation }) => {
      order.push('execute:' + observation.tick);
      return { status: 'ok' };
    }
  });
  const result = await core.runTurn({
    messages: [{ role: 'user', content: 'inspect' }],
    decide: async () => {
      generation++;
      return generation === 1
        ? { text: '', toolCalls: [{ name: 'inspect_world', arguments: {} }] }
        : { text: 'done' };
    }
  });
  assert.equal(result.text, 'done');
  assert.deepEqual(order.slice(0, 3), ['observe', 'capabilities:2', 'execute:2']);
});

test('Agent Core final reflection supports synchronous observation and affect callbacks', async () => {
  let generations = 0;
  const core = createAgentCore({
    getCapabilities: () => [tool('inspect_world')],
    observe: () => ({ status: 'ok', tick: 7 }),
    getAffect: () => ({ mood: 'calm' }),
    execute: () => ({ status: 'ok' }),
    maxToolRounds: 1
  });
  const result = await core.runTurn({
    messages: [{ role: 'user', content: 'inspect and report' }],
    decide: async ({ round, tools, observation, affect }) => {
      generations++;
      if (round === 0) {
        assert.equal(tools.length, 1);
        assert.equal(observation.tick, 7);
        return { text: '', toolCalls: [{ name: 'inspect_world', arguments: {} }] };
      }
      assert.equal(round, 1);
      assert.equal(tools.length, 0);
      assert.equal(observation.tick, 7);
      assert.equal(affect.mood, 'calm');
      return { text: 'I inspected the world.' };
    }
  });
  assert.equal(generations, 2);
  assert.equal(result.text, 'I inspected the world.');
  assert.equal(result.actionCount, 1);
});

test('Agent Core can stop immediately after an authoritative terminal tool result', async () => {
  let generations = 0, executions = 0;
  const core = createAgentCore({
    getCapabilities: () => [tool('run_server_command')],
    execute: async () => { executions++; return { status: 'queued', delivery: 'unconfirmed' }; },
    shouldStopAfterAction: ({ name, result }) => name === 'run_server_command' && result.status === 'queued',
    maxToolRounds: 4
  });
  const result = await core.runTurn({
    messages: [{ role: 'user', content: 'accept my TPA' }],
    toolHistoryMode: 'text',
    decide: async () => {
      generations++;
      return { text: '', toolCalls: [{ name: 'run_server_command', arguments: { command: '/tpaccept' } }] };
    }
  });
  assert.equal(executions, 1);
  assert.equal(generations, 1);
  assert.equal(result.stoppedAfterAction, true);
  assert.equal(result.outcomes[0].result.status, 'queued');
});

test('Agent Core blocks tools absent from the live capability catalog and lets the model recover', async () => {
  let executed = 0, generation = 0;
  const core = createAgentCore({ getCapabilities: () => [tool()], execute: async () => { executed++; return { status: 'ok' }; } });
  const result = await core.runTurn({
    messages: [{ role: 'user', content: 'do an unavailable action' }],
    decide: async input => {
      generation++;
      if (generation === 1) return { text: '', toolCalls: [{ name: 'run_server_command', arguments: { command: 'op Alice' } }] };
      assert.match(input.messages.find(message => message.role === 'tool').content, /tool_not_available/);
      return { text: '{"version":1,"reply":"That capability is not available."}' };
    }
  });
  assert.equal(executed, 0);
  assert.match(result.text, /capability is not available/);
});

test('Agent Core rejects repeated identical side effects in one turn', async () => {
  let executed = 0, generation = 0;
  const core = createAgentCore({ getCapabilities: () => [tool('follow_me')], execute: async () => { executed++; return { status: 'started' }; }, maxToolRounds: 2 });
  const result = await core.runTurn({
    messages: [{ role: 'user', content: 'follow me' }],
    decide: async input => {
      generation++;
      if (generation <= 2) return { text: '', toolCalls: [{ name: 'follow_me', arguments: {} }] };
      assert.match(input.messages.filter(message => message.role === 'tool')[1].content, /duplicate_action_in_same_turn/);
      return { text: '{"version":1,"reply":"I am following you."}' };
    }
  });
  assert.equal(executed, 1);
  assert.equal(result.actionCount, 1);
});

test('Agent Core rechecks authorization before every side effect', async () => {
  let executed = 0;
  const core = createAgentCore({
    getCapabilities: () => [tool('build_blocks')],
    authorize: () => false,
    execute: async () => { executed++; return { status: 'completed' }; }
  });
  const result = await core.runTurn({
    messages: [{ role: 'user', content: 'build' }],
    decide: async input => {
      if (input.round === 0) return { text: '', toolCalls: [{ name: 'build_blocks', arguments: { blocks: [] } }] };
      assert.match(input.messages.find(message => message.role === 'tool').content, /not_authorized/);
      return { text: '{"version":1,"reply":"I cannot perform that action with this account."}' };
    }
  });
  assert.equal(executed, 0);
  assert.equal(result.actionCount, 1);
});


test('Agent Core treats approval_required as a pending gate, not a failed execution', async () => {
  let generations = 0, remembered = 0, failures = 0;
  const core = createAgentCore({
    getCapabilities: () => [tool('run_server_command')],
    execute: async () => ({ status: 'approval_required', approval_token: 'ABC123' }),
    remember: item => {
      remembered++;
      if (item.verification.state === 'failed_or_blocked') failures++;
    }
  });
  const result = await core.runTurn({
    messages: [{ role: 'user', content: 'stop server' }],
    decide: async ({ round, messages, tools }) => {
      generations++;
      if (round === 0) return { text: '', toolCalls: [{ name: 'run_server_command', arguments: { command: 'stop' } }] };
      assert.equal(tools.length, 0, 'the same turn must not retry an approval-gated action');
      assert.match(messages.find(message => message.role === 'tool').content, /approval_required/);
      return { text: 'Mention me and send confirm ABC123 to approve this command.' };
    }
  });
  assert.equal(result.text, 'Mention me and send confirm ABC123 to approve this command.');
  assert.equal(generations, 2);
  assert.equal(remembered, 1);
  assert.equal(failures, 0);
  assert.equal(result.awaitingApproval, true);
});

test('Agent Core executes one tool per decision and refreshes the world before the next action', async () => {
  let revision = 0, generation = 0;
  const executed = [];
  const core = createAgentCore({
    getCapabilities: () => [tool('inspect_world'), tool('build_blocks')],
    observe: () => ({ revision: ++revision }),
    execute: async ({ name }) => { executed.push(name); return { status: name === 'build_blocks' ? 'completed' : 'ok' }; },
    maxToolRounds: 3
  });
  const result = await core.runTurn({
    messages: [{ role: 'user', content: 'inspect then build' }],
    decide: async ({ messages, observation }) => {
      generation++;
      if (generation === 1) {
        assert.equal(observation.revision, 1);
        return { text: '', toolCalls: [
          { name: 'inspect_world', arguments: {} },
          { name: 'build_blocks', arguments: {} }
        ] };
      }
      if (generation === 2) {
        assert.equal(observation.revision, 2);
        assert.equal(messages.filter(message => message.role === 'tool').length, 1);
        return { text: '', toolCalls: [{ name: 'build_blocks', arguments: {} }] };
      }
      assert.equal(observation.revision, 3);
      assert.equal(messages.filter(message => message.role === 'tool').length, 2);
      return { text: 'Build result received.' };
    }
  });
  assert.deepEqual(executed, ['inspect_world', 'build_blocks']);
  assert.equal(result.text, 'Build result received.');
  assert.equal(result.actionCount, 2);
});


test('Agent Core text history contains compact action evidence without native tool protocol messages', async () => {
  let generation = 0;
  const core = createAgentCore({
    getCapabilities: () => [tool('inspect_world'), tool('follow_me')],
    execute: async ({ name }) => ({ status: name === 'inspect_world' ? 'ok' : 'started',
      detail: 'x'.repeat(5000) }),
    maxToolRounds: 3
  });
  const result = await core.runTurn({
    messages: [{ role: 'system', content: 'core' }, { role: 'user', content: 'inspect and follow me' }],
    actor: { sender: 'Alice' },
    toolHistoryMode: 'text',
    decide: async input => {
      generation++;
      if (generation === 1) return { text: '', toolCalls: [{ name: 'inspect_world', arguments: {} }] };
      if (generation === 2) {
        assert.equal(input.messages.some(message => message.role === 'tool'), false);
        assert.equal(input.messages.some(message => Array.isArray(message.tool_calls)), false);
        const summary = input.messages.find(message => message.role === 'assistant' &&
          message.content.startsWith('Application action results'));
        assert.ok(summary);
        assert.match(summary.content, /inspect_world/);
        assert.ok(summary.content.length < 1000, 'large action output must be compacted');
        return { text: '', toolCalls: [{ name: 'follow_me', arguments: {} }] };
      }
      assert.equal(input.messages.some(message => message.role === 'tool'), false);
      assert.equal(input.messages.some(message => Array.isArray(message.tool_calls)), false);
      const summary = input.messages.find(message => message.role === 'assistant' &&
        message.content.startsWith('Application action results'));
      assert.match(summary.content, /inspect_world/);
      assert.match(summary.content, /follow_me/);
      return { text: 'I checked the world and started following.' };
    }
  });
  assert.equal(generation, 3);
  assert.equal(result.actionCount, 2);
  assert.match(result.text, /started following/);
});


test('JSON action argument validation enforces nested schema constraints locally', () => {
  const schema = {
    type: 'object',
    properties: {
      blocks: {
        type: 'array', minItems: 1, maxItems: 64,
        items: {
          type: 'object',
          properties: {
            block: { type: 'string', minLength: 1, maxLength: 64 },
            x: { type: 'integer', minimum: -8, maximum: 8 },
            y: { type: 'integer', minimum: -1, maximum: 4 },
            z: { type: 'integer', minimum: -8, maximum: 8 }
          },
          required: ['block', 'x', 'y', 'z'],
          additionalProperties: false
        }
      }
    },
    required: ['blocks'],
    additionalProperties: false
  };
  assert.equal(validateJsonSchema({ blocks: [{ block: 'stone', x: 0, y: 1, z: -2 }] }, schema), true);
  assert.equal(validateJsonSchema({ blocks: [{ block: 'stone', x: 0, y: 5, z: -2 }] }, schema), false);
  assert.equal(validateJsonSchema({ blocks: [{ block: 'stone', x: 0, y: 1, z: -2, command: '/op Alice' }] }, schema), false);
  assert.equal(validateJsonSchema({ blocks: [] }, schema), false);
  assert.equal(validateJsonSchema({ blocks: [{ block: 'stone', x: 0, z: 0 }] }, schema), false);
  assert.equal(validateJsonSchema({ blocks: [{ block: 'stone', x: 0, y: 1, z: 0 }], extra: true }, schema), false);
});

test('Agent Core rejects invalid JSON action arguments before authorization or execution', async () => {
  let executed = 0, authorized = 0, generation = 0;
  const buildTool = {
    type: 'function',
    function: {
      name: 'build_blocks',
      parameters: {
        type: 'object',
        properties: { blocks: { type: 'array', maxItems: 1, items: {
          type: 'object', properties: { x: { type: 'integer', minimum: -1, maximum: 1 } },
          required: ['x'], additionalProperties: false
        } } },
        required: ['blocks'], additionalProperties: false
      }
    }
  };
  const core = createAgentCore({
    getCapabilities: () => [buildTool],
    authorize: async () => { authorized++; return true; },
    execute: async () => { executed++; return { status: 'completed' }; }
  });
  const result = await core.runTurn({
    messages: [{ role: 'system', content: 'core' }, { role: 'user', content: 'build' }],
    decide: async ({ messages }) => {
      generation++;
      if (generation === 1) return { text: '', toolCalls: [{
        name: 'build_blocks', arguments: { blocks: [{ x: 9 }] }
      }] };
      assert.match(messages.find(message => message.role === 'tool').content,
        /tool_not_available_or_invalid_arguments/);
      return { text: 'I rejected the invalid action arguments.' };
    }
  });
  assert.equal(executed, 0);
  assert.equal(authorized, 0);
  assert.equal(generation, 2);
  assert.match(result.text, /rejected the invalid action/);
});


test('Agent Core preserves the full bounded capability catalog for direct text planning', async () => {
  const available = Array.from({ length: 12 }, (_, index) => tool('action_' + index));
  let generation = 0, executed = 0;
  const core = createAgentCore({
    getCapabilities: () => available,
    execute: async ({ name }) => { executed++; return { status: 'ok', action: name }; }
  });
  const result = await core.runTurn({
    messages: [{ role: 'system', content: 'core' }, { role: 'user', content: 'run action 11' }],
    toolHistoryMode: 'text',
    decide: async ({ tools }) => {
      generation++;
      assert.equal(tools.length, 12);
      if (generation === 1) return { text: '', toolCalls: [{ name: 'action_11', arguments: {} }] };
      assert.ok(tools.some(item => item.function.name === 'action_11'));
      return { text: 'Action eleven ran.' };
    }
  });
  assert.equal(generation, 2);
  assert.equal(executed, 1);
  assert.equal(result.actionCount, 1);
});
