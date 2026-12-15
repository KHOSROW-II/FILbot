'use strict';

const ACCOUNT_STATES = new Set(['unknown', 'unregistered', 'registration_pending', 'registered', 'credential_missing']);
const SESSION_STATES = new Set(['connecting', 'spawned', 'auth_required', 'authenticating', 'authenticated', 'antibot_check', 'transfer_suspected', 'disconnected', 'unknown']);
const MAX_DIMENSION_HISTORY = 20;

function normalizeServerKey(host, port) {
  return String(host).trim().toLowerCase() + ':' + Number(port);
}

function migrateAuthStore(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const accounts = source.accounts && typeof source.accounts === 'object' ? source.accounts : {};
  const migrated = {};
  for (const [key, value] of Object.entries(accounts)) {
    if (!value || typeof value !== 'object') continue;
    const legacy = value.status;
    let accountStatus = value.accountStatus;
    if (!ACCOUNT_STATES.has(accountStatus)) {
      if (legacy === 'registered' || legacy === 'already_registered') accountStatus = 'registered';
      else if (legacy === 'unregistered') accountStatus = 'unregistered';
      else accountStatus = 'unknown';
    }
    const evidence = Array.isArray(value.evidence) ? value.evidence.slice(-50) : [];
    if (legacy === 'pending_registration' && !evidence.some(item => item && item.type === 'legacy_pending_unverified')) {
      evidence.push({ type: 'legacy_pending_unverified', at: new Date().toISOString(), confidence: 'none' });
    }
    const clean = { ...value, accountStatus, evidence };
    delete clean.status;
    delete clean.registerArguments;
    migrated[key] = clean;
  }
  const serverProfiles = {};
  const profiles = source.serverProfiles && typeof source.serverProfiles === 'object' && !Array.isArray(source.serverProfiles)
    ? source.serverProfiles : {};
  for (const [key, value] of Object.entries(profiles)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const profile = { ...value };
    const worldBehavior = profile.worldBehavior && typeof profile.worldBehavior === 'object' && !Array.isArray(profile.worldBehavior)
      ? { ...profile.worldBehavior } : {};
    worldBehavior.dimensionChanges = Array.isArray(worldBehavior.dimensionChanges)
      ? worldBehavior.dimensionChanges.slice(-MAX_DIMENSION_HISTORY) : [];
    profile.worldBehavior = worldBehavior;
    serverProfiles[key] = profile;
  }
  return { version: 2, accounts: migrated, serverProfiles };
}

function createServerProfile(host, port) {
  return {
    serverKey: normalizeServerKey(host, port),
    authentication: { chatPrompts: 'unknown', loginRequired: 'unknown', registrationRequired: 'unknown' },
    worldBehavior: { initialSpawnObserved: false, spawnCount: 0, lastDimension: null, dimensionChanges: [], population: { initialSpawnCount: null, lowestObserved: null, highestObserved: null, samples: 0 } },
    antibot: { challengeObserved: false, automationPaused: false },
    trustedRules: { registrationSuccessPatterns: [], loginRequiredPatterns: [], registerRequiredPatterns: [], antibotPatterns: [], transferMarkers: [] },
    updatedAt: new Date().toISOString()
  };
}

