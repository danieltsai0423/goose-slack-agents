import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { test } from 'node:test';
import { openOfficeEconomy } from '../src/office-economy.mjs';
import { createOfficeLineServer, readOfficeLineConfig } from '../src/office-line.mjs';
import { createOfficeRuntime } from '../src/office-runtime.mjs';

const origin = 'https://office.example.test';
const channelId = '1234567890';
const owner = 'U' + 'a'.repeat(32);
const environment = {
  OFFICE_LINE_ORIGIN: origin, OFFICE_LINE_LIFF_ID: channelId + '-test',
  OFFICE_LINE_CHANNEL_ID: channelId, OFFICE_LINE_OWNER_ID: owner
};

async function setup(t, runAgent = async turn => ({ reply: turn.request })) {
  const runtime = createOfficeRuntime({ file: ':memory:', runAgent });
  const config = readOfficeLineConfig(environment);
  let time = Date.now();
  const verifyCalls = [];
  const server = createOfficeLineServer({
    config, runtime, economy: openOfficeEconomy(), now: () => time,
    backend: async () => ({ ready: true, managers: { claude: true, codex: true } }),
    async verify(token, audience) {
      verifyCalls.push({ token, audience });
      if (token === 'bad-token') return null;
      return {
        iss: 'https://access.line.me', aud: token === 'wrong-channel' ? '0987654321' : audience,
        sub: token === 'visitor' ? 'U' + 'b'.repeat(32) : owner,
        exp: (time + (token === 'expired' ? -10000 : 3600000)) / 1000
      };
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await runtime.close();
  });

  async function request(path, body, headers = {}) {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const res = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.address().port, path,
        method: data === undefined ? 'GET' : 'POST',
        headers: { host: config.host, ...(data && { origin, 'content-type': 'application/json' }), ...headers } }, resolve);
      req.once('error', reject);
      req.end(data);
    });
    const parts = [];
    for await (const part of res) parts.push(part);
    const text = Buffer.concat(parts).toString('utf8');
    return { status: res.statusCode, headers: res.headers,
      body: text && res.headers['content-type']?.includes('application/json') ? JSON.parse(text) : text };
  }
  async function signIn() {
    const login = await request('/api/line/session', { idToken: 'owner' });
    assert.equal(login.status, 200);
    const raw = login.headers['set-cookie'][0];
    assert.match(raw, /; Path=\/; Max-Age=28800; Secure; HttpOnly; SameSite=Lax$/);
    return { cookie: raw.split(';')[0] };
  }
  return { request, signIn, runtime, verifyCalls, advance: ms => { time += ms; } };
}

test('LINE listener is opt-in and requires an HTTPS origin and its channel and owner IDs', () => {
  assert.equal(readOfficeLineConfig({ OFFICE_LINE_PORT: '4200' }), null);
  assert.equal(readOfficeLineConfig(environment).port, 4179);
  assert.throws(() => readOfficeLineConfig({ ...environment, OFFICE_LINE_ORIGIN: 'http://office.example.test' }), /HTTPS/);
  assert.throws(() => readOfficeLineConfig({ ...environment, OFFICE_LINE_ORIGIN: origin + '/desktop/' }), /HTTPS/);
  assert.throws(() => readOfficeLineConfig({ ...environment, OFFICE_LINE_CHANNEL_ID: '' }), /CHANNEL_ID/);
  assert.throws(() => readOfficeLineConfig({ ...environment, OFFICE_LINE_OWNER_ID: '@owner' }), /OWNER_ID/);
});

