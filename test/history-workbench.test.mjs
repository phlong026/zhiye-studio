import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Store } from '../server/platform/core/store.mjs';
import { handleContentRoutes } from '../server/platform/http/routes/content-routes.mjs';
import { state } from '../public/src/core/state.js';
import loadCalendar from '../public/src/views/calendar.js';
import loadOverview from '../public/src/views/dashboard.js';
import { refreshRecordShell } from '../public/src/views/record-shell.js';
import loadSubscriptions from '../public/src/views/subscriptions.js';
import { readStyles } from './style-fixture.mjs';

const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function contentFixture(t) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const article = (date, updatedAt) => {
    const batch = store.createBatch({ date, title: date });
    const doc = store.saveDocument({ batchId: batch.id, kind: 'final', title: date + ' 终稿', content: '正文' });
    store.db.prepare('UPDATE documents SET updated_at=? WHERE id=?').run(updatedAt, doc.id);
    return doc;
  };
  async function get(url) {
    const { pathname, searchParams } = new URL(url, 'http://localhost');
    let data;
    const handled = await handleContentRoutes({
      store, pathname, searchParams, request: { method: 'GET' },
      json(_, status, body) { assert.equal(status, 200); data = body; },
    });
    assert.equal(handled, true, url);
    return data;
  }
  return { store, article, get };
}

function setTimezone(t, zone) {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}

