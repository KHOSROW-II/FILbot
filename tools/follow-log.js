'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function formatNumber(value, digits = 2) {
  return Number.isFinite(value) ? value.toFixed(digits) : '?';
}

function formatPosition(value) {
  if (!value || ![value.x, value.y, value.z].every(Number.isFinite)) return '?';
  return `(${formatNumber(value.x)},${formatNumber(value.y)},${formatNumber(value.z)})`;
}

function compactPhysics(record) {
  const detail = record.detail || {};
  const context = detail.context || {};
  const bot = detail.bot || {};
  const target = detail.target || {};
  const pathfinder = detail.pathfinder || context.pathfinder || {};
  const controls = bot.controls || {};
  const goal = pathfinder.goal || {};
  const controlText = [
    `F${controls.forward ? 1 : 0}`,
    `B${controls.back ? 1 : 0}`,
    `L${controls.left ? 1 : 0}`,
    `R${controls.right ? 1 : 0}`,
    `J${controls.jump ? 1 : 0}`,
    `S${controls.sprint ? 1 : 0}`
  ].join('');
  const goalText = [goal.x, goal.y, goal.z].every(Number.isFinite)
    ? `(${goal.x},${goal.y},${goal.z})/${formatNumber(goal.rangeSq)}`
    : '?';
  const abilities = bot.abilities || {};
  const mode = pathfinder.mode || '?';
  const gameMode = bot.gameMode === null || bot.gameMode === undefined ? '?' : String(bot.gameMode);
  const abilitiesKnown = abilities.known === true;
  const mayFly = !abilitiesKnown ? '?' : abilities.mayFly === true ? 1 : 0;
  const lastServerFlying = !abilitiesKnown ? '?' : abilities.flying === true ? 1 : 0;
  const flying = typeof bot.flying === 'boolean' ? (bot.flying ? 1 : 0) : lastServerFlying;
  const verticalVelocity = bot.velocity && Number.isFinite(bot.velocity.y)
    ? formatNumber(bot.velocity.y, 3) : '?';
  const pitch = bot.pitch && Number.isFinite(bot.pitch.degrees)
    ? formatNumber(bot.pitch.degrees, 1) : '?';

  return `PHYS gm=${gameMode} mayFly=${mayFly} flying=${flying} lastServerFlying=${lastServerFlying} vy=${verticalVelocity} pitch=${pitch} mode=${mode} dist=${formatNumber(target.distance)} bot=${formatPosition(bot.position)} target=${formatPosition(target.position)} speed=${formatNumber(bot.horizontalSpeed, 3)} yaw=${formatNumber(bot.bodyYaw && bot.bodyYaw.degrees, 1)} ctl=${controlText} ground=${bot.onGround === true ? 1 : bot.onGround === false ? 0 : '?'} targetGround=${target.onGround === true ? 1 : target.onGround === false ? 0 : '?'} path=${pathfinder.status || '?'} goal=${goalText}`;
}

function packetVelocityText(packet) {
  if (!packet || typeof packet !== 'object') return '';
  const velocity = packet.velocity && typeof packet.velocity === 'object'
    ? packet.velocity
    : { x: packet.velocityX, y: packet.velocityY, z: packet.velocityZ };
  if (![velocity.x, velocity.y, velocity.z].every(Number.isFinite)) return '';
  return `(${formatNumber(velocity.x, 3)},${formatNumber(velocity.y, 3)},${formatNumber(velocity.z, 3)})`;
}

function parseMovementLog(content) {
  const records = [];
  let malformed = 0;
  for (const line of String(content).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      if (value && typeof value === 'object' && typeof value.type === 'string') records.push(value);
      else if (value && value.subsystem === 'gameplay.movement' && typeof value.event === 'string' && /^MOVEMENT_[A-Z0-9_]+$/u.test(value.event) && value.context && value.context.movement) {
        records.push({ timestamp: value.timestamp, sequence: value.context.movementSequence, elapsedMs: value.context.elapsedMs,
          type: value.event.slice('MOVEMENT_'.length).toLowerCase(), detail: value.context.movement });
      } else malformed += 1;
    } catch (_) {
      malformed += 1;
    }
  }
  return { records, malformed };
}

