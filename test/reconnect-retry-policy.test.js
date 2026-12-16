'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { flattenChatComponentText } = require('../src/behavior/chat-component-text');
const {
  GAMEUP_LOGIN_TIMEOUT_FALLBACK_MS,
  isGameupTemporaryLoginTimeout,
  parseGameupRetryCountdownMs,
  getGameupLoginRetryDelayMs,
  getLinearReconnectDelayMs
} = require('../src/behavior/reconnect-retry-policy');

const prefix = 'Emkane Login Be Soorate Movaghat Be Dalile Talash Haye Timeout Ziad Vojood Nadarad.';

test('recognizes the GameUp temporary login timeout kick', () => {
  assert.equal(isGameupTemporaryLoginTimeout(prefix), true);
  assert.equal(isGameupTemporaryLoginTimeout('Banned from this server'), false);
});

test('parses the exact retry countdown from the GameUp kick text', () => {
  assert.equal(parseGameupRetryCountdownMs(prefix + ' Dar 10 Daghighe 1 Saniye Digar Talash Konid.'), 601000);
  assert.equal(getGameupLoginRetryDelayMs(prefix + ' Dar 9 Daghighe 25 Saniye Digar Talash Konid.'), 565000);
  assert.equal(parseGameupRetryCountdownMs('Dar 42 Saniye Digar Talash Konid.'), 42000);
});

test('recognizes the actual nested GameUp JSON component and its countdown', () => {
  const component = {
    text: '',
    extra: [
      { bold: true, color: 'red', text: 'GAMEUP' },
      { text: '\\n' },
      { color: 'gray', text: 'Emkane Login Be Soorate Movaghat Be Dalile' },
      { color: 'gray', text: 'Talash Haye Timeout Ziad Vojood Nadarad.' },
      { text: '\\n \\n' },
      {
        color: 'yellow',
        text: 'Dar ',
        extra: [
          { color: 'white', text: '9 Daghighe 25 Saniye' },
          { text: ' Digar Talash Konid.' }
        ]
      }
    ]
  };
  const flattened = flattenChatComponentText(component);
  assert.match(flattened, /DalileTalash/u);
  assert.equal(getGameupLoginRetryDelayMs(flattened), 565000);
});

test('uses the 10 minute and 1 second fallback when the temporary timeout has no countdown', () => {
  assert.equal(getGameupLoginRetryDelayMs(prefix), GAMEUP_LOGIN_TIMEOUT_FALLBACK_MS);
  assert.equal(getGameupLoginRetryDelayMs('Some unrelated kick reason'), null);
});

test('parses Persian and Arabic-Indic countdown digits', () => {
  assert.equal(parseGameupRetryCountdownMs('Dar ۹ Daghighe ۲۵ Saniye Digar Talash Konid.'), 565000);
  assert.equal(parseGameupRetryCountdownMs('Dar ٩ Daghighe ٢٥ Saniye Digar Talash Konid.'), 565000);
});

test('linear retry delay increases by one second per failed attempt without an attempt limit', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(getLinearReconnectDelayMs), [1000, 2000, 3000, 4000, 5000]);
  assert.equal(getLinearReconnectDelayMs(1000), 1000000);
  assert.throws(() => getLinearReconnectDelayMs(0), /positive safe integer/);
});
