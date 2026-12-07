'use strict';

const { EventEmitter } = require('node:events');
const { createStructuredLogger } = require('./structured-logger');

const PACKET_GROUPS = Object.freeze({
  movement: new Set(['position', 'position_look', 'look', 'flying', 'entity_action', 'entity_move_look', 'rel_entity_move', 'entity_teleport', 'entity_head_rotation', 'entity_look']),
  keepalive: new Set(['keep_alive', 'ping', 'pong']),
  world: new Set(['chunk_data', 'map_chunk', 'update_view_position', 'block_change', 'multi_block_change'])
});
const EVENT_NAMES = Object.freeze({
  follow: new Set(['tpa_server_cooldown', 'tpa_request', 'incoming_tpa_accepted', 'stopped', 'trail_waypoint_skipped', 'trail_recovery', 'started', 'target_lost', 'target_acquired', 'target_returned']),
  movement: new Set(['lifecycle_suspended', 'lifecycle_resumed', 'flight_request_state', 'forced_move']),
  pathfinder: new Set(['follow_goal', 'follow_stall_repath', 'server_correction_repath', 'path_update', 'goal_reached']),
  lifecycle: new Set(['login', 'spawn', 'respawn', 'death', 'kicked', 'error', 'end'])
});

// Compatibility adapter: session traffic is routed to the shared engine,
// rather than written to an unbounded per-session JSONL stream. Names and
// payloads from packets, authentication and chat are intentionally not stored.
class SessionLogger {
  constructor(options = {}) {
    this.logger = options.logger || createStructuredLogger({ directory: options.directory });
    this.ownsLogger = !options.logger;
    this.sessionId = options.sessionId || this.logger.newId();
    this.startedAt = Date.now();
    this.packetTotals = { inbound: 0, outbound: 0 };
    this.packetGroups = { movement: 0, keepalive: 0, world: 0, other: 0 };
    this.eventCounts = Object.create(null);
    this.closed = false;
    this.stream = new EventEmitter();
    this.logger.child('sessions', { sessionId: this.sessionId }).info('SESSION_STARTED', {});
    this.filePath = this.logger.status().subsystems.sessions.file;
  }
  write(event) {
    if (this.closed || !event || typeof event !== 'object') return false;
    const kind = typeof event.kind === 'string' ? event.kind : '';
    const routes = {
      inbound: ['packets', 'PACKET_RECEIVED'], outbound: ['packets', 'PACKET_SENT'],
      packet: ['packets', 'PACKET_OBSERVED'], movement: ['movement', 'MOVEMENT_EVENT'],
      follow: ['follow', 'FOLLOW_EVENT'], pathfinder: ['pathfinding', 'PATHFINDING_EVENT'],
      auth: ['authentication', 'AUTH_EVENT'], authentication: ['authentication', 'AUTH_EVENT'],
      lifecycle: ['connection', 'CONNECTION_EVENT'], connection: ['connection', 'CONNECTION_EVENT'], physics: ['movement', 'MOVEMENT_PHYSICS_OBSERVED'],
      chat: ['chat', 'CHAT_EVENT'], agent: ['ai', 'AGENT_EVENT'], runtime: ['system', 'RUNTIME_EVENT']
    };
    const route = routes[kind] || ['sessions', 'SESSION_EVENT'];
    let packetCategory;
    if (kind === 'inbound' || kind === 'outbound') {
      this.packetTotals[kind]++;
      packetCategory = Object.keys(PACKET_GROUPS).find(key => PACKET_GROUPS[key].has(event.name)) || 'other';
      this.packetGroups[packetCategory]++;
    }
    const countKey = Object.hasOwn(routes, kind) ? kind : 'other';
    this.eventCounts[countKey] = (this.eventCounts[countKey] || 0) + 1;
    const context = {};
    if (Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0) context.elapsedMs = event.elapsedMs;
    if (packetCategory) context.packetCategory = packetCategory;
    if (event.detail && typeof event.detail === 'object') {
      for (const key of ['pathLength', 'visitedNodes', 'generatedNodes', 'distance', 'status']) {
        if (Object.hasOwn(event.detail, key)) context[key] = event.detail[key];
      }
      if (kind === 'movement') context.movement = event.detail;
    }
    const eventName = EVENT_NAMES[kind] && EVENT_NAMES[kind].has(event.name) ? kind.toUpperCase() + '_' + event.name.toUpperCase() : route[1];
    const child = this.logger.child(route[0], { sessionId: this.sessionId });
    return (route[0] === 'packets' || kind === 'physics' ? child.debug : child.info)(eventName, context);
  }
  close() {
    if (this.closed) return;
    this.logger.child('sessions', { sessionId: this.sessionId }).info('SESSION_SUMMARY', {
      durationMs: Math.max(0, Date.now() - this.startedAt), inboundCount: this.packetTotals.inbound, outboundCount: this.packetTotals.outbound,
      movementPacketCount: this.packetGroups.movement, keepalivePacketCount: this.packetGroups.keepalive,
      worldPacketCount: this.packetGroups.world, otherPacketCount: this.packetGroups.other,
      count: Object.values(this.eventCounts).reduce((a, b) => a + b, 0)
    });
    this.logger.child('sessions', { sessionId: this.sessionId }).info('SESSION_ENDED', {});
    this.closed = true;
    this.finished = (this.ownsLogger ? this.logger.close() : this.logger.flush())
      .then(() => { this.stream.emit('finish'); }, () => { this.stream.emit('finish'); });
  }
}
module.exports = SessionLogger;
