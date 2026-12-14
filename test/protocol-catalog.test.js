'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getProtocolPacketCatalog, containerFields } = require('../src/web/protocol-catalog');

const mcData = {
  version: { minecraftVersion: '1.20.4' },
  protocol: {
    play: {
      toServer: {
        types: {
          packet: ['container', [
            { name: 'name', type: 'varint' },
            { name: 'params', type: ['switch', {
              compareTo: 'name',
              fields: {
                teleport_confirm: 'packet_teleport_confirm',
                chat_command: 'packet_chat_command'
              }
            }] }
          ]],
          packet_teleport_confirm: ['container', [
            { name: 'teleportId', type: 'varint' }
          ]],
          packet_chat_command: ['container', [
            { name: 'command', type: 'string' },
            { name: 'timestamp', type: 'i64' },
            { name: 'salt', type: 'i64' },
            { name: 'argumentSignatures', type: ['array', { countType: 'varint', type: 'argument_signature' }] },
            { name: 'signedPreview?', type: ['option', 'string'] }
          ]]
        }
      }
    },
    login: {
      toServer: {
        types: {
          packet: ['container', [
            { name: 'name', type: 'varint' },
            { name: 'params', type: ['switch', {
              compareTo: 'name',
              fields: { login_plugin_response: 'packet_login_plugin_response' }
            }] }
          ]],
          packet_login_plugin_response: ['container', [
            { name: 'messageId', type: 'varint' },
            { name: 'data?', type: ['option', 'restBuffer'] }
          ]]
        }
      }
    }
  }
};

test('protocol catalog enumerates only serverbound packets for the selected state', () => {
  const catalog = getProtocolPacketCatalog(mcData, 'play');
  assert.equal(catalog.state, 'play');
  assert.equal(catalog.version, '1.20.4');
  assert.deepEqual(catalog.packets.map(packet => packet.name), ['chat_command', 'teleport_confirm']);
  assert.deepEqual(catalog.packets.find(packet => packet.name === 'teleport_confirm').fields, [
    { name: 'teleportId', optional: false, type: 'varint' }
  ]);
  assert.equal(catalog.packets.find(packet => packet.name === 'chat_command').fields.at(-1).optional, true);
});

test('protocol catalog supports login-stage packet fields and rejects unknown stages', () => {
  const catalog = getProtocolPacketCatalog(mcData, 'login');
  assert.deepEqual(catalog.packets.map(packet => packet.name), ['login_plugin_response']);
  assert.equal(catalog.packets[0].fields[1].name, 'data');
  assert.equal(catalog.packets[0].fields[1].optional, true);
  assert.throws(() => getProtocolPacketCatalog(mcData, 'handshaking'), /state must be/);
});

test('field inspection is bounded and returns no field definitions for unsupported structures', () => {
  assert.deepEqual(containerFields(['switch', { compareTo: 'kind', fields: {} }]), []);
  const fields = Array.from({ length: 70 }, (_, index) => ({ name: 'f' + index, type: 'varint' }));
  assert.equal(containerFields(['container', fields]).length, 64);
});

test('installed Minecraft 1.20.4 data produces real serverbound packet names', () => {
  const minecraftData = require('minecraft-data');
  const data = minecraftData('1.20.4');
  const play = getProtocolPacketCatalog(data, 'play');
  const login = getProtocolPacketCatalog(data, 'login');
  assert.ok(play.packets.some(packet => packet.name === 'custom_payload'));
  assert.ok(play.packets.some(packet => packet.name === 'flying'));
  assert.ok(!login.packets.some(packet => packet.name === 'login_start'));
  assert.ok(!login.packets.some(packet => packet.name === 'encryption_begin'));
});
