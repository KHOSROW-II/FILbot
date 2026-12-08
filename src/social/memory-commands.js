'use strict';

// Local dashboard only. Player chat and models are never routed here.
async function runMemoryCommand({ memory, profileStore = null, args = [], log, clearSession = () => {} } = {}) {
  if (typeof log !== 'function') throw TypeError('Invalid memory command logger');
  if (!memory) return log('AI', 'Persistent social memory is disabled; configure --social-memory-dir to opt in.');
  const action = args[0] || 'status';
  try {
    if (action === 'status' && args.length <= 1) return log('AI', JSON.stringify(memory.status()));
    if (action === 'list' && args.length === 1) return log('AI', JSON.stringify(await memory.list({ includeExpired: true })));
    if (action === 'forget' && args.length === 3 && args[2] === 'CONFIRM') {
      const result = await memory.forgetPlayer(args[1]);
      const privateRemoved = profileStore ? await profileStore.forget(args[1]) : false;
      clearSession();
      return log('AI', result.state === 'fully_synchronized' ? 'Player database records, encrypted profile (' + (privateRemoved ? 'removed' : 'absent') + ') and session conversations removed; exports/backups are not deleted.' : 'Database deletion committed; JSON mirror is pending. Inspect memory status.');
    }
    if (action === 'clear' && args.length === 2 && args[1] === 'CONFIRM') {
      const result = await memory.clear();
      const privateRemoved = profileStore ? await profileStore.clear() : 0;
      clearSession();
      return log('AI', result.state === 'fully_synchronized' ? 'Social database and ' + privateRemoved + ' encrypted player profiles cleared; exports and preserved corrupt files are not deleted.' : 'Database clear committed; JSON mirror is pending. Inspect memory status.');
    }
    if (action === 'export' && args.length === 2 && args[1] === 'CONFIRM') {
      const filename = await memory.exportJSON();
      return log('AI', 'Export written to ' + filename + '; manage and delete copies separately.');
    }
    return log('WARN', 'Usage: ai memory status|list|forget PLAYER CONFIRM|clear CONFIRM|export CONFIRM');
  } catch (error) { return log('WARN', 'Social memory operation failed (' + (error.code || 'MEMORY_ERROR') + '); inspect memory status.'); }
}
module.exports = { runMemoryCommand };
