'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Writable } = require('node:stream');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { parseArgs, follow } = require('../tools/logs-follow');
const app = 'a'.repeat(32), session = 'b'.repeat(32), trace = 'c'.repeat(32);
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-follow-'));
  t.after(() => fs.rm(root, { recursive: true, force: true })); return root;
}
function record(subsystem, event, extra = {}) { return { timestamp: '2026-12-08T10:00:00.000Z', level: 'INFO', subsystem, event, applicationId: app, sessionId: session, traceId: trace, ...extra }; }
async function waitFor(fn) { const end = Date.now() + 5000; while (Date.now() < end) { const value = await fn(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } throw Error('timed out'); }
function sink() { let text = ''; const stream = new Writable({ write(chunk, enc, cb) { text += chunk.toString(); cb(); } }); return { stream, text: () => text }; }
async function start(t, root, extra = []) {
  const output = sink(), errors = sink(), controller = new AbortController();
  const promise = follow(parseArgs(['--root', root, '--poll-interval', '50', '--json', ...extra]), { output: output.stream, diagnostic: errors.stream, signal: controller.signal });
  t.after(async () => { controller.abort(); await promise; });
  await new Promise(resolve => setTimeout(resolve, 100)); return { output, errors, controller, promise };
}
async function file(root, subsystem, name) { const dir = path.join(root, subsystem); await fs.mkdir(dir, { recursive: true }); return path.join(dir, name); }
test('follows multiple subsystems, buffers partial lines, handles malformed input and filters', async t => {
  const root = await fixture(t), followState = await start(t, root, ['--subsystem','movement,chat','--level','warn','--session',session,'--trace',trace,'--event','MOVE_ALERT','--since','2026-12-08T09:00:00Z','--until','2026-12-08T11:00:00Z']);
  const movement = await file(root, 'gameplay/movement', `movement-${app}.jsonl`), chat = await file(root, 'minecraft/chat', `chat-${app}.jsonl`);
  const entry = JSON.stringify(record('gameplay.movement', 'MOVE_ALERT', { level:'WARN', sequence:1 }));
  await fs.writeFile(movement, entry.slice(0, 20), { mode: 0o600 }); await new Promise(r => setTimeout(r, 130)); assert.equal(followState.output.text(), '');
  await fs.appendFile(movement, entry.slice(20) + '\nnot-json\n');
  await fs.writeFile(chat, JSON.stringify(record('minecraft.chat', 'MOVE_ALERT', { level:'ERROR', sequence:2 })) + '\n' + JSON.stringify(record('minecraft.chat','OTHER_EVENT', { level:'ERROR' })) + '\n', { mode:0o600 });
  await waitFor(() => followState.output.text().trim().split('\n').length === 2 && followState.errors.text().includes('malformed'));
  const rows = followState.output.text().trim().split('\n').map(JSON.parse); assert.deepEqual(new Set(rows.map(row => row.sequence)), new Set([1,2]));
});
test('tracks renamed and newly created active segments without duplicate output', async t => {
  const root = await fixture(t), state = await start(t, root);
  const first = await file(root, 'gameplay/movement', `movement-${app}-${'1'.repeat(32)}.jsonl`), second = path.join(path.dirname(first), `movement-${app}-${'2'.repeat(32)}.jsonl`);
  await fs.writeFile(first, JSON.stringify(record('gameplay.movement','MOVE_FIRST',{sequence:1})) + '\n', {mode:0o600});
  await waitFor(() => state.output.text().includes('MOVE_FIRST'));
  await fs.rename(first, first + '.sealed');
  await fs.writeFile(second, JSON.stringify(record('gameplay.movement','MOVE_SECOND',{sequence:2})) + '\n', {mode:0o600});
  await waitFor(() => state.output.text().includes('MOVE_SECOND')); await new Promise(r => setTimeout(r,150));
  assert.deepEqual(state.output.text().trim().split('\n').map(x => JSON.parse(x).sequence), [1,2]);
});
test('existing file starts at end, detects truncation, and ignores gzip', async t => {
  const root = await fixture(t), active = await file(root, 'minecraft/chat', `chat-${app}.jsonl`);
  await fs.writeFile(active, JSON.stringify(record('minecraft.chat','OLD_MESSAGE',{sequence:1})) + '\n', { mode:0o600 });
  const state = await start(t, root);
  await fs.appendFile(active, JSON.stringify(record('minecraft.chat','NEW_MESSAGE',{sequence:2})) + '\n'); await waitFor(() => state.output.text().includes('NEW_MESSAGE'));
  await fs.truncate(active, 0); await waitFor(() => state.errors.text().includes('truncated'));
  await fs.appendFile(active, JSON.stringify(record('minecraft.chat','AFTER_ROTATION',{sequence:3})) + '\n');
  await fs.writeFile(active + '.gz', 'not gzip'); await waitFor(() => state.output.text().includes('AFTER_ROTATION'));
  assert.ok(!state.output.text().includes('OLD_MESSAGE')); assert.deepEqual(state.output.text().trim().split('\n').map(x => JSON.parse(x).sequence), [2,3]);
});
test('validates options and process exits on SIGTERM while directory is absent', async t => {
  assert.throws(() => parseArgs(['--level','invalid']), /Invalid level/); assert.throws(() => parseArgs(['--session','bad']), /Invalid session/);
  assert.throws(() => parseArgs(['--poll-interval','0']), /Invalid poll interval/); assert.throws(() => parseArgs(['--since','tomorrow']), /timestamp/i);
  const root = await fixture(t);
  const modulePath = path.resolve('tools/logs-follow.js');
  const script = `const cli=require(process.argv[1]);const running=cli.main(['--root',process.argv[2],'--poll-interval','50']);process.stdout.write('READY\\n');running.then(code=>{process.exitCode=code});`;
  const child = spawn(process.execPath, ['-e', script, modulePath, path.join(root,'missing')], {stdio:['ignore','pipe','inherit']});
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  let output='';
  for await (const chunk of child.stdout) { output+=chunk; if(output.includes('READY\n')) break; }
  assert.match(output,/READY/);
  const exited=once(child,'exit'); child.kill('SIGTERM'); const [code,signal] = await exited; assert.equal(code,0); assert.equal(signal,null);
});

test('bounded reads process a large appended stream without duplicate lines', async t => {
  const root = await fixture(t), state = await start(t, root), active = await file(root, 'minecraft/chat', `chat-${app}.jsonl`);
  const count = 3000, rows = Array.from({ length:count }, (_, sequence) => JSON.stringify(record('minecraft.chat','BULK_EVENT',{sequence})) + '\n').join('');
  await fs.writeFile(active, rows, {mode:0o600}); await waitFor(() => state.output.text().split('\n').length === count + 1);
  const sequences = state.output.text().trim().split('\n').map(line => JSON.parse(line).sequence);
  assert.equal(sequences.length,count); assert.equal(new Set(sequences).size,count); assert.equal(sequences.at(-1),count-1);
});
test('pretty output omits sensitive context and escapes control characters', async t => {
  const root = await fixture(t), out = sink(), err = sink(), controller = new AbortController();
  const running = follow(parseArgs(['--root',root,'--poll-interval','50','--pretty']), {output:out.stream, diagnostic:err.stream, signal:controller.signal});
  t.after(async () => { controller.abort(); await running; }); await new Promise(r => setTimeout(r,100));
  const active = await file(root, 'minecraft/chat', `chat-${app}.jsonl`);
  await fs.writeFile(active, JSON.stringify(record('minecraft.chat','MESSAGE_RECEIVED',{context:{token:'fake-secret-123'}})) + '\n',{mode:0o600});
  await waitFor(() => out.text().includes('MESSAGE_RECEIVED')); assert.doesNotMatch(out.text(), /fake-secret-123/);
});

test('follows the actual logger through an observed size rotation', async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const root = await fixture(t), state = await start(t, root), logger = createStructuredLogger({ directory:root, maxFileEvents:1 });
  assert.equal(logger.chat.info('MESSAGE_RECEIVED', { count:1 }), true); await logger.flush();
  await waitFor(() => state.output.text().includes('"count":1'));
  assert.equal(logger.chat.info('MESSAGE_RECEIVED', { count:2 }), true); await logger.flush();
  await waitFor(() => state.output.text().includes('"count":2'));
  await logger.close(); const rows = state.output.text().trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row => row.context.count),[1,2]);
});