// Only supply the page's inputs and output containers. View modules bind their own events
// and render through the same request / response parsing as the workbench.
function page(t, get) {
  function element() {
    const listeners = {};
    return {
      value: '', innerHTML: '',
      addEventListener(type, handler) { (listeners[type] ??= []).push(handler); },
      emit(type, target) { for (const handler of listeners[type] || []) handler({ target }); },
      replaceChildren() { this.innerHTML = ''; },
    };
  }
  const nodes = new Map(Array.from(index.matchAll(/\sid="([^"]+)"/g), ([, id]) => ['#' + id, element()]));
  const find = selector => nodes.get(selector);
  const initial = { ...state };
  globalThis.document = {
    ...element(), querySelector: find, getElementById: id => find('#' + id), querySelectorAll: () => [],
  };
  t.mock.method(globalThis, 'fetch', async url => Response.json(await get(url)));
  t.after(() => {
    delete globalThis.document;
    for (const key of Object.keys(state)) if (!(key in initial)) delete state[key];
    Object.assign(state, initial);
  });
  return nodes;
}

test('文章周筛选按本地批次日期跨年，ISO 第 53 周和次年第 1 周首尾都不串周', async t => {
  setTimezone(t, 'Asia/Shanghai');
  const { article, get } = contentFixture(t);
  for (const date of ['2020-12-27', '2020-12-28', '2021-01-03', '2021-01-04', '2021-01-10', '2021-01-11']) {
    article(date, '2021-03-15T00:00:00Z');
  }
  const dates = async week => (await get('/api/articles?week=' + week)).map(d => d.batch_date).sort();
  assert.deepEqual(await dates('2020-W53'), ['2020-12-28', '2021-01-03']);
  assert.deepEqual(await dates('2021-W01'), ['2021-01-04', '2021-01-10']);
  assert.deepEqual(await dates('2021-W11'), [], '统一编辑终稿不会改变所属周');
});

test('文章统计的本周、本月只计入相应批次，修改旧终稿不增加当期数量', async t => {
  const { store, article, get } = contentFixture(t);
  // Use the same SQLite clock as the route. Moving 14 days within the month always changes weeks.
  const { today, otherWeek } = store.db.prepare(`SELECT date('now') AS today,
    date('now', CASE WHEN strftime('%d','now') <= '14' THEN '+14 days' ELSE '-14 days' END) AS otherWeek`).get();
  article(today, '2001-03-20T12:00:00Z');
  article(otherWeek, '2001-03-20T12:00:00Z');
  let stats = await get('/api/articles/stats');
  assert.deepEqual([stats.totalFinal, stats.thisWeek, stats.thisMonth], [2, 1, 2]);
  article('2001-03-20', today + 'T12:00:00Z');
  stats = await get('/api/articles/stats');
  assert.deepEqual([stats.totalFinal, stats.thisWeek, stats.thisMonth], [3, 1, 2]);
});

test('月历在 UTC 已跨年时仍加载本地月份，网格和时间线均按批次日分组并支持跨年翻页', async t => {
  setTimezone(t, 'America/Los_Angeles');
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2021-01-01T01:30:00Z') });
  const { article, get } = contentFixture(t);
  const december = article('2020-12-01', '2021-01-09T12:00:00Z');
  const january = article('2021-01-02', '2020-12-20T12:00:00Z');
  const nodes = page(t, get);
  nodes.set('#view-calendar .calendar-scroll', {});
  await loadCalendar();
  const grid = nodes.get('#cal-grid');
  const list = nodes.get('#cal-list');
  assert.equal(nodes.get('#cal-month-label').textContent, '2020-12');
  assert.equal(nodes.get('#cal-count').textContent, '共 1 项 · 文章 1 · 图文 0');
  assert.equal(grid.innerHTML.split('class="cal-date-label"').length - 1, 31);
  const first = grid.innerHTML.split('class="cal-date-label"')[1];
  assert.ok(first.startsWith('>1</div>') && first.includes(`data-cal-article="${december.id}"`));
  assert.match(grid.innerHTML, /cal-cell is-today"><div class="cal-date-label">31 /);
  assert.match(list.innerHTML, /datetime="2020-12-01"[\s\S]*2020-12-01 终稿/);
  assert.doesNotMatch(list.innerHTML, /2021-01-02 终稿/);
  document.emit('click', { closest: selector => selector === '[data-cal-month-next]' });
  await setImmediate();
  assert.equal(nodes.get('#cal-month-label').textContent, '2021-01');
  assert.ok(list.innerHTML.includes(`data-cal-article="${january.id}"`));
  assert.doesNotMatch(grid.innerHTML, /2020-12-01 终稿/);
});

test('点击月历文章打开文档正文，图文则打开产物预览并保留原件链接', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 14, 12).getTime() });
  const { store, article, get } = contentFixture(t);
  const doc = article('2026-01-14', '2026-03-09T12:00:00Z');
  store.addHotspots(doc.batch_id, 'rsshub', [{ title: '图文', url: 'https://example.org/item' }]);
  const [hotspot] = store.getBatch(doc.batch_id).hotspots;
  const [candidate] = store.addCandidates(doc.batch_id, [hotspot.id]);
  store.upsertArtifact({
    batchId: doc.batch_id, candidateId: candidate.id, track: 'social_cards', kind: '图文设计 HTML',
    name: 'my-design.html', path: 'my-design.html', size: 100, modifiedAt: '2026-02-09T12:00:00Z',
  });
  const [artifact] = store.listArtifacts({ batchId: doc.batch_id });
  const nodes = page(t, get);
  nodes.set('#view-calendar .calendar-scroll', {});
  const dialog = nodes.get('#artifact-dialog');
  const frame = { addEventListener() {} };
  const controls = { iframe: frame, '.preview-status': {}, '.preview-close': { focus() {} } };
  dialog.querySelector = selector => controls[selector];
  dialog.showModal = () => { dialog.open = true; };
  const { default: loadPreviewCalendar } = await import('../public/src/views/calendar.js?preview');
  await loadPreviewCalendar();
  const buttons = nodes.get('#cal-grid').innerHTML.matchAll(/data-cal-(article|social)="(\d+)"/g);
  const destinations = [];
  for (const [, kind, id] of buttons) {
    const dataset = kind === 'article' ? { calArticle: id } : { calSocial: id };
    document.emit('click', { closest: selector => selector === `[data-cal-${kind}]` ? { dataset } : null });
    assert.equal(dialog.open, true);
    destinations.push([frame.src, nodes.get('#artifact-open-original').href]);
    dialog.open = false;
  }
  assert.deepEqual(destinations, [
    [`/api/documents/${doc.id}/content`, `/api/documents/${doc.id}/content`],
    [`/api/artifacts/${artifact.id}/preview`, `/api/artifacts/${artifact.id}/content`],
  ]);
});

