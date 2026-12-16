'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseProxyUrl, isPublicAddress } = require('../src/behavior/proxy-connector');

test('proxy URLs normalize supported schemes and bare IPv4 endpoints', () => {
  assert.deepEqual(parseProxyUrl('1.2.3.4:8080'), {
    protocol: 'http', host: '1.2.3.4', port: 8080, url: 'http://1.2.3.4:8080'
  });
  assert.equal(parseProxyUrl('socks5://8.8.8.8:1080').protocol, 'socks5');
  assert.equal(parseProxyUrl('https://1.1.1.1:443').protocol, 'https');
});

test('proxy URL parser rejects unsafe, private and authenticated endpoints', () => {
  for (const value of ['127.0.0.1:8080', '10.0.0.1:80', '192.168.1.2:3128', '169.254.1.2:80',
    'http://8.8.8.8:8080/path', 'http://user:pass@8.8.8.8:8080',
    'ftp://8.8.8.8:21', 'example.com:8080', '8.8.8.8']) {
    assert.throws(() => parseProxyUrl(value), undefined, value);
  }
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('127.0.0.1'), false);
});
