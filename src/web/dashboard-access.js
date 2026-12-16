'use strict';

const DASHBOARD_SECTION_IDS = Object.freeze([
  'overview', 'bots', 'console', 'logs', 'tools', 'ai-context',
  'developer-tools', 'packets', 'proxy-pool', 'dashboard-settings', 'files'
]);
const SECTION_SET = new Set(DASHBOARD_SECTION_IDS);
const DEFAULT_SECONDARY_SECTION_MESSAGE = 'Access to this section is disabled for this account.';

function parseBoolean(value, name, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  throw new TypeError(name + ' must be true or false');
}

function parseDisabledSections(value) {
  if (value === undefined || value === null || String(value).trim() === '') return [];
  const sections = new Set();
  for (const raw of String(value).split(',')) {
    const requested = raw.trim().toLowerCase();
    const section = requested === 'bot-sessions' ? 'bots' : requested === 'backups' ? 'files' : requested;
    if (!section) continue;
    if (!SECTION_SET.has(section)) {
      throw new TypeError('Unknown dashboard section in FILBOT_WEB_DASHBOARD_SECONDARY_DISABLED_SECTIONS: ' + section);
    }
    sections.add(section);
  }
  return [...sections].sort();
}

function parseSectionMessages(value) {
  if (value === undefined || value === null || String(value).trim() === '') return {};
  let parsed;
  try {
    parsed = JSON.parse(String(value));
  } catch (_) {
    throw new TypeError('FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGES must be a JSON object');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      (Object.getPrototypeOf(parsed) !== Object.prototype && Object.getPrototypeOf(parsed) !== null)) {
    throw new TypeError('FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGES must be a JSON object');
  }
  const output = {};
  for (const [rawSection, rawMessage] of Object.entries(parsed)) {
    const requested = rawSection.trim().toLowerCase();
    const section = requested === 'bot-sessions' ? 'bots' : requested === 'backups' ? 'files' : requested;
    if (!SECTION_SET.has(section)) throw new TypeError('Unknown dashboard section message key: ' + section);
    if (typeof rawMessage !== 'string') throw new TypeError('Dashboard section messages must be strings');
    const message = rawMessage.trim();
    if (!message || message.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(message)) {
      throw new TypeError('Dashboard section messages must contain 1–500 safe characters');
    }
    output[section] = message;
  }
  return output;
}

function parseDashboardAccessConfig(env = process.env) {
  const secondaryPassword = String(env.FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD || '');
  if (secondaryPassword && (Buffer.byteLength(secondaryPassword, 'utf8') < 16 ||
      Buffer.byteLength(secondaryPassword, 'utf8') > 1024)) {
    throw new TypeError('FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD must contain 16–1024 bytes');
  }
  const secondaryVisitor = parseBoolean(
    env.FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR,
    'FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR',
    false
  );
  if (secondaryVisitor && !secondaryPassword) {
    throw new TypeError('FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD is required when secondary Visitor mode is enabled');
  }
  const secondaryDisabledSections = parseDisabledSections(env.FILBOT_WEB_DASHBOARD_SECONDARY_DISABLED_SECTIONS);
  const secondarySectionMessage = String(
    env.FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGE || DEFAULT_SECONDARY_SECTION_MESSAGE
  ).trim();
  if (!secondarySectionMessage || secondarySectionMessage.length > 500 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(secondarySectionMessage)) {
    throw new TypeError('FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGE must contain 1–500 safe characters');
  }
  const secondarySectionMessages = parseSectionMessages(env.FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGES);
  return Object.freeze({
    secondaryPassword,
    secondaryVisitor,
    secondaryDisabledSections: Object.freeze(secondaryDisabledSections),
    secondarySectionMessage,
    secondarySectionMessages: Object.freeze(secondarySectionMessages)
  });
}

function sectionForApiPath(pathname) {
  if (pathname === '/api/status' || pathname === '/api/player-analyzer-focus' ||
      pathname === '/api/ambient' || pathname === '/api/ambient/stop') return 'overview';
  if (pathname === '/api/bots' || pathname.startsWith('/api/bots/')) return 'bots';
  if (pathname === '/api/console' || pathname === '/api/commands' || pathname === '/api/command') return 'console';
  if (pathname === '/api/log-files' || pathname === '/api/log-file') return 'logs';
  if (pathname === '/api/tools' || pathname.startsWith('/api/tools/')) return 'tools';
  if (pathname === '/api/ai-context') return 'ai-context';
  if (pathname === '/api/developer-tools' || pathname.startsWith('/api/developer-tools/')) return 'developer-tools';
  if (/^\/api\/packet(?:\/|$)/u.test(pathname)) return 'packets';
  if (/^\/api\/proxy-pool(?:\/|$)/u.test(pathname)) return 'proxy-pool';
  if (pathname === '/api/dashboard-settings') return 'dashboard-settings';
  if (pathname === '/api/files' || pathname === '/api/download' || pathname === '/api/storage/status' || pathname === '/api/backup') return 'files';
  return null;
}

function sectionMessageFor(config, section) {
  return config.secondarySectionMessages[section] || config.secondarySectionMessage;
}

module.exports = {
  DASHBOARD_SECTION_IDS,
  DEFAULT_SECONDARY_SECTION_MESSAGE,
  parseBoolean,
  parseDisabledSections,
  parseSectionMessages,
  parseDashboardAccessConfig,
  sectionForApiPath,
  sectionMessageFor
};
