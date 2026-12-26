import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { RUN_TRACE_POLL_INTERVAL_MS } from '../public/src/core/constants.js';
import { state } from '../public/src/core/state.js';

function page(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) {
      const attributes = new Map();
      const classes = new Set();
      nodes.set(id, Object.assign(new EventTarget(), {
        value: '', dataset: {}, innerHTML: '', scrollTop: 0,
        classList: {
          add: (...names) => names.forEach(name => classes.add(name)),
          remove: (...names) => names.forEach(name => classes.delete(name)),
          contains: name => classes.has(name),
        },
        setAttribute: (key, value) => attributes.set(key, value),
        getAttribute: key => attributes.get(key),
        querySelectorAll: () => [],
        querySelector: () => null,
        replaceChildren() { this.innerHTML = ''; },
        insertAdjacentHTML(_position, html) { this.innerHTML += html; },
      }));
    }
    return nodes.get(id);
  }
  const globals = {
    window: { innerHeight: 900 },
    document: Object.assign(new EventTarget(), {
      body: node('body'), getElementById: node, querySelectorAll: () => [],
      querySelector: selector => selector.startsWith('#') && !selector.includes(' ')
        ? node(selector.slice(1)) : nodes.get(selector) || null,
    }),
    requestAnimationFrame: callback => callback(),
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = globalThis[key];
    globalThis[key] = value;
    t.after(() => {
      if (previous === undefined) delete globalThis[key];
      else globalThis[key] = previous;
    });
  }
  return node;
}

function snapshot(id, status = 'running', step = 1) {
  const runs = [{ id, status, entry_point: id, started_at: '2026-12-01T10:00:00Z' }];
  const events = Array.from({ length: step }, (_, i) => ({
    id: i + 1, agent_run_id: id, event: { type: 'stage.progress', message: id + ' 的第 ' + (i + 1) + ' 步' },
  }));
  return Response.json({ runs, events });
}

async function traces(t, respond, savedHeight) {
  const node = page(t);
  const props = new Map();
  const overview = node('run-trace-overview');
  overview.style = { setProperty: (key, value) => props.set(key, value) };
  const height = () => props.get('--run-trace-overview-height');
  overview.getBoundingClientRect = () => ({ height: height() ? parseInt(height(), 10) : 200 });
  const storage = new Map();
  const key = 'write-assistant.run-trace-overview-height';
  if (savedHeight !== undefined) storage.set(key, savedHeight);
  window.localStorage = { getItem: k => storage.get(k), setItem: (k, value) => storage.set(k, value) };
  const dialog = node('run-trace-dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event('close')); };
  const live = node('#run-trace-dialog .run-trace-live');
  const content = node('run-trace-content');
  const waterfall = node('.run-trace-waterfall-list');
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const [, , , id, part] = new URL(url, 'http://localhost').pathname.split('/');
    calls.push({ id, part, cache: options.cache });
    return part ? Response.json({}) : respond(id);
  });
  const { openRunTrace: open } = await import('../public/src/views/logs.js?' + encodeURIComponent(t.name));
  const tick = async () => { t.mock.timers.tick(RUN_TRACE_POLL_INTERVAL_MS); await setImmediate(); };
  return { node, open, tick, live, content, waterfall, calls, height, saved: () => storage.get(key) };
}

test('切换运行详情后，先前任务迟到的请求失败不能覆盖新任务内容或状态', async t => {
  const pending = Promise.withResolvers();
  const { open, live, content } = await traces(t, id => id === 'A' ? pending.promise : snapshot(id, 'completed'));
  const first = open('A');
  await open('B');
  assert.ok(content.innerHTML.includes('B 的第 1 步'));
  const status = live.innerHTML;
  pending.resolve(Response.json({ error: '旧任务超时' }, { status: 504 }));
  await first;
  assert.ok(content.innerHTML.includes('B 的第 1 步'), content.innerHTML.slice(0, 90));
  assert.equal(live.innerHTML, status);
});

test('同一运行关闭重开后，首次打开的旧结果不能回滚新快照或重启轮询', async t => {
  const stale = Promise.withResolvers();
  let first = true;
  const { node, open, tick, calls, content } = await traces(t, id => {
    if (first) { first = false; return stale.promise; }
    return snapshot(id, 'completed', 2);
  });
  const opening = open('A');
  node('close-run-trace').dispatchEvent(new Event('click'));
  await open('A');
  assert.ok(content.innerHTML.includes('A 的第 2 步'));
  stale.resolve(snapshot('A', 'running', 1));
  await opening;
  assert.ok(content.innerHTML.includes('A 的第 2 步'));
  const count = calls.length;
  await tick();
  assert.equal(calls.length, count);
});