function classifyMessage(raw, profile = createServerProfile('unknown', 25565)) {
  const text = String(raw == null ? '' : raw).replace(/§[0-9a-fk-or]/gi, '').replace(/\s+/g, ' ').trim();
  if (!text) return { type: 'none', confidence: 'none' };
  const matchesAny = patterns => patterns.some(pattern => {
    try { return new RegExp(pattern, 'i').test(text); } catch (_) { return false; }
  });
  const antibotDefaults = [
    /\bcomplete\s+the\s+captcha\b/i, /\bsolve\s+the\s+captcha\b/i,
    /\bverify\s+you\s+are\s+human\b/i, /\banti[\s-]?bot\s+(?:check|verification|challenge)\b/i,
    /\bsecurity\s+challenge\b/i, /کپچا\s+را\s+(?:حل|تکمیل)\s+کن/i,
    /تأیید\s+کنید\s+که\s+ربات\s+نیستید/i
  ];
  if (antibotDefaults.some(pattern => pattern.test(text)) || matchesAny(profile.trustedRules && profile.trustedRules.antibotPatterns || [])) {
    return { type: 'antibot_challenge', confidence: 'high' };
  }
  const romanizedRegisterSuccess =
    /\b(?:sabt\s*nam|register(?:ed|ation)?|account)\b.{0,48}\bmovaf(?:agh|aq)(?:iyat|iat|at)?\b.{0,32}\b(?:shod(?:id)?|anjam\s+shod|kard(?:id)?|shode(?:id)?)\b/i.test(text) ||
    /\bmovaf(?:agh|aq)(?:iyat|iat|at)?\b.{0,32}\b(?:sabt\s*nam|register(?:ed|ation)?|account)\b.{0,32}\b(?:shod(?:id)?|anjam\s+shod|kard(?:id)?)\b/i.test(text);
  if (/\b(successfully\s+registered|registration\s+successful|account\s+created)\b|ثبت\s*نام\s*موفق/i.test(text) ||
      romanizedRegisterSuccess ||
      matchesAny(profile.trustedRules && profile.trustedRules.registrationSuccessPatterns || [])) {
    return { type: 'register_success', confidence: romanizedRegisterSuccess ? 'medium' : 'high' };
  }
  if (matchesAny(profile.trustedRules && profile.trustedRules.transferMarkers || [])) {
    return { type: 'trusted_transfer_success', confidence: 'configured' };
  }
  const romanizedLoginSuccess =
    /\b(?:shoma\s+)?(?:(?:ba|be)\s+)?movaf(?:agh|aq)(?:iyat|iat|at)?\s+(?:(?:be|dar)\s+)?(?:server\s+)?(?:login|log\s*in|vorood|vorud|vared)\b.{0,48}\b(?:shod(?:id)?|anjam\s+shod|kard(?:id)?|shode(?:id)?)\b/i.test(text) ||
    /\b(?:login|log\s*in|vorood|vorud|vared)\b.{0,48}\bmovaf(?:agh|aq)(?:iyat|iat|at)?\b.{0,32}\b(?:shod(?:id)?|anjam\s+shod|kard(?:id)?|shode(?:id)?)\b/i.test(text) ||
    /\b(?:shoma\s+)?(?:(?:be|dar)\s+)?(?:server\s+)?(?:login|log\s*in|vorood|vorud|vared)\s+(?:shod(?:id)?|kard(?:id)?|anjam\s+shod)\b/i.test(text) ||
    /\b(?:you(?:\s+have)?\s+logged\s*in|logged\s*in\s+successfully)\b/i.test(text);
  if (/\b(successfully\s+logged\s*in|login\s+successful|you\s+are\s+now\s+logged\s*in)\b|ورود\s*موفق/i.test(text) || romanizedLoginSuccess) {
    return { type: 'login_success', confidence: romanizedLoginSuccess ? 'medium' : 'high' };
  }
  if (/\b(already\s+registered|account\s+(?:is\s+)?registered|account\s+already\s+exists|username\s+already\s+registered)\b|قبلاً\s*ثبت|قبلا\s*ثبت|از\s*قبل\s*ثبت/i.test(text)) {
    return { type: 'already_registered', confidence: 'high' };
  }
  if (/\b(please\s+log\s*in|enter\s+your\s+password|use\s+\/?login\b|\/login\b)\b|لطفاً?\s*(?:وارد|ورود)|ابتدا\s*(?:وارد|ورود)/i.test(text)) {
    return { type: 'login_required', confidence: 'high' };
  }
  if (/\b(please\s+register|you\s+need\s+to\s+register|registration\s+required|use\s+\/?register\b|\/register\b)\b|لطفاً?\s*ثبت\s*نام|ابتدا\s*ثبت\s*نام/i.test(text)) {
    return { type: 'register_required', confidence: 'high' };
  }
  if (matchesAny(profile.trustedRules && profile.trustedRules.loginRequiredPatterns || [])) return { type: 'login_required', confidence: 'configured' };
  if (matchesAny(profile.trustedRules && profile.trustedRules.registerRequiredPatterns || [])) return { type: 'register_required', confidence: 'configured' };
  return { type: 'unclassified', confidence: 'none' };
}

function recordPlayerPopulation(profile, count, isInitialSpawn = false) {
  if (!profile || !Number.isFinite(count) || count < 0) return;
  if (!profile.worldBehavior.population) {
    profile.worldBehavior.population = { initialSpawnCount: null, lowestObserved: null, highestObserved: null, samples: 0 };
  }
  const population = profile.worldBehavior.population;
  const normalized = Math.floor(count);
  if (isInitialSpawn && population.initialSpawnCount === null) population.initialSpawnCount = normalized;
  population.lowestObserved = population.lowestObserved === null ? normalized : Math.min(population.lowestObserved, normalized);
  population.highestObserved = population.highestObserved === null ? normalized : Math.max(population.highestObserved, normalized);
  population.samples += 1;
  profile.updatedAt = new Date().toISOString();
}

function createSession() {
  return { status: 'connecting', inFlightCommand: null, antibotPaused: false, firstSpawnAt: null, spawnCount: 0, lastDimension: null, dimensionChanges: [], evidence: [] };
}

function addEvidence(session, type, confidence, details = {}) {
  session.evidence.push({ type, confidence, at: new Date().toISOString(), ...details });
  if (session.evidence.length > 50) session.evidence.splice(0, session.evidence.length - 50);
}