test('月历表头和周行定义七个等宽列，长标题可收缩且不撑开日期格', () => {
  const css = readStyles();
  assert.match(css, /\.cal-header-row\s*\{[^}]*grid-template-columns:\s*repeat\(7,\s*1fr\)/);
  assert.match(css, /\.cal-week-row\s*\{[^}]*grid-template-columns:\s*repeat\(7,\s*1fr\)/);
  assert.match(css, /\.cal-cell\s*\{[^}]*min-width:\s*0;/);
  assert.match(css, /\.cal-article\s*\{[^}]*max-width:\s*100%;[^}]*box-sizing:\s*border-box;/);
  assert.match(css, /\.cal-article \.inline-button\s*\{[^}]*min-width:\s*0;[^}]*text-overflow:\s*ellipsis;/);
});

test('订阅台账独立绘制一组健康点阵，按状态限量且筛选后不重复、不计暂停源', async t => {
  const { store } = contentFixture(t);
  const sources = store.repositories.collectionSources;
  function source(label, status, enabled = true) {
    const key = 'https://example.org/' + encodeURIComponent(label);
    const row = sources.upsert({ sourceKey: key, sourceType: 'direct', pluginId: 'feed-collector', label, enabled });
    if (status) sources.updateTest(row.id, { status, error: status === 'failed' ? '连接超时' : '' });
  }
  for (let i = 0; i < 51; i++) source('已采集' + i, 'success');
  source('异常源', 'failed');
  source('新来源');
  source('暂停源', 'failed', false);
  const nodes = page(t, url => {
    if (url === '/api/collection-sources') return { items: sources.list() };
    if (url === '/api/collector-plugins') return { items: [] };
    if (url === '/api/radar/sources') return { sources: [] };
    assert.fail(url);
  });
  nodes.get('#radar-source-load-status').querySelector = () => ({});
  const writes = [];
  Object.defineProperty(nodes.get('#subscription-health'), 'innerHTML', { set: value => writes.push(value) });
  await loadSubscriptions();
  const summary = nodes.get('#subscription-summary').innerHTML;
  assert.deepEqual([...summary.matchAll(/<strong>(\d+)<\/strong>/g)].map(m => Number(m[1])), [54, 51, 1, 1]);
  assert.doesNotMatch(summary, /health-dots/);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].match(/class="health-dots"/g).length, 1);
  assert.equal(writes[0].match(/class="health-dot ok" title="51 个来源：success"/g).length, 50);
  assert.equal(writes[0].match(/class="health-dot bad"/g).length, 1);
  assert.equal(writes[0].match(/class="health-dot idle"/g).length, 1);
  const list = nodes.get('#subscription-list');
  assert.match(list.innerHTML, /subscription-row health-ok /);
  assert.match(list.innerHTML, /subscription-row health-idle disabled/);
  const filter = nodes.get('#source-status-filter');
  filter.value = 'failed';
  filter.emit('change', filter);
  assert.equal(nodes.get('#source-filter-count').textContent, '显示 1 / 54');
  assert.match(list.innerHTML, /subscription-row health-bad [\s\S]*异常源[\s\S]*连接超时/);
  assert.doesNotMatch(list.innerHTML, /暂停源|已采集|新来源/);
  assert.deepEqual(writes, [writes[0], writes[0]], '筛选只改变列表，点阵仍按全部来源聚合');
});

test('健康点阵紧随无底部外边距的订阅概览独立排布，列表行保留三种状态色条', () => {
  const css = readStyles();
  assert.match(index, /id="subscription-summary"><\/div>\s*<div class="source-health-dots" id="subscription-health">/);
  assert.match(css, /\.source-register-summary\s*\{[^}]*margin-bottom:\s*0;/);
  assert.match(css, /\.health-ok\s*\{[^}]*box-shadow:inset 4px 0 var\(--success\)/);
  assert.match(css, /\.health-bad\s*\{[^}]*box-shadow:inset 4px 0 var\(--red\)/);
  assert.match(css, /\.health-idle\s*\{[^}]*box-shadow:inset 4px 0 var\(--production-health-dot-idle-surface\)/);
});