test('旧轮询失败不改写新任务的完成状态，关窗和任务结束后不再请求', async t => {
  const pending = Promise.withResolvers();
  let reads = 0;
  const { node, open, tick, live, calls, content } = await traces(t, id => {
    if (id === 'A' && ++reads === 2) return pending.promise;
    return snapshot(id, id === 'B' ? 'completed' : 'running');
  });
  await open('A');
  await tick();
  assert.equal(reads, 2);
  await open('B');
  const status = live.innerHTML;
  assert.ok(status.includes('已完成'));
  pending.resolve(Response.json({ error: '旧轮询失败' }, { status: 503 }));
  await setImmediate();
  assert.equal(live.innerHTML, status);
  assert.ok(content.innerHTML.includes('B 的第 1 步'));
  await open('C');
  node('close-run-trace').dispatchEvent(new Event('click'));
  const count = calls.length;
  await tick();
  assert.equal(calls.length, count);
  assert.equal(document.body.classList.contains('run-trace-open'), false);
});

test('运行事件和瀑布图独立跟尾，距底部 32 像素跟随而 33 像素保留阅读位置', async t => {
  let step = 1;
  const { open, tick, content, waterfall, calls, live } = await traces(t, id =>
    snapshot(id, step === 3 ? 'completed' : 'running', step));
  for (const area of [content, waterfall]) {
    area.scrollHeight = 1000;
    area.clientHeight = 200;
    let position = 0;
    Object.defineProperty(area, 'scrollTop', {
      get: () => position,
      set(value) { position = Math.min(value, area.scrollHeight - area.clientHeight); },
    });
  }
  await open('A');
  assert.deepEqual([content.scrollTop, waterfall.scrollTop], [800, 800]);
  content.scrollTop = 768;
  waterfall.scrollTop = 767;
  step = 2;
  await tick();
  assert.ok(content.innerHTML.includes('A 的第 2 步'));
  assert.deepEqual([content.scrollTop, waterfall.scrollTop], [800, 767]);
  content.scrollTop = 237;
  waterfall.scrollTop = 790;
  step = 3;
  await tick();
  assert.deepEqual([content.scrollTop, waterfall.scrollTop], [237, 800]);
  assert.ok(content.innerHTML.includes('A 的第 3 步'));
  assert.ok(live.innerHTML.includes('已完成'));
  assert.deepEqual(calls.map(call => call.part), [
    undefined, 'metrics', 'input', 'replay', undefined, 'metrics', 'input', undefined, 'metrics', 'input',
  ]);
  assert.ok(calls.every(call => call.cache === 'no-store'));
  await tick();
  assert.equal(calls.length, 10);
});

test('运行概览拖动时按位移改变高度，结束后才保存，键盘操作受视口上下限约束', async t => {
  const { node, open, height, saved } = await traces(t, id => snapshot(id, 'completed'), '350');
  await open('A');
  const splitter = node('run-trace-resizer');
  const send = (type, data) => splitter.dispatchEvent(Object.assign(new Event(type), data));
  assert.equal(height(), '350px');
  assert.ok(node('run-trace-overview').innerHTML.includes('run-trace-waterfall-list'));
  send('pointerdown', { button: 0, clientY: 120, pointerId: 7 });
  send('pointermove', { clientY: 230, pointerId: 7 });
  assert.equal(height(), '460px');
  assert.equal(saved(), '350');
  assert.equal(document.body.classList.contains('run-trace-resizing'), true);
  send('pointerup', { pointerId: 7 });
  assert.equal(saved(), '460');
  assert.equal(document.body.classList.contains('run-trace-resizing'), false);
  send('pointermove', { clientY: 120, pointerId: 7 });
  assert.equal(height(), '460px');
  send('keydown', { key: 'ArrowUp' });
  assert.equal(height(), '436px');
  window.innerHeight = 560;
  send('keydown', { key: 'End' });
  assert.equal(height(), '370px');
  assert.equal(splitter.getAttribute('aria-valuemax'), '370');
  send('keydown', { key: 'Home' });
  assert.equal(height(), '0px');
  send('keydown', { key: 'PageDown' });
  assert.equal(splitter.getAttribute('aria-valuenow'), '96');
  assert.equal(saved(), '96');
});

