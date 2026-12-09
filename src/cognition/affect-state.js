'use strict';

const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const clamp = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));

function createAffectState({ now = Date.now, halfLifeMs = 6 * 60 * 60 * 1000, maxPlayers = 64 } = {}) {
  if (typeof now !== 'function' || !Number.isInteger(halfLifeMs) || halfLifeMs < 60000 ||
      !Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > 512) {
    throw new TypeError('Invalid affect-state configuration');
  }
  let initialTime = now();
  if (!Number.isFinite(initialTime)) initialTime = Date.now();
  let state = { valence: 0, arousal: 0.18, curiosity: 0.5, frustration: 0, socialEnergy: 0.65, updatedAt: initialTime };
  const people = new Map();

  function decay() {
    const time = now();
    if (!Number.isFinite(time) || !Number.isFinite(state.updatedAt) || time < state.updatedAt) return;
    const factor = Math.pow(0.5, (time - state.updatedAt) / halfLifeMs);
    state = {
      valence: state.valence * factor,
      arousal: 0.12 + (state.arousal - 0.12) * factor,
      curiosity: 0.5 + (state.curiosity - 0.5) * factor,
      frustration: state.frustration * factor,
      socialEnergy: 0.6 + (state.socialEnergy - 0.6) * factor,
      updatedAt: time
    };
    for (const [name, value] of people) {
      value.trust *= factor;
      value.noResponseStreak = Math.max(0, value.noResponseStreak - (1 - factor) * 0.25);
      if (Math.abs(value.trust) < 0.005 && value.noResponseStreak < 0.01 && value.interactions === 0) people.delete(name);
    }
  }

  function person(name) {
    if (!PLAYER.test(name || '')) return null;
    const key = name.toLowerCase();
    let value = people.get(key);
    if (!value) value = { trust: 0, interactions: 0, noResponseStreak: 0, lastInteractionAt: null };
    people.delete(key); people.set(key, value);
    while (people.size > maxPlayers) people.delete(people.keys().next().value);
    return value;
  }

  function update(event, { player = null, weight = 1 } = {}) {
    decay();
    const amount = clamp(Number.isFinite(weight) ? weight : 1, 0.1, 2);
    switch (event) {
      case 'action_success':
        state.valence = clamp(state.valence + 0.07 * amount, -1, 1);
        state.frustration = clamp(state.frustration - 0.05 * amount);
        state.arousal = clamp(state.arousal - 0.02);
        break;
      case 'action_failure':
        state.valence = clamp(state.valence - 0.06 * amount, -1, 1);
        state.frustration = clamp(state.frustration + 0.08 * amount);
        state.arousal = clamp(state.arousal + 0.05 * amount);
        break;
      case 'curiosity':
        state.curiosity = clamp(state.curiosity + 0.12 * amount);
        state.arousal = clamp(state.arousal + 0.03);
        break;
      case 'social_outreach':
        state.socialEnergy = clamp(state.socialEnergy - 0.03 * amount);
        break;
      case 'social_success':
        state.valence = clamp(state.valence + 0.12 * amount, -1, 1);
        state.socialEnergy = clamp(state.socialEnergy + 0.08 * amount);
        state.frustration = clamp(state.frustration - 0.04);
        break;
      case 'social_no_response':
        // Silence is not hostility. The bot backs off without escalating frustration.
        state.socialEnergy = clamp(state.socialEnergy - 0.07 * amount);
        state.arousal = clamp(state.arousal - 0.04);
        if (player) {
          const value = person(player);
          if (value) value.noResponseStreak = Math.min(8, value.noResponseStreak + 1);
        }
        break;
      case 'player_hostile':
        state.valence = clamp(state.valence - 0.12 * amount, -1, 1);
        state.arousal = clamp(state.arousal + 0.08 * amount);
        if (player) {
          const value = person(player);
          if (value) value.trust = clamp(value.trust - 0.1 * amount, -1, 1);
        }
        break;
      case 'player_kind':
        state.valence = clamp(state.valence + 0.08 * amount, -1, 1);
        if (player) {
          const value = person(player);
          if (value) value.trust = clamp(value.trust + 0.06 * amount, -1, 1);
        }
        break;
      default:
        return false;
    }
    if (player && ['social_success', 'player_kind', 'player_hostile'].includes(event)) {
      const value = person(player);
      if (value) {
        value.interactions = Math.min(10000, value.interactions + 1);
        value.lastInteractionAt = now();
        if (event === 'social_success' || event === 'player_kind') value.noResponseStreak = 0;
        if (event === 'social_success') value.trust = clamp(value.trust + 0.03, -1, 1);
      }
    }
    return true;
  }

  function noteNoResponse(player) { return update('social_no_response', { player }); }
  function noteInteraction(player, positive = true) { return update(positive ? 'player_kind' : 'player_hostile', { player }); }

  function snapshot(player = null) {
    decay();
    const mood = state.frustration > 0.65 ? 'frustrated'
      : state.curiosity > 0.72 ? 'curious'
        : state.valence > 0.35 ? 'content'
          : state.socialEnergy < 0.25 ? 'reserved'
            : state.arousal > 0.72 ? 'alert' : 'calm';
    const recentRelationships = [...people.entries()].slice(-8).map(([name, value]) => ({
      player: name,
      trust: Number(value.trust.toFixed(3)),
      interactions: value.interactions,
      noResponseStreak: Math.ceil(value.noResponseStreak)
    }));
    const result = {
      version: 1,
      kind: 'simulated_affective_state',
      mood,
      valence: Number(state.valence.toFixed(3)),
      arousal: Number(state.arousal.toFixed(3)),
      curiosity: Number(state.curiosity.toFixed(3)),
      frustration: Number(state.frustration.toFixed(3)),
      socialEnergy: Number(state.socialEnergy.toFixed(3)),
      recentRelationships
    };
    if (PLAYER.test(player || '')) {
      const value = people.get(player.toLowerCase());
      result.relationship = value ? {
        trust: Number(value.trust.toFixed(3)),
        interactions: value.interactions,
        noResponseStreak: Math.floor(value.noResponseStreak)
      } : { trust: 0, interactions: 0, noResponseStreak: 0 };
    }
    return result;
  }

  return Object.freeze({ update, noteNoResponse, noteInteraction, snapshot });
}

module.exports = { createAffectState };
