'use strict';
const ROUTE_TOOL = 'request_capabilities';
const MEMORY_TOOL = 'propose_memory';
const MEMORY_CATEGORIES = Object.freeze(['player_project', 'player_interest', 'player_language', 'player_communication_style']);
const MAX_CAPABILITIES = 4;
const MAX_MEMORY_PROPOSALS = 2;
const TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/u;
function cleanTool(tool) {
  const fn = tool && tool.function;
  if (!tool || tool.type !== 'function' || !fn || typeof fn.name !== 'string' ||
      !TOOL_NAME.test(fn.name) || [ROUTE_TOOL, MEMORY_TOOL].includes(fn.name) ||
      !fn.parameters || fn.parameters.type !== 'object') return null;
  try {
    const encoded = JSON.stringify(tool);
    return Buffer.byteLength(encoded, 'utf8') <= 8000 ? JSON.parse(encoded) : null;
  } catch (_) { return null; }
}
function summary(tool) {
  const description = typeof tool.function.description === 'string'
    ? tool.function.description.replace(/\s+/gu, ' ').trim() : 'No description supplied.';
  return { name: tool.function.name, summary: description.slice(0, 180) };
}
function exactKeys(value, expected) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === expected.slice().sort().join(',');
}
function normalized(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}
function createInteractionOrchestrator({ proposeMemory = null, maxCapabilities = MAX_CAPABILITIES,
  maxMemoryProposals = MAX_MEMORY_PROPOSALS } = {}) {
  if ((proposeMemory !== null && typeof proposeMemory !== 'function') ||
      !Number.isInteger(maxCapabilities) || maxCapabilities < 1 || maxCapabilities > 8 ||
      !Number.isInteger(maxMemoryProposals) || maxMemoryProposals < 0 || maxMemoryProposals > 4) {
    throw new TypeError('Invalid interaction orchestrator configuration');
  }
  function initialize(actor, available) {
    if (!actor || typeof actor !== 'object' || !Array.isArray(available) || available.length > 12) {
      throw new TypeError('Invalid interaction actor or capability catalog');
    }
    const seen = new Set();
    actor.availableCapabilities = available.map(cleanTool).filter(Boolean).filter(tool => {
      const name = tool.function.name;
      if (seen.has(name)) return false;
      seen.add(name);
      return true;
    });
    actor.activeCapabilityNames = [];
    actor.memoryProposalCount = 0;
    actor.observeRequested = false;
    actor.lastObservationFresh = false;
    return manifest(actor);
  }
  function manifest(actor) {
    return (actor && Array.isArray(actor.availableCapabilities) ? actor.availableCapabilities : []).map(summary);
  }
  function routeTool(actor) {
    const selected = new Set(actor.activeCapabilityNames || []);
    const remaining = manifest(actor).filter(item => !selected.has(item.name));
    if (!remaining.length) return null;
    const names = remaining.map(item => item.name);
    return {
      type: 'function',
      function: {
        name: ROUTE_TOOL,
        description: (selected.size
          ? 'Request additional capability schemas only when the current task needs them. Available remaining capability names: ' + names.join(', ')
          : 'Request only the capability schemas needed for this user turn. Selection does not grant permission; the application checks authorization before execution. The full compact manifest is in the current user message.').slice(0, 1200),
        parameters: {
          type: 'object',
          properties: {
            capabilities: { type: 'array', minItems: 1, maxItems: maxCapabilities, uniqueItems: true,
              items: { type: 'string', enum: names } },
            reason: { type: 'string', minLength: 1, maxLength: 160 }
          },
          required: ['capabilities', 'reason'],
          additionalProperties: false
        }
      }
    };
  }
  function memoryTool(actor) {
    if (!proposeMemory || actor.initiative || actor.memoryProposalCount >= maxMemoryProposals) return null;
    return {
      type: 'function',
      function: {
        name: MEMORY_TOOL,
        description: 'Suggest one durable, low-sensitivity fact about the addressed player only when the current message states it explicitly. Evidence must be an exact quote from the current user message and contain the proposed value. Never infer personality, mood, health, identity, private data, or sensitive traits. The application validates every suggestion.',
        parameters: {
          type: 'object',
          properties: {
            category: { type: 'string', enum: MEMORY_CATEGORIES },
            content: { type: 'string', minLength: 2, maxLength: 120 },
            evidence: { type: 'string', minLength: 4, maxLength: 180 }
          },
          required: ['category', 'content', 'evidence'],
          additionalProperties: false
        }
      }
    };
  }
  function capabilities(actor) {
    if (!actor || !Array.isArray(actor.availableCapabilities)) return [];
    const selected = new Set(actor.activeCapabilityNames || []);
    const active = actor.availableCapabilities.filter(tool => selected.has(tool.function.name));
    const output = [];
    const route = routeTool(actor);
    if (route) output.push(route);
    const memory = memoryTool(actor);
    if (memory) output.push(memory);
    output.push(...active);
    return output;
  }
  function isInternalTool(name) { return name === ROUTE_TOOL || name === MEMORY_TOOL; }
  async function execute(name, args, actor) {
    if (name === ROUTE_TOOL) {
      if (!exactKeys(args, ['capabilities', 'reason']) || !Array.isArray(args.capabilities) ||
          args.capabilities.length < 1 || args.capabilities.length > maxCapabilities ||
          new Set(args.capabilities).size !== args.capabilities.length ||
          typeof args.reason !== 'string' || !args.reason.trim() || args.reason.length > 160) {
        return { handled: true, result: { status: 'rejected', reason: 'invalid_capability_request' } };
      }
      const available = new Set(actor.availableCapabilities.map(tool => tool.function.name));
      if (args.capabilities.some(name => typeof name !== 'string' || !available.has(name))) {
        return { handled: true, result: { status: 'rejected', reason: 'capability_not_available' } };
      }
      const selected = [...new Set([...(actor.activeCapabilityNames || []), ...args.capabilities])];
      if (selected.length > maxCapabilities) return { handled: true, result: { status: 'rejected', reason: 'capability_budget_exceeded' } };
      const selectedTools = actor.availableCapabilities.filter(tool => selected.includes(tool.function.name));
      const previewActor = { ...actor, activeCapabilityNames: selected };
      const route = routeTool(previewActor), memory = memoryTool(previewActor);
      const previewTools = [...(route ? [route] : []), ...(memory ? [memory] : []), ...selectedTools];
      if (Buffer.byteLength(JSON.stringify(previewTools), 'utf8') > 7600) {
        return { handled: true, result: { status: 'rejected', reason: 'capability_schema_budget_exceeded' } };
      }
      actor.activeCapabilityNames = selected;
      actor.observeRequested = selected.some(name => ['inspect_world', 'build_blocks'].includes(name));
      return { handled: true, result: { status: 'ok', operation: 'capabilities_activated',
        capabilities: manifest(actor).filter(item => selected.includes(item.name)), reason: args.reason.trim() } };
    }
    if (name === MEMORY_TOOL) {
      if (!exactKeys(args, ['category', 'content', 'evidence']) ||
          !MEMORY_CATEGORIES.includes(args.category) ||
          typeof args.content !== 'string' || args.content.length < 2 || args.content.length > 120 ||
          typeof args.evidence !== 'string' || args.evidence.length < 4 || args.evidence.length > 180 ||
          actor.memoryProposalCount >= maxMemoryProposals) {
        return { handled: true, result: { status: 'rejected', reason: 'invalid_memory_proposal' } };
      }
      const message = normalized(actor.playerMessage), evidence = normalized(args.evidence), content = normalized(args.content);
      if (!message || !evidence || !message.includes(evidence) || !evidence.includes(content)) {
        return { handled: true, result: { status: 'rejected', reason: 'evidence_not_in_current_message' } };
      }
      actor.memoryProposalCount++;
      try {
        const outcome = await proposeMemory({ sender: actor.sender, category: args.category,
          content, evidence: args.evidence, message: actor.playerMessage });
        const accepted = outcome === true || Boolean(outcome && ['saved', 'duplicate'].includes(outcome.status));
        return { handled: true, result: accepted
          ? { status: 'ok', operation: outcome && outcome.status === 'duplicate' ? 'memory_already_present' : 'memory_proposal_saved', category: args.category }
          : { status: 'rejected', reason: outcome && outcome.reason || 'memory_policy_rejected' } };
      } catch (_) {
        return { handled: true, result: { status: 'rejected', reason: 'memory_storage_unavailable' } };
      }
    }
    return { handled: false };
  }
  return Object.freeze({ initialize, manifest, capabilities, execute, isInternalTool,
    routeToolName: ROUTE_TOOL, memoryToolName: MEMORY_TOOL });
}
module.exports = { createInteractionOrchestrator, ROUTE_TOOL, MEMORY_TOOL, MEMORY_CATEGORIES };
