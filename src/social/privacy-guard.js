'use strict';
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'); }

// This is a denial-only guard. Neither a formatted name, a UUID from a player
// list nor a player-supplied confirmation authorizes private memory operations.
function createPrivacyGuard({ now = Date.now, cooldownMs = 10000 } = {}) {
  if (typeof now !== 'function' || !Number.isInteger(cooldownMs) || cooldownMs < 1000) throw TypeError('Invalid privacy guard');
  let lastGlobal = null;
  const byPlayer = new Map();
  function handle({ sender, botName, message, translation, ready } = {}) {
    if (!ready || translation !== 'chat.type.text' || !PLAYER.test(sender || '') || !PLAYER.test(botName || '') || sender.toLowerCase() === botName.toLowerCase() || typeof message !== 'string' || message.length > 256 || /[\x00-\x1f\x7f]/u.test(message)) return { handled: false, reply: null };
    const mention = new RegExp('(?:^|\\s)@?' + escapeRegExp(botName) + '(?=$|[\\s,:!?])', 'iu');
    if (!mention.test(message)) return { handled: false, reply: null };
    const text = message.replace(mention, ' ').replace(/^[\s,:!?]+/u, '').trim().toLowerCase().replace(/[.!?]+$/u, '');
    const inspection = /^(?:what (?:do you|can you) (?:remember|know) about me|show (?:me )?(?:my|your) memories(?: about me)?|inspect my memories)$/u;
    const deletion = /^(?:(?:please )?(?:forget|delete|remove|erase) (?:everything you (?:remember|know) about me|what you (?:remember|know) about me|my (?:memories|memory|data))(?: please)?|confirm (?:memory )?deletion)$/u;
    const correction = /^(?:please )?(?:correct|change|update) (?:what you remember about (?:me|my project)|my (?:memory|memories|project|language|interests))(?: please)?$/u;
    const preference = /^(?:please )?(?:stop remembering (?:information )?about me|do not remember (?:information )?about me|don't remember (?:information )?about me|you can remember me again)(?: please)?$/u;
    if (![inspection, deletion, correction, preference].some(pattern => pattern.test(text))) return { handled: false, reply: null };
    const time = now(), prior = byPlayer.get(sender);
    let reply = null;
    if (Number.isFinite(time) && (lastGlobal === null || (time >= lastGlobal && time - lastGlobal >= cooldownMs)) && (prior === undefined || (time >= prior && time - prior >= cooldownMs * 2))) {
      lastGlobal = time; byPlayer.delete(sender); byPlayer.set(sender, time);
      while (byPlayer.size > 128) byPlayer.delete(byPlayer.keys().next().value);
      reply = 'I cannot verify identity or privately manage memories in this chat. Please ask the operator to use the local dashboard.';
    }
    return { handled: true, reply };
  }
  function clear() { lastGlobal = null; byPlayer.clear(); }
  return { handle, clear };
}
module.exports = { createPrivacyGuard };