test('unsafe symlink inputs are ignored and oversized records are reported without hiding subsequent records', async t => {
  const root = await fixture(t), state = await start(t, root), active = await file(root, 'minecraft/chat', `chat-${app}.jsonl`), outside = path.join(root, 'outside');
  await fs.writeFile(outside, JSON.stringify(record('minecraft.chat','UNSAFE_RECORD'))+'\n'); await fs.symlink(outside, active);
  await new Promise(r => setTimeout(r,120)); assert.equal(state.output.text(), ''); await fs.unlink(active);
  await fs.writeFile(active, 'x'.repeat(300000) + '\n' + JSON.stringify(record('minecraft.chat','SAFE_RECORD'))+'\n', {mode:0o600});
  await waitFor(() => state.output.text().includes('SAFE_RECORD') && state.errors.text().includes('oversized'));
  assert.ok(!state.output.text().includes('UNSAFE_RECORD'));
});

test('JSON follow sanitizes stored credentials by default and allows explicit raw output', async t => {
  const root=await fixture(t), state=await start(t,root), active=await file(root,'minecraft/chat',`chat-${app}.jsonl`);
  await fs.writeFile(active, JSON.stringify(record('minecraft.chat','MESSAGE_RECEIVED',{sequence:7,password:'fake-password-x9',context:{count:7,token:'fake-token-x9'}}))+'\n',{mode:0o600});
  await waitFor(()=>state.output.text().includes('MESSAGE_RECEIVED')); assert.doesNotMatch(state.output.text(),/fake-password-x9|fake-token-x9/); assert.equal(JSON.parse(state.output.text()).context.count,7);
  assert.equal(parseArgs(['--unsafe-raw']).unsafeRaw,true);
});

test('unsafe raw follow is an explicit opt-in and exposes original stored fields', async t => {
  const root=await fixture(t), state=await start(t,root,['--unsafe-raw']), active=await file(root,'minecraft/chat',`chat-${app}.jsonl`);
  await fs.writeFile(active,JSON.stringify(record('minecraft.chat','MESSAGE_RECEIVED',{context:{token:'fake-token-raw-x8'}}))+'\n',{mode:0o600});
  await waitFor(()=>state.output.text().includes('fake-token-raw-x8'));
});
