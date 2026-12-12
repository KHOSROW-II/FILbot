'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseSemanticProfileResponse,
  createSemanticProfileExtractor
} = require('../src/social/semantic-profile-extractor');

const messages = [
  { at: 1000, text: 'I helped two new players learn the server commands today.' },
  { at: 2000, text: 'If anyone needs help with the economy, I can explain it.' },
  { at: 3000, text: 'I grew up in Shiraz and moved to Berlin later.' },
  { at: 4000, text: 'I am honestly frustrated today.' },
  { at: 5000, text: 'My phone number is +1 202 555 0142.' }
];

test('semantic extraction only stores low-sensitivity facts supported by public messages', () => {
  const raw = JSON.stringify({
    version: 1,
    items: [
      { category: 'interest', value: 'Enjoys explaining Minecraft economy', confidence: 'strong',
        evidence: [messages[0].text, messages[1].text] },
      { category: 'personal_memory', value: 'Grew up in Shiraz', confidence: 'explicit',
        evidence: [messages[2].text] },
      { category: 'mood', value: 'frustrated', confidence: 'explicit',
        evidence: [messages[3].text] },
      { category: 'physical_phone', value: '+1 202 555 0142', confidence: 'explicit',
        evidence: [messages[4].text] },
      { category: 'psychology_inferred', value: 'Highly extroverted', confidence: 'tentative',
        evidence: [messages[0].text, messages[1].text] },
      { category: 'personal_memory', value: 'Was a soldier', confidence: 'strong',
        evidence: [messages[2].text] },
      { category: 'interest', value: 'Loves chess', confidence: 'strong',
        evidence: ['I play chess every night.'] },
      { category: 'interest', value: 'API key: secret-token', confidence: 'explicit',
        evidence: [messages[0].text] }
    ]
  });
  const result = parseSemanticProfileResponse(JSON.stringify({ ...JSON.parse(raw), privateMessageIndexes: [2, 3, 4] }), messages, () => 6000);
  assert.deepEqual(result.map(item => item.category), ['interest', 'personal_memory', 'mood', 'physical_phone']);
  assert.equal(result[0].value, 'Enjoys explaining Minecraft economy');
  assert.equal(result[0].expiresAt, null);
  assert.equal(result[1].value, 'Grew up in Shiraz');
  assert.equal(result[2].expiresAt, 6000 + 24 * 60 * 60 * 1000);
  assert.equal(result[3].value, '+1 202 555 0142');
});

test('semantic extraction rejects private categories and evidence containing personal data', () => {
  const current = [{ at: 1000, text: 'I enjoy building redstone farms.' },
    { at: 2000, text: 'I was born in Shiraz and moved to Berlin.' },
    { at: 3000, text: 'My email is alice@example.com.' }];
  const raw = JSON.stringify({ version: 1, privateMessageIndexes: [1, 2], items: [
    { category: 'personal_memory', value: 'Born in Shiraz', confidence: 'explicit',
      evidence: [current[1].text] },
    { category: 'physical_email', value: 'alice@example.com', confidence: 'explicit',
      evidence: [current[2].text] },
    { category: 'interest', value: 'Enjoys farms', confidence: 'strong',
      evidence: [current[0].text, current[1].text] },
    { category: 'interest', value: 'Enjoys private email systems', confidence: 'strong',
      evidence: [current[2].text] }
  ] });
  const result = parseSemanticProfileResponse(raw, current, () => 4000);
  assert.deepEqual(result.map(item => item.value), ['Born in Shiraz', 'alice@example.com', 'Enjoys farms']);
});
test('semantic extractor batches recent messages, uses the background AI queue and persists structured facts', async () => {
  const calls = [], writes = [];
  let time = 1700000000000;
  const profile = {
    recentMessages: [
      { at: time - 1000, text: 'I helped two new players learn the server commands today.', mentions: [] },
      { at: time, text: 'If anyone needs help with the economy, I can explain it.', mentions: [] }
    ],
    semanticFacts: []
  };
  const requestManager = {
    async generate(provider, request, options) {
      calls.push({ provider, request, options });
      return { text: JSON.stringify({ version: 1, items: [
        { category: 'interest', value: 'Enjoys helping newer players learn server mechanics', confidence: 'strong',
          evidence: [profile.recentMessages[0].text, profile.recentMessages[1].text] }
      ] }) };
    }
  };
  const profileStore = {
    async get(player) { assert.equal(player, 'Alice'); return profile; },
    async recordSemanticFacts(input) { writes.push(input); return { saved: input.facts.length }; }
  };
  const extractor = createSemanticProfileExtractor({
    requestManager, getProvider: () => 'openai-compatible', getModel: () => 'test-model',
    profileStore, isAvailable: () => true, now: () => time,
    debounceMs: 100, perPlayerIntervalMs: 1000
  });
  assert.equal(await extractor.runNow('Alice'), undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.category, 'profile_analysis');
  assert.equal(calls[0].request.maxOutputTokens, 512);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].player, 'Alice');
  assert.equal(writes[0].facts[0].category, 'interest');
  assert.equal(extractor.status().completed, 1);
  await extractor.close();
  assert.equal(extractor.status().enabled, false);
});

