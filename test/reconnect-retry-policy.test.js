'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { flattenChatComponentText } = require('../src/behavior/chat-component-text');
const {
  GAMEUP_LOGIN_TIMEOUT_FALLBACK_MS,
  GAMEUP_FAST_REJOIN_RETRY_MS,
  isGameupTemporaryLoginTimeout,
  isGameupAuthenticationTimeout,
  isGameupRapidReconnectLimit,
  parseGameupRetryCountdownMs,
  getGameupLoginRetryDelayMs,
  getLinearReconnectDelayMs,
  getRandomizedLinearReconnectDelayMs,
  getTransientReconnectDelayMs,
  getKickReconnectPolicy
} = require('../src/behavior/reconnect-retry-policy');

const prefix = 'Emkane Login Be Soorate Movaghat Be Dalile Talash Haye Timeout Ziad Vojood Nadarad.';

test('recognizes the GameUp temporary login timeout kick', () => {
  assert.equal(isGameupTemporaryLoginTimeout(prefix), true);
  assert.equal(isGameupTemporaryLoginTimeout('Banned from this server'), false);
});

test('recognizes GameUP authentication-window expiry and keeps automatic reconnect enabled', () => {
  const reason = 'Zaman hoviat tamam shod!';
  assert.equal(isGameupAuthenticationTimeout(reason), true);
  const policy = getKickReconnectPolicy(reason);
  assert.equal(policy.kind, 'gameup_authentication_timeout');
  assert.equal(policy.autoReconnect, true);
  assert.equal(policy.retryMode, 'randomized_linear_backoff');
  assert.equal(policy.delayMs, null, 'the normal randomized reconnect window is selected by the connection manager');
  assert.equal(isGameupAuthenticationTimeout('Connection timed out'), false);
});

test('recognizes GameUP rapid rejoin rejection and waits longer than five seconds', () => {
  const reason = 'Khili sari darid vared mishid, chand sanei sabr konid.';
  assert.equal(isGameupRapidReconnectLimit(reason), true);
  const policy = getKickReconnectPolicy(reason);
  assert.equal(policy.kind, 'gameup_rapid_rejoin_limit');
  assert.equal(policy.autoReconnect, true);
  assert.equal(policy.retryMode, 'fixed_backoff');
  assert.equal(policy.delayMs, GAMEUP_FAST_REJOIN_RETRY_MS);
  assert.ok(policy.delayMs > 5000);
  assert.equal(isGameupRapidReconnectLimit('Invalid password'), false);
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

test('applies the parsed GameUp countdown to the serialized kick component used by Mineflayer', () => {
  const serializedReason = JSON.stringify({
    text: '',
    extra: [
      { text: 'Emkane Login Be Soorate Movaghat Be Dalile' },
      { text: 'Talash Haye Timeout Ziad Vojood Nadarad.' },
      { text: ' Dar ' },
      { text: '9 Daghighe 59 Saniye' },
      { text: ' Digar Talash Konid.' }
    ]
  });
  const detail = flattenChatComponentText(serializedReason);
  const policy = getKickReconnectPolicy(detail);
  assert.equal(policy.kind, 'server_rate_limit');
  assert.equal(policy.delayMs, 10 * 60 * 1000);
  assert.equal(policy.retryMode, 'server_retry_after');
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

test('randomized reconnect windows start at 0.50–2.50 seconds and advance by one second per attempt', () => {
  const cases = [
    [1, 500, 2500],
    [2, 2500, 3500],
    [3, 7000, 10000],
    [4, 8000, 11000],
    [5, 9000, 12000],
    [6, 10000, 13000]
  ];
  for (const [attempt, minimum, maximum] of cases) {
    assert.equal(getRandomizedLinearReconnectDelayMs(attempt, () => 0), minimum);
    assert.equal(getRandomizedLinearReconnectDelayMs(attempt, () => 0.999999), maximum);
    const middle = getRandomizedLinearReconnectDelayMs(attempt, () => 0.37);
    assert.ok(middle >= minimum && middle <= maximum);
    assert.equal(middle % 10, 0, 'delay must preserve centisecond precision');
  }
});

test('randomized reconnect delays accept deterministic fractional-second values', () => {
  assert.equal(getRandomizedLinearReconnectDelayMs(1, () => 0.08), 660);
  assert.equal(getRandomizedLinearReconnectDelayMs(1, () => 0.43), 1360);
  assert.equal(getRandomizedLinearReconnectDelayMs(1, () => 0.7), 1900);
  assert.equal(getRandomizedLinearReconnectDelayMs(3, () => 0), 7000);
  assert.equal(getRandomizedLinearReconnectDelayMs(3, () => 0.999999), 10000);
  assert.throws(() => getRandomizedLinearReconnectDelayMs(0), /positive safe integer/);
  assert.throws(() => getRandomizedLinearReconnectDelayMs(1, () => 1), /\[0, 1\)/u);
  assert.throws(() => getRandomizedLinearReconnectDelayMs(1, 'random'), /must be a function/u);
  assert.ok(getRandomizedLinearReconnectDelayMs(Number.MAX_SAFE_INTEGER, () => 0.5) <= 2147483640);
});

test('uses bounded exponential backoff for ordinary transient failures when explicitly requested', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(getTransientReconnectDelayMs),
    [1000, 2000, 4000, 8000, 16000, 32000, 60000]);
  assert.equal(getTransientReconnectDelayMs(1000), 60000);
});

test('classifies ordinary transient kicks with randomized linear cooldown windows', () => {
  const policy = getKickReconnectPolicy('Connection reset by peer');
  assert.equal(policy.autoReconnect, true);
  assert.equal(policy.retryMode, 'randomized_linear_backoff');
  assert.equal(policy.delayMs, null, 'the caller selects a fresh random delay for each attempt');
});

test('classifies permanent access blocks and rejected credentials as manual intervention', () => {
  assert.equal(getKickReconnectPolicy('You are banned from this server').autoReconnect, false);
  assert.equal(getKickReconnectPolicy('You are not whitelisted').retryMode, 'manual_required');
  assert.equal(getKickReconnectPolicy('Invalid password').kind, 'authentication_rejected');
});

test('honors GameUp JSON countdown with a one-second safety margin', () => {
  const policy = getKickReconnectPolicy(
    'Emkane Login Be Soorate Movaghat Be DalileTalash Haye Timeout Ziad Vojood Nadarad. Dar 9 Daghighe 59 Saniye Digar Talash Konid.'
  );
  assert.equal(policy.kind, 'server_rate_limit');
  assert.equal(policy.retryMode, 'server_retry_after');
  assert.equal(policy.delayMs, 600000);
});

test('uses distinct bounded policies for full and maintenance servers', () => {
  assert.equal(getKickReconnectPolicy('The server is full').delayMs, 15000);
  assert.equal(getKickReconnectPolicy('Server is under maintenance').delayMs, 30000);
  assert.equal(getKickReconnectPolicy('Server is restarting').delayMs, 30000);
});

test('pauses for whitelist, version and verification issues but spaces duplicate-session retries', () => {
  assert.equal(getKickReconnectPolicy('You are not whitelisted').kind, 'whitelist_or_network_access');
  assert.equal(getKickReconnectPolicy('Outdated client').autoReconnect, false);
  assert.equal(getKickReconnectPolicy('Please complete verification').kind, 'verification_required');
  assert.equal(getKickReconnectPolicy('You are already logged in').delayMs, 30000);
});
