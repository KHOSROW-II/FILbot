'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const MAX_PROFILE_BYTES = 256 * 1024;
const MAX_ITEMS = 32;
const MAX_TEXT = 320;
const ENV_KEYS = Object.freeze({
  primary: 'FILBOT_PROFILE_ENCRYPTION_KEY',
  shareA: 'FILBOT_PROFILE_DECRYPTION_KEY_1',
  shareB: 'FILBOT_PROFILE_DECRYPTION_KEY_2'
});

function fail(code, message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}
function readKeyMaterial(env) {
  const values = Object.fromEntries(Object.entries(ENV_KEYS).map(([key, name]) => [key, env[name]]));
  const supplied = Object.values(values).filter(value => value !== undefined && value !== '');
  if (!supplied.length) return { enabled: false, reason: 'keys_missing' };
  if (supplied.length !== 3 ||
      typeof values.primary !== 'string' || !/^[a-f0-9]{16}$/iu.test(values.primary) ||
      typeof values.shareA !== 'string' || !/^[a-f0-9]{32}$/iu.test(values.shareA) ||
      typeof values.shareB !== 'string' || !/^[a-f0-9]{32}$/iu.test(values.shareB)) {
    throw fail('PROFILE_KEY_CONFIGURATION_INVALID',
      'Set all three profile-key environment variables: one 64-bit hex key and two 128-bit hex key shares.');
  }
  return { enabled: true, material: Buffer.concat([
    Buffer.from(values.primary, 'hex'), Buffer.from(values.shareA, 'hex'), Buffer.from(values.shareB, 'hex')
  ]) };
}
function dateKey(time) { return new Date(time).toISOString().slice(0, 10); }
function cleanText(value, maxLength = MAX_TEXT) {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFKC').replace(/[\x00-\x1f\x7f]/gu, ' ').replace(/\s+/gu, ' ').trim();
  return text && text.length <= maxLength ? text : null;
}
function appendBounded(array, item, max = MAX_ITEMS) {
  if (item === null || item === undefined) return;
  const key = typeof item === 'string' ? item.toLowerCase() : JSON.stringify(item);
  const index = array.findIndex(existing => (typeof existing === 'string' ? existing.toLowerCase() : JSON.stringify(existing)) === key);
  if (index >= 0) array.splice(index, 1);
  array.push(item);
  while (array.length > max) array.shift();
}
function createEmptyProfile(player, now) {
  return {
    version: 1, player, createdAt: now, updatedAt: now,
    psychology: { selfDescriptions: [] }, mood: { selfReports: [] }, personalMemories: [],
    physical: { phoneNumbers: [], addresses: [], emails: [], other: [] },
    socialBehavior: {
      publicMessages: 0, directBotMessages: 0, botReplies: 0, botConversations: 0,
      followups: 0, warmSignals: 0, returnVisits: 0, publicDays: [], botDays: [],
      conversationPartners: [], firstSeenAt: now, lastSeenAt: now,
      lastPublicMessageAt: null, lastBotInteractionAt: null, lastJoinAt: null
    }
  };
}
function validateProfile(profile, player) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile) ||
      Object.keys(profile).sort().join(',') !== 'createdAt,mood,personalMemories,physical,player,psychology,socialBehavior,updatedAt,version' ||
      profile.version !== 1 || profile.player !== player ||
      !Number.isSafeInteger(profile.createdAt) || !Number.isSafeInteger(profile.updatedAt) || profile.updatedAt < profile.createdAt) return false;
  const p = profile.psychology, m = profile.mood, phy = profile.physical, s = profile.socialBehavior;
  const list = (value, max, maxLength = MAX_TEXT) => Array.isArray(value) && value.length <= max && value.every(item => {
    if (typeof item === 'string') return Boolean(cleanText(item, maxLength));
    return item && typeof item === 'object' && !Array.isArray(item) &&
      Object.keys(item).sort().join(',') === 'at,source,text' &&
      Number.isSafeInteger(item.at) && ['self_report', 'observed_interaction', 'operator'].includes(item.source) &&
      Boolean(cleanText(item.text, maxLength));
  });
  if (!p || Object.keys(p).join(',') !== 'selfDescriptions' || !list(p.selfDescriptions, 16)) return false;
  if (!m || Object.keys(m).join(',') !== 'selfReports' || !list(m.selfReports, 16)) return false;
  if (!Array.isArray(profile.personalMemories) || profile.personalMemories.length > 32 ||
      !profile.personalMemories.every(item => item && Object.keys(item).sort().join(',') === 'at,source,text' &&
        Number.isSafeInteger(item.at) && item.source === 'self_report' && Boolean(cleanText(item.text, MAX_TEXT * 2)))) return false;
  if (!phy || Object.keys(phy).sort().join(',') !== 'addresses,emails,other,phoneNumbers' ||
      !list(phy.phoneNumbers, 8, 64) || !list(phy.addresses, 8, 180) ||
      !list(phy.emails, 8, 120) || !list(phy.other, 12, 180)) return false;
  const numeric = ['publicMessages', 'directBotMessages', 'botReplies', 'botConversations', 'followups', 'warmSignals', 'returnVisits'];
  if (!s || Object.keys(s).sort().join(',') !== 'botConversations,botDays,botReplies,conversationPartners,directBotMessages,firstSeenAt,followups,lastBotInteractionAt,lastJoinAt,lastPublicMessageAt,lastSeenAt,publicDays,publicMessages,returnVisits,warmSignals' ||
      numeric.some(key => !Number.isSafeInteger(s[key]) || s[key] < 0 || s[key] > 10000000) ||
      !list(s.publicDays, 60, 10) || !list(s.botDays, 60, 10) ||
      !Array.isArray(s.conversationPartners) || s.conversationPartners.length > 32 ||
      !s.conversationPartners.every(item => item && Object.keys(item).sort().join(',') === 'count,lastAt,username' &&
        PLAYER.test(item.username || '') && Number.isSafeInteger(item.count) && item.count >= 1 && Number.isSafeInteger(item.lastAt)) ||
      !Number.isSafeInteger(s.firstSeenAt) || !Number.isSafeInteger(s.lastSeenAt) || s.lastSeenAt < s.firstSeenAt ||
      ![s.lastPublicMessageAt, s.lastBotInteractionAt, s.lastJoinAt].every(value => value === null || Number.isSafeInteger(value))) return false;
  return true;
}