test('contextual personal disclosures reach the same provider request while credentials are excluded', async () => {
  const calls = [], writes = [];
  let time = 1700000000000;
  const profile = {
    recentMessages: [
      { at: time - 2000, text: 'I enjoy building farms.', mentions: [] },
      { at: time - 1000, text: 'My commute starts from the city where the Eiffel Tower is.', mentions: [] },
      { at: time, text: 'My password is private-marker-secret.', mentions: [] },
      { at: time + 1, text: 'My number is 4111 1111 1111 1111.', mentions: [] }
    ],
    semanticFacts: []
  };
  const extractor = createSemanticProfileExtractor({
    requestManager: {
      async generate(provider, request) {
        calls.push({ provider, request });
        return { text: JSON.stringify({ version: 1, privateMessageIndexes: [1], items: [
          { category: 'personal_memory', value: 'Commutes from Paris', confidence: 'explicit',
            evidence: ['My commute starts from the city where the Eiffel Tower is.'] }
        ] }) };
      }
    },
    getProvider: () => 'mock',
    getModel: () => 'test',
    profileStore: {
      async get() { return profile; },
      async recordSemanticFacts(input) { writes.push(input); return { saved: input.facts.length }; }
    },
    isAvailable: () => true,
    now: () => time,
    debounceMs: 100,
    perPlayerIntervalMs: 1000
  });

  await extractor.runNow('Alice');
  assert.equal(calls.length, 1);
  const payload = JSON.parse(calls[0].request.messages[1].content);
  assert.deepEqual(payload.publicMessages.map(item => item.text), [
    'I enjoy building farms.',
    'My commute starts from the city where the Eiffel Tower is.'
  ]);
  assert.doesNotMatch(calls[0].request.messages[1].content, /private-marker-secret|4111 1111 1111 1111/);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].facts[0].category, 'personal_memory');
  assert.equal(writes[0].facts[0].value, 'Commutes from Paris');

  time += 2000;
  await extractor.runNow('alice');
  assert.equal(calls.length, 1, 'case variants share the same per-player state and fingerprint');
  await extractor.close();
});

test('legacy interest facts and their quotes are re-filtered before being sent back to the provider', async () => {
  const calls = [];
  const time = 1700000000000;
  const profile = {
    recentMessages: [{ at: time, text: 'I enjoy building redstone farms.', mentions: [] }],
    semanticFacts: [
      { category: 'interest', value: 'Enjoys redstone farms', confidence: 'strong',
        evidence: ['I enjoy building redstone farms.', 'My home address is 12 Private Street.'], expiresAt: null },
      { category: 'interest', value: 'My phone number is 555-123-4567', confidence: 'strong',
        evidence: ['My phone number is 555-123-4567.'], expiresAt: null },
      { category: 'interest', value: 'Feels sad', confidence: 'strong',
        evidence: ['I feel sad today.'], expiresAt: null },
      { category: 'interest', value: 'Has two dogs', confidence: 'strong',
        evidence: ['I have two dogs.'], expiresAt: null },
      { category: 'personal_memory', value: 'Lives in Berlin', confidence: 'explicit',
        evidence: ['I live in Berlin.'], expiresAt: null }
    ]
  };
  const extractor = createSemanticProfileExtractor({
    requestManager: { async generate(provider, request) {
      calls.push({ provider, request });
      return { text: '{"version":1,"items":[]}' };
    } },
    getProvider: () => 'mock', getModel: () => 'test',
    profileStore: { async get() { return profile; }, async recordSemanticFacts() { return { saved: 0 }; } },
    isAvailable: () => true, now: () => time, debounceMs: 100, perPlayerIntervalMs: 1000
  });
  await extractor.runNow('Alice');
  const payload = JSON.parse(calls[0].request.messages[1].content);
  assert.deepEqual(payload.previousProfileFacts, [{
    category: 'interest', value: 'Enjoys redstone farms', confidence: 'strong',
    evidence: ['I enjoy building redstone farms.']
  }]);
  assert.doesNotMatch(calls[0].request.messages[1].content, /Private Street|555-123-4567|Lives in Berlin|Feels sad|Has two dogs/);
  await extractor.close();
});

