'use strict';

const PERSONA_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,47}$/u;
const INITIATIVE_LEVELS = new Set(['passive', 'reactive', 'proactive']);
const RISK_LEVELS = new Set(['low', 'medium', 'high']);

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringList(value) {
  return Array.isArray(value) &&
    value.length <= 24 &&
    value.every(item => typeof item === 'string' && item.trim().length > 0 && item.length <= 240);
}

function validatePersonaProfile(profile) {
  const errors = [];
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    return { valid: false, errors: ['profile must be an object'] };
  }

  if (!isNonEmptyString(profile.id) || !PERSONA_ID_PATTERN.test(profile.id)) {
    errors.push('id must be a lowercase slug between 2 and 48 characters');
  }
  if (!Number.isInteger(profile.version) || profile.version < 1) {
    errors.push('version must be a positive integer');
  }
  if (!isNonEmptyString(profile.displayName)) errors.push('displayName is required');

  const identity = profile.identity || {};
  if (!isNonEmptyString(identity.summary)) errors.push('identity.summary is required');

  const personality = profile.personality || {};
  if (!isStringList(personality.traits)) errors.push('personality.traits must be a list of short strings');
  if (!isNonEmptyString(personality.communicationStyle)) {
    errors.push('personality.communicationStyle is required');
  }

  const behavior = profile.behavior || {};
  if (!INITIATIVE_LEVELS.has(behavior.initiative)) {
    errors.push('behavior.initiative must be passive, reactive, or proactive');
  }
  if (!RISK_LEVELS.has(behavior.riskTolerance)) {
    errors.push('behavior.riskTolerance must be low, medium, or high');
  }

  const speech = profile.speech || {};
  if (!isNonEmptyString(speech.language) || !isNonEmptyString(speech.tone)) {
    errors.push('speech.language and speech.tone are required');
  }

  // Detailed legacy character blocks are accepted for compatibility but are
  // intentionally not compiled into the live prompt. A concise prompt.text,
  // identity, traits and speech settings are the supported persona surface.
  if (profile.character !== undefined &&
      (!profile.character || typeof profile.character !== 'object' || Array.isArray(profile.character))) {
    errors.push('character must be an object when provided');
  }

  const boundaries = profile.boundaries || {};
  if (!isStringList(boundaries.neverDo)) errors.push('boundaries.neverDo must be a list of short strings');
  if (!isStringList(boundaries.requiresApproval)) {
    errors.push('boundaries.requiresApproval must be a list of short strings');
  }

  return { valid: errors.length === 0, errors };
}

function compilePersonaPrompt(profile, basePrompt = '') {
  const validation = validatePersonaProfile(profile);
  if (!validation.valid) {
    throw new TypeError('Invalid persona profile: ' + validation.errors.join('; '));
  }

  const personality = profile.personality;
  const speech = profile.speech;
  const boundaries = profile.boundaries;
  const sections = [
    isNonEmptyString(basePrompt) ? basePrompt.trim() : '',
    'Persona: ' + profile.displayName + ' (' + profile.id + ').',
    'Identity: ' + profile.identity.summary,
    'Traits: ' + personality.traits.slice(0, 6).join(', ') + '.',
    'Communication: ' + personality.communicationStyle,
    'Profile guidance: ' + profile.prompt.text,
    'Speech: ' + speech.tone + '; humor=' + (speech.humor || 'low') + '; length=' + (speech.responseLength || 'short') + '.',
    'Never do: ' + boundaries.neverDo.join('; ') + '.',
    'Requires approval: ' + boundaries.requiresApproval.join('; ') + '.'
  ];

  return sections.filter(Boolean).join('\n');
}

module.exports = {
  validatePersonaProfile,
  compilePersonaPrompt
};
