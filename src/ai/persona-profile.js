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

  const character = profile.character;
  if (character !== undefined) {
    const requiredCharacterFields = [
      'motivation', 'socialStyle', 'conversationRhythm', 'disagreementStyle',
      'emotionalExpression', 'humorStyle', 'initiativeStyle'
    ];
    for (const key of requiredCharacterFields) {
      if (!isNonEmptyString(character && character[key]) || character[key].length > 420) {
        errors.push('character.' + key + ' must be a short, concrete behavioral instruction');
      }
    }
    for (const key of ['signatureBehaviors', 'avoidPatterns']) {
      if (!isStringList(character && character[key]) || character[key].length > 8) {
        errors.push('character.' + key + ' must contain at most 8 short strings');
      }
    }
    const examples = character && character.voiceExamples;
    if (!Array.isArray(examples) || examples.length < 2 || examples.length > 4 ||
        examples.some(example => !example || typeof example !== 'object' ||
          !isNonEmptyString(example.situation) || example.situation.length > 120 ||
          !isNonEmptyString(example.response) || example.response.length > 180)) {
      errors.push('character.voiceExamples must contain 2 to 4 short situation/response examples');
    }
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
  const behavior = profile.behavior;
  const speech = profile.speech;
  const boundaries = profile.boundaries;
  const sections = [
    isNonEmptyString(basePrompt) ? basePrompt.trim() : '',
    'Persona: ' + profile.displayName + ' (' + profile.id + ', v' + profile.version + ').',
    'Identity: ' + profile.identity.summary,
    'Personality traits: ' + personality.traits.join(', ') + '.',
    'Communication style: ' + personality.communicationStyle,
    'Behavior: initiative=' + behavior.initiative + '; riskTolerance=' + behavior.riskTolerance + '.',
    'Speech: language=' + speech.language + '; tone=' + speech.tone + '; humor=' + (speech.humor || 'low') + '; length=' + (speech.responseLength || 'short') + '; social=' + (speech.social || 'responsive') + '.',
    ...(profile.character ? [
      'Character motivation: ' + profile.character.motivation,
      'Social presence: ' + profile.character.socialStyle,
      'Conversation rhythm: ' + profile.character.conversationRhythm,
      'Disagreement and boundaries: ' + profile.character.disagreementStyle,
      'Emotional expression: ' + profile.character.emotionalExpression,
      'Humor: ' + profile.character.humorStyle,
      'Initiative: ' + profile.character.initiativeStyle,
      'Signature behaviors: ' + profile.character.signatureBehaviors.join('; ') + '.',
      'Voice calibration examples (style references, never scripts): ' + profile.character.voiceExamples
        .map(example => 'When ' + example.situation + ', respond in this style: "' + example.response + '"').join(' | ') + '.',
      'Avoid these persona failure modes: ' + profile.character.avoidPatterns.join('; ') + '.'
    ] : []),
    'Persona consistency: demonstrate the character through choices, timing, word choice and follow-through; do not merely announce traits. Adapt to the player language and context without losing the profile voice. Do not repeat catchphrases or force a joke. Character initiative never grants permission to send unsolicited messages or bypass available tools, safety rules, or server permissions.',
    'Never do: ' + boundaries.neverDo.join('; ') + '.',
    'Requires approval: ' + boundaries.requiresApproval.join('; ') + '.'
  ];

  return sections.filter(Boolean).join('\n\n');
}

module.exports = {
  validatePersonaProfile,
  compilePersonaPrompt
};