test('semantic extractor does not evict active requests when its player-state capacity is full', async () => {
  const resolvers = [];
  let calls = 0;
  const time = 1700000000000;
  const extractor = createSemanticProfileExtractor({
    requestManager: { generate: async () => {
      calls++;
      return await new Promise(resolve => resolvers.push(resolve));
    } },
    getProvider: () => 'mock', getModel: () => 'test',
    profileStore: {
      async get(player) {
        return { recentMessages: [{ at: time, text: 'I enjoy redstone farms.', mentions: [] }], semanticFacts: [] };
      },
      async recordSemanticFacts() { return { saved: 0 }; }
    },
    isAvailable: () => true, now: () => time, debounceMs: 100,
    perPlayerIntervalMs: 1000, maxPlayers: 8
  });
  const active = [];
  for (let index = 1; index <= 8; index++) active.push(extractor.runNow('Player' + index));
  const deadline = Date.now() + 3000;
  while (calls < 8 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(calls, 8);
  assert.equal(await extractor.runNow('Player9'), false);
  assert.equal(calls, 8, 'the ninth player is rejected while all state slots are running');
  for (const resolve of resolvers) resolve({ text: '{"version":1,"items":[]}' });
  await Promise.all(active);
  assert.equal(extractor.status().completed, 8);
  await extractor.close();
});

test('semantic extractor does not persist unsupported or unverified model output', async () => {
  let writes = 0;
  const profile = { recentMessages: [{ at: 1, text: 'I like building farms.', mentions: [] }], semanticFacts: [] };
  const extractor = createSemanticProfileExtractor({
    requestManager: { generate: async () => ({ text: '{"version":1,"items":[{"category":"personal_memory","value":"I grew up in London","confidence":"explicit","evidence":["I grew up in London."]}]}' }) },
    getProvider: () => 'mock', getModel: () => 'mock',
    profileStore: {
      get: async () => profile,
      recordSemanticFacts: async () => { writes++; return { saved: 1 }; }
    },
    isAvailable: () => true,
    now: () => 1700000000000
  });
  await extractor.runNow('Alice');
  assert.equal(writes, 0);
  await extractor.close();
});

test('repeated low-sensitivity interests can use validated prior evidence plus a new message', () => {
  const prior = [{
    category: 'interest',
    value: 'Often helps new players',
    confidence: 'strong',
    evidence: ['I helped two new players learn the commands last week.']
  }];
  const current = [{ at: 9000, text: 'I can help another newcomer get started tonight.' }];
  const raw = JSON.stringify({ version: 1, items: [{
    category: 'interest',
    value: 'Often helps new players',
    confidence: 'strong',
    evidence: [
      'I helped two new players learn the commands last week.',
      'I can help another newcomer get started tonight.'
    ]
  }] });
  const result = parseSemanticProfileResponse(raw, current, () => 10000, prior);
  assert.equal(result.length, 1);
  assert.equal(result[0].category, 'interest');

  const oldEvidenceOnly = JSON.stringify({ version: 1, items: [{
    category: 'interest', value: 'Often helps new players', confidence: 'strong',
    evidence: ['I helped two new players learn the commands last week.', 'I always help new players.']
  }] });
  assert.deepEqual(parseSemanticProfileResponse(oldEvidenceOnly, current, () => 10000, prior), []);
});

test('incremental profile analysis sends only unprocessed message IDs and persists the cursor', async () => {
  let time = 1700000000000;
  const profile = {
    lastAnalyzedMessageId: 2,
    nextMessageId: 4,
    recentMessages: [
      { id: 1, at: time - 3000, text: 'I play survival.', mentions: [] },
      { id: 2, at: time - 2000, text: 'I like Minecraft.', mentions: [] },
      { id: 3, at: time - 1000, text: 'I prefer survival mode.', mentions: [] }
    ],
    semanticFacts: []
  };
  const calls = [], marked = [];
  const extractor = createSemanticProfileExtractor({
    requestManager: {
      async generate(provider, request, options) {
        calls.push({ provider, request, options });
        if (calls.length === 1) {
          return { text: JSON.stringify({ version: 1, items: [{
            category: 'preference', value: 'Prefers survival mode', confidence: 'explicit',
            evidence: ['I prefer survival mode.']
          }] }) };
        }
        return { text: '{"version":1,"items":[]}' };
      }
    },
    getProvider: () => 'profile-route',
    getModel: () => 'profile-model',
    getEndpointId: () => 'profile-engine',
    profileStore: {
      async get() { return profile; },
      async recordSemanticFacts({ facts }) {
        profile.semanticFacts.push(...facts);
        return { saved: facts.length, updated: 0 };
      },
      async markSemanticMessagesAnalyzed({ throughMessageId }) {
        profile.lastAnalyzedMessageId = Math.max(profile.lastAnalyzedMessageId, throughMessageId);
        marked.push(throughMessageId);
        return { accepted: true, lastAnalyzedMessageId: profile.lastAnalyzedMessageId };
      }
    },
    isAvailable: () => true,
    now: () => time,
    debounceMs: 100,
    perPlayerIntervalMs: 1000
  });

  await extractor.runNow('Alice');
  assert.equal(calls.length, 1);
  let payload = JSON.parse(calls[0].request.messages[1].content);
  assert.deepEqual(payload.publicMessages.map(item => item.id), [3]);
  assert.deepEqual(marked, [3]);
  assert.equal(profile.lastAnalyzedMessageId, 3);

  time += 1000;
  profile.nextMessageId = 5;
  profile.recentMessages.push({ id: 4, at: time, text: 'I also enjoy redstone.', mentions: [] });
  await extractor.runNow('Alice');
  assert.equal(calls.length, 2);
  payload = JSON.parse(calls[1].request.messages[1].content);
  assert.deepEqual(payload.publicMessages.map(item => item.id), [4]);
  assert.deepEqual(payload.publicMessages.map(item => item.text), ['I also enjoy redstone.']);
  assert.deepEqual(marked, [3, 4]);
  assert.equal(profile.lastAnalyzedMessageId, 4);
  assert.ok(calls.every(call => call.options.category === 'profile_analysis'));
  assert.ok(calls.every(call => call.options.endpointId === 'profile-engine'));
  await extractor.close();
});

test('behavioral profile facts can cite validated evidence from earlier analysis batches', () => {
  const prior = [{
    category: 'psychology_inferred',
    value: 'Patient and supportive',
    confidence: 'strong',
    evidence: ['I stayed to help the new player understand the rules.']
  }];
  const current = [{ at: 9000, text: 'I do not mind explaining the same thing again.' }];
  const raw = JSON.stringify({ version: 1, privateMessageIndexes: [0], items: [{
    category: 'psychology_inferred',
    value: 'Patient and supportive',
    confidence: 'strong',
    evidence: [
      'I stayed to help the new player understand the rules.',
      'I do not mind explaining the same thing again.'
    ]
  }] });
  const result = parseSemanticProfileResponse(raw, current, () => 10000, prior);
  assert.equal(result.length, 1);
  assert.equal(result[0].category, 'psychology_inferred');
  assert.equal(result[0].evidence.length, 2);
});

test('legacy private facts are never accepted as reusable semantic evidence', () => {
  const prior = [{ category: 'personal_memory', value: 'Born in Shiraz', confidence: 'explicit',
    evidence: ['I was born in Shiraz.'] }];
  const current = [{ at: 9000, text: 'I enjoy building farms.' }];
  const raw = JSON.stringify({ version: 1, items: [{ category: 'interest', value: 'Enjoys farms',
    confidence: 'strong', evidence: ['I was born in Shiraz.', 'I enjoy building farms.'] }] });
  const result = parseSemanticProfileResponse(raw, current, () => 10000, prior);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].evidence, ['I enjoy building farms.']);
});

