import { icon as i } from './icons.mjs';
import { makeEditor } from './editor.mjs';

const $ = (selector) => document.querySelector(selector);
const esc = (text) =>
  String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const platforms = { wechat: '公众号', x: 'X 长文', xhs: '小红书' };
const sourceNames = { rss: 'RSS 订阅', web: '公开网页', x: 'X 账号', wechat: '微信公众号', manual: '手动录入' };
const icons = { wechat: 'brand-wechat', x: 'brand-x', xhs: 'photo', rss: 'rss', web: 'world', manual: 'edit' };
const navigation = {
  feed: ['资讯流', 'news'],
  topics: ['选题库', 'bulb'],
  drafts: ['草稿箱', 'files'],
  skills: ['技能库', 'puzzle'],
  sources: ['订阅管理', 'rss'],
};
const $page = $('#page');
const modal = $('#modal');
let state,
  page = 'feed',
  filter = 'all',
  sourceId = '',
  query = '',
  selectedId = '',
  data = { items: [], total: 0 };
let pendingSearch,
  timer,
  syncTimer,
  jobTimer,
  sequence = 0,
  navigationId = 0,
  syncing = false,
  reading = null;
const picked = new Map();

function toast(message) {
  const el = $('#notice');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (el.hidden = true), 4200);
}

