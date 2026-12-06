import { createHash, randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { join } from 'node:path';
import { projectDir } from './config.mjs';
import { serveOfficeAttachment } from './office-attachments.mjs';
import { serveOfficeFile } from './office-files.mjs';
import { problem, readPayload, respond } from './office-http.mjs';
import { officeModelCatalog } from './office-models.mjs';

const officeDir = join(projectDir, 'office');
const script = 'text/javascript', css = 'text/css';
const publicFiles = new Map([
  ['/', ['line.html', 'text/html']], ['/line.js', ['line.js', script]], ['/line.css', ['line.css', css]],
  ['/i18n.js', ['i18n.js', script]], ['/i18n-en.js', ['i18n-en.js', script]],
  ['/markdown-it.js', ['../node_modules/markdown-it/dist/markdown-it.min.js', script]]
]);
const sceneFiles = new Map([
  'scene', 'behavior', 'iso-facilities', 'stack', 'anime-people', 'voxel-furniture', 'pet-models',
  'pet-behavior', 'pets', 'life', 'economy', 'furniture', 'iso', 'iso-world', 'iso-layouts',
  'iso-themes', 'iso-props', 'pixel-kit'
].map(name => ['/' + name + '.js', [name + '.js', script]]));
try {
  for (const name of readdirSync(join(officeDir, 'sprites', 'items'))) {
    if (/^[a-z-]+\.png$/.test(name)) sceneFiles.set('/sprites/items/' + name, ['sprites/items/' + name, 'image/png']);
  }
} catch { /* No sprites in this checkout. */ }

const cookieName = '__Host-goose-office-line';
const sessionSeconds = 8 * 60 * 60;
const leads = ['claude', 'codex'];
const running = new Set(['planning', 'working', 'delegated', 'reviewing']);
const verifiedEndpoint = 'https://api.line.me/oauth2/v2.1/verify';
const csp = [
  "default-src 'self'",
  "script-src 'self' https://static.line-scdn.net/liff/edge/versions/2.32.0/sdk.js",
  "style-src 'self'",
  "connect-src 'self' https://api.line.me https://access.line.me https://liff.line.me https://liffsdk.line-scdn.net",
  "img-src 'self' data: blob:", "object-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'"
].join('; ');

export function readOfficeLineConfig(env = process.env) {
  const originText = env.OFFICE_LINE_ORIGIN?.trim();
  const liffId = env.OFFICE_LINE_LIFF_ID?.trim();
  const channelId = env.OFFICE_LINE_CHANNEL_ID?.trim();
  const ownerId = env.OFFICE_LINE_OWNER_ID?.trim();
  if (![originText, liffId, channelId, ownerId].some(Boolean)) return null;
  const url = URL.parse(originText || '');
  if (url?.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('OFFICE_LINE_ORIGIN 必須是 HTTPS 網域，並以根目錄作為 LINE Endpoint URL。');
  }
  if (!/^\d+-[a-z\d]+$/i.test(liffId || '')) throw new Error('請設定 OFFICE_LINE_LIFF_ID。');
  if (!/^\d+$/.test(channelId || '')) throw new Error('請設定 OFFICE_LINE_CHANNEL_ID。');
  if (!/^U[a-f\d]{32}$/.test(ownerId || '')) throw new Error('請設定 OFFICE_LINE_OWNER_ID 為 Console 顯示的 Your user ID。');
  const port = Number(env.OFFICE_LINE_PORT || 4179);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('OFFICE_LINE_PORT 必須是有效的連接埠。');
  return { origin: url.origin, host: url.host, liffId, channelId, ownerId, port };
}

async function verifyIdToken(idToken, channelId) {
  const response = await fetch(verifiedEndpoint, {
    method: 'POST',
    body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
    signal: AbortSignal.timeout(8000), redirect: 'error'
  });
  if (response.status === 400 || response.status === 401) return null;
  if (!response.ok) throw new Error('LINE token verification unavailable');
  return response.json();
}

function cookie(res, value, age) {
  res.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax`);
}

function threadSummaries(snapshot) {
  const threads = new Map();
  let active = 0, queued = 0;
  for (const task of snapshot.tasks) {
    if (running.has(task.status)) active++;
    if (task.status === 'queued') queued++;
    if (!threads.has(task.threadId)) {
      threads.set(task.threadId, { id: task.threadId, title: task.text.trim().split(/\r?\n/, 1)[0].slice(0, 100),
        updatedAt: task.updatedAt, statuses: {}, active: false, queued: false });
    }
    const thread = threads.get(task.threadId);
    if (task.updatedAt > thread.updatedAt) thread.updatedAt = task.updatedAt;
    thread.statuses[task.manager] = task.status;
    thread.active ||= running.has(task.status);
    thread.queued ||= task.status === 'queued';
  }
  for (const message of snapshot.messages) {
    const thread = threads.get(message.threadId);
    if (thread && !thread.title && message.author === 'user' && message.attachments?.length) {
      thread.title = message.attachments[0].name;
    }
  }
  return { active, queued, sessions: [...threads.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
}

function threadDetail(snapshot, threadId) {
  const tasks = snapshot.tasks.filter(task => task.threadId === threadId)
    .map(({ id, manager, status, createdAt }) => ({ id, manager, status, createdAt }));
  if (!tasks.length) throw problem(404, '找不到這個對話。');
  const ids = new Set(tasks.map(task => task.id));
  return {
    tasks,
    messages: snapshot.messages.filter(message => message.threadId === threadId),
    drafts: snapshot.drafts.filter(draft => ids.has(draft.taskId)),
    activities: snapshot.activities.filter(event => ids.has(event.taskId))
      .map(({ id, actor, kind, label, status, startedAt }) => ({ id, actor, kind, label, status, startedAt }))
  };
}

function respondWithTag(req, res, data) {
  const body = JSON.stringify(data);
  const tag = '"' + createHash('sha256').update(body).digest('base64url') + '"';
  res.setHeader('ETag', tag);
  if (req.headers['if-none-match'] === tag) return res.writeHead(304).end();
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(body);
}

async function sendFile(res, staticFile) {
  const [file, type] = staticFile;
  const body = await readFile(join(officeDir, file));
  res.writeHead(200, { 'Content-Type': type.startsWith('image/') ? type : type + '; charset=utf-8' }).end(body);
}

export function createOfficeLineServer({
  config, runtime, backend, economy, artifactDir, verify = verifyIdToken, now = Date.now
}) {
  const sessions = new Map();
  let verifying = 0;
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const { host, origin } = req.headers;
      const get = req.method === 'GET', post = req.method === 'POST';
      const read = get || req.method === 'HEAD';
      if (host?.toLowerCase() !== config.host || (origin && origin !== config.origin) || (post && origin !== config.origin)) {
        throw problem(403, '請從設定的 LINE 網址開啟 Goose Office。');
      }
      const { pathname: path, searchParams } = new URL(req.url, config.origin);
      if (read && publicFiles.has(path)) return await sendFile(res, publicFiles.get(path));
      if (get && path === '/api/line/config') return respond(res, 200, { liffId: config.liffId });
      if (!path.startsWith('/api/line/') && !sceneFiles.has(path)) throw problem(404, '找不到這個頁面。');

      const sessionId = req.headers.cookie?.match(/(?:^|;\s*)__Host-goose-office-line=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
      if (post && path === '/api/line/session') {
        const { idToken } = await readPayload(req, 8192);
        if (typeof idToken !== 'string' || !idToken || idToken.length > 7500) throw problem(400, '缺少 LINE ID token。');
        if (verifying >= 4) throw problem(429, 'LINE 登入忙碌中，請稍後再試。');
        let identity;
        verifying++;
        try { identity = await verify(idToken, config.channelId); }
        catch { throw problem(502, '暫時無法向 LINE 驗證登入。'); }
        finally { verifying--; }
        const time = now();
        if (!identity || identity.iss !== 'https://access.line.me' || identity.aud !== config.channelId ||
            !Number.isFinite(identity.exp) || identity.exp * 1000 <= time) throw problem(401, 'LINE 登入已失效，請重新開啟。');
        if (identity.sub !== config.ownerId) throw problem(403, '這個 LINE 帳號沒有 Goose Office 的使用權限。');
        for (const [key, expiresAt] of sessions) if (expiresAt <= time) sessions.delete(key);
        sessions.delete(sessionId);
        if (sessions.size >= 16) sessions.delete(sessions.keys().next().value);
        const issued = randomBytes(32).toString('base64url');
        sessions.set(issued, time + sessionSeconds * 1000);
        cookie(res, issued, sessionSeconds);
        return respond(res, 200, { signedIn: true });
      }
      if ((sessions.get(sessionId) ?? 0) <= now()) {
        sessions.delete(sessionId);
        throw problem(401, '請先使用 LINE 登入。');
      }
      if (read && sceneFiles.has(path)) return await sendFile(res, sceneFiles.get(path));
      if (get && path === '/api/line/session') return respond(res, 200, { signedIn: true });
      if (post && path === '/api/line/logout') {
        sessions.delete(sessionId);
        cookie(res, '', 0);
        return respond(res, 200, { signedIn: false });
      }
      if (get && path === '/api/line/sessions') {
        const status = await backend();
        return respondWithTag(req, res, { ...threadSummaries(runtime.snapshot()),
          managers: Object.fromEntries(leads.map(id => [id, status.ready === true && status.managers?.[id] === true])) });
      }
      if (get && path === '/api/line/office') {
        const { floor, placed, agents, pets, petCapacity } = economy.snapshot();
        const moods = Object.fromEntries(Object.entries(agents).map(([id, { emotion }]) => [id, { emotion }]));
        return respondWithTag(req, res, { agents: runtime.snapshot().employees,
          economy: { floor, placed, agents: moods, pets: pets.slice(0, petCapacity), petCapacity } });
      }
      const thread = /^\/api\/line\/sessions\/([a-f\d-]{36})(\/messages)?$/.exec(path);
      if (get && thread && !thread[2]) return respondWithTag(req, res, threadDetail(runtime.snapshot(), thread[1]));
      if (post && (path === '/api/line/tasks' || thread?.[2])) {
        const body = await readPayload(req);
        if (Object.keys(body).some(key => !['managers', 'text', 'clientId'].includes(key))) {
          throw problem(400, '手機版只接受對話訊息。');
        }
        const { managers, text, clientId } = body;
        if (!Array.isArray(managers) || !managers.length || managers.length > leads.length ||
            new Set(managers).size !== managers.length || managers.some(manager => !leads.includes(manager))) {
          throw problem(400, '請選擇收件主管。');
        }
        if (typeof text !== 'string' || !text.trim() || text.length > 8000 || typeof clientId !== 'string' || !clientId) {
          throw problem(400, '請提供交辦編號並輸入 8,000 字以內的任務。');
        }
        const status = await backend();
        if (!status.ready || managers.some(id => !status.managers?.[id])) throw problem(503, '主管的訂閱登入尚未就緒。');
        const catalog = officeModelCatalog(status.nativeCodexEfforts);
        const modelSettings = Object.fromEntries(managers.map(id => [id, { model: catalog[id].defaultModel, effort: catalog[id].defaultEffort }]));
        const result = runtime.submitMany({ managers, text, clientId, threadId: thread?.[1], access: 'chat',
          modelSettings, nativeCodexEfforts: status.nativeCodexEfforts });
        return respond(res, 202, { threadId: result.threadId });
      }
      if (read) {
        const attachment = /^\/api\/line\/attachments\/([a-f\d-]{36})$/.exec(path);
        const uploaded = attachment && runtime.getAttachment(attachment[1]);
        if (uploaded) return serveOfficeAttachment(req, res, uploaded, true);
        const artifact = /^\/api\/line\/tasks\/([a-f\d-]{36})\/files\/([^/]+)$/.exec(path);
        if (artifact && await serveOfficeFile(req, res, artifactDir, artifact[1], artifact[2], runtime.getTask(artifact[1]))) return;
      }
      throw problem(404, '找不到這個頁面。');
    } catch (error) {
      const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      if (status === 500) console.error('office LINE request failed:', error.code || error.name);
      if (!res.headersSent) respond(res, status, { error: status === 500 ? '手機交辦台暫時無法處理請求。' : error.message });
      else res.end();
    }
  });
}
