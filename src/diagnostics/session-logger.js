'use strict';

const fs = require('fs');
const path = require('path');

class SessionLogger {
  constructor(options = {}) {
    const directory = path.resolve(options.directory || path.join(process.cwd(), 'logs'));
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.filePath = path.join(directory, 'session-' + stamp + '.jsonl');
    this.stream = fs.createWriteStream(this.filePath, { flags: 'wx', mode: 0o600 });
    this.sequence = 0;
    this.closed = false;
    this.writeFailed = false;
    this.stream.on('error', () => { this.writeFailed = true; });
    this.write({
      kind: 'session',
      name: 'start',
      target: options.target || null,
      username: options.username || null,
      version: options.version || null,
      pid: process.pid,
      node: process.version
    });
  }

  write(event) {
    if (this.closed || this.writeFailed || !this.stream || this.stream.destroyed) return false;
    const entry = {
      timestamp: new Date().toISOString(),
      sequence: ++this.sequence,
      ...event
    };
    try {
      return this.stream.write(JSON.stringify(entry) + '\n');
    } catch (_) {
      return false;
    }
  }

  close(reason = 'shutdown') {
    if (this.closed) return;
    this.write({ kind: 'session', name: 'end', reason });
    this.closed = true;
    this.stream.end();
  }
}

module.exports = SessionLogger;
