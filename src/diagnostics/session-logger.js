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
    this.startedAt = Date.now();
    this.packetCounts = { inbound: Object.create(null), outbound: Object.create(null) };
    this.lastPackets = [];
    this.eventCounts = Object.create(null);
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

    if (event && (event.kind === 'inbound' || event.kind === 'outbound') && event.name) {
      const bucket = this.packetCounts[event.kind];
      bucket[event.name] = (bucket[event.name] || 0) + 1;
      this.lastPackets.push({
        direction: event.kind,
        name: event.name,
        state: event.state || 'unknown',
        elapsedMs: event.elapsedMs ?? null
      });
      if (this.lastPackets.length > 12) this.lastPackets.shift();
    }
    if (event && event.kind) {
      this.eventCounts[event.kind] = (this.eventCounts[event.kind] || 0) + 1;
    }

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
    const count = bucket => Object.values(bucket).reduce((sum, value) => sum + value, 0);
    const top = bucket => Object.entries(bucket)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 12)
      .map(([name, packets]) => ({ name, packets }));

    this.write({
      kind: 'summary',
      durationMs: Math.max(0, Date.now() - this.startedAt),
      packetTotals: {
        inbound: count(this.packetCounts.inbound),
        outbound: count(this.packetCounts.outbound)
      },
      packetTop: {
        inbound: top(this.packetCounts.inbound),
        outbound: top(this.packetCounts.outbound)
      },
      eventCounts: { ...this.eventCounts },
      lastPackets: this.lastPackets.slice()
    });
    this.write({ kind: 'session', name: 'end', reason });
    this.closed = true;
    this.stream.end();
  }
}

module.exports = SessionLogger;
