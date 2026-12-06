'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MOVEMENT_PACKETS,
  installMovementTickEnd
} = require('../src/behavior/movement-tick-end');

test('vanilla client tick-end is appended after each movement packet', () => {
  const packets = [];
  const client = {
    write(name, packet) {
      packets.push({ name, packet });
      return packets.length;
    }
  };
  const statuses = [];

  const result = installMovementTickEnd(client, (supported, error) => statuses.push({ supported, error }));
  assert.equal(result.installed, true);
  assert.deepEqual([...MOVEMENT_PACKETS].sort(), ['flying', 'look', 'position', 'position_look']);

  assert.equal(client.write('position_look', { x: 1 }), 1);
  assert.equal(client.write('chat', { message: 'hello' }), 3);
  assert.equal(client.write('position', { x: 2 }), 4);
  assert.deepEqual(packets, [
    { name: 'position_look', packet: { x: 1 } },
    { name: 'tick_end', packet: {} },
    { name: 'chat', packet: { message: 'hello' } },
    { name: 'position', packet: { x: 2 } },
    { name: 'tick_end', packet: {} }
  ]);
  assert.deepEqual(statuses, [{ supported: true, error: undefined }]);
});

test('unsupported legacy protocols are detected once and movement still works', () => {
  const packets = [];
  let tickEndAttempts = 0;
  let compatibilityCalls = 0;
  const client = {
    write(name, packet) {
      if (name === 'tick_end') {
        tickEndAttempts += 1;
        throw new Error('unknown packet');
      }
      packets.push({ name, packet });
      return true;
    }
  };

  installMovementTickEnd(client, supported => {
    compatibilityCalls += 1;
    assert.equal(supported, false);
  });

  assert.equal(client.write('position', { x: 1 }), true);
  assert.equal(client.write('position_look', { x: 2 }), true);
  assert.equal(tickEndAttempts, 1);
  assert.equal(compatibilityCalls, 1);
  assert.deepEqual(packets.map(packet => packet.name), ['position', 'position_look']);
});

test('hook is idempotent and preserves exceptions from the original movement write', () => {
  let writes = 0;
  const client = {
    write(name) {
      writes += 1;
      if (name === 'position') throw new Error('original write failed');
      return true;
    }
  };

  const first = installMovementTickEnd(client);
  const second = installMovementTickEnd(client);
  assert.equal(first.installed, true);
  assert.equal(second.alreadyInstalled, true);
  assert.throws(() => client.write('position', {}), /original write failed/);
  assert.equal(writes, 1);
});