async function subscriptions(t) {
  const node = page(t);
  const previous = { ...state };
  t.after(() => {
    for (const key of Object.keys(state)) if (!(key in previous)) delete state[key];
    Object.assign(state, previous);
  });
  const api = { sources: [], radar: [], posts: [], submit: () => Response.json({}) };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/security/session') return Response.json({ csrfToken: 'fixture' });
    if (url === '/api/collector-plugins') return Response.json({ items: [] });
    if (url === '/api/collection-sources') return Response.json({ items: api.sources });
    if (url === '/api/radar/sources') return Response.json({ sources: api.radar });
    if (url === '/api/subscriptions' && options.method === 'POST') {
      api.posts.push(JSON.parse(options.body));
      return api.submit();
    }
    assert.fail('未预期的订阅请求 ' + url);
  });
  node('radar-source-load-status').querySelector = () => node('load-message');
  node('subscription-kind').value = 'direct';
  const filter = node('source-type-filter');
  // 原生 select 替换所有 option 时，默认选中新的首项。
  let options = '';
  Object.defineProperty(filter, 'innerHTML', {
    get: () => options,
    set(html) { options = html; filter.value = 'all'; },
  });
  const { default: load } = await import('../public/src/views/subscriptions.js?' + encodeURIComponent(t.name));
  const counts = () => [...node('subscription-summary').innerHTML.matchAll(/<strong>(\d+)<\/strong>/g)].map(m => Number(m[1]));
  const dots = () => {
    const html = node('subscription-health').innerHTML;
    assert.equal(html.split('class="health-dots"').length - 1, 1);
    return ['ok', 'bad', 'idle'].map(kind => html.split('class="health-dot ' + kind + '"').length - 1);
  };
  return { api, node, load, filter, counts, dots };
}

function source(id, status, sourceType = 'direct') {
  return { id, source_key: 'feed-' + id, source_type: sourceType, label: '来源' + id,
    enabled: status !== 'disabled', last_test_status: status === 'disabled' ? 'failed' : status };
}

test('订阅重新加载时保留仍有效的类型，最后一个同类来源消失时回到全部', async t => {
  const { node, api, load, filter } = await subscriptions(t);
  api.sources = [source(1, 'success'), source(2, 'failed', 'rsshub')];
  await load();
  filter.value = 'rsshub';
  filter.dispatchEvent(new Event('change'));
  assert.equal(node('source-filter-count').textContent, '显示 1 / 2');
  api.sources.push(source(3, 'success', 'paper'));
  await load();
  assert.equal(filter.value, 'rsshub');
  assert.ok(filter.innerHTML.includes('value="paper"'));
  assert.ok(node('subscription-list').innerHTML.includes('来源2'));
  assert.ok(!node('subscription-list').innerHTML.includes('来源3'));
  api.sources.splice(1, 1);
  await load();
  assert.ok(!filter.innerHTML.includes('value="rsshub"'));
  assert.equal(filter.value, 'all');
  assert.equal(node('source-filter-count').textContent, '共 2 个来源');
  assert.ok(node('subscription-list').innerHTML.includes('来源3'));
});

test('订阅表单异步提交失败保留输入，重试成功后只重置一次并刷新来源和类型', async t => {
  const { api, load, node, filter, counts } = await subscriptions(t);
  await load();
  await load();
  const form = node('subscription-form');
  const input = node('subscription-value');
  const url = 'https://example.org/feed.xml';
  input.value = ' ' + url + ' ';
  node('subscription-label').value = '订阅名称';
  node('source-search').value = '原筛选';
  let resets = 0;
  form.reset = () => { resets++; input.value = ''; };
  const submit = async () => {
    const event = new Event('submit', { cancelable: true });
    form.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.currentTarget, null);
    await setImmediate();
  };
  const failure = Promise.withResolvers();
  api.submit = () => failure.promise;
  await submit();
  assert.equal(resets, 0);
  assert.deepEqual(api.posts, [{ kind: 'direct', label: '订阅名称', value: url }]);
  failure.resolve(Response.json({ error: '暂时不可用' }, { status: 503 }));
  await setImmediate();
  assert.equal(node('toast').textContent, '暂时不可用');
  assert.equal(input.value.trim(), url);
  assert.equal(node('source-search').value, '原筛选');
  assert.equal(resets, 0);

  const success = Promise.withResolvers();
  api.submit = () => success.promise;
  await submit();
  assert.equal(api.posts.length, 2);
  assert.deepEqual(api.posts[1], api.posts[0]);
  assert.equal(resets, 0);
  api.sources = [source(1, 'success')];
  success.resolve(Response.json({ id: 1 }));
  await setImmediate();
  assert.equal(resets, 1);
  assert.equal(input.value, '');
  assert.equal(node('source-search').value, '');
  assert.equal(filter.value, 'all');
  assert.ok(filter.innerHTML.includes('value="direct"'));
  assert.deepEqual(counts(), [1, 1, 0, 0]);
  assert.equal(node('toast').textContent, '采集源已添加');
});