function formatFollowLog(records, options = {}) {
  const intervalMs = Number.isFinite(options.intervalMs) && options.intervalMs >= 50
    ? options.intervalMs : 250;
  const output = [];
  const counts = new Map();
  const corrections = new Map();
  const teleportAckCounts = new Map();
  let teleportAckRecords = 0;
  let malformed = Number.isInteger(options.malformed) ? options.malformed : 0;
  let previousControls = null;
  let previousPath = null;
  let previousDistanceBand = null;
  let lastPhysicsAt = -Infinity;
  let lastHeadingGateState = null;
  const forcedMoveSampleDeltas = [];
  let lastForcedMoveRecord = null;

  const stamp = record => {
    const time = record.timestamp || 'time?';
    const elapsed = Number.isFinite(record.elapsedMs) ? ` +${record.elapsedMs}ms` : '';
    return `[${time}${elapsed}]`;
  };

  for (const record of records) {
    if (!record || typeof record.type !== 'string') {
      malformed += 1;
      continue;
    }
    counts.set(record.type, (counts.get(record.type) || 0) + 1);
    const detail = record.detail || {};

    if (record.type === 'movement_session_start' || record.type === 'movement_session_end') {
      const label = record.type === 'movement_session_start' ? 'SESSION_START' : 'SESSION_END';
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} ${label} ${detail.reason ? `reason=${detail.reason}` : ''} ${detail.target ? `target=${detail.target}` : ''}`.trim() });
      continue;
    }

    if (record.type === 'follow_flight_decision') {
      const mode = detail.botGameMode === null || detail.botGameMode === undefined ? '?' : String(detail.botGameMode);
      const abilitiesKnown = detail.abilitiesKnown === true;
      const mayFly = !abilitiesKnown ? '?' : detail.mayFly === true ? 1 : 0;
      const flying = typeof detail.flying === 'boolean' ? (detail.flying ? 1 : 0) : '?';
      const lastServerFlying = !abilitiesKnown ? '?' :
        detail.serverReportedFlying === true ? 1 : detail.serverReportedFlying === false ? 0 : '?';
      const mirrorEnabled = typeof detail.flightMirroringEnabled === 'boolean'
        ? (detail.flightMirroringEnabled ? 1 : 0) : '?';
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} FLIGHT_DECISION action=${detail.action || '?'} reason=${detail.reason || '?'} gm=${mode} abilitiesKnown=${abilitiesKnown ? 1 : 0} mayFly=${mayFly} flying=${flying} lastServerFlying=${lastServerFlying} mirrorEnabled=${mirrorEnabled} targetGM=${detail.targetGameMode ?? '?'} airborne=${detail.targetAirborne ? 1 : 0} targetGround=${detail.targetOnGround === null || detail.targetOnGround === undefined ? '?' : detail.targetOnGround ? 1 : 0} targetFlying=${detail.targetFlying ? 1 : 0} verticalDelta=${formatNumber(detail.verticalDelta)} threshold=${formatNumber(detail.elevationThreshold)}` });
      continue;
    }

    if (record.type === 'server_abilities_packet') {
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} SERVER_ABILITIES ${JSON.stringify(detail.packet || {})}` });
      continue;
    }

    if (record.type === 'client_abilities_request') {
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} FLIGHT_REQUEST packet=${JSON.stringify(detail.packet || {})} localFlying=${detail.localFlying === null ? '?' : detail.localFlying ? 1 : 0} lastServerFlying=${detail.serverReportedFlying === null ? '?' : detail.serverReportedFlying ? 1 : 0} mayFly=${detail.mayFly === null ? '?' : detail.mayFly ? 1 : 0}` });
      continue;
    }

    if (record.type === 'follow_target_lost') {
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} TARGET_LOST target=${detail.target || '?'} reason=${detail.reason || '?'} tpaDelayMs=${detail.tpaDelayMs ?? '?'}` });
      continue;
    }

    if (record.type === 'follow_target_visible') {
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} TARGET_VISIBLE target=${detail.target || '?'}` });
      continue;
    }

    if (record.type === 'follow_tpa_request') {
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} TPA_REQUEST target=${detail.target || '?'} command=${detail.command || '?'}` });
      continue;
    }

    if (record.type === 'connection_kicked') {
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} KICKED reason=${String(detail.reason || 'unknown').slice(0, 300)}` });
      continue;
    }

    if (record.type === 'connection_error' || record.type === 'connection_end') {
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} ${record.type === 'connection_error' ? 'CONNECTION_ERROR' : 'CONNECTION_END'} reason=${String(detail.reason || 'unknown').slice(0, 240)}` });
      continue;
    }

    if (record.type === 'flight_heading_gate') {
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} FLIGHT_HEADING_GATE gated=${detail.gated ? 1 : 0} errorDegrees=${formatNumber(detail.errorDegrees, 1)} maxErrorDegrees=${detail.maxErrorDegrees ?? '?'} releaseErrorDegrees=${detail.releaseErrorDegrees ?? '?'}` });
      continue;
    }

    if (record.type === 'server_forced_move') {
      lastForcedMoveRecord = record;
      const sampleDelta = detail.correctionDistance;
      if (Number.isFinite(sampleDelta) && sampleDelta >= 0) {
        forcedMoveSampleDeltas.push(sampleDelta);
      }
      continue;
    }

    if (record.type === 'follow_proximity') {
      output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
        line: `${stamp(record)} FOLLOW_PROXIMITY paused=${detail.paused === true ? 'yes' : 'no'} distance=${formatNumber(detail.distance)} stop=${formatNumber(detail.stopDistance)} resume=${formatNumber(detail.resumeDistance)}` });
      continue;
    }

    if (record.type === 'physics_tick') {
      const bot = detail.bot || {};
      const controls = bot.controls || {};
      const context = detail.context || {};
      const pathfinder = detail.pathfinder || context.pathfinder || {};
      const distance = detail.target && detail.target.distance;
      const controlsSignature = JSON.stringify({
        controls,
        gameMode: bot.gameMode,
        abilities: bot.abilities
      });
      const pathSignature = JSON.stringify([
        pathfinder.mode, pathfinder.status, pathfinder.movement,
        pathfinder.goal && pathfinder.goal.x,
        pathfinder.goal && pathfinder.goal.y,
        pathfinder.goal && pathfinder.goal.z
      ]);
      const distanceBand = Number.isFinite(distance)
        ? distance <= 3.25 ? 'hold' : distance >= 4 ? 'resume' : 'hysteresis'
        : 'unknown';
      const changed = controlsSignature !== previousControls ||
        pathSignature !== previousPath || distanceBand !== previousDistanceBand;
      const elapsed = Number.isFinite(record.elapsedMs) ? record.elapsedMs : lastPhysicsAt + intervalMs;
      if (changed || elapsed - lastPhysicsAt >= intervalMs) {
        output.push({ elapsed, order: record.sequence ?? 0,
          line: `${stamp(record)} ${compactPhysics(record)}` });
        lastPhysicsAt = elapsed;
      }
      previousControls = controlsSignature;
      previousPath = pathSignature;
      previousDistanceBand = distanceBand;
      continue;
    }

    if (record.type === 'teleport_confirm') {
      teleportAckRecords += 1;
      const id = detail.packet && detail.packet.teleportId;
      if (Number.isInteger(id)) {
        teleportAckCounts.set(id, (teleportAckCounts.get(id) || 0) + 1);
      }
      continue;
    }

    if (record.type === 'server_position_correction') {
      const elapsed = Number.isFinite(record.elapsedMs) ? record.elapsedMs : 0;
      const bucket = Math.floor(elapsed / 500);
      const packet = detail.packet || {};
      let group = corrections.get(bucket);
      if (!group) {
        group = {
          count: 0, first: packet, last: packet,
          firstRecord: record, lastRecord: record,
          ids: new Map(), flagCounts: new Map()
        };
        corrections.set(bucket, group);
      }
      group.count += 1;
      group.last = packet;
      group.lastRecord = record;
      if (Number.isInteger(packet.teleportId)) {
        group.ids.set(packet.teleportId, (group.ids.get(packet.teleportId) || 0) + 1);
      }
      if (Number.isInteger(packet.flags)) {
        group.flagCounts.set(packet.flags, (group.flagCounts.get(packet.flags) || 0) + 1);
      }
      continue;
    }

    if (record.type === 'heading_gate') {
      const signature = JSON.stringify([
        detail.gated, detail.blocked, detail.allowed, detail.reason,
        detail.errorDegrees, detail.deltaDegrees, detail.angleErrorDegrees
      ]);
      if (signature !== lastHeadingGateState) {
        output.push({ elapsed: record.elapsedMs ?? -1, order: record.sequence ?? 0,
          line: `${stamp(record)} HEADING_GATE ${JSON.stringify(detail).slice(0, 360)}` });
        lastHeadingGateState = signature;
      }
    }
  }

  let totalUnackedTeleports = 0;
  let totalUntrackedCorrections = 0;
  for (const group of corrections.values()) {
    const record = group.lastRecord;
    let tracked = 0;
    let acknowledged = 0;
    for (const [id, occurrences] of group.ids) {
      tracked += occurrences;
      acknowledged += Math.min(occurrences, teleportAckCounts.get(id) || 0);
    }
    const unacked = tracked - acknowledged;
    const untracked = group.count - tracked;
    totalUnackedTeleports += unacked;
    totalUntrackedCorrections += untracked;
    const flags = [...group.flagCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const relative = Number.isInteger(flags)
      ? ['x','y','z','yaw','pitch'].map((name, bit) => `${name}${flags & (1 << bit) ? 1 : 0}`).join(',')
      : '?';
    const ids = [...group.ids.keys()].slice(0, 6).join(',');
    const velocity = packetVelocityText(group.last);
    output.push({
      elapsed: record.elapsedMs ?? -1,
      order: record.sequence ?? 0,
      line: `${stamp(record)} SERVER_SYNC count=${group.count} acked=${acknowledged} unacked=${unacked} untracked=${untracked} flags=${Number.isInteger(flags) ? flags : '?'} relative=${relative} ids=[${ids}]${velocity ? ` velocity=${velocity}` : ''} first=${formatPosition(group.first)} last=${formatPosition(group.last)}`
    });
  }

  if (lastForcedMoveRecord) {
    const orderedDeltas = [...forcedMoveSampleDeltas].sort((a, b) => a - b);
    if (orderedDeltas.length > 0) {
      const percentile95 = orderedDeltas[Math.max(0, Math.ceil(orderedDeltas.length * 0.95) - 1)];
      const min = orderedDeltas[0];
      const max = orderedDeltas[orderedDeltas.length - 1];
      const over025 = orderedDeltas.filter(value => value > 0.25).length;
      const over075 = orderedDeltas.filter(value => value > 0.75).length;
      output.push({
        elapsed: lastForcedMoveRecord.elapsedMs ?? -1,
        order: lastForcedMoveRecord.sequence ?? 0,
        line: `${stamp(lastForcedMoveRecord)} FORCED_MOVE_DELTA count=${counts.get('server_forced_move') || 0} measured=${orderedDeltas.length} min=${formatNumber(min)} p95=${formatNumber(percentile95)} max=${formatNumber(max)} over0.25=${over025} over0.75=${over075} (sample-to-post-event delta; not packet-only displacement)`
      });
    } else {
      output.push({
        elapsed: lastForcedMoveRecord.elapsedMs ?? -1,
        order: lastForcedMoveRecord.sequence ?? 0,
        line: `${stamp(lastForcedMoveRecord)} FORCED_MOVE_DELTA count=${counts.get('server_forced_move') || 0} measured=0 (no finite physics-sample deltas)`
      });
    }
  }

  output.sort((a, b) => a.elapsed - b.elapsed || a.order - b.order);
  const lines = output.map(item => item.line);
  const count = type => counts.get(type) || 0;
  lines.push(
    `SUMMARY physics=${count('physics_tick')} corrections=${count('server_position_correction')} teleportAcks=${teleportAckRecords} unackedTeleports=${totalUnackedTeleports} untrackedCorrections=${totalUntrackedCorrections} forcedMoves=${count('server_forced_move')} followChanges=${count('follow_proximity')} targetLosses=${count('follow_target_lost')} targetReturns=${count('follow_target_visible')} tpaRequests=${count('follow_tpa_request')} kicks=${count('connection_kicked')} headingGate=${count('heading_gate')} flightHeadingGate=${count('flight_heading_gate')} lookRequests=${count('look_request')} outboundPackets=${count('outbound_movement_packet')} targetPackets=${count('target_packet')} flightDecisions=${count('follow_flight_decision')} flightRequests=${count('client_abilities_request')} abilityUpdates=${count('server_abilities_packet')} malformed=${malformed}`
  );
  return lines.join('\n');
}

