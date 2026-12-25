import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(import.meta.url)('jsdom');
const ext = 'chrome-extension://demo/';
const reader = ext + 'reader.html#42';
const note = {
  url: 'https://x.com/a/status/120',
  id: '120',
  title: '示例',
  author: '原作者',
  blocks: [
    { type: 'p', runs: [{ text: '第一篇' }] },
    { type: 'image', src: 'https://pbs.twimg.com/media/example.jpg' },
  ],
};
const other = { url: 'https://x.com/b/status/122', id: '122', blocks: [{ type: 'p', runs: [{ text: '另一个帖子' }] }] };
const config = { folder: 'fldDemo123456', account: 'demo' };
const documentUrl = 'https://www.feishu.cn/docx/doc123456';
const tick = () => new Promise((resolve) => setImmediate(resolve));
function event() {
  const handlers = new Set();
  return {
    addListener(fn) {
      handlers.add(fn);
    },
    removeListener(fn) {
      handlers.delete(fn);
    },
    fire(...args) {
      for (const h of handlers) h(...args);
    },
  };
}
const connected = [];
const changes = event(),
  values = {};
const session = {
  async get(key) {
    return { [key]: values[key] };
  },
  async set(data) {
    Object.assign(values, data);
    for (const [key, newValue] of Object.entries(data)) changes.fire({ [key]: { newValue } }, 'session');
  },
};
let worker;
globalThis.chrome = {
  action: { onClicked: event() },
  storage: { session, onChanged: changes },
  tabs: { sendMessage: async () => ({ notes: [note, other] }) },
  runtime: {
    id: 'demo',
    getURL: (key) => ext + key,
    onMessage: {
      addListener(fn) {
        worker = fn;
      },
    },
    sendMessage(msg) {
      return new Promise((resolve) => worker(msg, { id: 'demo', url: reader }, resolve));
    },
    connectNative(name) {
      assert.equal(name, 'cn.zhiye.feishu');
      const port = {
        onDisconnect: event(),
        onMessage: event(),
        posted: [],
        postMessage(msg) {
          this.posted.push(msg);
        },
        disconnect() {
          this.closed = true;
        },
      };
      connected.push(port);
      return port;
    },
  },
};
await import('../x-notes/worker.js');
const waitFor = async (fn) => {
  for (let i = 0; i < 80 && !fn(); i++) await tick();
  assert(fn());
};
const request = { kind: 'zy-feishu-save', note, config };
test('拒绝普通网页或内容脚本发起写入，同一条任务并发提交只创建一次', async (t) => {
  const start = connected.length;
  for (const url of [note.url, ext + 'other.html', reader.replace('demo', 'other')]) {
    assert.notEqual(
      worker(request, { url, id: 'demo' }, () => {}),
      true
    );
  }
  assert.equal(connected.length, start);
  const fetchBefore = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = fetchBefore;
  });
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push([url, opts.credentials]);
    return calls.length === 1
      ? new Response('blocked', { status: 403 })
      : new Response(Buffer.from([255, 216, 255, 224]));
  };
  const once = chrome.runtime.sendMessage(request);
  const duplicate = chrome.runtime.sendMessage(request);
  await waitFor(() => connected.length > start);
  const port = connected.at(-1);
  assert.equal(port.posted[0].kind, 'save');
  assert.equal(port.posted[0].folder, config.folder);
  port.onMessage.fire({ kind: 'image', index: 0 });
  await waitFor(() => port.posted.length === 2);
  assert.deepEqual(calls, [
    [note.blocks[1].src + '?name=orig', 'omit'],
    [note.blocks[1].src, 'omit'],
  ]);
  assert.equal(port.posted[1].media.data, '/9j/4A==');
  port.onMessage.fire({ kind: 'done', url: documentUrl, missing: 0 });
  await Promise.all([once, duplicate]);
  assert.equal(connected.length - start, 1);
  assert(Object.values(values).some((v) => v.url === documentUrl && v.kind === 'done'));
  assert(!JSON.stringify(values).includes('第一篇'));
  assert(port.closed);
});

test('本机助手中断时保留已创建文档链接，阻止恶意返回地址', async () => {
  for (const url of [documentUrl, 'https://www.feishu.cn.invalid/docx/abc']) {
    const start = connected.length;
    const pending = chrome.runtime.sendMessage({
      ...request,
      note: other,
      config: { ...config, folder: config.folder + start },
    });
    await waitFor(() => connected.length > start);
    const port = connected.at(-1);
    port.onMessage.fire({ kind: 'progress', message: '写入中', url });
    port.onDisconnect.fire();
    const result = await pending;
    assert.equal(result.kind, 'error');
    assert.equal(result.url || '', url === documentUrl ? url : '');
  }
});

