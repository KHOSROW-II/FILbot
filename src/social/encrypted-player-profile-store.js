'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const isPlayerName = value => typeof value === 'string' && PLAYER.test(value);
const HASH = /^[a-f0-9]{64}$/u;
// Covers the 256-message pending-analysis window plus bounded semantic/profile fields.
const MAX_PROFILE_BYTES = 512 * 1024;
// Day counters and ISO date keys are stored as four-digit YYYY-MM-DD values.
const MAX_DATE_TIMESTAMP = 253402300799999;
const isProfileTimestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_DATE_TIMESTAMP;
const MAX_ITEMS = 32;
const MAX_RECENT_MESSAGES = 256;
const MAX_TEXT = 320;
const SEMANTIC_PROFILE_CATEGORIES = new Set(['interest', 'project', 'preference', 'language', 'experience', 'psychology_self', 'psychology_inferred', 'social_behavior', 'mood', 'personal_memory', 'physical_phone', 'physical_address', 'physical_email', 'physical_attribute']);
const SEMANTIC_CONFIDENCE = new Set(['explicit', 'strong', 'tentative']);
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

function deriveProfileKey(env, server) {
  if (!HASH.test(server || '')) throw TypeError('Invalid encrypted profile server scope.');
  const config = readKeyMaterial(env);
  if (!config.enabled) throw fail('PROFILE_KEYS_MISSING', 'All three profile encryption keys must be configured.');
  try {
    return Buffer.from(crypto.hkdfSync('sha256', config.material, Buffer.from(server, 'hex'),
      'FILbot/player-profile/aes-256-gcm/v1', 32));
  } finally {
    config.material.fill(0);
  }
}
function profileIdForKey(player, server, key) {
  if (!isPlayerName(player)) throw TypeError('Invalid Minecraft player name.');
  return crypto.createHmac('sha256', key).update(server + '\0' + player.toLowerCase()).digest('hex');
}
function getEncryptedProfileFilename(player, server, env = process.env) {
  const key = deriveProfileKey(env, server);
  try { return profileIdForKey(player, server, key) + '.json.enc'; }
  finally { key.fill(0); }
}
function decryptProfileBytes(bytes, player, server, key) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_PROFILE_BYTES) {
    throw fail('PROFILE_CORRUPT', 'Encrypted player-profile file exceeds the size limit.');
  }
  let envelope;
  try { envelope = JSON.parse(bytes.toString('utf8')); }
  catch (error) { throw fail('PROFILE_CORRUPT', 'Encrypted player-profile envelope is invalid JSON.', error); }
  if (!envelope || Object.keys(envelope).sort().join(',') !== 'algorithm,ciphertext,nonce,tag,version' ||
      envelope.version !== 1 || envelope.algorithm !== 'aes-256-gcm' ||
      typeof envelope.nonce !== 'string' || typeof envelope.tag !== 'string' ||
      typeof envelope.ciphertext !== 'string') {
    throw fail('PROFILE_CORRUPT', 'Encrypted player-profile envelope schema is invalid.');
  }
  const decodeBase64 = (value, label) => {
    const decoded = Buffer.from(value, 'base64');
    if (!value || decoded.toString('base64') !== value) {
      decoded.fill(0);
      throw fail('PROFILE_CORRUPT', 'Encrypted player-profile ' + label + ' encoding is invalid.');
    }
    return decoded;
  };
  let nonce = null, tag = null, ciphertext = null, plaintext = null;
  try {
    nonce = decodeBase64(envelope.nonce, 'nonce');
    tag = decodeBase64(envelope.tag, 'tag');
    ciphertext = decodeBase64(envelope.ciphertext, 'ciphertext');
    if (nonce.length !== 12 || tag.length !== 16 || ciphertext.length === 0 || ciphertext.length > MAX_PROFILE_BYTES) {
      throw fail('PROFILE_CORRUPT', 'Encrypted player-profile envelope fields are invalid.');
    }
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAAD(Buffer.from('FILbot-player-profile:v1:' + server + ':' + player.toLowerCase(), 'utf8'));
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      const profile = JSON.parse(plaintext.toString('utf8'));
      if (!validateProfile(profile, player)) throw fail('PROFILE_CORRUPT', 'Decrypted player-profile schema is invalid.');
      if (!Array.isArray(profile.recentMessages)) profile.recentMessages = [];
      if (!Array.isArray(profile.semanticFacts)) profile.semanticFacts = [];
      let highestMessageId = 0;
      profile.recentMessages = profile.recentMessages.map(item => {
        const id = Number.isSafeInteger(item.id) && item.id > 0 ? item.id : highestMessageId + 1;
        highestMessageId = Math.max(highestMessageId, id);
        return item.id === id ? item : { ...item, id };
      });
      if (!Number.isSafeInteger(profile.nextMessageId) || profile.nextMessageId <= highestMessageId) {
        profile.nextMessageId = highestMessageId + 1;
      }
      if (!Number.isSafeInteger(profile.lastAnalyzedMessageId) ||
          profile.lastAnalyzedMessageId < 0 || profile.lastAnalyzedMessageId >= profile.nextMessageId) {
        profile.lastAnalyzedMessageId = 0;
      }
      syncProfileDerivedFields(profile);
      return profile;
    } catch (error) {
      if (error.code === 'PROFILE_CORRUPT') throw error;
      throw fail('PROFILE_DECRYPT_FAILED', 'Encrypted player-profile authentication or decryption failed.', error);
    }
  } finally {
    if (nonce) nonce.fill(0);
    if (tag) tag.fill(0);
    if (ciphertext) ciphertext.fill(0);
    if (plaintext) plaintext.fill(0);
  }
}
function decryptPlayerProfile({ encrypted, player, server, env = process.env } = {}) {
  if (!isPlayerName(player)) throw TypeError('Invalid Minecraft player name.');
  let bytes;
  if (Buffer.isBuffer(encrypted)) bytes = encrypted;
  else if (typeof encrypted === 'string') bytes = Buffer.from(encrypted, 'utf8');
  else throw TypeError('Encrypted profile input must be a Buffer or UTF-8 string.');
  const key = deriveProfileKey(env, server);
  try { return decryptProfileBytes(bytes, player.toLowerCase(), server, key); }
  finally {
    key.fill(0);
    if (typeof encrypted === 'string') bytes.fill(0);
  }
}