test('旧顶栏选择器在基础样式中始终隐藏，初始页面不显示记录工作区', () => {
  const css = readFileSync(new URL('../public/assets/styles/common.css', import.meta.url), 'utf8');
  assert.match(index, /<link rel="stylesheet"[^>]*href="\/assets\/styles\/common.css/);
  assert.match(index, /<select id="batch-switcher" class="batch-switcher"/);
  assert.match(css, /#batch-switcher\s*\{\s*display:\s*none\s*!important;/);
  assert.match(index, /<section id="record-shell"[^>]*hidden>/);
});

test('创作中心切换早报和普通记录会刷新总览及选中项，全部记录和日历不显示切换菜单', async t => {
  const { store } = contentFixture(t);
  const regular = store.createBatch({ date: '2026-12-28', title: '普通创作记录', note: '本条记录的备注' });
  const batches = [
    regular,
    { id: 'old', batch_type: 'daily', batch_date: '2026-12-29', title: '上一期' },
    { id: 'new', batch_type: 'daily', batch_date: '2026-12-30', title: '本期' },
  ];
  const nodes = page(t, url => {
    if (url === '/api/batches?limit=500&includeDaily=1') return batches;
    if (url === '/api/models') return { providers: [] };
    if (url === '/api/collection-capabilities') return { items: [] };
    if (url === `/api/batches/${regular.id}`) return store.getBatch(regular.id);
    const { pathname, searchParams } = new URL(url, 'http://localhost');
    if (pathname === '/api/daily') {
      const id = searchParams.get('batchId');
      return { documents: [{ kind: 'daily-final', title: '终稿-' + id, content: '正文-' + id }] };
    }
    if (pathname.startsWith('/api/batches/')) return [];
    assert.fail(url);
  });
  document.body = { classList: { add() {}, remove() {}, toggle() {} } };
  globalThis.location = { hash: '#dashboard/record/new' };
  globalThis.window = { __activeView: 'dashboard', go: t.mock.fn() };
  t.after(() => { delete globalThis.location; delete globalThis.window; });
  const shell = nodes.get('#record-shell');
  const detail = nodes.get('#record-detail');
  nodes.set('#view-dashboard.active', nodes.get('#view-dashboard'));
  detail.querySelector = () => null;
  detail.querySelectorAll = () => [];
  await loadOverview();
  await refreshRecordShell('dashboard', location.hash.slice(1));
  assert.equal(shell.hidden, false);
  assert.match(shell.innerHTML, /id="record-shell-select"[\s\S]*value="new" selected[\s\S]*value="old"/);
  assert.match(detail.innerHTML, /终稿-new/);
  shell.emit('change', { id: 'record-shell-select', value: 'old' });
  assert.equal(state.activeBatchId, 'old');
  assert.deepEqual(window.go.mock.calls.map(call => call.arguments), [['dashboard/record/old']]);
  location.hash = '#' + window.go.mock.calls[0].arguments[0];
  await loadOverview();
  await refreshRecordShell('dashboard', location.hash.slice(1));
  assert.match(shell.innerHTML, /value="old" selected/);
  assert.doesNotMatch(shell.innerHTML, /value="new" selected/);
  assert.match(detail.innerHTML, /终稿-old[\s\S]*正文-old/);
  assert.doesNotMatch(detail.innerHTML, /终稿-new|正文-new/);
  shell.emit('change', { id: 'record-shell-select', value: regular.id });
  await setImmediate();
  assert.equal(state.activeBatchId, regular.id);
  assert.equal(window.go.mock.callCount(), 2);
  const [route] = window.go.mock.calls[1].arguments;
  assert.equal(route, 'dashboard/record/' + regular.id);
  location.hash = '#' + route;
  await loadOverview();
  await refreshRecordShell('dashboard', route);
  assert.ok(shell.innerHTML.includes(`value="${regular.id}" selected`));
  assert.match(detail.innerHTML, /普通创作记录[\s\S]*本条记录的备注/);
  assert.doesNotMatch(detail.innerHTML, /终稿-old|正文-old/);
  await refreshRecordShell('batches');
  assert.match(shell.innerHTML, /全部记录/);
  assert.doesNotMatch(shell.innerHTML, /record-shell-select/);
  await refreshRecordShell('calendar');
  assert.equal(shell.hidden, true);
  assert.equal(shell.innerHTML, '');
});
