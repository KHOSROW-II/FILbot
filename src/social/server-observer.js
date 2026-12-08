'use strict';
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const MODE_NAMES = ['survival', 'creative', 'adventure', 'spectator'];
const MODES = new Set(MODE_NAMES);
const DIMS = new Set(['overworld', 'the_nether', 'the_end']);
function createServerObserver({ memory = null, now = Date.now, onError = () => {} } = {}) {
  if (memory && memory.asyncOperations === true) throw TypeError('Persistent observer writes remain paused.');
  const state = { gameMode: null, dimension: null, players: new Map(), events: [] };
  function event(type) {
    const time = now();
    if (!Number.isFinite(time)) return;
    state.events.push({ type, at: time });
    if (state.events.length > 32) state.events.shift();
  }
  function record(category, content) {
    if (!memory) return;
    try { memory.put({ category, player: null, content, source: 'observation', confidence: 'observed', explicitlyConfirmed: false }); } catch (_) { onError(); }
  }
  function world({ gameMode, dimension } = {}) {
    const mode = Number.isInteger(gameMode) ? MODE_NAMES[gameMode] : gameMode;
    if (MODES.has(mode) && state.gameMode !== mode) { state.gameMode = mode; record('observed_game_mode', mode); event('game_mode_changed'); }
    const dim = typeof dimension === 'string' ? dimension.replace(/^minecraft:/u, '') : '';
    if (DIMS.has(dim) && state.dimension !== dim) { state.dimension = dim; record('observed_dimension', dim); event('dimension_changed'); }
  }
  function player(type, username) {
    if (!['join', 'leave'].includes(type) || !PLAYER.test(username || '')) return false;
    const key = type + ':' + username, time = now(), prev = state.players.get(key);
    if (!Number.isFinite(time) || (prev !== undefined && time >= prev && time - prev < 5000)) return false;
    state.players.delete(key); state.players.set(key, time);
    while (state.players.size > 128) state.players.delete(state.players.keys().next().value);
    event(type);
    return true;
  }
  function clear() {
    state.gameMode = null;
    state.dimension = null;
    state.players.clear();
    state.events.length = 0;
  }
  return { world, player, clear, snapshot: () => ({ gameMode: state.gameMode, dimension: state.dimension,
    recentEventCount: state.events.length, recentEvents: state.events.slice(-8).map(item => item.type) }) };
}
module.exports = { createServerObserver };
