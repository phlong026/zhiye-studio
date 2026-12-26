import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { poll } from '../public/src/core/poll.js';
import { request } from '../public/src/core/http.js';
import loadMaterialInbox from '../public/src/views/material-inbox.js';
import loadArtifactsView from '../public/src/views/artifacts.js';

test('取消等待中或请求中的轮询都立即结束，迟到的失败不会恢复轮询', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const duringRequest of [false, true]) {
    const pending = Promise.withResolvers();
    const task = t.mock.fn(() => pending.promise);
    const watcher = poll(task, { interval: 10 });
    if (duringRequest) t.mock.timers.tick(10);
    watcher.cancel();
    watcher.cancel();
    assert.equal(await Promise.race([watcher.promise, setImmediate('仍在等待')]), null);
    if (duringRequest) pending.reject(new Error('旧请求超时'));
    await setImmediate();
    t.mock.timers.tick(1000);
    assert.equal(task.mock.callCount(), Number(duringRequest));
  }
});

test('轮询先等上次完成再退避，超时与正常结束有独立回执', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const pending = Promise.withResolvers();
  const task = t.mock.fn(() => pending.promise);
  const watcher = poll(task, { interval: 10, factor: 2, timeout: 45 });
  t.mock.timers.tick(30);
  assert.equal(task.mock.callCount(), 1);
  pending.resolve(false);
  await setImmediate();
  const timedOut = assert.rejects(watcher.promise, /超时/);
  t.mock.timers.tick(20);
  await timedOut;
  assert.equal(task.mock.callCount(), 1);
  const done = poll(() => true, { interval: 10 });
  t.mock.timers.tick(10);
  assert.equal(await done.promise, true);
});

test('请求保留结构化错误，网关错误摘要有上限，空响应不解析成 JSON', async t => {
  const issue = { error: '稿件已更新', code: 'CONFLICT', issues: ['重新加载'] };
  const replies = [Response.json(issue, { status: 409 }), new Response('<h1>超时</h1>' + '重'.repeat(200), { status: 504 }), new Response(null, { status: 204 })];
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    assert.equal(new Headers(opts.headers).has('content-type'), false);
    return replies.shift();
  });
  await assert.rejects(request('/api/test'), { status: 409, message: issue.error, code: issue.code, issues: issue.issues });
  await assert.rejects(request('/api/test'), { status: 504, message: 'HTTP 504：超时 ' + '重'.repeat(117) });
  assert.equal(await request('/api/test'), null);
});

function desk(t) {
  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, new EventTarget());
    return nodes.get(id);
  }
  const dom = Object.assign(new EventTarget(), {
    getElementById: node, querySelector: () => null, body: { classList: { remove() {} } },
  });
  const globals = { window: new EventTarget(), document: dom, location: { hash: '#artifacts' } };
  for (const [key, value] of Object.entries(globals)) {
    const prior = globalThis[key];
    globalThis[key] = value;
    t.after(() => {
      if (prior === undefined) delete globalThis[key];
      else globalThis[key] = prior;
    });
  }
  return node;
}

test('素材箱经历空列表、接口失败和重载后仍可显示新素材，不重复绑定搜索事件', async t => {
  const node = desk(t);
  const search = t.mock.method(node('material-search'), 'addEventListener');
  const replies = [Response.json([]), Response.json({ error: '重启中' }, { status: 503 }),
    Response.json([{ id: 3, title: '选题 <一>', raw_text: '记录' }])];
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/api/content-columns') return Response.json([]);
    assert.ok(url.startsWith('/api/writing-materials?'));
    return replies.shift();
  });
  await loadMaterialInbox();
  assert.match(node('material-list').innerHTML, /素材箱还是空的/);
  await assert.rejects(loadMaterialInbox(), { status: 503, message: '重启中' });
  await loadMaterialInbox();
  assert.equal(node('material-count').textContent, '1 条');
  assert.match(node('material-list').innerHTML, /选题 &lt;一&gt;/);
  assert.equal(search.mock.callCount(), 1);
});

test('产物柜只响应本视图点击，预览失败可打开原件，关窗清空并能预览下一份', async t => {
  const node = desk(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json([]));
  const dialog = node('artifact-dialog');
  const frame = node('iframe');
  const status = node('.preview-status');
  dialog.querySelector = selector => selector === '.preview-close' ? null : node(selector);
  dialog.showModal = () => { dialog.open = true; };
  await loadArtifactsView();
  function click(id, inside) {
    const target = { dataset: { artifact: id }, closest(selector) {
      if (selector === '[data-artifact]') return this;
      return selector === '#view-artifacts' && inside ? this : null;
    } };
    const event = new Event('click');
    Object.defineProperty(event, 'target', { value: target });
    document.dispatchEvent(event);
  }
  click(8, false);
  assert.equal(frame.src, undefined);
  click(9, true);
  assert.equal(frame.src, '/api/artifacts/9/preview');
  frame.dispatchEvent(new Event('error'));
  assert.equal(status.hidden, false);
  assert.match(status.textContent, /打开原始文件/);
  assert.equal(node('artifact-open-original').href, '/api/artifacts/9/content');
  dialog.open = false;
  dialog.dispatchEvent(new Event('close'));
  assert.equal(frame.src, 'about:blank');
  click(10, true);
  frame.contentDocument = { contentType: 'text/html' };
  frame.dispatchEvent(new Event('load'));
  assert.equal(status.hidden, true);
  assert.equal(frame.src, '/api/artifacts/10/preview');
});
