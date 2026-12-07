'use strict';
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'); }
function normalize(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[يى]/gu, 'ی').replace(/ك/gu, 'ک')
    .replace(/[\u064b-\u065f\u0670]/gu, '').replace(/[\u200c\u200d]/gu, ' ')
    .replace(/[،؛؟?!.,:؛]+/gu, ' ').replace(/\s+/gu, ' ').trim();
}
function privacyIntent(text) {
  const inspection = /\b(?:what|show|inspect|list|tell)\b.{0,80}\b(?:remember|know|memories|memory|information|data)\b.{0,60}\b(?:me|my|mine)\b/u.test(text) || /\b(?:show|inspect|list)\b.{0,30}\bmy\b.{0,30}\b(?:memory|memories|data|information)\b/u.test(text) ||
    /(?:از من|درباره من|در مورد من).{0,35}(?:یاد|میدون|می دون|میدان|می دان)/u.test(text) || /(?:خاطرات|اطلاعات).{0,30}(?:من).{0,25}(?:نشون|نشان|چی|چیه)/u.test(text);
  const deletion = /\b(?:forget|delete|remove|erase|clear)\b.{0,100}\b(?:me|my|mine)\b/u.test(text) || /\bconfirm\s+(?:memory\s+)?deletion\b/u.test(text) ||
    /(?:پاک کن|حذف کن|فراموش کن|پاکش کن)/u.test(text) && /(?:خاطرات|یاد|میدون|می دون|درباره من|از من|اطلاعات|هرچی)/u.test(text);
  const correction = /\b(?:correct|change|update|fix)\b.{0,100}\b(?:my|me|mine)\b.{0,40}\b(?:project|memory|memories|language|interest|remember|information|data)\b/u.test(text) ||
    /(?:اصلاح کن|تصحیح کن|درست کن|تغییر بده)/u.test(text) && /(?:اطلاعات|پروژه|خاطرات|حافظه)/u.test(text) && /من/u.test(text);
  const collection = /\b(?:stop|do not|don't|dont|never)\b.{0,30}\b(?:remembering|remember|storing|store|saving|save|collecting|collect)\b.{0,50}\b(?:me|my|mine)\b/u.test(text) ||
    /\b(?:you can|please)\s+remember\s+me\s+again\b/u.test(text) || /\b(?:turn|switch)\s+(?:on|off)\b.{0,30}\b(?:my\s+)?memory\b/u.test(text) || /\b(?:enable|disable|reenable|re enable)\b.{0,30}\b(?:my\s+)?memory\b/u.test(text) || /(?:حافظه|یادگیری).{0,20}(?:خاموش|روشن|فعال|غیرفعال).{0,10}(?:کن|بکن)/u.test(text) || /(?:ذخیره نکن|ثبت نکن|یادت نمونه|یاد نگیر)/u.test(text) && /(?:من|اطلاعات)/u.test(text) || /(?:دوباره|باز).{0,20}(?:منو|من را|از من).{0,20}(?:یاد|ذخیره)/u.test(text);
  const proactive = /\b(?:stop|do not|don't|dont|never)\b.{0,30}\b(?:greet|greeting|initiate|initiating|start|starting|contact|contacting)\b.{0,50}\b(?:me|my|conversations)\b/u.test(text) || /(?:دیگه|دیگر|لطفا).{0,35}(?:با من|منو|من را).{0,30}(?:صحبت نکن|حرف نزن|صدا نکن)/u.test(text);
  return inspection || deletion || correction || collection || proactive;
}
// Denial only: no player message or signature authorizes persistent privacy changes.
function createPrivacyGuard({ now = Date.now, cooldownMs = 10000 } = {}) {
  if (typeof now !== 'function' || !Number.isInteger(cooldownMs) || cooldownMs < 1000) throw TypeError('Invalid privacy guard');
  const byPlayer = new Map();
  function handle({ sender, botName, message, translation, ready, identityContext = null } = {}) {
    if (!ready || !['chat.type.text', 'player_chat'].includes(translation) || !PLAYER.test(sender || '') || !PLAYER.test(botName || '') || sender.toLowerCase() === botName.toLowerCase() || typeof message !== 'string' || message.length > 256 || /[\x00-\x1f\x7f]/u.test(message)) return { handled: false, reply: null };
    const mention = new RegExp('(?:^|\\s)@?' + escapeRegExp(botName) + '(?=$|[\\s,:!?،؟])', 'iu');
    if (!mention.test(message) || !privacyIntent(normalize(message.replace(mention, ' ')))) return { handled: false, reply: null };
    const key = identityContext && identityContext.assurance === 'session_bound' && /^[a-f0-9]{32}$/u.test(identityContext.sessionKey || '') ? 'session:' + identityContext.sessionKey : 'unbound:' + sender;
    const time = now(), prior = byPlayer.get(key);
    let reply = null;
    if (Number.isFinite(time) && (prior === undefined || (time >= prior && time - prior >= cooldownMs * 2))) {
      byPlayer.delete(key); byPlayer.set(key, time);
      while (byPlayer.size > 128) byPlayer.delete(byPlayer.keys().next().value);
      reply = 'I cannot verify identity or privately manage memories in this chat. Please ask the operator to use the local dashboard.';
    }
    return { handled: true, reply };
  }
  function clearPlayer(sessionKey) { byPlayer.delete('session:' + sessionKey); }
  function clear() { byPlayer.clear(); }
  return { handle, clearPlayer, clear };
}
module.exports = { createPrivacyGuard };
