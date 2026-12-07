'use strict';
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const MODES = new Set(['survival', 'creative', 'adventure', 'spectator']);
const DIMS = new Set(['overworld', 'the_nether', 'the_end']);
function createServerObserver({ memory = null, now = Date.now, onError = () => {} } = {}) {
  if (memory && memory.asyncOperations === true) throw TypeError('Persistent observer writes remain paused.');
  const state = { gameMode: null, dimension: null, players: new Map(), events: [] };
  function record(category, content) {
    if (!memory) return;
    try { memory.put({ category, player: null, content, source: 'observation', confidence: 'observed', explicitlyConfirmed: false }); } catch (_) { onError(); }
  }
  function world({ gameMode, dimension } = {}) {
    if (MODES.has(gameMode) && state.gameMode !== gameMode) { state.gameMode = gameMode; record('observed_game_mode', gameMode); }
    const dim = typeof dimension === 'string' ? dimension.replace(/^minecraft:/u, '') : '';
    if (DIMS.has(dim) && state.dimension !== dim) { state.dimension = dim; record('observed_dimension', dim); }
  }
  function player(type, username) {
    if (!['join', 'leave'].includes(type) || !PLAYER.test(username || '')) return false;
    const key = type + ':' + username, time = now(), prev = state.players.get(key);
    if (!Number.isFinite(time) || (prev !== undefined && time >= prev && time - prev < 5000)) return false;
    state.players.delete(key); state.players.set(key, time);
    while (state.players.size > 128) state.players.delete(state.players.keys().next().value);
    state.events.push({ type, at: time }); if (state.events.length > 32) state.events.shift();
    return true;
  }
  return { world, player, snapshot: () => ({ gameMode: state.gameMode, dimension: state.dimension, recentEventCount: state.events.length }) };
}
module.exports = { createServerObserver };