test('historical evidence cannot be reused across unrelated profile categories', () => {
  const prior = [{
    category: 'project',
    value: 'Previously discussed a player help guide',
    confidence: 'strong',
    evidence: ['I helped two new players learn the commands last week.']
  }];
  const current = [{ at: 9000, text: 'I can help another newcomer get started tonight.' }];
  const raw = JSON.stringify({ version: 1, items: [{
    category: 'interest',
    value: 'Often helps new players',
    confidence: 'strong',
    evidence: [
      'I helped two new players learn the commands last week.',
      'I can help another newcomer get started tonight.'
    ]
  }] });
  assert.deepEqual(parseSemanticProfileResponse(raw, current, () => 10000, prior), []);
});


test('model privacy indexes are bounded and private evidence cannot be reused as a shareable fact', () => {
  const current = [
    { at: 1000, text: 'I enjoy building redstone farms.' },
    { at: 2000, text: 'I usually get home after midnight because I live near the old harbor.' }
  ];
  const raw = JSON.stringify({ version: 1, privateMessageIndexes: [1], items: [
    { category: 'interest', value: 'Enjoys redstone farms', confidence: 'strong',
      evidence: [current[0].text, current[1].text] },
    { category: 'personal_memory', value: 'Lives near the old harbor', confidence: 'explicit',
      evidence: [current[1].text] }
  ] });
  const result = parseSemanticProfileResponse(raw, current, () => 3000);
  assert.deepEqual(result.map(item => item.category), ['interest', 'personal_memory']);
  const malformed = JSON.stringify({ version: 1, privateMessageIndexes: [0, 0], items: [] });
  assert.deepEqual(parseSemanticProfileResponse(malformed, current, () => 3000), []);
});