test('LINE routes verify the account and token audience, enforce the origin, expire and revoke sessions', async t => {
  const { request, signIn, verifyCalls, advance } = await setup(t);
  assert.equal((await request('/')).status, 200);
  assert.doesNotMatch((await request('/')).body, /office-desktop|SLACK_/);
  assert.deepEqual((await request('/api/line/config')).body, { liffId: environment.OFFICE_LINE_LIFF_ID });
  assert.equal((await request('/api/line/config', undefined, { host: 'evil.example.test' })).status, 403);
  assert.equal((await request('/api/line/sessions')).status, 401);
  assert.equal((await request('/scene.js')).status, 401);
  assert.equal((await request('/api/line/attachments/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')).status, 401);
  assert.equal((await request('/api/line/session', { idToken: 'owner' }, { origin: 'https://other.example.test' })).status, 403);
  assert.equal((await request('/api/line/session', { idToken: 'owner' }, { origin: '' })).status, 403);
  assert.deepEqual(verifyCalls, []);
  for (const [idToken, expected] of [['visitor', 403], ['wrong-channel', 401], ['bad-token', 401], ['expired', 401]]) {
    const response = await request('/api/line/session', { idToken });
    assert.equal(response.status, expected);
    assert.equal(response.headers['set-cookie'], undefined);
  }
  assert.ok(verifyCalls.every(call => call.audience === channelId));
  const headers = await signIn();
  assert.equal((await request('/scene.js', undefined, headers)).status, 200);
  assert.equal((await request('/api/line/office', undefined, headers)).body.economy.floor, 1);
  assert.equal((await request('/api/state', undefined, headers)).status, 404);
  assert.equal((await request('/api/settings', undefined, headers)).status, 404);
  assert.equal((await request('/api/folders/browse', {}, headers)).status, 404);
  assert.equal((await request('/api/line/session', undefined, headers)).status, 200);
  assert.match((await request('/api/line/logout', {}, headers)).headers['set-cookie'][0], /Max-Age=0/);
  assert.equal((await request('/api/line/sessions', undefined, headers)).status, 401);
  const later = await signIn();
  advance(8 * 60 * 60 * 1000);
  assert.equal((await request('/api/line/sessions', undefined, later)).status, 401);
});

test('LINE shares desktop conversations and parallel scheduling while pinning submissions to chat mode', { timeout: 6000 }, async t => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const calls = [];
  const { request, signIn, runtime } = await setup(t, async turn => {
    calls.push(turn);
    if (turn.request === 'desktop task') {
      turn.onProgress({ type: 'text', text: 'desktop in progress' });
      started.resolve();
      await finish.promise;
    }
    return { reply: 'answered ' + turn.request };
  });
  try {
    const headers = await signIn();
    const desktop = runtime.submit({ manager: 'codex', text: 'desktop task' });
    await started.promise;
    const spec = { clientId: 'line-1', managers: ['codex'], text: '執行：answer in chat' };
    assert.equal((await request('/api/line/tasks', { ...spec, access: 'full' }, headers)).status, 400);
    assert.equal((await request('/api/line/tasks', { ...spec, workDir: 'some-project' }, headers)).status, 400);
    const answer = await request('/api/line/tasks', spec, headers);
    assert.equal(answer.status, 202);
    assert.notEqual(answer.body.threadId, desktop.threadId);
    assert.deepEqual((await request('/api/line/tasks', spec, headers)).body, answer.body);
    const mobile = runtime.snapshot().tasks.find(task => task.threadId === answer.body.threadId);
    assert.equal(runtime.getTask(desktop.id).status, 'planning');
    assert.equal(mobile.status, 'done');
    assert.equal(mobile.access, 'chat');
    assert.equal(calls.find(turn => turn.taskId === mobile.id).execute, false);
    assert.equal(calls.find(turn => turn.taskId === mobile.id).workDir, undefined);
    assert.deepEqual(calls.find(turn => turn.taskId === mobile.id).messages, []);
    const desk = await request('/api/line/sessions', undefined, headers);
    assert.equal(desk.body.active, 1);
    assert.equal(desk.body.sessions.length, 2);
    assert.equal(desk.headers['cache-control'], 'no-store');
    assert.equal((await request('/api/line/sessions', undefined, { ...headers, 'if-none-match': desk.headers.etag })).status, 304);
    const detailPath = '/api/line/sessions/' + desktop.threadId;
    const detail = await request(detailPath, undefined, headers);
    assert.equal(detail.body.drafts[0].text, 'desktop in progress');
    assert.deepEqual(detail.body.tasks.map(task => task.id), [desktop.id]);
    assert.equal((await request(detailPath + '/messages', {
      clientId: 'line-2', managers: ['codex'], text: 'follow up'
    }, headers)).status, 202);
    assert.equal(runtime.snapshot().tasks.at(-1).status, 'queued');
    finish.resolve();
    await runtime.idle();
    const updated = await request(detailPath, undefined, headers);
    assert.deepEqual(updated.body.messages.map(message => message.text),
      ['desktop task', 'follow up', 'answered desktop task', 'answered follow up']);
    assert.equal(updated.body.drafts.length, 0);
  } finally { finish.resolve(); }
});