test('首次只配置文件夹，保存时只发当前预览，关页后完成，再次预览可打开飞书', async (t) => {
  const html = readFileSync(new URL('../x-notes/reader.html', import.meta.url), 'utf8');
  const w = new JSDOM(html, { url: reader, pretendToBeVisual: true }).window;
  t.after(() => w.close());
  const storage = new Map();
  Object.defineProperty(w, 'localStorage', {
    value: {
      getItem: (k) => storage.get(k),
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
  });
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  w.scrollTo = () => {};
  Object.assign(globalThis, { window: w, document: w.document, Option: w.Option, location: w.location });
  const el = (id) => document.getElementById(id);
  await import('../x-notes/reader.js?feishu');
  await tick();
  const start = connected.length;
  assert(el('feishu'));
  el('feishu').click();
  assert(el('feishuDialog').open);
  await waitFor(() => connected.length > start);
  const port = connected.at(-1);
  assert.deepEqual(port.posted, [{ kind: 'status' }]);
  port.onMessage.fire({ kind: 'done', account: 'aaa', name: '测试作者' });
  await tick();
  el('feishuFolder').value = 'https://team.feishu.cn/docx/test';
  el('feishuConfirm').click();
  assert(el('feishuDialog').open);
  el('feishuFolder').value = 'https://team.feishu.cn/drive/folder/testFolder123?foo=1';
  el('feishuConfirm').click();
  await tick();
  assert(!el('feishuDialog').open);
  assert.equal(connected.length, start + 1);
  el('posts').selectedIndex = 1;
  el('posts').dispatchEvent(new w.Event('change'));
  await tick();
  el('feishu').click();
  el('feishu').click();
  await waitFor(() => connected.length > start + 1);
  const write = connected.at(-1);
  assert.equal(write.posted[0].folder, 'testFolder123');
  assert.equal(write.posted[0].note.url, other.url);
  el('posts').selectedIndex = 0;
  el('posts').dispatchEvent(new w.Event('change'));
  await tick();
  write.onMessage.fire({ kind: 'done', url: documentUrl, missing: 1 });
  await tick();
  assert.equal(el('feishuLink').hidden, true);
  el('posts').selectedIndex = 1;
  el('posts').dispatchEvent(new w.Event('change'));
  await tick();
  assert.equal(el('feishuLink').href, documentUrl);
  assert.equal(el('feishuLink').hidden, false);
  assert.match(el('feishuStatus').textContent, /1 张/);
  assert.doesNotMatch(el('feishuLabel').textContent, /再存一份/);
  el('feishu').click();
  await waitFor(() => connected.length > start + 2);
  connected.at(-1).onMessage.fire({ kind: 'done', url: documentUrl, reused: true, removed: 1 });
  await tick();
  assert.match(el('feishuStatus').textContent, /已有完整文档/);
  assert.match(el('feishuStatus').textContent, /1 份/);
});

test('即使最后一次写入浏览器状态失败，也不能丢失已成功的文档链接', async (t) => {
  const prev = session.set;
  t.after(() => {
    session.set = prev;
  });
  session.set = async (data) => {
    if (Object.values(data)[0].kind === 'done') throw new Error('storage unavailable');
    return prev(data);
  };
  const start = connected.length;
  const saving = chrome.runtime.sendMessage({ ...request, config: { ...config, folder: 'failStorage123' } });
  await waitFor(() => connected.length > start);
  connected.at(-1).onMessage.fire({ kind: 'done', url: documentUrl });
  const result = await saving;
  assert.equal(result.kind, 'done');
  assert.equal(result.url, documentUrl);
  assert.match(result.warning, /无法记录/);
});

test('不支持本机助手的系统隐藏飞书入口，不影响本地按钮', async (t) => {
  const html = readFileSync(new URL('../x-notes/reader.html', import.meta.url), 'utf8');
  const w = new JSDOM(html, { url: reader, pretendToBeVisual: true }).window;
  t.after(() => w.close());
  Object.defineProperty(w.navigator, 'platform', { value: 'Win32' });
  w.scrollTo = () => {};
  Object.assign(globalThis, { window: w, document: w.document, Option: w.Option, location: w.location });
  await import('../x-notes/reader.js?other-platform');
  await tick();
  assert(document.querySelector('.feishu-row').hidden);
  assert(document.getElementById('emptyFeishu').hidden);
  assert(!document.getElementById('markdown').disabled);
});