test('semantic privacy classifier accepts Persian self-disclosure when model marks its source message', () => {
  const current = [{ at: 1000, text: 'من نزدیک میدان آزادی زندگی می‌کنم.' }];
  const raw = JSON.stringify({ version: 1, privateMessageIndexes: [0], items: [{
    category: 'personal_memory', value: 'Lives near Azadi Square', confidence: 'explicit',
    evidence: ['من نزدیک میدان آزادی زندگی می‌کنم.']
  }] });
  const result = parseSemanticProfileResponse(raw, current, () => 2000);
  assert.equal(result.length, 1);
  assert.equal(result[0].category, 'personal_memory');
});


test('repeated evidence quotes resolve to a source with the matching privacy classification', () => {
  const current = [
    { at: 1000, text: 'I like redstone farms.' },
    { at: 2000, text: 'I like redstone farms. I live in Paris.' }
  ];
  const raw = JSON.stringify({ version: 1, privateMessageIndexes: [1], items: [
    { category: 'interest', value: 'Likes redstone farms', confidence: 'strong', evidence: ['I like redstone farms.'] },
    { category: 'personal_memory', value: 'Lives in Paris', confidence: 'explicit', evidence: ['I live in Paris.'] }
  ] });
  const result = parseSemanticProfileResponse(raw, current, () => 3000);
  assert.deepEqual(result.map(item => item.category), ['interest', 'personal_memory']);
});


test('semantic profile extraction stores repeated non-clinical psychology and observable social behavior', () => {
  const current = [
    { at: 1000, text: 'I usually stop to help new players when they get stuck.' },
    { at: 2000, text: 'I enjoy explaining redstone and server mechanics to newcomers.' },
    { at: 3000, text: 'I prefer working together on community farms rather than building alone.' }
  ];
  const raw = JSON.stringify({
    version: 1,
    privateMessageIndexes: [0, 1, 2],
    items: [
      {
        category: 'psychology_inferred',
        value: 'Patient and collaborative in player interactions',
        confidence: 'strong',
        evidence: [current[0].text, current[2].text]
      },
      {
        category: 'social_behavior',
        value: 'Often helps newer players and explains game mechanics',
        confidence: 'strong',
        evidence: [current[0].text, current[1].text]
      },
      {
        category: 'psychology_inferred',
        value: 'Has ADHD',
        confidence: 'strong',
        evidence: [current[0].text, current[1].text]
      }
    ]
  });
  const result = parseSemanticProfileResponse(raw, current, () => 4000);
  assert.deepEqual(result.map(item => item.category), ['psychology_inferred', 'social_behavior']);
  assert.equal(result[0].evidence.length, 2);
  assert.equal(result[1].evidence.length, 2);
});

