'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isOnlineAt, createOperatingSchedule } = require('../src/behavior/operating-schedule');

test('default midnight-to-noon schedule is online from noon until midnight', () => {
  const at = (hour, minute = 0) => new Date(Date.UTC(2026, 0, 1, hour, minute));
  assert.equal(isOnlineAt(at(0), { timeZone: 'UTC' }), false);
  assert.equal(isOnlineAt(at(11, 59), { timeZone: 'UTC' }), false);
  assert.equal(isOnlineAt(at(12), { timeZone: 'UTC' }), true);
  assert.equal(isOnlineAt(at(23, 59), { timeZone: 'UTC' }), true);
});

test('supports schedules that cross midnight', () => {
  const at = (hour, minute = 0) => new Date(Date.UTC(2026, 0, 1, hour, minute));
  assert.equal(isOnlineAt(at(22), { onlineTime: '22:00', offlineTime: '06:00', timeZone: 'UTC' }), true);
  assert.equal(isOnlineAt(at(4), { onlineTime: '22:00', offlineTime: '06:00', timeZone: 'UTC' }), true);
  assert.equal(isOnlineAt(at(12), { onlineTime: '22:00', offlineTime: '06:00', timeZone: 'UTC' }), false);
});

test('schedule rejects invalid clocks, equal boundaries and time zones', () => {
  assert.throws(() => isOnlineAt(new Date(), { onlineTime: '24:00' }), /HH:MM/u);
  assert.throws(() => isOnlineAt(new Date(), { onlineTime: '12:00', offlineTime: '12:00' }), /different/u);
  assert.throws(() => createOperatingSchedule({ enabled: true, timeZone: 'Not/AZone' }), /time zone/u);
});

test('disabled schedule stays online and enabled schedule emits only transitions', () => {
  let date = new Date('2026-01-01T11:59:00Z');
  let tick;
  const changes = [];
  const schedule = createOperatingSchedule({
    enabled: true, timeZone: 'UTC', now: () => date,
    setIntervalFn: fn => { tick = fn; return 1; }, clearIntervalFn: () => {},
    onChange: change => changes.push(change)
  });
  assert.equal(schedule.status().online, false);
  date = new Date('2026-01-01T12:00:00Z');
  tick();
  tick();
  assert.equal(changes.filter(item => item.changed).length, 1);
  assert.equal(changes.at(-1).online, true);
  schedule.close();
});