test('连续进入订阅页时状态由失败到暂停再恢复，点阵、列表和概览同步且不重复', async t => {
  const { node, api, load, counts, dots } = await subscriptions(t);
  for (const [status, summary, expected, rowClass] of [
    ['failed', [1, 0, 1, 0], [0, 1, 0], 'health-bad'],
    ['disabled', [1, 0, 0, 1], [0, 0, 0], 'health-idle disabled'],
    ['success', [1, 1, 0, 0], [1, 0, 0], 'health-ok'],
  ]) {
    api.sources = [source(9, status)];
    api.radar = [{ key: 'feed-9', type: 'direct', name: '同一源的雷达记录', fetchable: true, enabled: true }];
    await load();
    assert.deepEqual(counts(), summary);
    assert.deepEqual(dots(), expected);
    const list = node('subscription-list').innerHTML;
    assert.equal(list.split('class="subscription-row ').length - 1, 1);
    assert.ok(list.includes('subscription-row ' + rowClass));
  }
});

test('健康点阵对每种状态分别限量，49、50、51 和极不均衡分布不稀释少数状态', async t => {
  const { api, load, counts, dots } = await subscriptions(t);
  for (const [ok, bad, idle, expected] of [
    [49, 50, 51, [49, 50, 50]],
    [50, 51, 49, [50, 50, 49]],
    [51, 49, 50, [50, 49, 50]],
    [151, 1, 0, [50, 1, 0]],
  ]) {
    const total = ok + bad + idle;
    api.sources = Array.from({ length: total }, (_, i) =>
      source(i + 1, i < ok ? 'success' : i < ok + bad ? 'failed' : null));
    api.sources.push(source(total + 1, 'disabled'));
    await load();
    assert.deepEqual(counts(), [total + 1, ok, bad, 1]);
    assert.deepEqual(dots(), expected);
  }
});

test('运行详情切换时，排队中的旧帧不再改写新任务的事件与瀑布图滚动位置', async t => {
  const { open, content, waterfall } = await traces(t, id => snapshot(id, 'completed'));
  const frames = [];
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  content.scrollHeight = 960;
  waterfall.scrollHeight = 520;
  await open('A');
  const stale = frames.splice(0);
  assert.ok(stale.length);
  await open('B');
  assert.ok(content.innerHTML.includes('B 的第 1 步'));
  content.scrollTop = 123;
  waterfall.scrollTop = 42;
  for (const frame of stale) frame();
  assert.deepEqual([content.scrollTop, waterfall.scrollTop], [123, 42]);
  for (const frame of frames) frame();
  assert.deepEqual([content.scrollTop, waterfall.scrollTop], [960, 520]);
});

test('关窗后立即重新打开运行详情，迟到的旧关闭事件不能取消新任务轮询', async t => {
  let step = 0;
  const { node, open, tick, content } = await traces(t, id =>
    id === 'A' ? snapshot(id, 'completed') : snapshot(id, 'running', ++step));
  await open('A');
  const dialog = node('run-trace-dialog');
  // 原生 dialog 先同步移除 open 属性，再把 close 事件排入任务队列。
  dialog.open = false;
  await open('B');
  assert.equal(dialog.open, true);
  dialog.dispatchEvent(new Event('close'));
  await tick();
  assert.equal(step, 2);
  assert.ok(content.innerHTML.includes('B 的第 2 步'));
  assert.equal(document.body.classList.contains('run-trace-open'), true);
  dialog.close();
  await tick();
  assert.equal(step, 2);
});