test('inferred psychology and social behavior reject tentative model confidence', () => {
  const messages = [
    { at: 1000, text: 'I usually help new players when they get stuck.' },
    { at: 2000, text: 'I enjoy explaining redstone and server mechanics to newcomers.' }
  ];
  const raw = JSON.stringify({
    version: 1,
    privateMessageIndexes: [0, 1],
    items: [{
      category: 'psychology_inferred',
      value: 'Patient and collaborative',
      confidence: 'tentative',
      evidence: [messages[0].text, messages[1].text]
    }]
  });
  assert.deepEqual(parseSemanticProfileResponse(raw, messages, () => 3000), []);
});

test('inferred psychology and social behavior require two distinct evidence messages', () => {
  const current = [
    { at: 1000, text: 'I enjoy helping new players, especially when they get stuck.' },
    { at: 2000, text: 'I am planning a redstone farm this weekend.' }
  ];
  const raw = JSON.stringify({
    version: 1,
    privateMessageIndexes: [0, 1],
    items: [
      { category: 'psychology_inferred', value: 'Patient', confidence: 'strong',
        evidence: [current[0].text] },
      { category: 'social_behavior', value: 'Often helps players', confidence: 'strong',
        evidence: ['I enjoy helping new players', 'especially when they get stuck'] }
    ]
  });
  assert.deepEqual(parseSemanticProfileResponse(raw, current, () => 3000), []);
});

test('inferred psychology rejects sensitive Persian medical, religious, political and identity traits', () => {
  const current = [
    { at: 1000, text: 'I usually help new players when they need support.' },
    { at: 2000, text: 'I enjoy explaining redstone to newcomers.' }
  ];
  for (const value of [
    'دارای اختلال اضطراب است',
    'مسلمان و متدین است',
    'دارای گرایش سیاسی خاصی است',
    'دارای گرایش جنسی خاصی است',
    'متعلق به قومیت خاصی است'
  ]) {
    const raw = JSON.stringify({
      version: 1,
      privateMessageIndexes: [0, 1],
      items: [{
        category: 'psychology_inferred', value, confidence: 'strong',
        evidence: [current[0].text, current[1].text]
      }]
    });
    assert.deepEqual(parseSemanticProfileResponse(raw, current, () => 3000), [], value);
  }
});


test('legacy recent messages with recognized private disclosures are filtered before AI requests', async () => {
  const calls = [];
  const time = 1700000000000;
  const profile = {
    recentMessages: [
      { at: time - 3000, text: 'I usually help new players when they get stuck.', mentions: [] },
      { at: time - 2000, text: 'I am Muslim.', mentions: [] },
      { at: time - 1000, text: 'My address is 12 Private Street.', mentions: [] },
      { at: time, text: 'I enjoy explaining redstone to newcomers.', mentions: [] }
    ],
    semanticFacts: []
  };
  const extractor = createSemanticProfileExtractor({
    requestManager: {
      async generate(provider, request) {
        calls.push({ provider, request });
        return { text: '{"version":1,"items":[]}' };
      }
    },
    getProvider: () => 'mock',
    getModel: () => 'test',
    profileStore: {
      async get() { return profile; },
      async recordSemanticFacts() { return { saved: 0 }; }
    },
    isAvailable: () => true,
    now: () => time,
    debounceMs: 100,
    perPlayerIntervalMs: 1000
  });

  await extractor.runNow('Alice');
  assert.equal(calls.length, 1);
  const payload = JSON.parse(calls[0].request.messages[1].content);
  assert.deepEqual(payload.publicMessages.map(item => item.text), [
    'I usually help new players when they get stuck.',
    'I enjoy explaining redstone to newcomers.'
  ]);
  assert.doesNotMatch(calls[0].request.messages[1].content, /Muslim|Private Street/);
  await extractor.close();
});