function dateKey(time) { return new Date(time).toISOString().slice(0, 10); }
function isValidDayKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = Date.parse(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}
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

function appendDatedText(array, text, time, source, max) {
  const key = text.normalize('NFKC').toLowerCase();
  const index = array.findIndex(item => item && typeof item === 'object' &&
    typeof item.text === 'string' && item.text.normalize('NFKC').toLowerCase() === key);
  if (index >= 0) array.splice(index, 1);
  array.push({ at: time, source, text });
  while (array.length > max) array.shift();
}

function syncProfileDerivedFields(profile) {
  if (!profile || !Array.isArray(profile.semanticFacts)) return;
  if (!profile.psychology || typeof profile.psychology !== 'object') profile.psychology = { selfDescriptions: [], inferredTraits: [] };
  if (!Array.isArray(profile.psychology.selfDescriptions)) profile.psychology.selfDescriptions = [];
  if (!Array.isArray(profile.psychology.inferredTraits)) profile.psychology.inferredTraits = [];
  if (!profile.mood || typeof profile.mood !== 'object') profile.mood = { selfReports: [] };
  if (!Array.isArray(profile.mood.selfReports)) profile.mood.selfReports = [];
  if (!Array.isArray(profile.personalMemories)) profile.personalMemories = [];
  if (!profile.physical || typeof profile.physical !== 'object') profile.physical = { phoneNumbers: [], addresses: [], emails: [], other: [] };
  for (const key of ['phoneNumbers', 'addresses', 'emails', 'other']) {
    if (!Array.isArray(profile.physical[key])) profile.physical[key] = [];
  }
  if (!profile.socialBehavior || typeof profile.socialBehavior !== 'object') return;
  if (!Array.isArray(profile.socialBehavior.patterns)) profile.socialBehavior.patterns = [];

  for (const fact of profile.semanticFacts) {
    if (!fact || typeof fact.value !== 'string' || !isProfileTimestamp(fact.at)) continue;
    switch (fact.category) {
      case 'psychology_self':
        appendDatedText(profile.psychology.selfDescriptions, fact.value, fact.at, 'self_report', 16);
        break;
      case 'psychology_inferred':
        appendDatedText(profile.psychology.inferredTraits, fact.value, fact.at, 'observed_interaction', 16);
        break;
      case 'social_behavior':
        appendDatedText(profile.socialBehavior.patterns, fact.value, fact.at, 'observed_interaction', 32);
        break;
      case 'mood':
        appendDatedText(profile.mood.selfReports, fact.value, fact.at, 'self_report', 16);
        break;
      case 'personal_memory':
        appendDatedText(profile.personalMemories, fact.value, fact.at, 'self_report', 32);
        break;
      case 'physical_phone':
        appendBounded(profile.physical.phoneNumbers, fact.value, 8);
        break;
      case 'physical_address':
        appendBounded(profile.physical.addresses, fact.value, 8);
        break;
      case 'physical_email':
        appendBounded(profile.physical.emails, fact.value, 8);
        break;
      case 'physical_attribute':
        appendBounded(profile.physical.other, fact.value, 12);
        break;
      default:
        break;
    }
  }
}

const SENSITIVE_EN = /\b(?:password|passphrase|passcode|one[- ]time (?:password|code)|security code|pin code|api[ _-]?key|private key|recovery phrase|seed phrase|token|secret|credential|credit[ _-]?card|cvv|cvc|bank(?: account)?|routing number|iban|swift code|social security|ssn|passport|national id|wallet seed)\b/iu;
const SENSITIVE_FA = /(?:رمز\s*(?:عبور|کارت|پویا|یکبارمصرف)|گذرواژه|پسورد|کلمه\s*عبور|توکن|کلید\s*(?:محرمانه|خصوصی)|عبارت\s*(?:بازیابی|امنیتی)|شماره\s*کارت|کارت\s*بانکی|حساب\s*بانکی|کد\s*ملی|شماره\s*شناسنامه|cvv|cvc)/iu;
function hasSensitiveCredential(value) { return SENSITIVE_EN.test(value) || SENSITIVE_FA.test(value); }

