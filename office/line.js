import { currentLang, setLang, tr } from './i18n.js';

const $ = id => document.getElementById(id);
const form = $('message-form'), field = $('task-message'), picker = $('manager');
const conversation = $('conversation');
const leads = { claude: 'Claude', codex: 'Codex', both: '雙主管' };
const names = { ...leads, user: '你', system: '系統', 'claude-research': 'Mira', 'claude-review': 'Theo', 'codex-build': 'Finn', 'codex-test': 'Nova' };
const statuses = {
  idle: '待命', queued: '排隊中', planning: '規劃中', working: '處理中', delegated: '已分派',
  reviewing: '審閱中', active: '執行中', running: '進行中', done: '已完成', failed: '失敗',
  blocked: '受阻', interrupted: '已中斷', unconfirmed: '未確認'
};
const api = '/api/line/';
const cache = new Map();
const drafts = new Map();
const pending = new Map();
const order = [];
let signedIn = false, initialized = false, authenticating = false;
let screen = 'list', current = '', revision = 0, timer;
let overview = { managers: {}, sessions: [], active: 0, queued: 0 };
let renderedThread, renderedDetail, scene, sceneLoading, sceneData;
let lifeEnabled = !matchMedia('(prefers-reduced-motion: reduce)').matches;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}
const isNew = id => id.startsWith('new:');
const titleOf = id => overview.sessions.find(session => session.id === id)?.title || '';
const currentDraft = () => drafts.get(current);
const ready = target => (target === 'both' ? ['claude', 'codex'] : [target]).every(id => overview.managers[id]);
const defaultLead = () => ready('both') ? 'both' : ready('claude') ? 'claude' : 'codex';
const ago = at => new Date(at).toLocaleString(currentLang() === 'en' ? 'en' : 'zh-TW', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'
});

function visibleNote(id, text = '') {
  const item = $(id);
  if (item.textContent !== text) item.textContent = text;
  item.hidden = !text;
}

async function request(path, body) {
  const stored = body === undefined ? cache.get(path) : null;
  const options = { cache: 'no-store', signal: AbortSignal.timeout(14000) };
  if (body !== undefined) {
    Object.assign(options, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } else if (stored) options.headers = { 'If-None-Match': stored.tag };
  const response = await fetch(api + path, options);
  if (response.status === 304 && stored) return stored.data;
  const value = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(value?.error || '服務暫時無法連線。'), { status: response.status });
  const tag = response.headers.get('ETag');
  if (tag) cache.set(path, { tag, data: value });
  return value;
}

function renderOverview() {
  const count = overview.active + ' 個執行中 · ' + overview.queued + ' 個排隊中';
  if ($('task-count').textContent !== tr(count)) $('task-count').textContent = count;
  const rows = overview.sessions.map(({ id, title, updatedAt, statuses: states, active, queued }) => {
    const row = node('button', 'session-row');
    row.type = 'button';
    const heading = node('strong', 'task-title', title || tr('任務對話'));
    heading.dataset.i18nSkip = '';
    const failed = Object.values(states).includes('failed');
    const state = active ? 'active' : queued ? 'queued' : failed ? 'failed' : 'done';
    row.append(heading, node('span', 'task-status ' + state, statuses[state]),
      node('span', 'meta', Object.keys(states).map(id => leads[id]).join(' · ')),
      node('time', 'meta', ago(updatedAt)));
    row.onclick = () => openThread(id);
    return row;
  });
  $('sessions').replaceChildren(...(rows.length ? rows : [node('p', 'meta', '還沒有交辦。')]));
}

