'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { validatePersonaProfile, compilePersonaPrompt } = require('./persona-profile');
const ID = /^[a-z0-9][a-z0-9_-]{1,47}$/u;
const BOUNDED = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 240 && !/[\x00-\x1f\x7f]/.test(value);
const DEFAULT_PROMPT_PATH = path.join(__dirname, '../../ai/prompts/default-system.md');
const DEFAULT_PROMPT_STAT = fs.lstatSync(DEFAULT_PROMPT_PATH);
if (!DEFAULT_PROMPT_STAT.isFile() || DEFAULT_PROMPT_STAT.isSymbolicLink() || DEFAULT_PROMPT_STAT.size < 1 || DEFAULT_PROMPT_STAT.size > 8192) throw new Error('Invalid shared AI system prompt file');
const DEFAULT_SYSTEM_PROMPT = fs.readFileSync(DEFAULT_PROMPT_PATH, 'utf8').trim();
if (!DEFAULT_SYSTEM_PROMPT || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(DEFAULT_SYSTEM_PROMPT)) throw new Error('Invalid shared AI system prompt content');

function validateProfile(profile) {
  const base = validatePersonaProfile(profile);
  const errors = [...base.errors];
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return { valid: false, errors };
  if (!BOUNDED(profile.displayName) || !BOUNDED(profile.description)) errors.push('displayName and description must be short printable strings');
  const speech = profile.speech || {};
  if (!['low', 'occasional', 'medium'].includes(speech.humor) || !['short', 'medium', 'long'].includes(speech.responseLength) ||
      !['responsive', 'reserved', 'social'].includes(speech.social) || !BOUNDED(speech.language) || !BOUNDED(speech.tone)) errors.push('invalid speech preferences');
  if (!profile.prompt || !Number.isInteger(profile.prompt.version) || profile.prompt.version < 1 ||
      typeof profile.prompt.text !== 'string' || !profile.prompt.text.trim() || profile.prompt.text.length > 2000 || /[\x00-\x1f\x7f]/.test(profile.prompt.text)) errors.push('invalid versioned prompt');
  for (const key of ['greeting', 'response']) {
    const text = profile.messages && profile.messages[key];
    if (!BOUNDED(text) || text.length > 160 || /^\s*\//.test(text) || !/\bbot\b/i.test(text)) errors.push('invalid bot-identifying ' + key);
  }
  for (const key of ['greetingFa', 'responseFa']) {
    const text = profile.messages && profile.messages[key];
    if (text !== undefined && (!BOUNDED(text) || text.length > 160 || /^\s*\//.test(text))) {
      errors.push('invalid localized ' + key);
    }
  }
  return { valid: errors.length === 0, errors };
}

function createProfileRegistry({ builtinDir = path.join(__dirname, '../../ai/profiles'), customDir = null } = {}) {
  const profiles = new Map();
  for (const dir of [builtinDir, customDir].filter(Boolean)) {
    for (const name of fs.readdirSync(dir).filter(name => name.endsWith('.json')).sort()) {
      const id = name.slice(0, -5);
      if (!ID.test(id)) throw new Error('Invalid profile filename');
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 16384) throw new Error('Invalid profile file');
      let profile;
      try { profile = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { throw new Error('Invalid profile JSON: ' + id); }
      const result = validateProfile(profile);
      if (!result.valid || profile.id !== id) throw new Error('Invalid profile ' + id + ': ' + result.errors.join('; '));
      if (profiles.has(id)) throw new Error('Duplicate profile: ' + id);
      profiles.set(id, profile);
    }
  }
  return {
    list: () => [...profiles.keys()].sort(),
    get(id) {
      if (!ID.test(id || '') || !profiles.has(id)) throw new Error('Unknown profile');
      return structuredClone(profiles.get(id));
    }
  };
}

// Compile every validated persona field into the live chat prompt. Persona
// settings shape public text only; they never grant tools, permissions,
// proactive-send authority or gameplay action capability.
function compileCommunicationPrompt(profile) {
  const result = validateProfile(profile);
  if (!result.valid) throw new TypeError('Invalid profile');
  const core = compilePersonaPrompt(profile, DEFAULT_SYSTEM_PROMPT);
  return {
    core,
    personality: JSON.stringify({
      humor: profile.speech.humor, length: profile.speech.responseLength, social: profile.speech.social,
      promptVersion: profile.prompt.version, instructions: profile.prompt.text,
      identity: profile.identity.summary,
      personality: { traits: profile.personality.traits, communicationStyle: profile.personality.communicationStyle },
      character: profile.character || null,
      behavior: profile.behavior,
      speech: { language: profile.speech.language, tone: profile.speech.tone, humor: profile.speech.humor,
        length: profile.speech.responseLength, social: profile.speech.social }
    })
  };
}

function createProfileResponder({ getProfile, cooldownMs = 60000, now = Date.now } = {}) {
  if (typeof getProfile !== 'function' || !Number.isInteger(cooldownMs) || cooldownMs < 10000 || cooldownMs > 600000) throw new TypeError('Invalid responder configuration');
  let lastSentAt = null;
  const bySender = new Map();
  const languageBySender = new Map();
  return {
    respond({ sender, botName, message, ready = false } = {}) {
      const mention = typeof botName === 'string'
        ? new RegExp('(?:^|\\s)@?' + botName + '(?=$|[\\s,:!?،؛؟])', 'i') : null;
      if (!ready || typeof sender !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(sender) ||
          typeof botName !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(botName) || sender.toLowerCase() === botName.toLowerCase() ||
          typeof message !== 'string' || message.length > 256 || !mention.test(message)) return null;

      const normalized = message.normalize('NFKC').replace(/[ي]/gu, 'ی').replace(/[ك]/gu, 'ک')
        .replace(/[\u200c\u200f\u200e]/gu, ' ').replace(/\s+/gu, ' ').trim().toLowerCase();
      const senderKey = sender.toLowerCase();
      const wantsPersian = /(?:از\s*این\s*به\s*بعد|از\s*حالا).{0,40}فارسی/u.test(normalized) ||
        /(?:به\s*)?فارسی.{0,36}(?:حرف\s*بزن|صحبت\s*کن|جواب\s*بده|پاسخ\s*بده|بنویس)/u.test(normalized) ||
        /(?:حرف\s*بزن|صحبت\s*کن|جواب\s*بده|پاسخ\s*بده|بنویس).{0,36}(?:به\s*)?فارسی/u.test(normalized) ||
        /\b(?:speak|talk|reply|answer|write|chat)\b.{0,48}\b(?:in\s+)?(?:persian|farsi)\b/iu.test(normalized);
      const wantsEnglish = /(?:از\s*این\s*به\s*بعد|از\s*حالا).{0,40}انگلیسی/u.test(normalized) ||
        /(?:به\s*)?انگلیسی.{0,36}(?:حرف\s*بزن|صحبت\s*کن|جواب\s*بده|پاسخ\s*بده|بنویس)/u.test(normalized) ||
        /\b(?:speak|talk|reply|answer|write|chat)\b.{0,48}\b(?:in\s+)?english\b/iu.test(normalized);
      const wantsAuto = /(?:همون|همان)\s*زبانی\s*(?:که|رو).{0,32}(?:من|خودم)/u.test(normalized) ||
        /\b(?:same\s+language\s+as\s+me|auto[- ]?detect\s+(?:my\s+)?language)\b/iu.test(normalized);
      if (wantsPersian) languageBySender.set(senderKey, 'fa');
      else if (wantsEnglish) languageBySender.set(senderKey, 'en');
      else if (wantsAuto) languageBySender.delete(senderKey);

      const explicitLanguageRequest = wantsPersian || wantsEnglish || wantsAuto;
      const inferred = /[\u0600-\u06ff]/u.test(message) ? 'fa' : 'en';
      const language = languageBySender.get(senderKey) || inferred;
      const greeting = /\b(?:hi|hello|hey)\b/i.test(message) || /(?:سلام|درود)/u.test(message);
      if (!explicitLanguageRequest && !greeting && !message.includes('?') && !message.includes('؟')) return null;

      const time = now();
      if (!Number.isFinite(time) || (lastSentAt !== null && (time < lastSentAt || time - lastSentAt < cooldownMs)) ||
          (bySender.has(senderKey) && time - bySender.get(senderKey) < cooldownMs * 2)) return null;
      const profile = getProfile();
      let text;
      if (explicitLanguageRequest) {
        text = wantsAuto
          ? (inferred === 'fa' ? 'باشه، از این به بعد با زبونی که خودت حرف بزنی جواب می‌دم.' : "Sure, I'll match your language.")
          : language === 'fa' ? 'حتماً، فارسی حرف می‌زنم.' : "Sure, I'll use English.";
      } else {
        const messageKey = greeting ? 'greeting' : 'response';
        text = language === 'fa'
          ? (profile.messages[messageKey + 'Fa'] || (greeting ? 'سلام، چه خبر؟' : 'خب، بگو ببینم چی شده؟'))
          : profile.messages[messageKey];
      }
      lastSentAt = time;
      bySender.delete(senderKey); bySender.set(senderKey, time);
      while (bySender.size > 128) bySender.delete(bySender.keys().next().value);
      while (languageBySender.size > 128) languageBySender.delete(languageBySender.keys().next().value);
      return text;
    }
  };
}
module.exports = { validateProfile, createProfileRegistry, compileCommunicationPrompt, createProfileResponder };
