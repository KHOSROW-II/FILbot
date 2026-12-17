'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createReconnectWorkerPair, normalizeWorkerProxyUrls } = require('../src/behavior/reconnect-worker-pair');

const proxyOne = 'http://1.2.3.4:8080';
const proxyTwo = 'socks5://8.8.8.8:1080';

test('requires two distinct valid proxies when reconnect worker pairing is enabled', () => {
  assert.deepEqual(normalizeWorkerProxyUrls({ proxyUrls: [proxyOne, proxyTwo] }), [proxyOne, proxyTwo]);
  assert.throws(() => normalizeWorkerProxyUrls({ proxyUrls: [proxyOne, ''] }), /two proxy URLs/u);
  assert.throws(() => normalizeWorkerProxyUrls({ proxyUrls: [proxyOne, proxyOne] }), /different proxy endpoints/u);
  assert.throws(() => normalizeWorkerProxyUrls({ proxyUrls: [proxyOne, 'http://127.0.0.1:8080'] }));
  assert.throws(() => normalizeWorkerProxyUrls({ proxyUrls: [proxyOne, 'socks5://1.2.3.4:8080'] }), /different proxy endpoints/u);
});

test('alternates the sole Minecraft session owner after each disconnect', () => {
  const pair = createReconnectWorkerPair({ proxyUrls: [proxyOne, proxyTwo] });

  const first = pair.beginAttempt();
  assert.equal(first.workerId, 'worker-1');
  assert.equal(first.proxyUrl, proxyOne);
  assert.equal(first.paired, true);
  assert.equal(pair.markConnected(first.workerId), true);
  assert.equal(pair.status().activeWorker, 'worker-1');
  assert.throws(() => pair.beginAttempt(), /active Minecraft session/u);

  assert.equal(pair.markDisconnected(first.workerId, 'network loss'), true);
  assert.equal(pair.status().nextWorker, 'worker-2');
  const second = pair.beginAttempt();
  assert.equal(second.workerId, 'worker-2');
  assert.equal(second.proxyUrl, proxyTwo);
  assert.equal(pair.markConnected(second.workerId), true);

  assert.equal(pair.markDisconnected(second.workerId, 'server closed socket'), true);
  const third = pair.beginAttempt();
  assert.equal(third.workerId, 'worker-1');
  assert.equal(third.proxyUrl, proxyOne);
  assert.equal(pair.status().attempts, 3);
});

test('failed connection attempts also rotate workers without creating concurrent ownership', () => {
  const pair = createReconnectWorkerPair({ proxyUrls: [proxyOne, proxyTwo] });
  const first = pair.beginAttempt();
  assert.equal(pair.markAttemptFailed(first.workerId, new Error('proxy unreachable')), true);
  assert.equal(pair.status().nextWorker, 'worker-2');
  const second = pair.beginAttempt();
  assert.equal(second.workerId, 'worker-2');
  assert.equal(pair.markAttemptFailed(first.workerId, 'stale event'), false);
  assert.equal(pair.status().pendingWorker, 'worker-2');
});

test('legacy single-proxy and direct configurations retain one-worker behaviour', () => {
  const proxied = createReconnectWorkerPair({ fallbackProxyUrl: proxyOne });
  const first = proxied.beginAttempt();
  assert.equal(first.workerId, 'worker-1');
  assert.equal(first.proxyUrl, proxyOne);
  assert.equal(first.paired, false);
  assert.equal(proxied.markConnected(first.workerId), true);
  assert.equal(proxied.markDisconnected(first.workerId), true);
  assert.equal(proxied.beginAttempt().workerId, 'worker-1');

  const direct = createReconnectWorkerPair();
  assert.equal(direct.beginAttempt().proxyUrl, null);
  assert.equal(direct.status().workerCount, 1);
});
