'use strict';

// Process-wide facade: application callers use this object, while the
// scheduler invokes the underlying ProviderRegistry directly to avoid recursion.
function createManagedProviderRegistry({ registry, getRequestManager, defaultCategory = 'agent_decision' } = {}) {
  if (!registry || typeof registry.generate !== 'function' ||
      typeof registry.has !== 'function' || typeof registry.get !== 'function' ||
      typeof registry.list !== 'function' || typeof getRequestManager !== 'function' ||
      !['interactive_chat', 'agent_decision', 'background', 'maintenance'].includes(defaultCategory)) {
    throw new TypeError('Invalid managed provider registry configuration');
  }

  const facade = {
    has(id) { return registry.has(id); },
    get(id) { return registry.get(id); },
    list() { return registry.list(); },
    register(id, adapter) { registry.register(id, adapter); return facade; },
    async generate(id, request = {}, options = {}) {
      if (!options || typeof options !== 'object' || Array.isArray(options) ||
          Object.keys(options).some(key => !['category', 'signal'].includes(key))) {
        throw new TypeError('Invalid AI request options');
      }
      const manager = getRequestManager();
      if (!manager) return registry.generate(id, request);
      let managedRequest = request;
      let requestSignal = null;
      if (request && typeof request === 'object' && !Array.isArray(request)) {
        const { signal: embeddedSignal, ...withoutSignal } = request;
        managedRequest = withoutSignal;
        requestSignal = embeddedSignal || null;
      }
      const signal = options.signal === undefined ? requestSignal : options.signal;
      const submitted = manager.submit(id, managedRequest, {
        category: options.category || defaultCategory,
        signal
      });
      return submitted.promise;
    }
  };

  // Provider reload replaces the underlying map; keep the facade stable for
  // player-conversation and agent instances that already hold this reference.
  Object.defineProperty(facade, 'providers', {
    enumerable: true,
    get: () => registry.providers,
    set: value => { registry.providers = value; }
  });
  return facade;
}

module.exports = { createManagedProviderRegistry };
