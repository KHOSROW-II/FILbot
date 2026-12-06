'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MOVEMENT_PACKETS,
  FEATURE,
  installMovementTickEnd
} = require('../src/behavior/movement-tick-end');

function makeBot(supported) {
  const packets = [];
  const client = {
    state: 'play',
    write(name, packet) {
      packets.push({ name, packet });
      return packets.length;
    }
  };
  const bot = {
    _client: client,
    supportFeature(feature) {
      assert.equal(feature, FEATURE);
      return supported;
    }
  };
  return { bot, client, packets };
}

test('tick_end is appended only on protocols that advertise the packet', () => {
  const { bot, client, packets } = makeBot(true);
  const statuses = [];
  const originalWrite = client.write;
  const result = installMovementTickEnd(bot, (supported, error) => statuses.push({ supported, error }));

  assert.equal(result.installed, true);
  assert.equal(result.supported, true);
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

  result.cleanup();
  assert.equal(client.write, originalWrite);
});

test('legacy protocol never receives the unsupported tick_end packet', () => {
  const { bot, client, packets } = makeBot(false);
  let compatibilityCalls = 0;
  const result = installMovementTickEnd(bot, supported => {
    compatibilityCalls += 1;
    assert.equal(supported, false);
  });

  assert.equal(result.installed, false);
  assert.equal(result.reason, 'packet_not_supported_by_protocol');
  assert.equal(client.write('position', { x: 1 }), 1);
  assert.equal(client.write('position_look', { x: 2 }), 2);
  assert.deepEqual(packets.map(packet => packet.name), ['position', 'position_look']);
  assert.equal(compatibilityCalls, 1);
});

test('missing feature metadata safely disables tick_end injection', () => {
  const { client, packets } = makeBot(true);
  const result = installMovementTickEnd({ _client: client });
  assert.equal(result.installed, false);
  assert.equal(result.reason, 'protocol_features_unavailable');
  client.write('position', {});
  assert.deepEqual(packets.map(packet => packet.name), ['position']);
});

test('packet-write failure disables the wrapper without suppressing movement', () => {
  const packets = [];
  const client = {
    write(name, packet) {
      if (name === 'tick_end') throw new Error('tick_end write failed');
      packets.push({ name, packet });
      return packets.length;
    }
  };
  const bot = { _client: client, supportFeature: () => true };
  const statuses = [];
  const result = installMovementTickEnd(bot, (supported, error) => statuses.push({ supported, error }));

  assert.equal(client.write('position', {}), 1);
  assert.deepEqual(statuses.map(x => x.supported), [true, false]);
  assert.match(statuses[1].error.message, /tick_end write failed/);
  assert.deepEqual(packets.map(packet => packet.name), ['position']);
  assert.equal(result.state.active, false);
});

test('the wrapper preserves exceptions from original movement writes', () => {
  const client = {
    write(name) {
      if (name === 'position') throw new Error('original write failed');
      return true;
    }
  };
  const bot = { _client: client, supportFeature: () => true };
  installMovementTickEnd(bot);
  assert.throws(() => client.write('position', {}), /original write failed/);
});
