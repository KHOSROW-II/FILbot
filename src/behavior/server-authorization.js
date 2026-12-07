'use strict';

const net = require('node:net');
const { domainToASCII } = require('node:url');

const DEFAULT_MINECRAFT_PORT = 25565;
const ALLOWLIST_ENVIRONMENT_VARIABLE = 'FILBOT_ALLOWED_SERVERS';

function normalizeHost(value) {
  let host = String(value ?? '').trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host || /[\s/@?#]/.test(host) || host.includes('*')) {
    throw new TypeError(`invalid server host: ${String(value)}`);
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) return host;
  if (ipVersion === 6) {
    const canonical = new URL(`http://[${host}]/`).hostname;
    return canonical.slice(1, -1).toLowerCase();
  }
  if (host.includes(':') || host.includes('[') || host.includes(']')) {
    throw new TypeError(`invalid server host: ${String(value)}`);
  }

  const ascii = domainToASCII(host.replace(/\.$/, '')).toLowerCase();
  const labels = ascii.split('.');
  const validLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (!ascii || ascii.length > 253 || labels.some(label => !validLabel.test(label))) {
    throw new TypeError(`invalid server host: ${String(value)}`);
  }
  return ascii;
}

function normalizePort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError(`server port must be an integer from 1 to 65535: ${String(value)}`);
  }
  return port;
}

function normalizeEndpoint(host, port = DEFAULT_MINECRAFT_PORT) {
  return {
    host: normalizeHost(host),
    port: normalizePort(port)
  };
}

function parseServerEndpoint(value) {
  const text = String(value ?? '').trim();
  if (!text) throw new TypeError('empty server endpoint');

  let host;
  let port = DEFAULT_MINECRAFT_PORT;

  if (text.startsWith('[')) {
    const match = /^\[([^\]]+)\](?::([0-9]+))?$/.exec(text);
    if (!match || net.isIP(match[1]) !== 6) {
      throw new TypeError(`invalid bracketed IPv6 server endpoint: ${text}`);
    }
    host = match[1];
    if (match[2] !== undefined) port = match[2];
  } else if (net.isIP(text) === 6) {
    // An unbracketed IPv6 literal is accepted only without an explicit port.
    host = text;
  } else {
    const firstColon = text.indexOf(':');
    if (firstColon >= 0) {
      if (text.indexOf(':', firstColon + 1) >= 0) {
        throw new TypeError(`IPv6 endpoints with a port must use [address]:port: ${text}`);
      }
      host = text.slice(0, firstColon);
      port = text.slice(firstColon + 1);
      if (!/^[0-9]+$/.test(String(port))) {
        throw new TypeError(`invalid port in server endpoint: ${text}`);
      }
    } else {
      host = text;
    }
  }

  return normalizeEndpoint(host, port);
}

function parseAllowedServers(value) {
  const text = String(value ?? '').trim();
  if (!text) return [];

  const entries = text.split(',');
  if (entries.some(entry => !entry.trim())) {
    throw new TypeError(`${ALLOWLIST_ENVIRONMENT_VARIABLE} contains an empty entry`);
  }

  const unique = new Map();
  for (const entry of entries) {
    const endpoint = parseServerEndpoint(entry);
    unique.set(`${endpoint.host}\u0000${endpoint.port}`, endpoint);
  }
  return [...unique.values()];
}

function formatServerEndpoint(endpoint) {
  const host = endpoint.host.includes(':') ? `[${endpoint.host}]` : endpoint.host;
  return `${host}:${endpoint.port}`;
}

function authorizeServer(host, port, allowlistValue) {
  const target = normalizeEndpoint(host, port);
  const allowedServers = parseAllowedServers(allowlistValue);
  const allowed = allowedServers.some(entry => entry.host === target.host && entry.port === target.port);
  return {
    allowed,
    target,
    reason: allowed
      ? null
      : allowedServers.length === 0 ? 'allowlist_not_configured' : 'server_not_allowlisted'
  };
}

function formatAuthorizationFailure(result) {
  const target = formatServerEndpoint(result.target);
  if (result.reason === 'allowlist_not_configured') {
    return `No authorized servers are configured. Set ${ALLOWLIST_ENVIRONMENT_VARIABLE} to exact host[:port] entries before connecting (for example: ${ALLOWLIST_ENVIRONMENT_VARIABLE}=mc.example.net:25565).`;
  }
  return `Refusing connection to ${target}: it is not listed in ${ALLOWLIST_ENVIRONMENT_VARIABLE}. Add only servers where you have permission to use automation.`;
}

module.exports = {
  ALLOWLIST_ENVIRONMENT_VARIABLE,
  DEFAULT_MINECRAFT_PORT,
  normalizeHost,
  normalizePort,
  normalizeEndpoint,
  parseServerEndpoint,
  parseAllowedServers,
  authorizeServer,
  formatServerEndpoint,
  formatAuthorizationFailure
};
