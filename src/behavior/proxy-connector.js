'use strict';

const net = require('node:net');
const tls = require('node:tls');

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const octets = address.split('.').map(Number);
    const a = octets[0], b = octets[1], c = octets[2];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) return false;
    if (a === 192 && b === 0 && c === 2) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (family === 6) {
    const normalized = address.toLowerCase();
    if (normalized === '::1' || normalized === '::' || normalized.startsWith('fe8') ||
        normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb') ||
        normalized.startsWith('fc') || normalized.startsWith('fd') ||
        normalized.startsWith('2001:db8:') || normalized.startsWith('ff')) return false;
    return normalized.startsWith('2') || normalized.startsWith('3');
  }
  return false;
}

function parseProxyUrl(value) {
  const input = String(value || '').trim();
  if (!input || input.length > 512 || /[\u0000-\u0020]/u.test(input)) {
    throw new TypeError('Proxy endpoint must be a non-empty URL or IP:port');
  }
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//iu.test(input) ? input : 'http://' + input;
  let url;
  try { url = new URL(candidate); } catch (_) { throw new TypeError('Invalid proxy URL'); }
  const protocol = url.protocol.toLowerCase();
  if (!['http:', 'https:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'].includes(protocol)) {
    throw new TypeError('Proxy protocol must be HTTP, HTTPS, SOCKS4 or SOCKS5');
  }
  if (url.username || url.password) throw new TypeError('Proxy authentication credentials are not supported in saved proxy URLs');
  // Non-special schemes such as socks5:// may expose an empty pathname;
  // HTTP(S) uses '/'. Both mean that no path component was supplied.
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    throw new TypeError('Proxy URL must contain only scheme, host and port');
  }
  const hostname = url.hostname.replace(/^\[|\]$/gu, '');
  if (!net.isIP(hostname) || !isPublicAddress(hostname)) {
    throw new TypeError('Proxy host must be a public IPv4 or IPv6 address');
  }
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Proxy URL must include a valid port');
  return Object.freeze({
    protocol: protocol.slice(0, -1),
    host: hostname,
    port,
    url: protocol + '//' + (net.isIP(hostname) === 6 ? '[' + hostname + ']' : hostname) + ':' + port
  });
}