function findLatestMovementLog(directory = null) {
  const roots = directory
    ? [path.resolve(process.cwd(), directory)]
    : [
        path.resolve(process.cwd(), process.env.FILBOT_LOG_ROOT || './logs/structured'),
        path.resolve(process.cwd(), 'logs')
      ];
  const folders = new Set(roots.flatMap(root => [
    root,
    path.join(root, 'gameplay', 'movement'),
    path.join(root, 'structured', 'gameplay', 'movement')
  ]));
  const candidates = [];
  for (const folder of folders) {
    if (!fs.existsSync(folder)) continue;
    for (const name of fs.readdirSync(folder)) {
      if (!/^movement-.+\.jsonl$/u.test(name)) continue;
      const file = path.join(folder, name), stat = fs.lstatSync(file);
      if (stat.isFile() && !stat.isSymbolicLink()) candidates.push({ file, mtime: stat.mtimeMs });
    }
  }
  candidates.sort((a, b) => b.mtime - a.mtime || b.file.localeCompare(a.file));
  return candidates.length ? candidates[0].file : null;
}

function main(argv = process.argv.slice(2)) {
  let fileArgument = null;
  let intervalMs = 250;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      process.stdout.write('Usage: npm run logs:movement -- [movement-log.jsonl] [--interval 250]\n');
      return 0;
    }
    if (argument === '--interval') {
      const value = Number(argv[index + 1]);
      if (!Number.isFinite(value) || value < 50 || value > 5000) {
        process.stderr.write('--interval must be between 50 and 5000 milliseconds.\n');
        return 2;
      }
      intervalMs = value;
      index += 1;
      continue;
    }
    if (argument.startsWith('--')) {
      process.stderr.write(`Unknown option: ${argument}\n`);
      return 2;
    }
    if (fileArgument) {
      process.stderr.write('Only one movement log file may be supplied.\n');
      return 2;
    }
    fileArgument = argument;
  }

  const filePath = fileArgument
    ? path.resolve(process.cwd(), fileArgument)
    : findLatestMovementLog();
  if (!filePath || !fs.existsSync(filePath)) {
    process.stderr.write('No movement log found. Supply a file path or check the logs/ directory.\n');
    return 1;
  }

  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 100 * 1024 * 1024) { process.stderr.write('Movement log is unsafe or exceeds the 100 MiB input limit.\n'); return 1; }
  const data = fs.readFileSync(filePath);
  let contents;
  try { contents = filePath.endsWith('.gz') ? zlib.gunzipSync(data, { maxOutputLength: 100 * 1024 * 1024 }).toString('utf8') : data.toString('utf8'); }
  catch (_) { process.stderr.write('Cannot safely decompress movement log.\n'); return 1; }
  const parsed = parseMovementLog(contents);
  process.stdout.write(`FILE ${filePath}\n`);
  process.stdout.write(formatFollowLog(parsed.records, { intervalMs, malformed: parsed.malformed }) + '\n');
  return 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { parseMovementLog, formatFollowLog, findLatestMovementLog, main };
