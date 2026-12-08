'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const source = path.resolve(__dirname, '../src/bootstrap/environment.js');
const config = path.resolve(__dirname, '../src/agents/config.js');
function fixture(t, content) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-env-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'src/bootstrap'); fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(source, path.join(dir, 'environment.js'));
  if (content !== undefined) fs.writeFileSync(path.join(root, '.env'), content, { mode: 0o600 });
  return { root, module: path.join(dir, 'environment.js') };
}
function run(f, script, env = {}, cwd = f.root) {
  return spawnSync(process.execPath, ['-e', script, f.module, config], {
    cwd, env: { PATH: process.env.PATH || '', ...env }, encoding: 'utf8', timeout: 5000
  });
}
test('missing environment file is optional and resolution is relative to the application root', t => {
  const f = fixture(t); const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-env-other-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, '.env'), 'FILBOT_AI_MODEL=WRONG\n', { mode: 0o600 });
  const r = run(f, `const b=require(process.argv[1]); const status=b.loadEnvironment(); console.log(JSON.stringify({status,model:process.env.FILBOT_AI_MODEL||null}));`, {}, outside);
  assert.equal(r.status, 0); assert.deepEqual(JSON.parse(r.stdout), { status: { loaded: false, insecurePermissions: false }, model: null });
});
test('environment is loaded atomically without overriding inherited variables and precedence is preserved', t => {
  const f = fixture(t, `# local installation\n FILBOT_AI_MODEL = local-model # comment\nFILBOT_AI_RATE_LIMITS='{"global":{"requestsPerMinute":7}}'\nFILBOT_AI_MODEL_LIMITS='{"local-model":{"context":1000,"maxInput":700,"maxOutput":50}}'\nFILBOT_AI_PROVIDER=ollama\nEMPTY=\nESCAPED="one\\ntwo"\n`);
  const r = run(f, `const b=require(process.argv[1]); const {parseAgentConfig}=require(process.argv[2]); b.loadEnvironment(); b.loadEnvironment(); const read=()=>JSON.stringify({model:'file-model',aiRateLimits:{global:{requestsPerMinute:1}}}); const file=parseAgentConfig(['--agent-config','x'],process.env,read); const cli=parseAgentConfig(['--agent-config','x','--ai-model','cli-model','--ai-rate-limits','{"global":{"requestsPerMinute":9}}'],process.env,read); console.log(JSON.stringify({model:file.model,provider:file.provider,rate:file.aiRateLimits,limits:file.modelLimits,empty:process.env.EMPTY,escaped:process.env.ESCAPED,cliModel:cli.model,cliRate:cli.aiRateLimits}));`, { FILBOT_AI_MODEL: 'shell-model' });
  assert.equal(r.status, 0, r.stderr); const output = JSON.parse(r.stdout);
  assert.equal(output.model, 'shell-model'); assert.equal(output.provider, 'ollama');
  assert.deepEqual(output.rate, { global: { requestsPerMinute: 7 } }); assert.equal(output.limits['local-model'].maxOutput, 50);
  assert.equal(output.empty, ''); assert.equal(output.escaped, 'one\ntwo');
  assert.equal(output.cliModel, 'cli-model'); assert.equal(output.cliRate.global.requestsPerMinute, 9);
});
test('invalid environment file fails before applying any value and never echoes secrets', t => {
  for (const text of ['FIRST=safe\nTHIS IS MALFORMED SECRET_VALUE\n', 'FIRST=safe\nSECRET="unterminated\n', 'FIRST=safe\nSECRET="secret" extra\n', 'FIRST=safe\nSECRET="bad\\q"\n']) {
    const f = fixture(t, text);
    const r = run(f, `try { require(process.argv[1]).loadEnvironment(); process.exit(3); } catch(e) { console.error(e.message); console.log(JSON.stringify({first:process.env.FIRST||null,code:e.code})); }`);
    assert.equal(r.status, 0); assert.deepEqual(JSON.parse(r.stdout), { first: null, code: 'FILBOT_ENV_INVALID' });
    assert.doesNotMatch(r.stderr, /SECRET_VALUE|unterminated|secret|bad\\q/); assert.match(r.stderr, /line 2/);
  }
});
test('permissive environment permissions warn without disclosing values', t => {
  const f = fixture(t, 'PRIVATE_KEY=SECRET_VALUE\n'); fs.chmodSync(path.join(f.root, '.env'), 0o644);
  const r = run(f, `require(process.argv[1]).loadEnvironment();`);
  assert.equal(r.status, 0); if (process.platform !== 'win32') assert.match(r.stderr, /chmod 600/);
  assert.doesNotMatch(r.stdout + r.stderr, /SECRET_VALUE/);
});
test('ignore rules protect real environment files but allow the example', () => {
  const root = path.resolve(__dirname, '..');
  const r = spawnSync('git', ['check-ignore', '--no-index', '.env', '.env.local', '.env.example'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0); assert.deepEqual(r.stdout.trim().split('\n'), ['.env', '.env.local']);
  assert.equal(fs.existsSync(path.join(root, '.env.example')), true);
});

test('application entry points load the project environment before configuration and authorization', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-env-app-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.resolve(__dirname, '../src'), path.join(root, 'src'), { recursive: true });
  fs.cpSync(path.resolve(__dirname, '../ai'), path.join(root, 'ai'), { recursive: true });
  fs.mkdirSync(path.join(root, 'tools')); fs.copyFileSync(path.resolve(__dirname, '../tools/diagnose.js'), path.join(root, 'tools/diagnose.js'));
  fs.symlinkSync(path.resolve(__dirname, '../node_modules'), path.join(root, 'node_modules'), 'dir');
  const env = { PATH: process.env.PATH || '' };
  fs.writeFileSync(path.join(root, '.env'), 'FILBOT_AI_RATE_LIMITS=bad-json\nFILBOT_ALLOWED_SERVERS=allowed.invalid:25565\n', { mode: 0o600 });
  const app = spawnSync(process.execPath, [path.join(root, 'src/scripts/connect.js'), 'allowed.invalid', '25565', 'bot', '1.20.4', '0', '0', ''], { cwd: os.tmpdir(), env, encoding: 'utf8', timeout: 5000 });
  assert.equal(app.status, 2, app.stderr); assert.match(app.stderr + app.stdout, /Invalid AI rate limits JSON/);
  const probe = spawnSync(process.execPath, [path.join(root, 'tools/diagnose.js'), 'other.invalid', '25565'], { cwd: os.tmpdir(), env, encoding: 'utf8', timeout: 5000 });
  assert.equal(probe.status, 3); assert.match(probe.stderr, /FILBOT_ALLOWED_SERVERS/u);
  fs.writeFileSync(path.join(root, '.env'), 'SECRET="unterminated\n', { mode: 0o600 });
  const invalid = spawnSync(process.execPath, [path.join(root, 'tools/diagnose.js'), 'other.invalid'], { cwd: os.tmpdir(), env, encoding: 'utf8', timeout: 5000 });
  assert.equal(invalid.status, 2); assert.match(invalid.stderr, /Invalid \.env syntax/); assert.doesNotMatch(invalid.stderr, /unterminated/);
});

test('shell constructs are literal data, and inherited empty values still win', t => {
  const f = fixture(t, 'EMPTY=override\nCMD=$(touch /tmp/filbot-env-no-execution)\nEXPAND=${EMPTY}\n');
  const r = run(f, `require(process.argv[1]).loadEnvironment(); console.log(JSON.stringify({empty:process.env.EMPTY,cmd:process.env.CMD,expand:process.env.EXPAND}));`, { EMPTY: '' });
  assert.equal(r.status, 0); assert.deepEqual(JSON.parse(r.stdout), { empty: '', cmd: '$(touch /tmp/filbot-env-no-execution)', expand: '${EMPTY}' });
});