async function request(path, body, signal) {
  const res = await fetch(
    '/api/' + path,
    body
      ? {
          method: 'POST',
          keepalive: path === 'jobs',
          signal,
          headers: { 'Content-Type': 'application/json', 'X-ZhiyeStudio': '1' },
          body: JSON.stringify(body),
        }
      : { signal }
  );
  if (res.ok && path === 'bundle' && res.headers.get('content-type') === 'application/zip') return res.blob();
  if (!res.headers.get('content-type')?.includes('application/json'))
    throw Error('服务暂时不可用，请检查工作台是否已启动');
  const json = await res.json();
  if (!res.ok) throw Error(json.error || '请求失败');
  return json;
}
function btn(action, title, icon, variant = '', id = '') {
  return `<button type="button" class="btn ${variant}" data-action="${action}" data-id="${esc(id)}">${icon ? i(icon, 17) : ''}${esc(title)}</button>`;
}
function tool(action, title, icon, id = '', variant = '') {
  return `<button type="button" title="${esc(title)}" aria-label="${esc(title)}" class="icon ${variant}" data-action="${action}" data-id="${esc(id)}">${i(icon)}</button>`;
}
function time(value, day = false) {
  if (!value) return '尚未刷新';
  const dt = new Date(value);
  const elapsed = Math.floor((Date.now() - dt) / 60000);
  if (!day && elapsed >= 0 && elapsed < 60) return elapsed > 0 ? elapsed + ' 分钟前' : '刚刚';
  const clock = dt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (dt.toDateString() === new Date().toDateString()) return clock;
  const date = new Date();
  date.setDate(date.getDate() - 1);
  if (dt.toDateString() === date.toDateString()) return '昨天 ' + clock;
  return dt.getMonth() + 1 + ' 月 ' + dt.getDate() + ' 日 ' + clock;
}
function avatar(source) {
  const name = source.sourceName || source.name;
  const badge = { 少数派: ['pai', '少'], 爱范儿: ['fan', 'iF'], IT之家: ['ithome', 'IT'] }[name];
  return `<span class="avatar ${badge?.[0] || source.type}">${badge?.[1] || i(icons[source.type] || 'rss', 14)}</span>`;
}
function empty(icon, title, desc, button = '') {
  return `<div class="empty"><div class="empty-icon">${i(icon, 28)}</div><h3>${title}</h3><p>${desc}</p>${button}</div>`;
}
const editor = makeEditor({
  $,
  esc,
  i,
  btn,
  tool,
  toast,
  request,
  platforms,
  icons,
  state: () => state,
  render: go,
  submitJob,
  reload,
  openDialog,
  closeDialog,
  sourceLine,
});
function sidebar() {
  const counts = { feed: state.counts.unread, topics: state.topics.length, drafts: state.drafts.length };
  for (const job of state.jobs) {
    if (job.kind === 'draft') counts.drafts++;
    else counts.topics += job.suggestions?.length || 1;
  }
  $('#side').innerHTML =
    `<div class="brand"><span class="logo">${i('feather', 25)}</span><b>知页</b><span>内容工作台</span></div>
    ${btn('compose', '新建创作', 'plus', 'primary new')}
    <nav>${Object.entries(navigation)
      .map(
        ([id, [title, icon]]) =>
          `<button data-action="go" data-id="${id}" class="nav ${page === id && !(page === 'feed' && sourceId) ? 'current' : ''}">${i(icon, 20)}${title}${counts[id] ? `<small>${counts[id]}</small>` : ''}</button>`
      )
      .join('')}</nav>
    <div class="subhead">我的订阅${tool('add-source', '添加订阅', 'plus')}</div>
    <div class="sub-list">${state.sources.map((s) => `<button class="nav source ${sourceId === s.id && page === 'feed' ? 'current' : ''}" data-action="source" data-id="${s.id}">${avatar(s)}<span class="truncate">${esc(s.name)}</span>${s.error ? '<small class="danger">异常</small>' : !s.enabled ? '<small>暂停</small>' : ''}</button>`).join('') || btn('add-source', '添加订阅', 'plus', 'link')}</div>
    <div class="foot">${btn('config', '平台连接', 'settings', 'bare')}
      <div class="local"><span class="status"></span>本机工作区</div></div>`;
}
function header(title, actions) {
  $('#top').innerHTML =
    `${tool('menu', '展开导航', 'menu-2', '', 'mobile')}<h1>${esc(title)}</h1><div class="actions">${actions}</div>`;
}
function sourceLine(item) {
  return `<span class="source-line">${avatar(item)}<b>${esc(item.sourceName)}</b><span class="time">${time(item.publishedAt, true)}</span></span>`;
}
function showFeed() {
  const current = state.sources.find((s) => s.id === sourceId);
  const title = current?.name || '资讯流';
  const anyRunning = syncing;
  header(
    title,
    `<label class="search">${i('search', 17)}<input type="search" aria-label="搜索资讯" id="query" maxlength="200" value="${esc(query)}" placeholder="搜索标题、正文或来源"></label>
    ${btn('manual', '录入素材', 'plus', 'manual-btn')}${btn('refresh', anyRunning ? '刷新中' : '刷新资讯', 'refresh', anyRunning ? 'spinning' : '')}`
  );
  const refresh = $('[data-action="refresh"]');
  refresh.disabled = !!anyRunning;
  $page.innerHTML = `<section class="feed-layout">
    <div class="stream"><div id="tabs"></div><div id="list"></div><div id="basket"></div></div>
    <article id="reader"></article></section>`;
}
async function loadFeed(more = false) {
  const ticket = ++sequence;
  const res = await request(
    'feed?' + new URLSearchParams({ filter, sourceId, q: query, offset: more ? data.items.length : 0 })
  );
  if (ticket !== sequence || page !== 'feed') return;
  if (more) res.items = [...data.items, ...res.items];
  data = res;
  if (!more) reading = null;
  if (!itemById(selectedId)) selectedId = data.items[0]?.id || '';
  drawList(more);
  if (!more) drawReader();
}
function drawList(keep = true) {
  const scroll = keep ? $('#list').scrollTop : 0;
  $('#tabs').innerHTML = `<div class="tabs">${[
    ['all', '全部'],
    ['unread', '未读'],
    ['saved', '收藏'],
  ]
    .map(
      ([val, label]) =>
        `<button class="${filter === val ? 'active' : ''}" data-action="filter" data-id="${val}">${label}${filter === val ? `<span>${data.total}</span>` : ''}</button>`
    )
    .join('')}</div>${btn('ideas', '推荐选题', 'sparkles', 'link ideas')}`;
  const failed = state.sources.filter((s) => (!sourceId || s.id === sourceId) && s.error);
  const warning = failed.length
    ? `<button data-action="go" data-id="sources" class="warning">${i('alert-circle', 16)} ${failed.length} 个来源刷新失败，查看详情 ${i('chevron-right', 15)}</button>`
    : '';
  const list = data.items
    .map(
      (it) => `<div class="story ${it.id === selectedId ? 'selected' : ''} ${it.read ? 'read' : ''}">
    <button class="story-main" data-action="read" data-id="${it.id}">
      ${sourceLine(it)}<span class="headline">${esc(it.title)}</span>
      ${it.summary ? `<span class="snippet">${esc(it.summary.slice(0, 140))}</span>` : ''}</button>
      <div class="item-tools">${tool('bookmark', it.saved ? '取消收藏' : '收藏', it.saved ? 'bookmark-filled' : 'bookmark', it.id, it.saved ? 'saved' : '')}
      ${tool('pick', picked.has(it.id) ? '取消选取' : '选作素材', picked.has(it.id) ? 'check' : 'plus', it.id, picked.has(it.id) ? 'picked' : 'pick')}</div></div>`
    )
    .join('');
  $('#list').innerHTML =
    warning +
    (list ||
      empty(
        'inbox',
        filter === 'saved' ? '还没有收藏' : '没有匹配的资讯',
        query
          ? '换个关键词试试。'
          : filter === 'saved'
            ? '点击资讯旁的书签图标，留住想写的素材。'
            : '检查订阅或刷新，随时也可以手动录入。',
        btn('manual', '录入素材', 'plus')
      )) +
    (data.total > data.items.length ? btn('more', '加载更多', 'chevron-down', 'more') : '');
  $('#list').scrollTop = scroll;
  $('#basket').innerHTML = picked.size
    ? `<div class="basket-row">${tool('clear', '清空选择', 'x')}<span>已选 ${picked.size} 条</span>${btn('pool', '存为选题', 'bulb')}${btn('write-many', '组合创作', 'feather', 'primary')}</div>`
    : '';
}
function drawReader() {
  const it = itemById(selectedId);
  const reader = $('#reader');
  reader.scrollTop = 0;
  if (!it) {
    reader.innerHTML = empty('book-2', '从一条消息开始', '挑选感兴趣的资讯，整理选题或直接写稿。');
    return;
  }
  const sections = it.summary.split('\n').flatMap((line) => {
    const blocks = [];
    let part = '';
    for (const segment of new Intl.Segmenter('zh-CN', { granularity: 'sentence' }).segment(line)) {
      part += segment.segment;
      if (part.length > 80) {
        blocks.push(part);
        part = '';
      }
    }
    if (part) blocks.push(part);
    return blocks;
  });
  reader.innerHTML = `<div class="reader-content">
    <div class="reader-top">${tool('back-list', '返回资讯列表', 'arrow-left', '', 'back-list')}${sourceLine(it)}
    <div class="actions">${tool('bookmark', it.saved ? '取消收藏' : '收藏', it.saved ? 'bookmark-filled' : 'bookmark', it.id, it.saved ? 'saved' : '')}
    ${it.url ? `<a class="icon" target="_blank" rel="noreferrer" href="${esc(it.url)}" title="查看原文" aria-label="查看原文">${i('external-link', 19)}</a>` : ''}</div></div>
    <h2>${esc(it.title)}</h2>
    ${it.imageUrl ? `<img class="cover" referrerpolicy="no-referrer" src="${esc(it.imageUrl)}" alt="">` : ''}
    <div class="reading">${sections.map((line) => `<p>${esc(line)}</p>`).join('') || '<p>来源仅提供标题，可打开原文补充素材。</p>'}</div>
    <div class="byline">${it.author && it.author !== it.sourceName ? esc(it.author) + ' · ' : ''}${sourceNames[it.type]}${it.url ? `<a target="_blank" rel="noreferrer" href="${esc(it.url)}">阅读原文 ${i('arrow-up-right', 15)}</a>` : ''}</div>
    </div><div class="reader-actions">${btn('pick', picked.has(it.id) ? '已选素材' : '选作素材', picked.has(it.id) ? 'check' : 'plus', 'bare', it.id)}
      ${btn('single-topic', '存为选题', 'bulb', '', it.id)}${btn('write', '开始创作', 'feather', 'primary', it.id)}</div>`;
  const cover = reader.querySelector('img');
  if (cover) cover.onerror = () => cover.remove();
}
function openDialog(title, body, submit, submitLabel = '保存', wide = false) {
  document.body.classList.remove('menu-open');
  modal.className = wide ? 'wide' : '';
  modal.innerHTML = `<form id="dialog-form"><div class="dialog-head"><h2>${esc(title)}</h2>${tool('close', '关闭', 'x')}</div>
    <div class="dialog-body">${body}</div><div class="dialog-error" role="alert"></div>
    ${submit ? `<div class="dialog-buttons">${btn('close', '取消', '', 'bare')}<button class="btn primary" type="submit">${esc(submitLabel)}</button></div>` : ''}</form>`;
  if (!modal.open) modal.showModal();
  $('#dialog-form').onsubmit = async (e) => {
    e.preventDefault();
    if (!submit) return;
    const button = e.currentTarget.querySelector('[type=submit]');
    button.disabled = true;
    const form = e.currentTarget;
    try {
      await submit(Object.fromEntries(new FormData(form)), form);
    } catch (err) {
      if (form.isConnected) form.querySelector('.dialog-error').textContent = err.message;
    } finally {
      button.disabled = false;
    }
  };
}
function closeDialog() {
  modal.close();
  modal.innerHTML = '';
}
const cadence = [
  [0, '仅手动'],
  [30, '每 30 分钟'],
  [60, '每小时'],
  [180, '每 3 小时'],
  [360, '每 6 小时'],
  [1440, '每天'],
];
function frequency(value) {
  return `<label>更新频率<select name="minutes">${cadence.map(([n, label]) => `<option value="${n}" ${n === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>`;
}
function addSource(s) {
  const types = ['rss', 'web', 'wechat', 'x'];
  openDialog(
    s ? '编辑订阅' : '添加订阅',
    `${s ? '' : `<label>来源类型<select id="source-type" name="type">${types.map((type) => `<option value="${type}">${sourceNames[type]}</option>`).join('')}</select></label>`}
    <label><span id="value-label">订阅地址</span><input name="value" required maxlength="4096" value="${esc(s?.value)}" ${s ? 'readonly' : ''}></label>
    <div class="hint" id="source-note"></div>
    <label>显示名称<input name="name" maxlength="120" placeholder="可选，默认使用来源名称" value="${esc(s?.name)}"></label>
    ${frequency(s?.minutes ?? 60)}<p class="hint">自动刷新在工作台服务运行时生效。公众号和 X 使用第三方服务，可能消耗额度。</p>`,
    async (payload) => {
      const source = await request(s ? 'subscription' : 'source', {
        ...payload,
        id: s?.id,
        minutes: Number(payload.minutes),
      });
      closeDialog();
      await go('sources');
      if (!s) await refresh(source.id);
      else toast('订阅已更新');
    },
    s ? '保存' : '添加并刷新'
  );
  const change = () => {
    const type = s?.type || $('#source-type').value;
    const social = type === 'wechat' || type === 'x';
    $('#value-label').textContent = {
      rss: 'RSS / Atom 地址',
      web: '网页或文章列表地址',
      x: 'X 账号或搜索条件',
      wechat: '公众号标识或文章链接',
    }[type];
    $('input[name=value]').placeholder = {
      rss: 'https://example.com/feed',
      web: 'https://example.com/news',
      x: '@OpenAI 或关键词',
      wechat: '公众号昵称、原始 ID 或文章链接',
    }[type];
    if (!s) $('select[name=minutes]').value = social ? '0' : '60';
    $('#source-note').textContent =
      social && !state.providers[type]
        ? '请先在「平台连接」配置' + (type === 'wechat' ? '大佳拉' : 'TwitterAPI.io') + ' 密钥。也可以先保存来源。'
        : type === 'web'
          ? '支持公开静态网页，登录页及纯脚本渲染页面可能无法读取。'
          : '';
  };
  if (!s) $('#source-type').onchange = change;
  change();
}
function settings() {
  openDialog(
    '平台连接',
    `<p class="hint">RSS 和公开网页无需密钥。公众号与 X 的密钥仅保存在本次服务的内存中，重启后清除。留空保持不变。</p>
    ${['wechat', 'x'].map((type) => `<label>${type === 'wechat' ? '微信公众号 · 大佳拉' : 'X · TwitterAPI.io'}（${state.providers[type] ? '已配置' : '未配置'}）<input name="${type}" type="password" autocomplete="new-password" placeholder="输入 API Key"></label>`).join('')}
    <div class="info-box"><b>写作模型 · 本机 Codex CLI</b><p>生成选题会发送所列资讯的标题、来源和摘要片段。AI 写作会发送选中的素材、观点和技能。选择本地提纲可离线起稿。</p></div>`,
    async (payload) => {
      for (const [type, key] of Object.entries(payload)) if (key.trim()) await request('configure', { type, key });
      closeDialog();
      await reload();
      if (page === 'sources') drawSources();
      toast('已更新连接设置');
    },
    '保存连接'
  );
}
function suggest() {
  const batch = (picked.size ? [...picked.values()] : data.items).filter((item) => item.type !== 'manual').slice(0, 12);
  if (!batch.length) return toast('请先选择至少一条订阅资讯，推荐会跳过手动录入的内容');
  openDialog(
    '推荐选题',
    `<p class="hint">将${batch.length} 条订阅资讯的来源名、标题和前 400 字交给 Codex，最多推荐 3 个选题，消耗账号额度。已跳过手动录入的内容。</p>
    <div class="refs">${batch.map((it) => `<div>${avatar(it)}<span class="truncate" title="${esc(it.title)}">${esc(it.title)}</span></div>`).join('')}</div>
    <p class="hint">提交后可关闭页面。推荐结果会保存在「选题库」的待选区。</p>`,
    (_, form) => submitJob({ kind: 'ideas', itemIds: batch.map((it) => it.id) }, form),
    '生成选题',
    true
  );
}

function watchJobs(delay = 2000) {
  clearTimeout(jobTimer);
  if (!document.hidden && state.jobs.some((job) => job.status === 'queued' || job.status === 'running')) {
    jobTimer = setTimeout(checkJobs, delay);
  }
}

async function checkJobs() {
  const previous = state;
  try {
    const { jobs } = await request('jobs');
    if (previous !== state) return;
    if (JSON.stringify(jobs) === JSON.stringify(state.jobs)) {
      watchJobs();
      return;
    }
    const next = await request('state');
    if (previous !== state) return;
    applyState(next);
    // 不抢焦点、不跳转，编辑区和已打开的表单始终保留。
    if (modal.open || document.hidden) return;
    const wasActive = (id) => previous.jobs.some((j) => j.id === id && ['queued', 'running'].includes(j.status));
    const failed = next.jobs.find((j) => j.status === 'failed' && wasActive(j.id));
    if (failed) toast('生成失败，可到' + (failed.kind === 'draft' ? '草稿箱' : '选题库') + '查看和重试');
    else if (page !== 'drafts' && next.drafts.some((d) => wasActive(d.id))) toast('新稿已存入草稿箱');
    else if (page !== 'topics' && next.jobs.some((j) => j.status === 'ready' && wasActive(j.id)))
      toast('推荐已就绪，前往选题库挑选');
  } catch (error) {
    console.warn('后台任务状态暂时无法读取', error.name);
    watchJobs(5000);
  }
}

async function submitJob(input, form) {
  form.dataset.requestId ||= crypto.randomUUID();
  const job = await request('jobs', { ...input, requestId: form.dataset.requestId }, AbortSignal.timeout(12000));
  if (form.isConnected && modal.open) closeDialog();
  if (job.status === 'queued' || job.status === 'running') {
    applyState({ ...state, jobs: [job, ...state.jobs.filter((j) => j.id !== job.id)] });
  } else {
    await reload();
  }
  toast(input.kind === 'draft' ? '已提交，成稿会自动存入草稿箱' : '已提交，推荐结果会保存在选题库');
}

async function changeJob(action, id, button) {
  if (button.disabled) return;
  const job = state.jobs.find((j) => j.id === id);
  if (!job) return;
  if (action === 'job-cancel' && job.status === 'ready' && !confirm('移除这组待选建议？已保存的选题会保留。')) return;
  button.disabled = true;
  try {
    await request(action, { id });
    await reload();
    toast(
      action === 'job-retry'
        ? '已重新提交'
        : job.status === 'ready' || job.status === 'failed'
          ? '已移除'
          : '已取消生成'
    );
  } finally {
    button.disabled = false;
  }
}
function manual() {
  openDialog(
    '录入素材',
    `<label>标题<input name="title" required maxlength="1000" placeholder="为这条素材起个名字"></label>
    <label>正文或摘录<textarea name="summary" rows="7" maxlength="30000" placeholder="粘贴文章片段、采访记录或自己的想法"></textarea></label>
    <label>原文链接<input type="url" name="url" placeholder="可选"></label><label>作者<input name="author" maxlength="200" placeholder="可选"></label>`,
    async (payload) => {
      const item = await request('item', payload);
      closeDialog();
      await go('feed', '', null, item.id);
      toast('素材已保存');
    },
    '保存素材'
  );
}
function drawSources() {
  header('订阅管理', btn('config', '平台连接', 'settings') + btn('add-source', '添加订阅', 'plus', 'primary'));
  $page.innerHTML = `<section class="workspace"><div class="sub-title">已添加 ${state.sources.length} 个来源</div>
    <div class="rows">${
      state.sources
        .map(
          (s) => `<div class="record">
      ${avatar(s)}<div class="record-body"><button class="plain-title" data-action="source" data-id="${s.id}">${esc(s.name)}</button>
        <p>${sourceNames[s.type]} · ${esc(s.value)}</p>
        <small>${s.enabled ? cadence.find(([n]) => n === s.minutes)?.[1] : '已暂停'} · 已收录 ${s.count} 条 · ${s.checkedAt ? '上次刷新 ' + time(s.checkedAt) : '尚未刷新'}</small>
        ${s.error ? `<p class="danger">${esc(s.error)}</p>` : ''}</div>
      <div class="actions">${tool('sync-one', '刷新订阅', 'refresh', s.id, state.syncing.includes(s.id) ? 'spinning' : '')}
      ${tool('toggle', s.enabled ? '暂停' : '启用', s.enabled ? 'player-pause' : 'player-play', s.id)}${tool('edit-source', '编辑', 'pencil', s.id)}${tool('remove', '取消订阅', 'trash', s.id)}</div>
    </div>`
        )
        .join('') ||
      empty('rss', '暂时没有订阅', '可以加入公众号、X 账号、RSS 或网页。', btn('add-source', '添加订阅', 'plus'))
    }</div></section>`;
}

function applyState(next, navigating = false) {
  state = next;
  watchJobs();
  sidebar();
  if (!navigating && (page === 'topics' || page === 'drafts')) editor.view(page, null, { header, empty });
  clearTimeout(syncTimer);
  if (state.syncing.length) syncTimer = setTimeout(checkSync, 1800);
}
async function reload() {
  applyState(await request('state'));
}
async function checkSync() {
  try {
    await reload();
    if (page === 'sources') drawSources();
    if (page === 'feed' && !syncing && !query && filter === 'all' && data.items.length <= 30 && !modal.open) {
      await loadFeed();
    }
  } catch (err) {
    toast('后台同步状态读取失败，请稍后刷新。' + err.message);
  }
}
async function go(next, source = '', draft = null, focusId = '') {
  if (!editor.canLeave()) return;
  const nav = ++navigationId;
  const nextState = await request('state');
  if (nav !== navigationId) return;
  clearTimeout(pendingSearch);
  ++sequence;
  document.body.classList.remove('menu-open', 'detail-open');
  if (next === 'feed') {
    sourceId = source;
    filter = 'all';
    query = '';
    selectedId = focusId;
  }
  page = next;
  editor.reset();
  applyState(nextState, true);
  $page.scrollTop = 0;
  if (next === 'feed') {
    showFeed();
    await loadFeed();
  } else if (next === 'sources') drawSources();
  else editor.view(next, draft, { header, empty });
}
async function refresh(id) {
  if (syncing) return;
  syncing = true;
  const action = $('[data-action="refresh"]');
  if (action) {
    action.disabled = true;
    action.classList.add('spinning');
  }
  try {
    const result = await request('refresh', { id: id || undefined });
    await reload();
    toast(
      `新增 ${result.added} 条资讯` +
        (result.updated ? '，更新 ' + result.updated + ' 条' : '') +
        (result.errors.length ? `，${result.errors.length} 个来源刷新失败` : '')
    );
    if (page === 'feed') {
      showFeed();
      await loadFeed();
    }
    if (page === 'sources') drawSources();
  } finally {
    syncing = false;
    const button = $('[data-action="refresh"]');
    if (button) {
      button.disabled = false;
      button.classList.remove('spinning');
      button.innerHTML = i('refresh', 17) + '刷新资讯';
    }
  }
}
// 已读项从未读列表移除后，右侧仍可收藏、选取、创作。
const itemById = (id) => data.items.find((it) => it.id === id) || (reading?.id === id ? reading : null);
async function act(button) {
  const { action, id } = button.dataset;
  const item = itemById(id);
  const source = state.sources.find((s) => s.id === id);
  switch (action) {
    case 'job-cancel':
    case 'job-retry':
      return changeJob(action, id, button);
    case 'menu':
      document.body.classList.add('menu-open');
      break;
    case 'close-menu':
      document.body.classList.remove('menu-open');
      break;
    case 'close':
      closeDialog();
      break;
    case 'go':
      return go(id);
    case 'source':
      return go('feed', id);
    case 'manual':
      return manual();
    case 'ideas':
      return suggest();
    case 'add-source':
      return addSource();
    case 'config':
      return settings();
    case 'refresh':
      return refresh(sourceId);
    case 'sync-one':
      return refresh(id);
    case 'edit-source':
      return addSource(source);
    case 'toggle':
      await request('subscription', { id, enabled: !source.enabled });
      return go('sources');
    case 'remove':
      if (confirm('取消订阅「' + source.name + '」？已收录素材会保留。')) {
        await request('subscription', { id, remove: true });
        return go('sources');
      }
      break;
    case 'filter':
      filter = id;
      selectedId = '';
      return loadFeed();
    case 'more':
      return loadFeed(true);
    case 'back-list':
      document.body.classList.remove('detail-open');
      break;
    case 'read':
      selectedId = id;
      document.body.classList.add('detail-open');
      drawReader();
      if (!item.read) {
        await request('mark', { id, read: true });
        if (item.read || !data.items.includes(item)) return;
        item.read = 1;
        if (filter === 'unread') {
          if (selectedId === id) reading = item;
          data.items = data.items.filter((it) => it.id !== id);
          data.total--;
          if (!data.items.length && data.total) await loadFeed(true);
        }
        state.counts.unread = Math.max(0, state.counts.unread - 1);
        sidebar();
      }
      if (page === 'feed') drawList();
      break;
    case 'bookmark':
      await request('mark', { id, saved: !item.saved });
      item.saved = Number(!item.saved);
      if (filter === 'saved' && !item.saved) {
        data.items = data.items.filter((it) => it.id !== id);
        data.total--;
        if (selectedId === id) selectedId = data.items[0]?.id || '';
      }
      if (page === 'feed') {
        drawList();
        drawReader();
      }
      break;
    case 'pick':
      if (picked.has(id)) picked.delete(id);
      else if (picked.size < 12) picked.set(id, item);
      else return toast('每次最多选择 12 条素材');
      drawList();
      drawReader();
      break;
    case 'clear':
      picked.clear();
      drawList();
      drawReader();
      break;
    case 'single-topic':
      return editor.topicForm([item]);
    case 'pool':
      return editor.topicForm([...picked.values()]);
    case 'write':
      return editor.compose([item]);
    case 'write-many':
      return editor.compose([...picked.values()]);
    case 'compose':
      return editor.compose([]);
    default:
      return editor.action(action, id, button);
  }
}
document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-action]');
  if (!button || button.disabled || !state) return;
  act(button).catch((err) => toast(err.message));
});
document.addEventListener('input', (e) => {
  if (e.target.id !== 'query') return;
  query = e.target.value;
  selectedId = '';
  clearTimeout(pendingSearch);
  pendingSearch = setTimeout(() => loadFeed().catch((err) => toast(err.message)), 220);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modal.open) document.body.classList.remove('menu-open', 'detail-open');
});
document.addEventListener('visibilitychange', () => {
  if (state && !document.hidden) checkJobs();
});
window.addEventListener('beforeunload', (event) => {
  if (editor.dirty()) {
    event.preventDefault();
    event.returnValue = '';
  }
});
try {
  await go('feed');
} catch (err) {
  $page.textContent = '加载失败，请重新启动工作台后刷新。' + err.message;
}