function createEncryptedPlayerProfileStore({ directory, server, env = process.env, now = Date.now, io = fsp } = {}) {
  if (typeof directory !== 'string' || !directory || !HASH.test(server || '') ||
      !env || typeof env !== 'object' || typeof now !== 'function' || !io || typeof io.open !== 'function') {
    throw TypeError('Invalid encrypted player-profile store configuration');
  }
  let keyConfig, keyConfigError = null;
  try { keyConfig = readKeyMaterial(env); }
  catch (error) { keyConfig = { enabled: false, reason: 'keys_invalid' }; keyConfigError = error; }
  const baseDir = path.resolve(directory), dir = path.join(baseDir, server);
  const lockname = path.join(dir, '.player-profiles.lock');
  let state = keyConfig.enabled ? 'new' : keyConfig.reason === 'keys_invalid' ? 'failed' : 'disabled';
  let key = keyConfig.enabled ? Buffer.from(crypto.hkdfSync('sha256', keyConfig.material, Buffer.from(server, 'hex'),
    'FILbot/player-profile/aes-256-gcm/v1', 32)) : null;
  if (keyConfig.material) keyConfig.material.fill(0);
  let lock = null, closed = false, initPromise = null, maintenance = false, maintenanceTask = null;
  const chains = new Map(), flags = fs.constants;

  function profileId(player) {
    return crypto.createHmac('sha256', key).update(server + '\0' + player.toLowerCase()).digest('hex');
  }
  function aad(player) { return Buffer.from('FILbot-player-profile:v1:' + server + ':' + player.toLowerCase(), 'utf8'); }
  async function ensureDirectory() {
    if (!flags.O_NOFOLLOW) throw fail('PROFILE_INIT_FAILED', 'No-follow file opens are required for profile storage.');
    const root = path.parse(baseDir).root;
    let current = root;
    for (const part of baseDir.slice(root.length).split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      try { await io.mkdir(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      const st = await io.lstat(current);
      if (!st.isDirectory() || st.isSymbolicLink()) throw fail('PROFILE_INIT_FAILED', 'Profile storage path contains a symlink or non-directory.');
      if (current === baseDir && (st.mode & 0o077) !== 0) throw fail('PROFILE_INIT_FAILED', 'Profile directory must have mode 0700.');
    }
    try { await io.mkdir(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const st = await io.lstat(dir);
    if (!st.isDirectory() || st.isSymbolicLink() || (st.mode & 0o077) !== 0) {
      throw fail('PROFILE_INIT_FAILED', 'Per-server profile directory must be private (mode 0700).');
    }
  }
  async function syncDirectory() {
    let handle;
    try { handle = await io.open(dir, flags.O_RDONLY | (flags.O_DIRECTORY || 0) | flags.O_NOFOLLOW); await handle.sync(); }
    finally { if (handle) await handle.close(); }
  }
  async function acquireLock() {
    let handle;
    try { handle = await io.open(lockname, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW, 0o600); }
    catch (error) { if (error.code === 'EEXIST') throw fail('PROFILE_LOCKED', 'Another process owns the encrypted profile store; stale locks require operator inspection.', error); throw error; }
    try {
      lock = { stat: await handle.stat(), token: crypto.randomBytes(24).toString('hex') };
      await handle.writeFile(JSON.stringify({ version: 1, pid: process.pid, token: lock.token, createdAt: now() }));
      await handle.sync();
    } finally { await handle.close(); }
    await syncDirectory();
  }
  async function assertLock() {
    if (!lock) throw fail('PROFILE_LOCKED', 'Encrypted profile store lock is not owned.');
    let handle;
    try {
      handle = await io.open(lockname, flags.O_RDONLY | flags.O_NOFOLLOW);
      const stat = await handle.stat(), doc = JSON.parse((await handle.readFile()).toString('utf8'));
      if (stat.dev !== lock.stat.dev || stat.ino !== lock.stat.ino || doc.token !== lock.token || doc.pid !== process.pid) throw Error('Profile lock ownership mismatch.');
    } catch (error) { throw fail('PROFILE_LOCKED', 'Encrypted profile store lock ownership is uncertain.', error); }
    finally { if (handle) await handle.close(); }
  }
  async function readProfileFile(player) {
    const filename = path.join(dir, profileId(player) + '.json.enc');
    let handle;
    try {
      handle = await io.open(filename, flags.O_RDONLY | flags.O_NOFOLLOW);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.size > MAX_PROFILE_BYTES) throw fail('PROFILE_CORRUPT', 'Encrypted player-profile file has unsafe type, permissions or size.');
      const bytes = await handle.readFile();
      if (bytes.length > MAX_PROFILE_BYTES) throw fail('PROFILE_CORRUPT', 'Encrypted player-profile file exceeds the size limit.');
      let envelope;
      try { envelope = JSON.parse(bytes.toString('utf8')); } catch (error) { throw fail('PROFILE_CORRUPT', 'Encrypted player-profile envelope is invalid JSON.', error); }
      if (!envelope || Object.keys(envelope).sort().join(',') !== 'algorithm,ciphertext,nonce,tag,version' ||
          envelope.version !== 1 || envelope.algorithm !== 'aes-256-gcm' ||
          typeof envelope.nonce !== 'string' || typeof envelope.tag !== 'string' || typeof envelope.ciphertext !== 'string') throw fail('PROFILE_CORRUPT', 'Encrypted player-profile envelope schema is invalid.');
      const nonce = Buffer.from(envelope.nonce, 'base64'), tag = Buffer.from(envelope.tag, 'base64'), ciphertext = Buffer.from(envelope.ciphertext, 'base64');
      if (nonce.length !== 12 || tag.length !== 16 || ciphertext.length > MAX_PROFILE_BYTES) throw fail('PROFILE_CORRUPT', 'Encrypted player-profile envelope fields are invalid.');
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
        decipher.setAAD(aad(player)); decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        try {
          const profile = JSON.parse(plaintext.toString('utf8'));
          if (!validateProfile(profile, player)) throw fail('PROFILE_CORRUPT', 'Decrypted player-profile schema is invalid.');
          return profile;
        } finally { plaintext.fill(0); }
      } catch (error) {
        if (error.code === 'PROFILE_CORRUPT') throw error;
        throw fail('PROFILE_DECRYPT_FAILED', 'Encrypted player-profile authentication or decryption failed.', error);
      } finally { nonce.fill(0); tag.fill(0); ciphertext.fill(0); }
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    finally { if (handle) await handle.close(); }
  }
  async function writeProfile(profile) {
    await assertLock();
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aad(profile.player));
    const plaintext = Buffer.from(JSON.stringify(profile), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const envelope = Buffer.from(JSON.stringify({
      version: 1, algorithm: 'aes-256-gcm', nonce: nonce.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64')
    }) + '\n');
    if (envelope.length > MAX_PROFILE_BYTES) throw fail('PROFILE_WRITE_FAILED', 'Encrypted player profile exceeds the size limit.');
    const target = path.join(dir, profileId(profile.player) + '.json.enc');
    const temporary = target + '.stage-' + crypto.randomBytes(12).toString('hex') + '.tmp';
    let handle, created = false;
    try {
      await assertLock();
      handle = await io.open(temporary, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW, 0o600);
      created = true; await handle.writeFile(envelope); await handle.sync(); await handle.close(); handle = null;
      await assertLock(); await io.rename(temporary, target); created = false; await syncDirectory();
    } catch (error) { throw fail('PROFILE_WRITE_FAILED', 'Encrypted player-profile write failed or its durability is uncertain.', error); }
    finally {
      if (handle) await handle.close();
      if (created) { try { await io.unlink(temporary); } catch (_) {} }
      plaintext.fill(0); envelope.fill(0); ciphertext.fill(0); nonce.fill(0);
    }
  }
  async function initialize() {
    if (state === 'disabled') return status();
    if (state === 'failed') throw keyConfigError || fail('PROFILE_INIT_FAILED', 'Encrypted profile configuration is invalid.');
    if (initPromise) return initPromise;
    if (state !== 'new') throw fail('PROFILE_INIT_FAILED', 'Encrypted profile store cannot initialize in its current state.');
    state = 'initializing';
    initPromise = (async () => {
      try { await ensureDirectory(); await acquireLock(); state = 'ready'; return status(); }
      catch (error) { state = 'failed'; throw error.code ? error : fail('PROFILE_INIT_FAILED', 'Encrypted profile storage initialization failed.', error); }
    })();
    return initPromise;
  }
  function enqueue(player, operation) {
    if (!PLAYER.test(player || '')) return Promise.reject(TypeError('Invalid Minecraft player name.'));
    player = player.toLowerCase();
    if (state === 'disabled') return Promise.resolve(null);
    if (state !== 'ready' || closed || maintenance) return Promise.reject(fail('PROFILE_NOT_READY', 'Encrypted profile store is not ready for writes.'));
    const prior = chains.get(player) || Promise.resolve();
    const current = prior.catch(() => {}).then(async () => {
      await assertLock();
      const profile = await readProfileFile(player) || createEmptyProfile(player, now());
      const result = await operation(profile);
      profile.updatedAt = now();
      if (!Number.isSafeInteger(profile.updatedAt) || profile.updatedAt < profile.createdAt || !validateProfile(profile, player)) throw fail('PROFILE_WRITE_FAILED', 'Profile update produced an invalid schema or timestamp.');
      await writeProfile(profile);
      return result === undefined ? profile : result;
    });
    chains.set(player, current);
    return current.finally(() => { if (chains.get(player) === current) chains.delete(player); });
  }
  async function get(player) {
    if (!PLAYER.test(player || '')) throw TypeError('Invalid Minecraft player name.');
    player = player.toLowerCase();
    if (state === 'disabled') return null;
    if (state !== 'ready' || closed) throw fail('PROFILE_NOT_READY', 'Encrypted profile store is not ready.');
    const previous = chains.get(player);
    if (previous) await previous.catch(() => {});
    await assertLock(); return readProfileFile(player);
  }
  function recordPublicMessage({ player, message, mentionedPlayers = [] } = {}) {
    const text = cleanText(message, 256);
    if (!PLAYER.test(player || '') || !text || !Array.isArray(mentionedPlayers)) return Promise.resolve(null);
    return enqueue(player, profile => {
      const social = profile.socialBehavior, time = now();
      if (!Number.isSafeInteger(time)) throw fail('PROFILE_WRITE_FAILED', 'Profile clock is invalid.');
      social.publicMessages = Math.min(10000000, social.publicMessages + 1);
      social.lastSeenAt = time; social.lastPublicMessageAt = time;
      appendBounded(social.publicDays, dateKey(time), 60);
      for (const target of mentionedPlayers.slice(0, 8)) {
        if (!PLAYER.test(target || '') || target.toLowerCase() === player.toLowerCase()) continue;
        const entry = social.conversationPartners.find(item => item.username.toLowerCase() === target.toLowerCase());
        if (entry) { entry.count = Math.min(10000000, entry.count + 1); entry.lastAt = time; }
        else appendBounded(social.conversationPartners, { username: target, count: 1, lastAt: time }, 32);
      }
      if (/\b(?:thanks|thank you|thx|cheers|gg|good game|nice|well done|hello|hey|hi)\b/iu.test(text) ||
          /(?:ممنون|مرسی|دمت گرم|سلام|درود|خسته نباشی)/u.test(text)) social.warmSignals = Math.min(10000000, social.warmSignals + 1);
      return { accepted: true };
    });
  }
  function recordJoin(player) {
    return enqueue(player, profile => {
      const social = profile.socialBehavior, time = now(), previous = social.lastJoinAt;
      if (previous !== null && time - previous >= 30 * 60000) social.returnVisits = Math.min(10000000, social.returnVisits + 1);
      social.lastJoinAt = time; social.lastSeenAt = time; appendBounded(social.publicDays, dateKey(time), 60);
      return { accepted: true };
    });
  }
  function recordBotInteraction({ player, message, followup } = {}) {
    const text = cleanText(message || '', 256) || '';
    return enqueue(player, profile => {
      const social = profile.socialBehavior, time = now(), last = social.lastBotInteractionAt;
      social.directBotMessages = Math.min(10000000, social.directBotMessages + 1);
      social.botReplies = Math.min(10000000, social.botReplies + 1);
      if (last === null || time - last >= 30 * 60000) social.botConversations = Math.min(10000000, social.botConversations + 1);
      const isFollowup = followup === undefined ? last !== null && time >= last && time - last < 5 * 60000 : Boolean(followup);
      if (isFollowup) social.followups = Math.min(10000000, social.followups + 1);
      if (/\b(?:thanks|thank you|thx|appreciate|nice|good bot|great|cool|haha|lol)\b/iu.test(text) ||
          /(?:ممنون|مرسی|دمت گرم|عالی|خوبه|باحال|خخخ)/u.test(text)) social.warmSignals = Math.min(10000000, social.warmSignals + 1);
      social.lastBotInteractionAt = time; social.lastSeenAt = time; appendBounded(social.botDays, dateKey(time), 60);
      return { accepted: true, followup: isFollowup };
    });
  }
  function recordPersonalData({ player, message } = {}) {
    const text = cleanText(message, 256);
    if (!PLAYER.test(player || '') || !text) return Promise.resolve({ accepted: false });
    return enqueue(player, profile => {
      const time = now();
      let match, accepted = false;
      match = /^(?:@?[a-z0-9_]{1,16}\s+)?remember(?: that)? i (.{3,220})$/iu.exec(text);
      if (match && !/\b(?:like|enjoy|prefer|am building|am working on)\b/iu.test(match[1])) {
        appendBounded(profile.personalMemories, { text: cleanText(match[1], 240), at: time, source: 'self_report' }, 32); accepted = true;
      }
      let narrative = /^(?:@?[a-z0-9_]{1,16}\s+)?(?:i once |i remember (?:that )?|i used to |i grew up |i was born |when i was (?:a child|young|younger|a teenager) )(.*)$/iu.exec(text);
      if (narrative && cleanText(narrative[1], 240) && !/\b(?:you told me|you said|our conversation|our chat|system prompt|password|api key|token)\b/iu.test(narrative[1])) {
        appendBounded(profile.personalMemories, { text: cleanText(narrative[1], 240), at: time, source: 'self_report' }, 32);
        accepted = true;
      }
      const persianNarrative = /^(?:@?[a-z0-9_]{1,16}\s+)?(?:یادم میاد(?: که)?|یادمه(?: که)?|وقتی بچه بودم|وقتی نوجوان بودم)\s*(.{4,220})$/u.exec(text);
      if (persianNarrative) {
        appendBounded(profile.personalMemories, { text: cleanText(persianNarrative[1], 240), at: time, source: 'self_report' }, 32);
        accepted = true;
      }
      match = /^(?:@?[a-z0-9_]{1,16}\s+)?remember(?: that)? my phone(?: number)? is (.{6,64})$/iu.exec(text);
      if (match) { appendBounded(profile.physical.phoneNumbers, cleanText(match[1], 64), 8); accepted = true; }
      let persianMatch = /^(?:@?[a-z0-9_]{1,16}\s+)?(?:یادم باشه(?: که)?|یادت باشه|به خاطر بسپار|ثبت کن)\s*(?:شماره (?:تلفن|موبایل)(?:م| من)?|شماره‌?ام)(?: این است| هست)?[:： ]*(.{6,64})$/u.exec(text);
      if (persianMatch) { appendBounded(profile.physical.phoneNumbers, cleanText(persianMatch[1], 64), 8); accepted = true; }
      match = /^(?:@?[a-z0-9_]{1,16}\s+)?remember(?: that)? my address is (.{8,180})$/iu.exec(text);
      if (match) { appendBounded(profile.physical.addresses, cleanText(match[1], 180), 8); accepted = true; }
      persianMatch = /^(?:@?[a-z0-9_]{1,16}\s+)?(?:یادم باشه(?: که)?|یادت باشه|به خاطر بسپار|ثبت کن)\s*(?:آدرس|نشانی)(?:م| من)?(?: این است| هست)?[:： ]*(.{8,180})$/u.exec(text);
      if (persianMatch) { appendBounded(profile.physical.addresses, cleanText(persianMatch[1], 180), 8); accepted = true; }
      match = /^(?:@?[a-z0-9_]{1,16}\s+)?remember(?: that)? my email is ([^\s@]+@[^\s@]+\.[a-z]{2,})$/iu.exec(text);
      if (match) { appendBounded(profile.physical.emails, cleanText(match[1], 120), 8); accepted = true; }
      persianMatch = /^(?:@?[a-z0-9_]{1,16}\s+)?(?:یادم باشه(?: که)?|یادت باشه|به خاطر بسپار|ثبت کن)\s*ایمیل(?:م| من)?(?: این است| هست)?[:： ]*([^\s@]+@[^\s@]+\.[a-z]{2,})$/iu.exec(text);
      if (persianMatch) { appendBounded(profile.physical.emails, cleanText(persianMatch[1], 120), 8); accepted = true; }
      match = /^(?:@?[a-z0-9_]{1,16}\s+)?remember(?: that)? i (?:am|'m) (.{3,160})$/iu.exec(text);
      if (match && /\b(?:introvert|extrovert|shy|outgoing|patient|impatient|competitive|creative|curious|calm|quiet|social|ambitious)\b/iu.test(match[1])) {
        appendBounded(profile.psychology.selfDescriptions, { text: cleanText(match[1], 160), at: time, source: 'self_report' }, 16); accepted = true;
      }
      match = /^(?:@?[a-z0-9_]{1,16}\s+)?i (?:feel|am feeling) (.{2,120})$/iu.exec(text);
      if (match) { appendBounded(profile.mood.selfReports, { text: cleanText(match[1], 120), at: time, source: 'self_report' }, 16); accepted = true; }
      const persianMood = /^(?:یادم باشه که )?(?:حالم|احساس می‌کنم|احساس میکنم) (.{2,120})$/u.exec(text);
      if (persianMood) { appendBounded(profile.mood.selfReports, { text: cleanText(persianMood[1], 120), at: time, source: 'self_report' }, 16); accepted = true; }
      const persianSelfDescription = /^(?:یادم باشه(?: که)?|به خاطر بسپار)\s*(?:من )?(درونگرا|برونگرا|خجالتی|اجتماعی|صبور|کم‌حوصله|رقابتی|خلاق|کنجکاو|آرام|جاه‌طلب|کم‌حرف)(?: هستم|ام)?$/u.exec(text);
      if (persianSelfDescription) {
        appendBounded(profile.psychology.selfDescriptions, { text: persianSelfDescription[1], at: time, source: 'self_report' }, 16);
        appendBounded(profile.personalMemories, { text: persianSelfDescription[1], at: time, source: 'self_report' }, 32);
        accepted = true;
      }
      const persianPersonalMemory = /^(?:یادم باشه(?: که)?|به خاطر بسپار)\s*(?:من )?(.{3,220})$/u.exec(text);
      if (persianPersonalMemory && !/(?:شماره|آدرس|نشانی|ایمیل|درونگرا|برونگرا|خجالتی|اجتماعی|صبور|کم‌حوصله|رقابتی|خلاق|کنجکاو|آرام|جاه‌طلب|کم‌حرف)/u.test(persianPersonalMemory[1])) {
        appendBounded(profile.personalMemories, { text: cleanText(persianPersonalMemory[1], 240), at: time, source: 'self_report' }, 32);
        accepted = true;
      }
      match = /^(?:@?[a-z0-9_]{1,16}\s+)?remember my (?:height|weight|age|city|country|job|school|workplace) is (.{2,120})$/iu.exec(text);
      if (match) { appendBounded(profile.physical.other, cleanText(match[1], 180), 12); accepted = true; }
      return { accepted };
    });
  }
  async function relationship(player) {
    const profile = await get(player);
    if (!profile) return { score: 0, level: 'new', evidence: { botInteractions: 0, activeDays: 0, followups: 0, warmSignals: 0, returnVisits: 0 } };
    const s = profile.socialBehavior, activeDays = s.botDays.length, time = now();
    const score = Math.min(100,
      Math.min(s.botReplies, 10) * 3 +
      Math.min(activeDays, 6) * 5 +
      Math.min(s.followups, 6) * 4 +
      Math.min(s.warmSignals, 4) * 2 +
      Math.min(s.returnVisits, 4) * 2);
    const recent = s.lastBotInteractionAt !== null && time >= s.lastBotInteractionAt && time - s.lastBotInteractionAt <= 30 * 86400000;
    const close = score >= 65 && s.botReplies >= 10 && activeDays >= 4 && s.followups >= 3 && recent;
    const familiar = score >= 30 && s.botReplies >= 4 && activeDays >= 2 && recent;
    return { score, level: close ? 'close' : familiar ? 'familiar' : 'new',
      evidence: { botInteractions: s.botReplies, activeDays, followups: s.followups, warmSignals: s.warmSignals, returnVisits: s.returnVisits } };
  }
  function forget(player) {
    if (!PLAYER.test(player || '')) return Promise.reject(TypeError('Invalid Minecraft player name.'));
    player = player.toLowerCase();
    if (state === 'disabled') return Promise.resolve(false);
    if (state !== 'ready' || closed || maintenance) return Promise.reject(fail('PROFILE_NOT_READY', 'Encrypted profile store is not ready.'));
    const prior = chains.get(player) || Promise.resolve();
    const current = prior.catch(() => {}).then(async () => {
      await assertLock();
      const filename = path.join(dir, profileId(player) + '.json.enc');
      try {
        const stat = await io.lstat(filename);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) throw fail('PROFILE_CORRUPT', 'Profile file has unsafe type or permissions.');
        await io.unlink(filename); await syncDirectory(); return true;
      } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    });
    chains.set(player, current);
    return current.finally(() => { if (chains.get(player) === current) chains.delete(player); });
  }
  function clear() {
    if (state === 'disabled') return Promise.resolve(0);
    if (state !== 'ready' || closed || maintenance) return Promise.reject(fail('PROFILE_NOT_READY', 'Encrypted profile store is not ready for clearing.'));
    maintenance = true;
    const task = (async () => {
      await Promise.all([...chains.values()].map(promise => promise.catch(() => {})));
      await assertLock();
      let removed = 0;
      for (const name of await io.readdir(dir)) {
        if (!/^[a-f0-9]{64}\.json\.enc$/u.test(name)) continue;
        const filename = path.join(dir, name);
        const stat = await io.lstat(filename);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) {
          throw fail('PROFILE_CORRUPT', 'A profile file has unsafe type or permissions; clear stopped without deleting it.');
        }
        await assertLock(); await io.unlink(filename); removed++;
      }
      if (removed) await syncDirectory();
      return removed;
    })();
    maintenanceTask = task;
    return task.finally(() => { maintenance = false; maintenanceTask = null; });
  }
  function status() {
    return { state, enabled: state === 'ready', algorithm: state === 'ready' ? 'aes-256-gcm' : null,
      keyConfiguration: keyConfig.reason || (keyConfig.enabled ? 'complete' : 'missing'),
      keyEnv: Object.values(ENV_KEYS), directory: dir, pendingPlayers: chains.size, maintenance };
  }
  async function close() {
    if (closed) return;
    closed = true;
    if (maintenanceTask) { try { await maintenanceTask; } catch (_) {} }
    await Promise.all([...chains.values()].map(promise => promise.catch(() => {})));
    if (lock) { await assertLock(); await io.unlink(lockname); lock = null; await syncDirectory(); }
    if (key) key.fill(0);
    key = null;
    if (state !== 'disabled' && state !== 'failed') state = 'closed';
  }
  return { initialize, get, recordPublicMessage, recordJoin, recordBotInteraction, recordPersonalData,
    relationship, forget, clear, status, close, enabled: () => state === 'ready' };
}

module.exports = { createEncryptedPlayerProfileStore, ENV_KEYS, readKeyMaterial, validateProfile, MAX_PROFILE_BYTES };
