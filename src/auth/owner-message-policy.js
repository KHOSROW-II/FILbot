'use strict';

function allowsIncomingMessage({ ownerOnly = false, ownerAuth = null, identity = null } = {}) {
  if (ownerOnly !== true) return true;
  if (!ownerAuth || typeof ownerAuth.isOwner !== 'function' || !identity || typeof identity !== 'object') return false;
  const sender = typeof identity.username === 'string' ? identity.username : identity.sender;
  const uuid = typeof identity.uuid === 'string' ? identity.uuid : identity.senderUuid;
  if (typeof sender !== 'string' || typeof uuid !== 'string' || !sender || !uuid) return false;
  try {
    return ownerAuth.isOwner({ sender, uuid }) === true;
  } catch (_) {
    return false;
  }
}

module.exports = { allowsIncomingMessage };