function hasHighRiskProfileSecret(value) {
  if (typeof value !== 'string' || hasSensitiveCredential(value)) return true;
  // A valid 13–19 digit Luhn number is treated as payment-card data even when
  // a player posts the number without labelling it as a card.
  const candidates = value.match(/(?:\\d[ -]?){13,19}/gu) || [];
  for (const candidate of candidates) {
    const digits = candidate.replace(/\\D/gu, '');
    if (digits.length < 13 || digits.length > 19) continue;
    let sum = 0, doubleDigit = false;
    for (let index = digits.length - 1; index >= 0; index--) {
      let digit = Number(digits[index]);
      if (doubleDigit) { digit *= 2; if (digit > 9) digit -= 9; }
      sum += digit;
      doubleDigit = !doubleDigit;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

function hasPrivateProfileDisclosure(value) {
  if (typeof value !== 'string') return true;
  return hasSensitiveCredential(value) ||
    /[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu.test(value) ||
    /(?:\+?\d[\s().-]*){7,}/u.test(value) ||
    /\bmy (?:phone(?: number)?|mobile|address|street address|home address|email|height|weight|age|city|country|job|school|workplace|birthday|date of birth) is\b/iu.test(value) ||
    /\b(?:i live at|i live in|my home is at|my street is|my address is|i was born|my birthday is|my date of birth is|i grew up in|when i was (?:a child|young|younger|a teenager))\b/iu.test(value) ||
    /\b(?:my name is|i am called|i feel|i am feeling|i'm feeling|my mood is|i am (?:introverted|extroverted|shy|outgoing|patient|impatient|competitive|creative|curious|calm|quiet|social|ambitious)|i have (?:a dog|a cat|pets?|siblings?|brothers?|sisters?|children|kids|a family|two dogs|three dogs|a disability)|my (?:parents|children|siblings|partner|wife|husband|family))\b/iu.test(value) ||
    /\b(?:i am|i'm) (?:muslim|christian|jewish|hindu|buddhist|atheist|agnostic|gay|lesbian|bisexual|transgender|nonbinary|non-binary|queer|conservative|liberal|socialist|nationalist)\b/iu.test(value) ||
    /\b(?:i(?:'m| am) from|i was raised in|i currently live in|my hometown is|i have lived in|i suffer from|i was diagnosed with|i take medication for|i have (?:diabetes|epilepsy|asthma|cancer|depression|anxiety|ptsd|adhd|autism))\b/iu.test(value) ||
    /\b(?:my (?:son|daughter|mother|father|brother|sister|wife|husband|partner|child|children|family)|i have (?:a son|a daughter|a wife|a husband|a partner|one child|two children))\b/iu.test(value) ||
    /(?:اسم من|نام من|من را .{2,24} صدا|حالم|احساس می‌کنم|احساس میکنم|من (?:درونگرا|برونگرا|خجالتی|اجتماعی|صبور|کم‌حوصله|رقابتی|خلاق|کنجکاو|آرام|جاه‌طلب|کم‌حرف)(?: هستم|ام)|خانواده‌ام|خانواده من|خواهرم|برادرم|فرزندم|همسرم|پدرم|مادرم|بیماری من|داروی من)/u.test(value) ||
    /(?:من اهل .{2,50}(?: هستم|ام)|اصالتا اهل .{2,40}|من در .{2,60} به دنیا آمدم|زادگاهم .{2,40}|محل تولدم .{2,40}|من (?:مسلمان|مسیحی|یهودی|هندو|بودایی|آتئیست|خداناباور|همجنسگرا|دوجنسگرا)(?: هستم|ام)|گرایش سیاسی من|باور مذهبی من|گرایش جنسی من|پسرم|دخترم|پسر من|دختر من|فرزندانم|فرزند من|خواهر من|برادر من|همسر من|شوهرم|زنم|نامزدم|پارتنرم|مادر من|پدر من|دیابت دارم|آسم دارم|صرع دارم|سرطان دارم|اختلال دوقطبی|اختلال وسواس)/u.test(value) ||
    /\b(?:diagnos(?:is|ed)|disorder|depression|anxiety|adhd|autism|medical condition|medication|illness|symptom|therapy|sexual orientation|religious affiliation|political party|political belief)\b/iu.test(value) ||
    /(?:شماره تلفنم|شماره موبایلم|آدرسم|آدرس من|نشانی من|ایمیلم|ایمیل من|سنم|سن من|قدم|قد من|وزنم|وزن من|شهرم|شهر من|کشورم|کشور من|شغلم|شغل من|مدرسه‌ام|مدرسه من|تاریخ تولدم|روز تولدم|متولد شدم|محل زندگیم|محل سکونتم|ساکن .{2,40}|وقتی بچه بودم|وقتی نوجوان بودم|بچگی من|بیماری|تشخیص پزشکی|دارو مصرف|افسردگی|اختلال اضطراب|گرایش جنسی|مذهب من|دین من|باور سیاسی)/iu.test(value) ||
    /(?:من در .{2,80} زندگی می‌کنم|من در .{2,80} زندگی میکنم)/u.test(value) ||
    /\b\d{1,6}\s+[\p{L}.'-]+(?:\s+(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd))\b/iu.test(value);
}

const SHAREABLE_PROFILE_CATEGORIES = new Set(['interest', 'project', 'preference', 'language', 'experience']);
function isSafeShareableProfileFact(item) {
  return Boolean(item && typeof item === 'object' && SHAREABLE_PROFILE_CATEGORIES.has(item.category) &&
    typeof item.value === 'string' && !hasPrivateProfileDisclosure(item.value) &&
    Array.isArray(item.evidence) && item.evidence.length >= 1 && item.evidence.length <= 3 &&
    item.evidence.every(quote => typeof quote === 'string' && Boolean(cleanText(quote, 180)) && !hasPrivateProfileDisclosure(quote)));
}

function applyPersonalData(profile, rawMessage, time) {
  const text = cleanText(rawMessage, 256);
  if (!text || !isProfileTimestamp(time)) return false;
  let match, accepted = false;
  const saveMemory = value => {
    const cleaned = cleanText(value, 240);
    if (!cleaned || hasSensitiveCredential(cleaned) ||
        /[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu.test(cleaned) ||
        /(?:\+?\d[\s().-]*){7,}/u.test(cleaned)) return false;
    appendDatedText(profile.personalMemories, cleaned, time, 'self_report', 32);
    return true;
  };
  const savePsychology = value => {
    const cleaned = cleanText(value, 160);
    if (!cleaned || hasSensitiveCredential(cleaned)) return false;
    appendDatedText(profile.psychology.selfDescriptions, cleaned, time, 'self_report', 16);
    return true;
  };
  const savePhone = value => {
    const cleaned = cleanText(value, 64);
    if (!cleaned || hasSensitiveCredential(cleaned) || !/[0-9۰-۹٠-٩]{6,}/u.test(cleaned)) return false;
    appendBounded(profile.physical.phoneNumbers, cleaned, 8);
    return true;
  };
  const saveAddress = value => {
    const cleaned = cleanText(value, 180);
    if (!cleaned || hasSensitiveCredential(cleaned) || cleaned.length < 8) return false;
    appendBounded(profile.physical.addresses, cleaned, 8);
    return true;
  };
  const saveEmail = value => {
    const cleaned = cleanText(value, 120);
    if (!cleaned || hasSensitiveCredential(cleaned) || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/iu.test(cleaned)) return false;
    appendBounded(profile.physical.emails, cleaned, 8);
    return true;
  };

  match = /^(?:@?[a-z0-9_]{1,16}\s+)?my (?:phone(?: number)?|mobile(?: number)?) is (.{6,64})$/iu.exec(text);
  if (match) accepted = savePhone(match[1]) || accepted;
  match = /^(?:@?[a-z0-9_]{1,16}\s+)?my address is (.{8,180})$/iu.exec(text);
  if (match) accepted = saveAddress(match[1]) || accepted;
  match = /^(?:@?[a-z0-9_]{1,16}\s+)?my email is ([^\s@]+@[^\s@]+\.[a-z]{2,})$/iu.exec(text);
  if (match) accepted = saveEmail(match[1]) || accepted;
  match = /^(?:@?[a-z0-9_]{1,16}\s+)?my (height|weight|age|city|country|job|school|workplace) is (.{2,120})$/iu.exec(text);
  if (match && !hasSensitiveCredential(match[2])) {
    const value = cleanText(match[2], 150);
    if (value) { appendBounded(profile.physical.other, match[1].toLowerCase() + ': ' + value, 12); accepted = true; }
  }
  const persianAttribute = /^(?:سنم|سن من|قدم|قد من|وزنم|وزن من|شهرم|شهر من|کشورم|کشور من|شغلم|شغل من|مدرسه‌ام|مدرسه من)(?: این است| هست)?[:： ]*(.{2,120})$/u.exec(text);
  if (persianAttribute && !hasSensitiveCredential(persianAttribute[1])) {
    const value = cleanText(persianAttribute[1], 150);
    if (value) {
      const label = /^(?:سن)/u.test(text) ? 'age' : /^(?:قد)/u.test(text) ? 'height' :
        /^(?:وزن)/u.test(text) ? 'weight' : /^(?:شهر)/u.test(text) ? 'city' :
        /^(?:کشور)/u.test(text) ? 'country' : /^(?:شغل)/u.test(text) ? 'job' : 'school';
      appendBounded(profile.physical.other, label + ': ' + value, 12);
      accepted = true;
    }
  }

  match = /^(?:@?[a-z0-9_]{1,16}\s+)?i (?:am|'m) (introverted|extroverted|shy|outgoing|patient|impatient|competitive|creative|curious|calm|quiet|social|ambitious|an introvert|an extrovert)$/iu.exec(text);
  if (match) {
    accepted = savePsychology(match[1]) || accepted;
    accepted = saveMemory('I am ' + match[1]) || accepted;
  }
  const persianSelf = /^(?:من )?(درونگرا|برونگرا|خجالتی|اجتماعی|صبور|کم‌حوصله|رقابتی|خلاق|کنجکاو|آرام|جاه‌طلب|کم‌حرف)(?: هستم|ام)$/u.exec(text);
  if (persianSelf) {
    accepted = savePsychology(persianSelf[1]) || accepted;
    accepted = saveMemory('من ' + persianSelf[1] + ' هستم') || accepted;
  }

  match = /^(?:@?[a-z0-9_]{1,16}\s+)?i (?:feel|am feeling) (.{2,120})$/iu.exec(text);
  if (match && !hasSensitiveCredential(match[1])) {
    const value = cleanText(match[1], 120);
    if (value) { appendDatedText(profile.mood.selfReports, value, time, 'self_report', 16); accepted = true; }
  }
  const persianMood = /^(?:حالم|احساس می‌کنم|احساس میکنم) (.{2,120})$/u.exec(text);
  if (persianMood && !hasSensitiveCredential(persianMood[1])) {
    const value = cleanText(persianMood[1], 120);
    if (value) { appendDatedText(profile.mood.selfReports, value, time, 'self_report', 16); accepted = true; }
  }

  match = /^(?:@?[a-z0-9_]{1,16}\s+)?(?:i once |i used to |i grew up |i was born |when i was (?:a child|young|younger|a teenager) )(.*)$/iu.exec(text);
  if (match) accepted = saveMemory(match[1]) || accepted;
  match = /^(?:@?[a-z0-9_]{1,16}\s+)?i have (.{3,180})$/iu.exec(text);
  if (match && /\b(?:a dog|a cat|pets?|siblings?|brothers?|sisters?|children|kids|a family|two dogs|three dogs|a disability|a hobby)\b/iu.test(match[1])) {
    accepted = saveMemory('I have ' + match[1]) || accepted;
  }
  const persianNarrative = /^(?:یادم میاد(?: که)?|یادمه(?: که)?|وقتی بچه بودم|وقتی نوجوان بودم)\s*(.{4,220})$/u.exec(text);
  if (persianNarrative) accepted = saveMemory(persianNarrative[1]) || accepted;
  const persianPhone = /^(?:شماره تلفنم|شماره موبایلم|شماره تلفن من|شماره موبایل من)(?: این است| هست)?[:： ]*(.{6,64})$/u.exec(text);
  if (persianPhone) accepted = savePhone(persianPhone[1]) || accepted;
  const persianAddress = /^(?:آدرسم|آدرس من|نشانی من)(?: این است| هست)?[:： ]*(.{8,180})$/u.exec(text);
  if (persianAddress) accepted = saveAddress(persianAddress[1]) || accepted;
  const persianEmail = /^(?:ایمیلم|ایمیل من)(?: این است| هست)?[:： ]*([^\s@]+@[^\s@]+\.[a-z]{2,})$/iu.exec(text);
  if (persianEmail) accepted = saveEmail(persianEmail[1]) || accepted;
  return accepted;
}
function createEmptyProfile(player, now) {
  return {
    version: 1, player, createdAt: now, updatedAt: now,
    nextMessageId: 1, lastAnalyzedMessageId: 0,
    recentMessages: [], semanticFacts: [],
    psychology: { selfDescriptions: [], inferredTraits: [] }, mood: { selfReports: [] }, personalMemories: [],
    physical: { phoneNumbers: [], addresses: [], emails: [], other: [] },
    socialBehavior: {
      publicMessages: 0, directBotMessages: 0, botReplies: 0, botConversations: 0,
      followups: 0, warmSignals: 0, returnVisits: 0, publicDays: [], botDays: [], patterns: [],
      conversationPartners: [], firstSeenAt: now, lastSeenAt: now,
      lastPublicMessageAt: null, lastBotInteractionAt: null, lastJoinAt: null
    }
  };
}
function validateProfile(profile, player) {
  if (!isPlayerName(player) || !profile || typeof profile !== 'object' || Array.isArray(profile) ||
      !['createdAt','mood','personalMemories','physical','player','psychology','socialBehavior','updatedAt','version','recentMessages','semanticFacts','nextMessageId','lastAnalyzedMessageId'].every(key =>
        Object.hasOwn(profile, key) || ['recentMessages','semanticFacts','nextMessageId','lastAnalyzedMessageId'].includes(key)) ||
      Object.keys(profile).some(key => !['createdAt','mood','personalMemories','physical','player','psychology','socialBehavior','updatedAt','version','recentMessages','semanticFacts','nextMessageId','lastAnalyzedMessageId'].includes(key)) ||
      (profile.nextMessageId !== undefined && (!Number.isSafeInteger(profile.nextMessageId) || profile.nextMessageId < 1)) ||
      (profile.lastAnalyzedMessageId !== undefined && (!Number.isSafeInteger(profile.lastAnalyzedMessageId) || profile.lastAnalyzedMessageId < 0)) ||
      (profile.nextMessageId !== undefined && profile.lastAnalyzedMessageId !== undefined &&
        profile.lastAnalyzedMessageId >= profile.nextMessageId) ||
      profile.version !== 1 || profile.player !== player || player !== player.toLowerCase() ||
      !isProfileTimestamp(profile.createdAt) || !isProfileTimestamp(profile.updatedAt) || profile.updatedAt < profile.createdAt) return false;
  const p = profile.psychology, m = profile.mood, phy = profile.physical, s = profile.socialBehavior;
  const list = (value, max, maxLength = MAX_TEXT) => Array.isArray(value) && value.length <= max && value.every(item => {
    if (typeof item === 'string') return Boolean(cleanText(item, maxLength));
    return item && typeof item === 'object' && !Array.isArray(item) &&
      Object.keys(item).sort().join(',') === 'at,source,text' &&
      isProfileTimestamp(item.at) && ['self_report', 'observed_interaction', 'operator'].includes(item.source) &&
      Boolean(cleanText(item.text, maxLength));
  });
  if (!p || !['selfDescriptions', 'inferredTraits,selfDescriptions'].includes(Object.keys(p).sort().join(',')) ||
      !list(p.selfDescriptions, 16) || (p.inferredTraits !== undefined && !list(p.inferredTraits, 16))) return false;
  if (!m || Object.keys(m).sort().join(',') !== 'selfReports' || !list(m.selfReports, 16)) return false;
  if (profile.recentMessages !== undefined && (!Array.isArray(profile.recentMessages) || profile.recentMessages.length > MAX_RECENT_MESSAGES ||
      !profile.recentMessages.every(item => item &&
        ['at,mentions,text', 'at,id,mentions,text'].includes(Object.keys(item).sort().join(',')) &&
        (item.id === undefined || (Number.isSafeInteger(item.id) && item.id > 0)) &&
        isProfileTimestamp(item.at) && Boolean(cleanText(item.text, 256)) &&
        Array.isArray(item.mentions) && item.mentions.length <= 8 && item.mentions.every(name => typeof name === 'string' && PLAYER.test(name))))) return false;
  if (profile.semanticFacts !== undefined && (!Array.isArray(profile.semanticFacts) || profile.semanticFacts.length > 64 ||
      !profile.semanticFacts.every(item => item && Object.keys(item).sort().join(',') === 'at,category,confidence,evidence,expiresAt,value' &&
        isProfileTimestamp(item.at) && SEMANTIC_PROFILE_CATEGORIES.has(item.category) &&
        SEMANTIC_CONFIDENCE.has(item.confidence) && Boolean(cleanText(item.value, 220)) &&
        Array.isArray(item.evidence) && item.evidence.length >= 1 && item.evidence.length <= 3 &&
        item.evidence.every(quote => Boolean(cleanText(quote, 180))) &&
        (item.expiresAt === null || (isProfileTimestamp(item.expiresAt) && item.expiresAt > item.at))))) return false;
  if (!Array.isArray(profile.personalMemories) || profile.personalMemories.length > 32 ||
      !profile.personalMemories.every(item => item && Object.keys(item).sort().join(',') === 'at,source,text' &&
        isProfileTimestamp(item.at) && item.source === 'self_report' && Boolean(cleanText(item.text, MAX_TEXT * 2)))) return false;
  if (!phy || Object.keys(phy).sort().join(',') !== 'addresses,emails,other,phoneNumbers' ||
      !list(phy.phoneNumbers, 8, 64) || !list(phy.addresses, 8, 180) ||
      !list(phy.emails, 8, 120) || !list(phy.other, 12, 180)) return false;
  const numeric = ['publicMessages', 'directBotMessages', 'botReplies', 'botConversations', 'followups', 'warmSignals', 'returnVisits'];
  const socialKeys = Object.keys(s || {}).sort().join(',');
  if (!s || ![
      'botConversations,botDays,botReplies,conversationPartners,directBotMessages,firstSeenAt,followups,lastBotInteractionAt,lastJoinAt,lastPublicMessageAt,lastSeenAt,publicDays,publicMessages,returnVisits,warmSignals',
      'botConversations,botDays,botReplies,conversationPartners,directBotMessages,firstSeenAt,followups,lastBotInteractionAt,lastJoinAt,lastPublicMessageAt,lastSeenAt,patterns,publicDays,publicMessages,returnVisits,warmSignals'
    ].includes(socialKeys) ||
      (s.patterns !== undefined && !list(s.patterns, 32)) ||
      numeric.some(key => !Number.isSafeInteger(s[key]) || s[key] < 0 || s[key] > 10000000) ||
      !Array.isArray(s.publicDays) || s.publicDays.length > 60 || !s.publicDays.every(isValidDayKey) ||
      !Array.isArray(s.botDays) || s.botDays.length > 60 || !s.botDays.every(isValidDayKey) ||
      !Array.isArray(s.conversationPartners) || s.conversationPartners.length > 32 ||
      !s.conversationPartners.every(item => item && Object.keys(item).sort().join(',') === 'count,lastAt,username' &&
        typeof item.username === 'string' && PLAYER.test(item.username) && Number.isSafeInteger(item.count) && item.count >= 1 && isProfileTimestamp(item.lastAt)) ||
      !isProfileTimestamp(s.firstSeenAt) || !isProfileTimestamp(s.lastSeenAt) || s.lastSeenAt < s.firstSeenAt ||
      ![s.lastPublicMessageAt, s.lastBotInteractionAt, s.lastJoinAt].every(value => value === null || isProfileTimestamp(value))) return false;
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
  const NO_PROFILE_CHANGE = Symbol('NO_PROFILE_CHANGE');

  function profileId(player) { return profileIdForKey(player, server, key); }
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
      if (bytes.length > MAX_PROFILE_BYTES) {
        bytes.fill(0);
        throw fail('PROFILE_CORRUPT', 'Encrypted player-profile file exceeds the size limit.');
      }
      try { return decryptProfileBytes(bytes, player, server, key); }
      finally { bytes.fill(0); }

    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    finally { if (handle) await handle.close(); }
  }
  async function cleanupStagedFiles() {
    await assertLock();
    const names = (await io.readdir(dir)).filter(name =>
      /^[a-f0-9]{64}\\.json\\.enc\\.stage-[a-f0-9]{24}\\.tmp$/u.test(name));
    const verified = [];
    // Preflight every orphan before deleting any: an unsafe stage entry must
    // not cause a partial cleanup of otherwise valid encrypted state.
    for (const name of names) {
      const filename = path.join(dir, name);
      const stat = await io.lstat(filename);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
          (stat.mode & 0o077) !== 0 || stat.size > MAX_PROFILE_BYTES) {
        throw fail('PROFILE_CORRUPT', 'An orphaned profile staging file has unsafe type, permissions, link count or size.');
      }
      verified.push({ filename, dev: stat.dev, ino: stat.ino });
    }
    let removed = 0;
    for (const item of verified) {
      await assertLock();
      const current = await io.lstat(item.filename);
      if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 ||
          (current.mode & 0o077) !== 0 || current.dev !== item.dev || current.ino !== item.ino) {
        throw fail('PROFILE_CORRUPT', 'An orphaned profile staging file changed during cleanup.');
      }
      await io.unlink(item.filename);
      removed++;
    }
    if (removed) await syncDirectory();
    return removed;
  }

  async function writeProfile(profile) {
    await assertLock();
    let nonce = null, plaintext = null, ciphertext = null, envelope = null, handle = null, created = false;
    const target = path.join(dir, profileId(profile.player) + '.json.enc');
    const temporary = target + '.stage-' + crypto.randomBytes(12).toString('hex') + '.tmp';
    try {
      nonce = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad(profile.player));
      plaintext = Buffer.from(JSON.stringify(profile), 'utf8');
      ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      envelope = Buffer.from(JSON.stringify({
        version: 1, algorithm: 'aes-256-gcm', nonce: nonce.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64')
      }) + '\n');
      if (envelope.length > MAX_PROFILE_BYTES) throw fail('PROFILE_WRITE_FAILED', 'Encrypted player profile exceeds the size limit.');

      await assertLock();
      handle = await io.open(temporary, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW, 0o600);
      created = true; await handle.writeFile(envelope); await handle.sync(); await handle.close(); handle = null;
      await assertLock(); await io.rename(temporary, target); created = false; await syncDirectory();
    } catch (error) {
      throw fail('PROFILE_WRITE_FAILED', 'Encrypted player-profile write failed or its durability is uncertain.', error);
    } finally {
      let closeError = null;
      if (handle) { try { await handle.close(); } catch (error) { closeError = error; } }
      if (created) { try { await io.unlink(temporary); } catch (_) {} }
      if (plaintext) plaintext.fill(0);
      if (envelope) envelope.fill(0);
      if (ciphertext) ciphertext.fill(0);
      if (nonce) nonce.fill(0);
      if (closeError) throw fail('PROFILE_WRITE_FAILED', 'Encrypted player-profile file close failed; durability is uncertain.', closeError);
    }
  }

  async function initialize() {
    if (state === 'disabled') return status();
    if (state === 'failed') throw keyConfigError || fail('PROFILE_INIT_FAILED', 'Encrypted profile configuration is invalid.');
    if (initPromise) return initPromise;
    if (state !== 'new') throw fail('PROFILE_INIT_FAILED', 'Encrypted profile store cannot initialize in its current state.');
    state = 'initializing';
    initPromise = (async () => {
      try { await ensureDirectory(); await acquireLock(); await cleanupStagedFiles(); state = 'ready'; return status(); }
      catch (error) {
        if (lock) {
          try {
            const stat = await io.lstat(lockname);
            if (stat.isFile() && !stat.isSymbolicLink() && stat.dev === lock.stat.dev && stat.ino === lock.stat.ino) {
              await io.unlink(lockname);
              lock = null;
              await syncDirectory();
            }
          } catch (_) {}
        }
        state = 'failed';
        throw error.code ? error : fail('PROFILE_INIT_FAILED', 'Encrypted profile storage initialization failed.', error);
      }
    })();
    return initPromise;
  }
  function enqueue(player, operation) {
    if (!isPlayerName(player)) return Promise.reject(TypeError('Invalid Minecraft player name.'));
    player = player.toLowerCase();
    if (state === 'disabled') return Promise.resolve(null);
    if (state !== 'ready' || closed || maintenance) return Promise.reject(fail('PROFILE_NOT_READY', 'Encrypted profile store is not ready for writes.'));
    const prior = chains.get(player) || Promise.resolve();
    const current = prior.catch(() => {}).then(async () => {
      await assertLock();
      const profile = await readProfileFile(player) || createEmptyProfile(player, now());
      const before = JSON.stringify(profile);
      const result = await operation(profile);
      if (result === NO_PROFILE_CHANGE) return null;
      if (JSON.stringify(profile) === before) return result === undefined ? profile : result;
      const updatedAt = now();
      if (!isProfileTimestamp(updatedAt)) throw fail('PROFILE_WRITE_FAILED', 'Profile clock is invalid.');
      profile.updatedAt = Math.max(profile.updatedAt, updatedAt);
      if (profile.updatedAt < profile.createdAt || !validateProfile(profile, player)) throw fail('PROFILE_WRITE_FAILED', 'Profile update produced an invalid schema or timestamp.');
      await writeProfile(profile);
      return result === undefined ? profile : result;
    });
    chains.set(player, current);
    return current.finally(() => { if (chains.get(player) === current) chains.delete(player); });
  }
  async function get(player) {
    if (!isPlayerName(player)) throw TypeError('Invalid Minecraft player name.');
    player = player.toLowerCase();
    if (state === 'disabled') return null;
    if (state !== 'ready' || closed) throw fail('PROFILE_NOT_READY', 'Encrypted profile store is not ready.');
    if (maintenance && maintenanceTask) {
      try { await maintenanceTask; } catch (_) {}
      if (maintenance || closed || state !== 'ready') throw fail('PROFILE_NOT_READY', 'Encrypted profile store is in maintenance.');
    }
    const previous = chains.get(player);
    if (previous) await previous.catch(() => {});
    if (maintenance || closed || state !== 'ready') throw fail('PROFILE_NOT_READY', 'Encrypted profile store is in maintenance.');
    await assertLock(); return readProfileFile(player);
  }
  function recordPublicMessage({ player, message, mentionedPlayers = [] } = {}) {
    const text = cleanText(message, 256);
    if (!isPlayerName(player) || !text || !Array.isArray(mentionedPlayers)) return Promise.resolve(null);
    return enqueue(player, profile => {
      const social = profile.socialBehavior, time = now();
      if (!isProfileTimestamp(time)) throw fail('PROFILE_WRITE_FAILED', 'Profile clock is invalid.');
      const eventTime = Math.max(social.lastSeenAt, time);
      social.publicMessages = Math.min(10000000, social.publicMessages + 1);
      social.lastSeenAt = eventTime; social.lastPublicMessageAt = Math.max(social.lastPublicMessageAt || 0, time);
      appendBounded(social.publicDays, dateKey(eventTime), 60);
      if (!Array.isArray(profile.recentMessages)) profile.recentMessages = [];
      const playerKey = player.toLowerCase();
      const uniqueMentions = [...new Set(mentionedPlayers
        .filter(name => typeof name === 'string' && PLAYER.test(name))
        .map(name => name.toLowerCase())
        .filter(name => name !== playerKey))].slice(0, 8);
      const personalDataAccepted = applyPersonalData(profile, text, eventTime);
      // Ordinary personal self-disclosures are intentionally kept in the
      // encrypted extraction buffer so the semantic model can classify them.
      // Credentials and payment-card numbers are never sent to the provider.
      const blockedFromExtraction = hasHighRiskProfileSecret(text) || hasPrivateProfileDisclosure(text);
      if (!blockedFromExtraction) {
        const messageId = profile.nextMessageId++;
        profile.recentMessages.push({ id: messageId, at: eventTime, text, mentions: uniqueMentions });
        while (profile.recentMessages.length > MAX_RECENT_MESSAGES) profile.recentMessages.shift();
      }
      for (const target of uniqueMentions) {
        const entry = social.conversationPartners.find(item => item.username.toLowerCase() === target);
        if (entry) { entry.count = Math.min(10000000, entry.count + 1); entry.lastAt = eventTime; }
        else appendBounded(social.conversationPartners, { username: target, count: 1, lastAt: eventTime }, 32);
      }
      if (/\b(?:thanks|thank you|thx|cheers|gg|good game|nice|well done|hello|hey|hi)\b/iu.test(text) ||
          /(?:ممنون|مرسی|دمت گرم|سلام|درود|خسته نباشی)/u.test(text)) social.warmSignals = Math.min(10000000, social.warmSignals + 1);
      return { accepted: true, personalDataAccepted, extractable: !blockedFromExtraction };
    });
  }

  function observePublicMessage({ player, message, mentionedPlayers = [] } = {}) {
    return recordPublicMessage({ player, message, mentionedPlayers });
  }

  function recordJoin(player) {
    return enqueue(player, profile => {
      const social = profile.socialBehavior, time = now(), previous = social.lastJoinAt;
      if (!isProfileTimestamp(time)) throw fail('PROFILE_WRITE_FAILED', 'Profile clock is invalid.');
      if (previous !== null && time >= previous && time - previous >= 30 * 60000) social.returnVisits = Math.min(10000000, social.returnVisits + 1);
      const eventTime = Math.max(social.lastSeenAt, time);
      social.lastJoinAt = Math.max(previous || 0, time); social.lastSeenAt = eventTime;
      appendBounded(social.publicDays, dateKey(eventTime), 60);
      return { accepted: true };
    });
  }
  function recordBotInteraction({ player, message, followup } = {}) {
    const text = cleanText(message || '', 256) || '';
    return enqueue(player, profile => {
      const social = profile.socialBehavior, time = now(), last = social.lastBotInteractionAt;
      if (!isProfileTimestamp(time)) throw fail('PROFILE_WRITE_FAILED', 'Profile clock is invalid.');
      social.directBotMessages = Math.min(10000000, social.directBotMessages + 1);
      social.botReplies = Math.min(10000000, social.botReplies + 1);
      if (last === null || (time >= last && time - last >= 30 * 60000)) social.botConversations = Math.min(10000000, social.botConversations + 1);
      const isFollowup = followup === undefined ? last !== null && time >= last && time - last < 5 * 60000 : Boolean(followup);
      if (isFollowup) social.followups = Math.min(10000000, social.followups + 1);
      if (/\b(?:thanks|thank you|thx|appreciate|nice|good bot|great|cool|haha|lol)\b/iu.test(text) ||
          /(?:ممنون|مرسی|دمت گرم|عالی|خوبه|باحال|خخخ)/u.test(text)) social.warmSignals = Math.min(10000000, social.warmSignals + 1);
      const eventTime = Math.max(social.lastSeenAt, time);
      social.lastBotInteractionAt = Math.max(last || 0, time); social.lastSeenAt = eventTime;
      appendBounded(social.botDays, dateKey(eventTime), 60);
      return { accepted: true, followup: isFollowup };
    });
  }
  function recordPersonalData({ player, message } = {}) {
    if (!isPlayerName(player)) return Promise.resolve({ accepted: false });
    const text = cleanText(message, 256);
    if (!text) return Promise.resolve({ accepted: false });
    return enqueue(player, profile => {
      const accepted = applyPersonalData(profile, text, now());
      return accepted ? { accepted: true } : NO_PROFILE_CHANGE;
    }).then(result => result || { accepted: false });
  }
  function markSemanticMessagesAnalyzed({ player, throughMessageId } = {}) {
    if (!isPlayerName(player) || !Number.isSafeInteger(throughMessageId) || throughMessageId < 1) {
      return Promise.resolve({ accepted: false });
    }
    return enqueue(player, profile => {
      const highestIssuedId = profile.nextMessageId - 1;
      if (throughMessageId > highestIssuedId) return { accepted: false };
      const nextCursor = Math.max(profile.lastAnalyzedMessageId || 0, throughMessageId);
      if (nextCursor === profile.lastAnalyzedMessageId) {
        return { accepted: true, unchanged: true, lastAnalyzedMessageId: nextCursor };
      }
      profile.lastAnalyzedMessageId = nextCursor;
      return { accepted: true, lastAnalyzedMessageId: nextCursor };
    });
  }

  function recordSemanticFacts({ player, facts } = {}) {
    if (!isPlayerName(player) || !Array.isArray(facts) || facts.length > 16) return Promise.resolve({ saved: 0, updated: 0 });
    const time = now();
    if (!isProfileTimestamp(time)) return Promise.resolve({ saved: 0 });
    const validated = [];
    for (const fact of facts) {
      if (!fact || typeof fact !== 'object' || Array.isArray(fact) ||
          Object.keys(fact).sort().join(',') !== 'at,category,confidence,evidence,expiresAt,value' ||
          !SEMANTIC_PROFILE_CATEGORIES.has(fact.category) || !SEMANTIC_CONFIDENCE.has(fact.confidence) ||
          !isProfileTimestamp(fact.at) || fact.at > time || time - fact.at > 5 * 60000 ||
          typeof fact.value !== 'string' || !cleanText(fact.value, 220) || hasSensitiveCredential(fact.value) ||
          !Array.isArray(fact.evidence) || fact.evidence.length < 1 || fact.evidence.length > 3 ||
          !fact.evidence.every(item => typeof item === 'string' && Boolean(cleanText(item, 180)) && !hasSensitiveCredential(item)) ||
          (fact.expiresAt !== null && (!isProfileTimestamp(fact.expiresAt) || fact.expiresAt <= fact.at))) continue;
      if (['psychology_self', 'personal_memory', 'physical_phone', 'physical_address', 'physical_email', 'physical_attribute'].includes(fact.category) && fact.confidence !== 'explicit') continue;
      if (['psychology_inferred', 'social_behavior'].includes(fact.category) &&
          (fact.confidence !== 'strong' || fact.evidence.length < 2)) continue;
      if (fact.category === 'physical_phone' && !/[0-9۰-۹٠-٩]{6,}/u.test(fact.value)) continue;
      if (fact.category === 'physical_email' && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/iu.test(fact.value)) continue;
      const cleanValue = cleanText(fact.value, 220);
      const cleanEvidence = [...new Set(fact.evidence.map(item => cleanText(item, 180)).filter(Boolean))].slice(-3);
      if (!cleanValue || !cleanEvidence.length || hasSensitiveCredential(cleanValue) ||
          cleanEvidence.some(item => hasSensitiveCredential(item))) continue;
      validated.push({
        at: fact.at,
        category: fact.category,
        confidence: fact.confidence,
        evidence: cleanEvidence,
        expiresAt: fact.category === 'mood' ? Math.min(fact.expiresAt || (fact.at + 86400000), fact.at + 86400000) : null,
        value: cleanValue
      });
    }
    if (!validated.length) return Promise.resolve({ saved: 0, updated: 0 });
    return enqueue(player, profile => {
      if (!Array.isArray(profile.semanticFacts)) profile.semanticFacts = [];
      let saved = 0, updated = 0;
      const confidenceRank = { tentative: 1, strong: 2, explicit: 3 };
      for (const fact of validated) {
        const key = fact.category + '\0' + fact.value.normalize('NFKC').toLowerCase();
        const existing = profile.semanticFacts.find(item =>
          item.category + '\0' + item.value.normalize('NFKC').toLowerCase() === key);
        if (existing) {
          const nextAt = Math.max(existing.at, fact.at);
          const nextExpiresAt = fact.expiresAt;
          const nextConfidence = confidenceRank[fact.confidence] > confidenceRank[existing.confidence]
            ? fact.confidence : existing.confidence;
          const nextEvidence = [...new Set([...existing.evidence, ...fact.evidence])].slice(-3);
          const changed = nextAt !== existing.at || nextExpiresAt !== existing.expiresAt ||
            nextConfidence !== existing.confidence || JSON.stringify(nextEvidence) !== JSON.stringify(existing.evidence);
          if (!changed) continue;
          existing.at = nextAt;
          existing.expiresAt = nextExpiresAt;
          existing.confidence = nextConfidence;
          existing.evidence = nextEvidence;
          updated++;
        } else {
          appendBounded(profile.semanticFacts, fact, 64);
          saved++;
        }
      }
      syncProfileDerivedFields(profile);
      if (!saved && !updated) return { saved: 0, updated: 0, total: profile.semanticFacts.length };
      return { saved, updated, total: profile.semanticFacts.length };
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
    if (!isPlayerName(player)) return Promise.reject(TypeError('Invalid Minecraft player name.'));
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
      const candidates = (await io.readdir(dir)).filter(name => /^[a-f0-9]{64}\.json\.enc$/u.test(name));
      const verified = [];
      // Validate the entire set before deleting anything. A corrupt file must
      // not turn a failed clear request into a partial profile wipe.
      for (const name of candidates) {
        const filename = path.join(dir, name);
        const stat = await io.lstat(filename);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
            (stat.mode & 0o077) !== 0 || stat.size > MAX_PROFILE_BYTES) {
          throw fail('PROFILE_CORRUPT', 'A profile file has unsafe type, permissions, link count or size; nothing was cleared.');
        }
        verified.push({ filename, dev: stat.dev, ino: stat.ino });
      }
      let removed = 0;
      for (const item of verified) {
        await assertLock();
        const current = await io.lstat(item.filename);
        if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 ||
            (current.mode & 0o077) !== 0 || current.dev !== item.dev || current.ino !== item.ino) {
          throw fail('PROFILE_CORRUPT', 'A profile file changed during clear; remaining files were preserved.');
        }
        await io.unlink(item.filename); removed++;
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
    try {
      if (initPromise) { try { await initPromise; } catch (_) {} }
      if (maintenanceTask) { try { await maintenanceTask; } catch (_) {} }
      await Promise.all([...chains.values()].map(promise => promise.catch(() => {})));
      if (lock) {
        await assertLock();
        await io.unlink(lockname);
        lock = null;
        await syncDirectory();
      }
    } finally {
      if (key) key.fill(0);
      key = null;
      if (state !== 'disabled' && state !== 'failed') state = 'closed';
    }
  }
  return { initialize, get, recordPublicMessage, observePublicMessage, recordJoin, recordBotInteraction, recordPersonalData, recordSemanticFacts, markSemanticMessagesAnalyzed,
    relationship, forget, clear, status, close, enabled: () => state === 'ready' };
}

module.exports = {
  createEncryptedPlayerProfileStore, ENV_KEYS, readKeyMaterial, validateProfile, MAX_PROFILE_BYTES,
  getEncryptedProfileFilename, decryptPlayerProfile,
  hasPrivateProfileDisclosure, hasHighRiskProfileSecret, isSafeShareableProfileFact
};