function encodeTargetHost(host) {
  const value = String(host || '').trim();
  if (!value || value.length > 253 || /[\s/@?#]/u.test(value)) throw new TypeError('Invalid proxy target host');
  const family = net.isIP(value);
  if (family === 4) return { type: 1, bytes: Buffer.from(value.split('.').map(Number)) };
  if (family === 6) return { type: 4, bytes: Buffer.from(value.replace(/^\[|\]$/gu, '').split(':').join(':'), 'utf8') };
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length > 255) throw new TypeError('Proxy target host is too long');
  return { type: 3, bytes };
}

function openProxyTunnel(proxyValue, targetHost, targetPort, options = {}) {
  const proxy = typeof proxyValue === 'string' ? parseProxyUrl(proxyValue) : proxyValue;
  if (!proxy || typeof proxy !== 'object') return Promise.reject(new TypeError('Proxy configuration is required'));
  const port = Number(targetPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.reject(new RangeError('Target port is invalid'));
  const timeoutMs = Number.isInteger(options.timeoutMs) ? Math.max(250, Math.min(30000, options.timeoutMs)) : 7000;
  let target;
  try { target = encodeTargetHost(targetHost); } catch (error) { return Promise.reject(error); }

  return new Promise((resolve, reject) => {
    const socket = proxy.protocol === 'https'
      ? tls.connect({ host: proxy.host, port: proxy.port, servername: proxy.host })
      : net.connect({ host: proxy.host, port: proxy.port });
    let buffer = Buffer.alloc(0);
    let settled = false;
    let phase = 'connect';
    const timer = setTimeout(() => fail(new Error('Proxy connection timed out')), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    function cleanup() {
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      socket.removeListener('connect', onConnect);
      socket.removeListener('secureConnect', onConnect);
    }
    function fail(error) {
      if (settled) return;
      settled = true;
      cleanup();
      try { socket.destroy(); } catch (_) {}
      reject(error instanceof Error ? error : new Error(String(error)));
    }
    function succeed(extra) {
      if (settled) return;
      settled = true;
      cleanup();
      if (extra && extra.length) socket.unshift(extra);
      resolve(socket);
    }
    function onError(error) { fail(error); }
    function onClose() { if (!settled) fail(new Error('Proxy socket closed during handshake')); }
    function onConnect() {
      if (settled) return;
      if (proxy.protocol === 'http' || proxy.protocol === 'https') {
        phase = 'http-connect';
        socket.write('CONNECT ' + targetHost + ':' + port + ' HTTP/1.1\r\nHost: ' + targetHost + ':' + port + '\r\nProxy-Connection: Keep-Alive\r\n\r\n');
      } else if (proxy.protocol === 'socks5' || proxy.protocol === 'socks5h') {
        phase = 'socks5-method';
        socket.write(Buffer.from([5, 1, 0]));
      } else {
        phase = 'socks4-connect';
        const hostIsV4 = net.isIP(String(targetHost)) === 4;
        const address = hostIsV4
          ? Buffer.from(String(targetHost).split('.').map(Number))
          : Buffer.from([0, 0, 0, 1]);
        const header = Buffer.from([4, 1, (port >> 8) & 255, port & 255]);
        const domain = hostIsV4 ? Buffer.alloc(0) : Buffer.concat([Buffer.from(String(targetHost)), Buffer.from([0])]);
        socket.write(Buffer.concat([header, address, Buffer.from([0]), domain]));
        phase = 'socks4-reply';
      }
    }
    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      if (phase === 'http-connect') {
        const marker = buffer.indexOf('\r\n\r\n');
        if (marker < 0) {
          if (buffer.length > 8192) fail(new Error('Proxy CONNECT response is too large'));
          return;
        }
        const header = buffer.subarray(0, marker).toString('latin1');
        const status = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/iu.exec(header);
        if (!status || Number(status[1]) < 200 || Number(status[1]) >= 300) {
          fail(new Error('HTTP proxy CONNECT rejected: ' + (status ? status[1] : 'invalid response')));
          return;
        }
        succeed(buffer.subarray(marker + 4));
        return;
      }
      if (phase === 'socks5-method') {
        if (buffer.length < 2) return;
        if (buffer[0] !== 5 || buffer[1] !== 0) {
          fail(new Error('SOCKS5 proxy does not allow unauthenticated CONNECT'));
          return;
        }
        buffer = buffer.subarray(2);
        let request;
        if (target.type === 1) {
          request = Buffer.concat([Buffer.from([5, 1, 0, 1]), target.bytes]);
        } else if (target.type === 4) {
          const groups = String(targetHost).split(':');
          const ipv6 = Buffer.alloc(16);
          let expanded = groups;
          const emptyIndex = groups.indexOf('');
          if (emptyIndex >= 0) {
            const missing = 8 - groups.filter(Boolean).length;
            expanded = [...groups.slice(0, emptyIndex), ...Array(missing).fill('0'), ...groups.slice(emptyIndex + 1)];
          }
          expanded = expanded.filter(Boolean);
          if (expanded.length > 8) { fail(new Error('Invalid IPv6 target')); return; }
          expanded.forEach((group, index) => ipv6.writeUInt16BE(parseInt(group || '0', 16), index * 2));
          request = Buffer.concat([Buffer.from([5, 1, 0, 4]), ipv6]);
        } else {
          request = Buffer.concat([Buffer.from([5, 1, 0, 3, target.bytes.length]), target.bytes]);
        }
        socket.write(Buffer.concat([request, Buffer.from([(port >> 8) & 255, port & 255])]));
        phase = 'socks5-connect';
      }
      if (phase === 'socks5-connect') {
        if (buffer.length < 5) return;
        const atyp = buffer[3];
        const addressLength = atyp === 1 ? 4 : atyp === 4 ? 16 : atyp === 3 ? (buffer.length >= 5 ? 1 + buffer[4] : Infinity) : Infinity;
        const total = 4 + addressLength + 2;
        if (!Number.isFinite(total) || buffer.length < total) return;
        if (buffer[0] !== 5 || buffer[1] !== 0) {
          fail(new Error('SOCKS5 CONNECT failed with reply ' + buffer[1]));
          return;
        }
        succeed(buffer.subarray(total));
        return;
      }
      if (phase === 'socks4-reply') {
        if (buffer.length < 8) return;
        if (buffer[0] !== 0 || buffer[1] !== 0x5a) {
          fail(new Error('SOCKS4 CONNECT was rejected'));
          return;
        }
        succeed(buffer.subarray(8));
      }
    }

    socket.once(proxy.protocol === 'https' ? 'secureConnect' : 'connect', onConnect);
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

function createProxyServerConnector(proxyUrl, host, port, options = {}) {
  return function connectThroughProxy(client) {
    if (!client || typeof client.setSocket !== 'function') throw new TypeError('Minecraft protocol client must expose setSocket');
    let cancelled = false;
    const cancel = () => { cancelled = true; };
    if (typeof client.once === 'function') client.once('end', cancel);
    openProxyTunnel(proxyUrl, host, port, options).then(socket => {
      if (cancelled) {
        socket.destroy();
        return;
      }
      if (typeof client.removeListener === 'function') client.removeListener('end', cancel);
      client.setSocket(socket);
    }).catch(error => {
      if (cancelled) return;
      if (typeof client.removeListener === 'function') client.removeListener('end', cancel);
      if (typeof client.emit === 'function') client.emit('error', error);
    });
  };
}

module.exports = {
  isPublicAddress,
  parseProxyUrl,
  openProxyTunnel,
  createProxyServerConnector
};
