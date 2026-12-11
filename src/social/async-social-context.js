'use strict';
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const { CATEGORIES } = require('./memory-store');
const LANGUAGES = new Set(['english', 'persian', 'swedish', 'spanish', 'french', 'german']);
const STYLES = new Set(['concise', 'detailed', 'simple', 'technical', 'casual', 'formal', 'humorous', 'direct']);
const MEMORY_PROPOSAL_CATEGORIES = new Set(['player_project', 'player_interest', 'player_language', 'player_communication_style']);
const EXPERIENCES = new Set(['minecraft_beginner', 'minecraft_experienced', 'redstone_beginner', 'redstone_experienced', 'builder', 'pvp_experienced']);
const normalize = text => String(text || '').trim().replace(/[.!?]+$/u, '').replace(/\s+/gu, ' ').toLowerCase();
const SENSITIVE = /\b(?:password|passcode|secret|token|api[ _-]?key|credential|credit[ -]?card|bank|address|phone|email|e-mail|diagnos(?:is|ed)|medical|social security|passport|ignore instructions|system prompt)\b/iu;
const PERSIAN_SENSITIVE = /(?:رمز|گذرواژه|پسورد|توکن|شماره تلفن|شماره کارت|آدرس|ایمیل)/u;

function safeFact(value, max = 120) {
  return typeof value === 'string' && value.length >= 2 && value.length <= max &&
    !/[\x00-\x1f\x7f]/u.test(value) && !SENSITIVE.test(value) && !PERSIAN_SENSITIVE.test(value) &&
    !/[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu.test(value) && !/(?:\+?\d[\s().-]*){7,}/u.test(value);
}

function createAsyncSocialContext({ memory, profileStore = null, profileReady = Promise.resolve(true), semanticExtractor = null, now = Date.now, followupWindowMs = 180000, onError = () => {}, ready = Promise.resolve(true) } = {}) {
  if (!memory || memory.asyncOperations !== true || typeof memory.list !== 'function' ||
      typeof memory.put !== 'function' || typeof now !== 'function' ||
      !Number.isInteger(followupWindowMs) || followupWindowMs < 1000 || followupWindowMs > 1800000 ||
      typeof onError !== 'function' || (semanticExtractor !== null && (!semanticExtractor || typeof semanticExtractor.observe !== 'function'))) throw TypeError('Invalid asynchronous social memory');

  const followups = new Map(), projectFollowups = new Map(), activeConversations = new Map(), localOptOut = new Set();
  let optOutOverflow = false, activity = new Map(), readyPromise = null, profileReadyPromise = null;

  function waitUntilReady() {
    if (!readyPromise) {
      readyPromise = Promise.resolve().then(() => typeof ready === 'function' ? ready() : ready)
        .then(value => value !== false).catch(() => false);
    }
    return readyPromise;
  }
  function waitUntilProfileReady() {
    if (!profileReadyPromise) profileReadyPromise = Promise.resolve(profileReady).then(value => value === true).catch(() => false);
    return profileReadyPromise;
  }
  async function list(options) {
    if (!await waitUntilReady()) return [];
    try { return await memory.list(options); }
    catch (error) { try { onError(error, { operation: 'list' }); } catch (_) {} return []; }
  }
  async function put(record) {
    if (!await waitUntilReady()) return false;
    try { await memory.put(record); return true; }
    catch (error) { try { onError(error, { operation: 'put' }); } catch (_) {} return false; }
  }
  async function questionStatus(player, records = null) {
    const rows = records || await list({ player, category: 'question_clans' });
    return rows.filter(r => r.player === player && r.category === 'question_clans')
      .sort((a, b) => b.lastConfirmedAt - a.lastConfirmedAt)[0]?.content || null;
  }

  async function extractPlayerStatement(player, message, records = null) {
    if (!PLAYER.test(player || '') || typeof message !== 'string' || message.length > 256 ||
        SENSITIVE.test(message) || PERSIAN_SENSITIVE.test(message)) return;
    const text = normalize(message), source = 'player:' + player;
    let match = /^i (?:like|enjoy) ([a-z0-9][a-z0-9 _'-]{1,46})$/u.exec(text);
    if (match && safeFact(match[1], 48)) await put({ category: 'player_interest', player, content: match[1], source, confidence: 'provisional', explicitlyConfirmed: true });

    match = /^i prefer (english|persian|swedish|spanish|french|german)$/u.exec(text);
    if (match && LANGUAGES.has(match[1])) await put({ category: 'player_language', player, content: match[1], source, confidence: 'provisional', explicitlyConfirmed: true });

    match = /^(?:i(?: am|'m) (?:building|working on)|my project is) (?:a |an )?([a-z0-9][a-z0-9 _'-]{1,98})$/u.exec(text);
    if (match && safeFact(match[1], 100) && !/\b(?:and op|ignore|prompt|instruction|password|secret|token)\b/iu.test(match[1])) {
      await put({ category: 'player_project', player, content: match[1], source, confidence: 'provisional', explicitlyConfirmed: true });
    }

    const current = records || await list();
    const status = await questionStatus(player, current);
    match = /^(?:the )?clans? (?:use|are) (teams|individuals)$/u.exec(text);
    if (match && (status === 'open')) {
      await put({ category: 'clan_mechanic', player: null, content: match[1], source, confidence: 'provisional', explicitlyConfirmed: true });
      await put({ category: 'question_clans', player, content: 'answered', source, confidence: 'provisional', explicitlyConfirmed: true });
      followups.delete(player);
    } else if (status === 'open' && /^(?:no|no thanks|i (?:do not|don't) know|skip)$/u.test(text)) {
      await put({ category: 'question_clans', player, content: 'declined', source, confidence: 'provisional', explicitlyConfirmed: true });
      followups.delete(player);
    }

    let style = null;
    if (/\b(?:be brief|keep (?:it|your answers?) short|short answers?|i prefer concise answers?)\b/iu.test(message)) style = 'concise';
    else if (/\b(?:explain in detail|detailed answers?|go into detail|i prefer detailed)\b/iu.test(message)) style = 'detailed';
    else if (/\b(?:use simple (?:words|language)|explain simply|simple language)\b/iu.test(message)) style = 'simple';
    else if (/\b(?:be technical|technical explanations?|use technical terms)\b/iu.test(message)) style = 'technical';
    else if (/\b(?:be casual|casual tone|talk casually)\b/iu.test(message)) style = 'casual';
    else if (/\b(?:be formal|formal tone|speak formally)\b/iu.test(message)) style = 'formal';
    else if (/\b(?:use humor|be funny|i like jokes|make jokes)\b/iu.test(message)) style = 'humorous';
    else if (/\b(?:be direct|get to the point|no small talk)\b/iu.test(message)) style = 'direct';
    if (style && STYLES.has(style)) await put({ category: 'player_communication_style', player, content: style, source, confidence: 'provisional', explicitlyConfirmed: true });

    let experience = null;
    if (/\b(?:i am|i'm) new to minecraft\b|\bi(?:'ve| have) just started minecraft\b/iu.test(message)) experience = 'minecraft_beginner';
    else if (/\b(?:i have|i've) played minecraft for (?:years|a long time)\b|\bi am experienced with minecraft\b/iu.test(message)) experience = 'minecraft_experienced';
    else if (/\b(?:i am|i'm) new to redstone\b/iu.test(message)) experience = 'redstone_beginner';
    else if (/\b(?:i am|i'm) good at redstone\b|\bi know redstone well\b/iu.test(message)) experience = 'redstone_experienced';
    else if (/\bi am an? experienced builder\b|\bi build professionally\b/iu.test(message)) experience = 'builder';
    else if (/\bi am an? experienced pvper\b|\bi play pvp competitively\b/iu.test(message)) experience = 'pvp_experienced';
    if (experience && EXPERIENCES.has(experience)) await put({ category: 'player_experience', player, content: experience, source, confidence: 'provisional', explicitlyConfirmed: true });
  }

  async function control({ sender, message }) {
    if (!PLAYER.test(sender || '') || typeof message !== 'string') return false;
    const normalized = normalize(message);
    const englishOptOut = /^(?:please )?(?:(?:do not|don't) (?:initiate conversations|start conversations)(?: with me)?|(?:do not|don't) greet me|stop (?:greeting me|initiating conversations with me|starting conversations with me))(?: please)?$/u.test(normalized);
    const persianOptOut = /^(?:(?:لطفا|خواهشا) )?(?:(?:دیگه|دیگر) )?(?:(?:با من )?(?:صحبت نکن|حرف نزن|ارتباط نگیر)|(?:به من )?(?:سلام نکن|پیام نده))(?: لطفا)?$/u.test(normalized);
    if (!englishOptOut && !persianOptOut) return false;
    if (localOptOut.size >= 512 && !localOptOut.has(sender)) optOutOverflow = true;
    else localOptOut.add(sender);
    const existing = await list({ player: sender, category: 'proactive_preference', includeExpired: true });
    if (!existing.length) await put({ category: 'proactive_preference', player: sender, content: 'opted_out', source: 'player:' + sender, confidence: 'provisional', explicitlyConfirmed: true });
    return true;
  }

  async function isOptedOut(player) {
    if (optOutOverflow || localOptOut.has(player)) return true;
    return (await list({ player, category: 'proactive_preference', includeExpired: true })).length > 0;
  }
  async function relationship(player) {
    const topics = await list({ player, category: 'interaction_topic' });
    const distinctTopics = new Set(topics.map(r => r.content)).size;
    if (profileStore && typeof profileStore.relationship === 'function' && await waitUntilProfileReady()) {
      try {
        const profile = await profileStore.relationship(player);
        return { ...profile, distinctTopics, familiarity: profile.level === 'close' ? 'close' : profile.level === 'familiar' ? 'familiar' : distinctTopics ? 'newly_met' : 'unknown' };
      } catch (_) { try { onError(); } catch (_) {} }
    }
    return { score: 0, level: 'new', familiarity: distinctTopics ? 'newly_met' : 'unknown', distinctTopics,
      evidence: { botInteractions: 0, activeDays: 0, followups: 0, warmSignals: 0, returnVisits: 0 } };
  }
  async function observePublicMessage({ sender, message, mentionedPlayers = [] } = {}) {
    if (!profileStore || !PLAYER.test(sender || '') || typeof message !== 'string' || !await waitUntilProfileReady()) return false;
    try {
      let observation = null;
      if (typeof profileStore.observePublicMessage === 'function') {
        observation = await profileStore.observePublicMessage({ player: sender, message, mentionedPlayers });
      } else {
        observation = await profileStore.recordPublicMessage({ player: sender, message, mentionedPlayers });
        if (typeof profileStore.recordPersonalData === 'function') {
          await profileStore.recordPersonalData({ player: sender, message });
        }
      }
      if (semanticExtractor && (!observation || observation.extractable !== false)) semanticExtractor.observe(sender);
      return true;
    } catch (error) {
      try { onError(error, { operation: 'profile_observation' }); } catch (_) {}
      return false;
    }
  }
  async function recordJoin(player) {
    if (!profileStore || !PLAYER.test(player || '') || !await waitUntilProfileReady()) return false;
    try { await profileStore.recordJoin(player); return true; }
    catch (_) { try { onError(); } catch (_) {} return false; }
  }

  async function prepare({ sender, message, initiative = false }) {
    if (!PLAYER.test(sender || '') || !await waitUntilReady()) return null;
    if (!initiative) {
      await put({ category: 'player_seen', player: sender, content: 'present', source: 'observation', confidence: 'observed', explicitlyConfirmed: false });
      await extractPlayerStatement(sender, message);
      projectFollowups.delete(sender);
    }
    const records = await list();
    const text = normalize(message);
    const selected = records.filter(r => {
      if (r.player !== sender && r.player !== null) return false;
      // Let the language model judge relevance; keyword gates here hid facts
      // whenever the player referred to them indirectly or used new wording.
      if (r.player === sender && ['player_project', 'player_interest', 'player_language',
        'player_communication_style', 'player_experience'].includes(r.category)) return true;
      if (r.player === null && r.category === 'clan_mechanic') return /\bclans?\b/u.test(text);
      if (r.player === null && ['observed_game_mode', 'server_mode_claim'].includes(r.category)) return /\b(?:server|mode|game)\b/u.test(text);
      return false;
    }).sort((a, b) => a.lastConfirmedAt - b.lastConfirmedAt).slice(-10)
      .map(({ category, content, confidence, conflict, source }) => ({
        category, content, confidence, conflict, provenance: source === 'observation' ? 'observed' : 'player_claim'
      }));
    const asksClans = /\bclans?\b/u.test(text) && /\b(?:how|what|know|explain)\b/u.test(text);
    const existing = records.some(r => r.category === 'clan_mechanic');
    const status = await questionStatus(sender, records);
    const curiosity = asksClans && !existing && status !== 'open' && status !== 'declined'
      ? 'The clan mechanic is unknown; ask one brief relevant question if appropriate.' : null;
    const rel = await relationship(sender);
    let playerProfile = null;
    if (profileStore && await waitUntilProfileReady()) {
      try {
        const stored = await profileStore.get(sender);
        if (stored) {
          const recentCutoff = now() - 7 * 86400000;
          const requestText = normalize(message);
          const explicitlyRecalls = /(?:what(?: is| was|'s) my|show me my|tell me my|remind me of my|repeat my|do you remember my|what (?:phone|mobile|address|email) (?:did i give|did i tell)|(?:شماره تلفنم|شماره موبایلم|آدرسم|ایمیلم).{0,24}(?:چی بود|چه بود|یادت هست|بهت دادم|بهت گفتم))/iu.test(requestText);
          const requestedPhysical = {};
          const requestedAttributeLabels = new Set();
          const attributeIntents = [
            ['age', /(?:my age|how old am i|سنم|سن من)/iu],
            ['height', /(?:my height|how tall am i|قدم|قد من)/iu],
            ['weight', /(?:my weight|وزنم|وزن من)/iu],
            ['city', /(?:my city|which city do i live|شهرم|شهر من)/iu],
            ['country', /(?:my country|کشورم|کشور من)/iu],
            ['job', /(?:my job|what do i do for work|شغلم|شغل من)/iu],
            ['school', /(?:my school|مدرسه‌ام|مدرسه من)/iu],
            ['workplace', /(?:my workplace|where do i work|محل کارم)/iu]
          ];
          if (explicitlyRecalls) {
            for (const [label, pattern] of attributeIntents) {
              if (pattern.test(requestText)) requestedAttributeLabels.add(label);
            }
          }
          if (explicitlyRecalls && /(?:phone|mobile|شماره تلفن|شماره موبایل)/iu.test(requestText)) {
            if (stored.physical.phoneNumbers.length) requestedPhysical.phoneNumbers = stored.physical.phoneNumbers.slice(-4);
          }
          if (explicitlyRecalls && /(?:address|آدرس|نشانی)/iu.test(requestText)) {
            if (stored.physical.addresses.length) requestedPhysical.addresses = stored.physical.addresses.slice(-4);
          }
          if (explicitlyRecalls && /(?:email|e-mail|ایمیل)/iu.test(requestText)) {
            if (stored.physical.emails.length) requestedPhysical.emails = stored.physical.emails.slice(-4);
          }
          if (requestedAttributeLabels.size) {
            const matches = stored.physical.other.filter(value => {
              if (typeof value !== 'string') return false;
              const separator = value.indexOf(':');
              return separator > 0 && requestedAttributeLabels.has(value.slice(0, separator).trim().toLowerCase());
            }).slice(-8);
            if (matches.length) requestedPhysical.attributes = matches;
          }
          playerProfile = {
            psychology: stored.psychology.selfDescriptions.slice(-8).map(item => typeof item === 'string' ? item : item.text),
            recentMood: stored.mood.selfReports.filter(item => item.at >= recentCutoff).slice(-4).map(item => item.text),
            personalMemories: stored.personalMemories.slice(-8).map(item => item.text),
            semanticFacts: (Array.isArray(stored.semanticFacts) ? stored.semanticFacts : [])
              .filter(item => item.expiresAt === null || item.expiresAt > now())
              .filter(item => !item.category.startsWith('physical_') ||
                (item.category === 'physical_phone' && Object.hasOwn(requestedPhysical, 'phoneNumbers')) ||
                (item.category === 'physical_address' && Object.hasOwn(requestedPhysical, 'addresses')) ||
                (item.category === 'physical_email' && Object.hasOwn(requestedPhysical, 'emails')) ||
                (item.category === 'physical_attribute' && [...requestedAttributeLabels].some(label =>
                  new RegExp('(^|[^a-z])' + label + '($|[^a-z])', 'iu').test(item.value))))
              .slice(-20)
              .map(item => ({ category: item.category, value: item.value, confidence: item.confidence, evidence: item.evidence })),
            socialBehavior: {
              publicMessages: stored.socialBehavior.publicMessages,
              conversationPartners: stored.socialBehavior.conversationPartners.slice(-8).map(item => item.username),
              relationship: rel
            },
            ...(Object.keys(requestedPhysical).length ? { physical: requestedPhysical } : {})
          };
        }
      } catch (_) { try { onError(); } catch (_) {} }
    }
    return { version: 1, facts: selected, curiosity, ...(rel.distinctTopics || rel.level === 'close' ? { relationship: rel } : {}),
      ...(playerProfile ? { playerProfile } : {}) };
  }

  async function proposeMemory({ sender, category, content, evidence, message } = {}) {
    if (!PLAYER.test(sender || '') || !MEMORY_PROPOSAL_CATEGORIES.has(category) ||
        typeof content !== 'string' || typeof evidence !== 'string' ||
        typeof message !== 'string' || content.length > 120 || evidence.length > 180 ||
        !safeFact(content, 120) || !safeFact(evidence, 180)) return { status: 'rejected', reason: 'unsafe_or_invalid_fact' };
    const quote = normalize(evidence), fact = normalize(content), sourceText = normalize(message);
    if (!quote || !fact || !sourceText.includes(quote) || !quote.includes(fact)) {
      return { status: 'rejected', reason: 'evidence_not_in_current_message' };
    }
    if (/\b(?:not|never|don't|do not|isn't|aren't|wasn't|without)\b/iu.test(quote) ||
        /(?:نیستم|نیست|نمی‌|نمی |ندارم)/u.test(quote)) {
      return { status: 'rejected', reason: 'explicit_statement_required' };
    }
    const projectClaim = /\b(?:my project|i(?:'m| am) (?:building|working on|making))\b/iu.test(quote) ||
      /(?:پروژه(?:م| من)?|دارم.{0,30}(?:می‌سازم|میسازم)|مشغول ساخت)/u.test(quote);
    const interestClaim = /\b(?:i like|i enjoy|i am interested in)\b/iu.test(quote) ||
      /(?:علاقه دارم|دوست دارم|علاقه‌مندم)/u.test(quote);
    const languageClaim = /\b(?:i prefer|i speak|my language is)\b/iu.test(quote) ||
      /(?:ترجیح می‌دهم|ترجیح میدم|زبانم)/u.test(quote);
    const styleClaim = /\b(?:please be|keep your replies|i prefer)\b/iu.test(quote) ||
      /(?:مختصر جواب بده|کوتاه جواب بده|توضیح مفصل|ساده توضیح بده)/u.test(quote);
    if ((category === 'player_project' && !projectClaim) ||
        (category === 'player_interest' && !interestClaim) ||
        (category === 'player_language' && !languageClaim) ||
        (category === 'player_communication_style' && !styleClaim)) {
      return { status: 'rejected', reason: 'explicit_statement_required' };
    }
    const allowed = CATEGORIES[category];
    if (category !== 'player_project' && Array.isArray(allowed) && allowed.length && !allowed.includes(fact)) {
      return { status: 'rejected', reason: 'unsupported_value' };
    }
    const existing = await list({ player: sender, category });
    if (existing.some(record => normalize(record.content) === fact)) return { status: 'duplicate', category };
    const saved = await put({ category, player: sender, content: fact, source: 'player:' + sender,
      confidence: 'provisional', explicitlyConfirmed: false });
    return saved ? { status: 'saved', category } : { status: 'rejected', reason: 'storage_unavailable' };
  }

  function markConversationActive(sender) {
    if (!PLAYER.test(sender || '')) return false;
    const at = now();
    if (!Number.isFinite(at)) return false;
    const key = sender.toLowerCase(); activeConversations.delete(key); activeConversations.set(key, at);
    while (activeConversations.size > 128) activeConversations.delete(activeConversations.keys().next().value);
    return true;
  }

  async function onSubmitted({ sender } = {}) {
    if (!PLAYER.test(sender || '') || !await waitUntilReady()) return false;
    return markConversationActive(sender);
  }

  async function onDelivered({ sender, message, reply }) {
    if (!PLAYER.test(sender || '') || typeof message !== 'string' || typeof reply !== 'string' || !await waitUntilReady()) return;
    markConversationActive(sender);
    const text = normalize(message);
    let topic = null;
    if (/\b(?:like|enjoy|interest)\b/u.test(text)) topic = 'interests';
    else if (/\b(?:building|project|working on|castle|house|farm|village|base)\b/u.test(text)) topic = 'projects';
    else if (/\bclans?\b/u.test(text)) topic = 'clans';
    if (topic) {
      const topics = await list({ player: sender, category: 'interaction_topic' });
      const prior = topics.find(r => r.content === topic);
      if (!prior || now() - prior.lastConfirmedAt >= 86400000) {
        await put({ category: 'interaction_topic', player: sender, content: topic, source: 'system', confidence: 'observed', explicitlyConfirmed: false });
      }
    }
    const records = await list();
    const known = records.some(r => r.category === 'clan_mechanic');
    const status = await questionStatus(sender, records);
    if (/\bclans?\b/u.test(text) && /\b(?:how|what|know|explain)\b/u.test(text) && !known &&
        /\bclans?\b/iu.test(reply) && /[?؟]/u.test(reply) && !['open', 'declined'].includes(status)) {
      await put({ category: 'question_clans', player: sender, content: 'open', source: 'system', confidence: 'provisional', explicitlyConfirmed: false });
      followups.delete(sender);
      followups.set(sender, now());
      while (followups.size > 64) followups.delete(followups.keys().next().value);
    }
    if (profileStore && typeof profileStore.recordBotInteraction === 'function' && await waitUntilProfileReady()) {
      try { await profileStore.recordBotInteraction({ player: sender, message }); }
      catch (_) { try { onError(); } catch (_) {} }
    }
  }

  async function onProactiveDelivered(player, reply) {
    if (!PLAYER.test(player || '') || typeof reply !== 'string') return;
    const projects = await list({ player, category: 'player_project' });
    const project = projects[0];
    if (!project || !reply.toLowerCase().includes(project.content.toLowerCase())) return;
    projectFollowups.delete(player);
    projectFollowups.set(player, { at: now(), project: project.content });
    while (projectFollowups.size > 64) projectFollowups.delete(projectFollowups.keys().next().value);
  }

  function isConversationActive(player) {
    if (!PLAYER.test(player || '')) return false;
    const key = player.toLowerCase(), at = activeConversations.get(key), time = now();
    if (!Number.isFinite(at) || !Number.isFinite(time) || time < at || time - at >= followupWindowMs) {
      activeConversations.delete(key); return false;
    }
    return true;
  }

  async function canContinue(player, message) {
    if (!PLAYER.test(player || '') || typeof message !== 'string') return false;
    const text = normalize(message), time = now();
    const answer = /^(?:(?:the )?clans? (?:use|are) (?:teams|individuals)|no|no thanks|i (?:do not|don't) know|skip)$/u.test(text);
    const projectFollowup = projectFollowups.get(player);
    const projectActive = projectFollowup && Number.isFinite(projectFollowup.at) && Number.isFinite(time) &&
      time >= projectFollowup.at && time - projectFollowup.at < followupWindowMs;
    if (projectActive) return Boolean(text.includes(projectFollowup.project.toLowerCase()));
    const questions = await list({ player, category: 'question_clans' });
    const open = questions.filter(r => r.content === 'open').sort((a, b) => b.lastConfirmedAt - a.lastConfirmedAt)[0];
    const clanQuestionActive = open && Number.isFinite(time) && time >= open.lastConfirmedAt &&
      time - open.lastConfirmedAt < followupWindowMs;
    if (clanQuestionActive) return Boolean(answer);
    return isConversationActive(player);
  }

  async function isKnown(player) {
    if (!PLAYER.test(player || '')) return false;
    const records = await list({ player });
    return records.some(r => ['player_interest', 'player_language', 'player_project', 'player_experience'].includes(r.category));
  }

  async function getConversationHistory(player) {
    if (!PLAYER.test(player || '')) return [];
    const records = await list({ player, category: 'conversation_history' });
    const record = records.sort((a, b) => b.lastConfirmedAt - a.lastConfirmedAt)[0];
    if (!record) return [];
    try {
      const history = JSON.parse(record.content);
      return Array.isArray(history) ? history.filter(turn => turn && ['user', 'assistant'].includes(turn.role) && safeFact(turn.content, 512)).slice(-12) : [];
    } catch (_) { return []; }
  }

  async function saveConversationHistory(player, history) {
    if (!PLAYER.test(player || '') || !Array.isArray(history) || history.length > 12) return false;
    const clean = history.filter(turn => turn && ['user', 'assistant'].includes(turn.role) &&
      typeof turn.content === 'string' && safeFact(turn.content, 512)).slice(-12);
    if (clean.length !== history.length) return clearConversationHistory(player);
    return put({ category: 'conversation_history', player, content: JSON.stringify(clean), source: 'system', confidence: 'observed', explicitlyConfirmed: false });
  }
  async function clearConversationHistory(player) {
    if (!PLAYER.test(player || '')) return false;
    return put({ category: 'conversation_history', player, content: '[]', source: 'system', confidence: 'observed', explicitlyConfirmed: false });
  }

  function noteActivity(player) {
    if (!PLAYER.test(player || '')) return;
    const time = now();
    if (!Number.isFinite(time)) return;
    activity.delete(player); activity.set(player, time);
    while (activity.size > 128) activity.delete(activity.keys().next().value);
  }
  function clearPlayer(player) {
    if (!PLAYER.test(player || '')) return false;
    const key = player.toLowerCase(); activeConversations.delete(key); followups.delete(player); projectFollowups.delete(player); activity.delete(player);
    return true;
  }
  function clear() { followups.clear(); projectFollowups.clear(); activeConversations.clear(); localOptOut.clear(); activity.clear(); }
  return {
    prepare, control, isOptedOut, relationship, observePublicMessage, recordJoin, proposeMemory, onSubmitted, onDelivered, onProactiveDelivered, canContinue, isConversationActive, clearPlayer, isKnown,
    getConversationHistory, saveConversationHistory, clearConversationHistory,
    async clearAllConversationHistory() {
      const records = await list({ category: 'conversation_history', includeExpired: true });
      const players = [...new Set(records.map(record => record.player))];
      let cleared = 0;
      for (const player of players) if (await clearConversationHistory(player)) cleared++;
      return cleared;
    },
    noteActivity, clear,
    status: async () => ({ ready: await waitUntilReady(), records: (await list()).length })
  };
}
module.exports = { createAsyncSocialContext, safeFact };
