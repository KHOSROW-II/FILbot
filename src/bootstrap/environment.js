'use strict';

// Load installation configuration without executing it as shell code. Parsing
// is strict and completed before process.env is mutated, so a typo cannot
// leave the application running with a partially applied configuration.
const fs = require('node:fs');
const path = require('node:path');
const { TextDecoder } = require('node:util');
const ROOT = path.resolve(__dirname, '../..');
const MAX_BYTES = 128 * 1024;

function invalid(line) {
  const error = new Error(`Invalid .env syntax on line ${line}; check the installation configuration.`);
  error.code = 'FILBOT_ENV_INVALID';
  return error;
}
function parseEnvironmentFile(text) {
  const result = Object.create(null);
  const lines = text.replace(/^\uFEFF/u, '').split(/\r?\n/u);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:#.*)?$/u.test(line)) continue;
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u.exec(line);
    if (!match || Object.hasOwn(result, match[1])) throw invalid(i + 1);
    const name = match[1], raw = match[2];
    let value;
    if (raw.startsWith("'") || raw.startsWith('"')) {
      const quote = raw[0]; let closed = false, pos = 1; value = '';
      while (pos < raw.length) {
        const char = raw[pos++];
        if (char === quote) { closed = true; break; }
        if (char === '\\' && quote === '"') {
          if (pos >= raw.length) throw invalid(i + 1);
          const next = raw[pos++], escapes = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };
          if (!Object.hasOwn(escapes, next)) throw invalid(i + 1);
          value += escapes[next];
        } else value += char;
      }
      if (!closed || !/^\s*(?:#.*)?$/u.test(raw.slice(pos))) throw invalid(i + 1);
    } else {
      if (/["'\x00-\x1f\x7f]/u.test(raw)) throw invalid(i + 1);
      value = raw.split('#', 1)[0].trimEnd();
    }
    if (value.includes('\0')) throw invalid(i + 1);
    result[name] = value;
  }
  return result;
}
function loadEnvironment() {
  const file = path.join(ROOT, '.env');
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  } catch (error) {
    if (error.code === 'ENOENT') return { loaded: false, insecurePermissions: false };
    const e = new Error('Cannot safely read the project .env file; inspect its type and permissions.'); e.code = 'FILBOT_ENV_READ'; throw e;
  }
  let data, stat;
  try {
    stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('unsafe');
    data = fs.readFileSync(fd);
    if (data.length > MAX_BYTES) throw new Error('too large');
  } catch (_) {
    const e = new Error('Cannot safely read the project .env file; inspect its type and permissions.'); e.code = 'FILBOT_ENV_READ'; throw e;
  } finally { fs.closeSync(fd); }
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
  catch (_) { throw invalid(1); }
  const values = parseEnvironmentFile(text);
  for (const [name, value] of Object.entries(values)) if (!Object.hasOwn(process.env, name)) process.env[name] = value;
  const insecurePermissions = process.platform !== 'win32' && Boolean(stat.mode & 0o077);
  if (insecurePermissions) console.warn('FILbot: .env is accessible to group or other users; restrict its permissions (for example chmod 600 .env).');
  return { loaded: true, insecurePermissions };
}
module.exports = { loadEnvironment, parseEnvironmentFile };