function applyMessageEvidence(account, session, evidence, options = {}) {
  const result = { action: null, account, session, evidence };
  if (!evidence || evidence.type === 'none' || evidence.type === 'unclassified') return result;
  addEvidence(session, evidence.type, evidence.confidence);
  if (evidence.type === 'antibot_challenge') {
    session.status = 'antibot_check';
    session.antibotPaused = true;
    session.inFlightCommand = null;
    result.action = 'pause';
    return result;
  }
  if (session.antibotPaused) return result;
  if (evidence.type === 'trusted_transfer_success') {
    account.accountStatus = 'registered';
    session.status = 'auth_required';
    session.inFlightCommand = null;
    return result;
  }
  if (evidence.type === 'login_success') {
    account.accountStatus = 'registered';
    session.status = 'authenticated';
    session.inFlightCommand = null;
    return result;
  }
  if (evidence.type === 'register_success') {
    account.accountStatus = 'registered';
    session.status = 'auth_required';
    session.inFlightCommand = null;
    return result;
  }
  if (evidence.type === 'already_registered' || evidence.type === 'login_required') {
    account.accountStatus = 'registered';
    session.status = 'auth_required';
    if (options.autoAuth && account.password && !session.inFlightCommand) result.action = 'login';
    else if (!account.password) account.accountStatus = 'credential_missing';
    return result;
  }
  if (evidence.type === 'register_required') {
    if (account.accountStatus === 'registered' || account.accountStatus === 'credential_missing') {
      session.status = 'auth_required';
      return result;
    }
    if (account.accountStatus === 'registration_pending' || session.inFlightCommand) {
      session.status = 'authenticating';
      return result;
    }
    account.accountStatus = 'unregistered';
    session.status = 'auth_required';
    if (options.autoAuth) result.action = 'register';
  }
  return result;
}

function applyLifecycleEvent(account, session, event, profile) {
  if (event.type === 'spawn') {
    session.status = session.antibotPaused ? 'antibot_check' : 'spawned';
    session.spawnCount += 1;
    if (event.dimension) session.lastDimension = event.dimension;
    if (!session.firstSpawnAt) session.firstSpawnAt = new Date().toISOString();
    if (profile) {
      profile.worldBehavior.initialSpawnObserved = true;
      profile.worldBehavior.spawnCount += 1;
      profile.worldBehavior.lastDimension = event.dimension || profile.worldBehavior.lastDimension;
      profile.updatedAt = new Date().toISOString();
    }
  } else if (event.type === 'respawn' || event.type === 'dimension') {
    const next = event.dimension || null;
    if (next && session.lastDimension && next !== session.lastDimension) {
      session.dimensionChanges.push({ from: session.lastDimension, to: next, at: new Date().toISOString() });
      if (session.dimensionChanges.length > 20) session.dimensionChanges.shift();
      if (profile) {
        if (!profile.worldBehavior || typeof profile.worldBehavior !== 'object' || Array.isArray(profile.worldBehavior)) {
          profile.worldBehavior = {};
        }
        if (!Array.isArray(profile.worldBehavior.dimensionChanges)) profile.worldBehavior.dimensionChanges = [];
        profile.worldBehavior.dimensionChanges.push({ from: session.lastDimension, to: next, at: new Date().toISOString() });
        if (profile.worldBehavior.dimensionChanges.length > MAX_DIMENSION_HISTORY) {
          profile.worldBehavior.dimensionChanges.splice(0, profile.worldBehavior.dimensionChanges.length - MAX_DIMENSION_HISTORY);
        }
      }
      if (session.status === 'authenticating') session.status = 'transfer_suspected';
    }
    if (next) session.lastDimension = next;
    if (profile && next) {
      profile.worldBehavior.lastDimension = next;
      profile.updatedAt = new Date().toISOString();
    }
    addEvidence(session, event.type, 'low', { dimension: next });
  } else if (event.type === 'disconnect' || event.type === 'kick' || event.type === 'error') {
    if (account.accountStatus === 'registration_pending') account.accountStatus = 'unknown';
    session.status = 'disconnected';
    session.inFlightCommand = null;
    addEvidence(session, event.type, 'low', { reason: String(event.reason || '').slice(0, 160) });
  }
  return { account, session };
}

function markCommandSent(account, session, action, password, registerArguments = 1, commands = {}, passwordOverride = null) {
  if (session.antibotPaused || session.inFlightCommand) return null;
  if (action === 'register') {
    const effectivePassword = passwordOverride || account.password || password;
    if ((!commands.force && (account.accountStatus === 'registered' || account.accountStatus === 'credential_missing')) || !effectivePassword) return null;
    account.password = effectivePassword;
    account.accountStatus = 'registration_pending';
    session.inFlightCommand = 'register';
    session.status = 'authenticating';
    return { commandType: 'register', command: '/' + String(commands.register || 'register').replaceAll('/', '') + ' ' + Array(registerArguments).fill(effectivePassword).join(' ') };
  }
  if (action === 'login') {
    const effectivePassword = passwordOverride || account.password;
    if (!effectivePassword) return null;
    session.inFlightCommand = 'login';
    session.status = 'authenticating';
    return { commandType: 'login', command: '/' + String(commands.login || 'login').replaceAll('/', '') + ' ' + effectivePassword };
  }
  return null;
}

module.exports = {
  ACCOUNT_STATES, SESSION_STATES, normalizeServerKey, migrateAuthStore, createServerProfile,
  classifyMessage, createSession, applyMessageEvidence, applyLifecycleEvent, markCommandSent, recordPlayerPopulation
};
