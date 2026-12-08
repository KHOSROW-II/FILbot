'use strict';

// A skill keeps its resource locks until its underlying operation actually
// settles, even if the caller receives a timeout/cancellation first. This is
// important for Mineflayer's non-cancellable inventory click sequences.
class SkillRegistry {
  constructor() { this.skills = new Map(); this.locks = new Set(); }
  register(skill) {
    if (!skill || !/^[a-z][a-z0-9_]{1,63}$/.test(skill.id) || this.skills.has(skill.id) ||
        typeof skill.validate !== 'function' || typeof skill.execute !== 'function' ||
        typeof skill.precondition !== 'function' || typeof skill.verify !== 'function' ||
        !Array.isArray(skill.locks) || !Number.isInteger(skill.timeoutMs) || skill.timeoutMs < 1) throw new TypeError('Invalid skill');
    this.skills.set(skill.id, skill); return this;
  }
  list() { return [...this.skills.values()].map(({ id, description, risk, locks, timeoutMs }) => ({ id, description, risk, locks: [...locks], timeoutMs })); }
  isLocked(name) { return this.locks.has(name); }
  async execute(id, input, context, { signal, onProgress = () => {} } = {}) {
    const skill = this.skills.get(id);
    if (!skill || !skill.validate(input)) return { status: 'invalid' };
    if (signal && signal.aborted) return { status: 'cancelled' };
    if (skill.locks.some(lock => this.locks.has(lock))) return { status: 'busy' };
    if (!skill.precondition(context, input)) return { status: 'precondition_failed' };
    for (const lock of skill.locks) this.locks.add(lock);
    const controller = new AbortController();
    let timer, abortListener;
    const interrupted = new Promise(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve({ status: 'timeout' }); }, skill.timeoutMs);
      if (signal) {
        abortListener = () => { controller.abort(); resolve({ status: 'cancelled' }); };
        signal.addEventListener('abort', abortListener, { once: true });
      }
    });
    const operation = Promise.resolve().then(async () => {
      if (controller.signal.aborted || !skill.precondition(context, input)) return { status: 'cancelled' };
      const before = context.observe();
      await skill.execute(context, input, { signal: controller.signal, onProgress });
      if (controller.signal.aborted) return { status: 'cancelled' };
      const after = context.observe();
      return skill.verify(before, after, input) ? { status: 'success' } : { status: 'verification_failed' };
    }).catch(() => ({ status: 'failed' })).finally(() => { for (const lock of skill.locks) this.locks.delete(lock); });
    try { return await Promise.race([interrupted, operation]); } finally {
      clearTimeout(timer);
      if (signal && abortListener) signal.removeEventListener('abort', abortListener);
    }
  }
}
module.exports = { SkillRegistry };
