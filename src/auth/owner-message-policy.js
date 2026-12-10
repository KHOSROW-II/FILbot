'use strict';

// Kept as a compatibility shim for older call sites. Public player chat is
// never gated by Owner authentication; only run_server_command is Owner-only.
function allowsIncomingMessage() {
  return true;
}

module.exports = { allowsIncomingMessage };