function artifactHref(href, taskId) {
  if (!taskId || !href?.startsWith('office-file:')) return null;
  let name;
  try { name = decodeURIComponent(href.slice('office-file:'.length)); } catch { return null; }
  if (!name || name.startsWith('.') || /[\\/:*?"<>|]/.test(name)) return null;
  return api + 'tasks/' + encodeURIComponent(taskId) + '/files/' + encodeURIComponent(name);
}

const markdown = window.markdownit?.({ html: false, breaks: true });
if (markdown) {
  const validate = markdown.validateLink;
  markdown.validateLink = href => href.startsWith('office-file:') || validate(href);
  const image = markdown.renderer.rules.image;
  markdown.renderer.rules.link_open = (tokens, index, options, context, renderer) => {
    const token = tokens[index], href = token.attrGet('href');
    if (href?.startsWith('office-file:')) {
      token.attrSet('href', artifactHref(href, context.taskId) || '#');
      token.attrSet('download', '');
    } else {
      token.attrSet('target', '_blank');
      token.attrSet('rel', 'noopener noreferrer');
    }
    return renderer.renderToken(tokens, index, options);
  };
  markdown.renderer.rules.image = (tokens, index, options, context, renderer) => {
    const token = tokens[index];
    const url = artifactHref(token.attrGet('src'), context.taskId);
    if (!url) return markdown.utils.escapeHtml(token.content);
    token.attrSet('src', url);
    return image(tokens, index, options, context, renderer);
  };
}

function messageCard(message, preview = false) {
  const card = node('article', 'message' + (message.author === 'user' ? ' user' : ''));
  const header = node('header');
  header.append(node('strong', '', names[message.author] || message.author),
    node('span', 'meta', preview ? '撰寫中' : ago(message.createdAt)));
  const content = node('div', 'markdown');
  if (markdown) content.innerHTML = markdown.render(message.text, { taskId: message.taskId });
  else content.textContent = message.text;
  card.append(header, content);
  for (const file of message.attachments || []) {
    const link = node('a', 'attachment-link', file.name);
    link.dataset.i18nSkip = '';
    link.href = api + 'attachments/' + encodeURIComponent(file.id);
    link.download = '';
    card.append(link);
  }
  return card;
}

function renderThread(detail = null) {
  if (renderedThread === current && renderedDetail === detail) return;
  const follow = renderedThread !== current ||
    conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 85;
  renderedThread = current;
  renderedDetail = detail;
  if (!detail) {
    conversation.replaceChildren(node('p', 'meta', isNew(current) ? '選擇主管，寫下這次交辦。' : '正在載入對話…'));
    return;
  }
  const timeline = detail.messages.map(message => ({ at: message.createdAt, card: () => messageCard(message) }));
  if (detail.activities.length) {
    const activity = node('details', 'turn-log');
    activity.open = conversation.querySelector('details')?.open ?? false;
    activity.append(node('summary', '', '工作紀錄'));
    for (const event of detail.activities) {
      const row = node('p', 'turn-status', [names[event.actor], event.label, statuses[event.status] || event.status].filter(Boolean).join(' · '));
      activity.append(row);
    }
    timeline.push({ at: detail.activities[0].startedAt, card: () => activity });
  }
  for (const draft of detail.drafts) {
    timeline.push({ at: draft.startedAt, card: () => messageCard({ author: draft.actor, text: draft.text }, true) });
  }
  conversation.replaceChildren(...timeline.sort((a, b) => a.at.localeCompare(b.at)).map(item => item.card()));
  if (follow) conversation.scrollTop = conversation.scrollHeight;
}

function updateComposer(restore = false) {
  const draft = currentDraft();
  if (!draft) return;
  const sending = pending.has(current);
  if (!sending && !draft.pickedLead && !ready(draft.lead)) draft.lead = defaultLead();
  if (restore) field.value = draft.text;
  picker.value = draft.lead;
  for (const choice of picker.options) choice.disabled = !ready(choice.value);
  picker.disabled = sending;
  field.readOnly = sending;
  const send = $('send-task');
  send.disabled = sending || !ready(draft.lead) || !field.value.trim();
  send.textContent = sending ? '送出中' : '送出';
  visibleNote('composer-note', draft.error || (!ready(draft.lead) && !sending ? '主管尚未就緒，請在電腦版檢查登入。' : ''));
  $('desk-heading').textContent = titleOf(current) || tr(isNew(current) ? '開啟一個交辦' : '任務對話');
  $('message-label').textContent = isNew(current) ? '任務與訊息' : '追問';
  field.placeholder = isNew(current) ? '描述要交辦的工作…' : '寫下追問…';
  $('session-index').textContent = (order.indexOf(current) + 1) + '/' + order.length;
  $('previous').disabled = $('next').disabled = order.length < 2;
}

function showScreen(view) {
  screen = view;
  $('task-list').hidden = view !== 'list';
  $('desk').hidden = view !== 'desk';
  $('office-view').hidden = view !== 'office';
  if (view !== 'office') {
    $('tasks-nav').setAttribute('aria-current', 'page');
    $('office-nav').removeAttribute('aria-current');
  } else {
    $('office-nav').setAttribute('aria-current', 'page');
    $('tasks-nav').removeAttribute('aria-current');
  }
}

function openThread(id, focus = false) {
  if (!order.includes(id)) order.push(id);
  current = id;
  if (!drafts.has(id)) {
    const managers = Object.keys(overview.sessions.find(session => session.id === id)?.statuses || {});
    const lead = managers.length === 1 && ready(managers[0]) ? managers[0] : defaultLead();
    drafts.set(id, { text: '', lead, error: '' });
  }
  showScreen('desk');
  renderThread(cache.get('sessions/' + id)?.data ?? null);
  updateComposer(true);
  if (focus) field.focus();
  refresh();
}

async function updateOffice(data) {
  if (!scene && !sceneLoading) {
    sceneLoading = import('./scene.js').then(({ createOfficeScene }) => createOfficeScene($('line-canvas'), {
      onSelect(person) {
        const employee = sceneData?.agents.find(agent => agent.id === person);
        if (employee) $('floor-note').textContent = employee.name + ' · ' + (statuses[employee.status] || employee.status);
      }
    })).finally(() => { sceneLoading = undefined; });
  }
  scene ??= await sceneLoading;
  if (!signedIn) {
    scene.destroy();
    scene = undefined;
    return;
  }
  if (screen !== 'office' || sceneData === data) return;
  const sameFloor = sceneData && JSON.stringify(data.economy) === JSON.stringify(sceneData.economy);
  sceneData = data;
  scene.update({ agents: data.agents, economy: sameFloor ? undefined : data.economy, lifeEnabled });
  $('floor-note').textContent = data.economy.floor + 'F';
  $('office-life').setAttribute('aria-pressed', String(lifeEnabled));
}

async function refresh() {
  if (!signedIn) return;
  const seq = ++revision;
  const id = current;
  try {
    const data = await request('sessions');
    if (seq !== revision || !signedIn) return;
    // Preserve the current order while adding tasks started on the desktop.
    for (const thread of [...data.sessions].reverse()) if (!order.includes(thread.id)) order.push(thread.id);
    const changed = data !== overview;
    overview = data;
    if (screen === 'list') {
      if (changed || !$('sessions').hasChildNodes()) renderOverview();
    } else if (screen === 'desk') {
      updateComposer();
      if (id && !isNew(id)) {
        const detail = await request('sessions/' + id);
        if (seq === revision && screen === 'desk') renderThread(detail);
      }
    } else if (screen === 'office') {
      const office = await request('office');
      if (seq === revision && screen === 'office') await updateOffice(office);
    }
    if (seq === revision) visibleNote('connection-note');
  } catch (error) {
    if (seq !== revision || !signedIn) return;
    if (error.status === 401) return signOutView('登入已到期，請重新登入。');
    visibleNote('connection-note', error.status ? error.message : '與辦公室的連線中斷，會自動重試。');
  } finally {
    if (seq === revision && signedIn) {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(refresh, overview.active || overview.queued ? 1300 : 4300);
    }
  }
}

function signOutView(message) {
  signedIn = false;
  clearTimeout(timer);
  revision++;
  scene?.destroy();
  scene = sceneData = undefined;
  drafts.clear();
  pending.clear();
  cache.clear();
  order.length = 0;
  overview = { managers: {}, sessions: [], active: 0, queued: 0 };
  renderedThread = renderedDetail = undefined;
  current = '';
  for (const id of ['workbar', 'task-list', 'desk', 'office-view', 'logout']) $(id).hidden = true;
  conversation.replaceChildren();
  $('sessions').replaceChildren();
  field.value = '';
  visibleNote('connection-note');
  $('sign-in').hidden = false;
  $('login-status').textContent = message;
  $('login').hidden = false;
}

async function connect(interactive = false) {
  if (authenticating) return;
  authenticating = true;
  $('login').disabled = true;
  $('login-status').textContent = '正在連線至 LINE…';
  try {
    if (!window.liff) throw new Error('LINE SDK 載入失敗，請重試。');
    if (!initialized) {
      const { liffId } = await request('config');
      await window.liff.init({ liffId });
      initialized = true;
    }
    try { await request('session'); } catch (error) {
      if (error.status !== 401) throw error;
      if (!window.liff.isLoggedIn()) {
        if (interactive && !window.liff.isInClient()) {
          window.liff.login({ redirectUri: location.origin + '/' });
          return;
        }
        signOutView('請從 LINE 連結開啟，或使用 LINE 登入。');
        return;
      }
      const idToken = window.liff.getIDToken();
      if (!idToken) throw new Error('無法取得 LINE 登入憑證，請確認已允許 openid。');
      await request('session', { idToken });
    }
    signedIn = true;
    $('sign-in').hidden = true;
    $('workbar').hidden = $('logout').hidden = false;
    showScreen('list');
    refresh();
  } catch (error) {
    signOutView(error.status ? error.message : (initialized || !window.liff ? error.message : 'LINE 無法初始化，請確認 LIFF 設定後重試。'));
  } finally {
    authenticating = false;
    $('login').disabled = false;
  }
}

$('login').onclick = () => connect(true);
$('logout').onclick = async () => {
  try { await request('logout', {}); }
  catch (error) { if (error.status !== 401) return visibleNote('connection-note', '登出未確認，請重試。'); }
  signOutView('已登出 Goose Office。');
};
$('language').onclick = () => {
  setLang(currentLang() === 'en' ? 'zh' : 'en');
  if (screen === 'desk') {
    const detail = renderedDetail;
    renderedThread = undefined;
    renderThread(detail);
    updateComposer();
  } else if (screen === 'list' && signedIn) renderOverview();
};
$('tasks-nav').onclick = () => { showScreen('list'); renderOverview(); refresh(); };
$('office-nav').onclick = () => { showScreen('office'); refresh(); };
$('new-task').onclick = () => openThread('new:' + crypto.randomUUID(), true);
$('previous').onclick = () => openThread(order[(order.indexOf(current) - 1 + order.length) % order.length]);
$('next').onclick = () => openThread(order[(order.indexOf(current) + 1) % order.length]);
$('office-life').onclick = () => {
  lifeEnabled = !lifeEnabled;
  scene?.update({ lifeEnabled });
  $('office-life').setAttribute('aria-pressed', String(lifeEnabled));
};
field.oninput = () => { currentDraft().text = field.value; updateComposer(); };
picker.onchange = () => {
  const draft = currentDraft();
  draft.lead = picker.value;
  draft.pickedLead = true;
  updateComposer();
};
form.onsubmit = async event => {
  event.preventDefault();
  if ($('send-task').disabled) return;
  const id = current, draft = currentDraft(), text = draft.text.trim();
  const managers = draft.lead === 'both' ? ['claude', 'codex'] : [draft.lead];
  const fingerprint = JSON.stringify([managers, text]);
  if (draft.fingerprint !== fingerprint) {
    draft.fingerprint = fingerprint;
    draft.clientId = 'line:' + crypto.randomUUID();
  }
  pending.set(id, draft);
  draft.error = '';
  updateComposer();
  try {
    const path = isNew(id) ? 'tasks' : 'sessions/' + id + '/messages';
    const { threadId } = await request(path, { managers, text, clientId: draft.clientId });
    if (!signedIn || drafts.get(id) !== draft) return;
    draft.text = '';
    draft.fingerprint = '';
    if (id !== threadId) {
      const previous = order.indexOf(id);
      if (order.includes(threadId)) order.splice(previous, 1);
      else order[previous] = threadId;
      drafts.delete(id);
      if (!drafts.has(threadId)) drafts.set(threadId, draft);
      if (current === id) current = threadId;
    }
    if (screen === 'desk' && current === threadId) {
      renderThread(cache.get('sessions/' + threadId)?.data ?? null);
      updateComposer(true);
    }
    refresh();
  } catch (error) {
    if (drafts.get(id) !== draft) return;
    if (error.status === 401 && signedIn) return signOutView('登入已到期，請重新登入。');
    draft.error = error.status ? error.message : '送出未確認，草稿已保留。';
  } finally {
    if (pending.get(id) === draft) pending.delete(id);
    if (signedIn && screen === 'desk') updateComposer();
  }
};

document.addEventListener('visibilitychange', () => {
  clearTimeout(timer);
  if (!document.hidden) refresh();
});
const viewport = window.visualViewport;
function resize() { if (viewport) document.documentElement.style.setProperty('--usable-height', viewport.height + 'px'); }
viewport?.addEventListener('resize', resize);
resize();
connect();
