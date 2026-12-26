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
const localValues = {};
const opened = [];
const tabMessages = [];
const session = {
  async get(key) {
    return { [key]: values[key] };
  },
  async set(data) {
    Object.assign(values, data);
    for (const [key, newValue] of Object.entries(data)) changes.fire({ [key]: { newValue } }, 'session');
  },
};
const local = {
  async get(key) {
    return { [key]: localValues[key] };
  },
  async set(data) {
    Object.assign(localValues, data);
    for (const [key, newValue] of Object.entries(data)) changes.fire({ [key]: { newValue } }, 'local');
  },
  async remove(key) {
    delete localValues[key];
    changes.fire({ [key]: { oldValue: key } }, 'local');
  },
};
let worker;
globalThis.chrome = {
  action: { onClicked: event() },
  storage: { session, local, onChanged: changes },
  tabs: {
    async sendMessage(tab, message) {
      tabMessages.push([tab, message]);
      if (message?.kind === 'zy-read') return { notes: [note, other] };
      return {};
    },
    async create(options) {
      opened.push(options);
      return { id: 1 };
    },
  },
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
    __send(msg, sender) {
      return new Promise((resolve) => worker(msg, sender, resolve));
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
  assert.match(el('feishuStatus').textContent, /1 项媒体/);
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
  const w = new JSDOM(html, { url: reader.replace('#42', '?settings=1#42'), pretendToBeVisual: true }).window;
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

test('X 主帖可一键在后台推送并恢复进度和文档链接', async () => {
  localValues['zhiye.feishu'] = config;
  const raw = {
    url: note.url,
    id: note.id,
    title: '主帖标题',
    author: '原作者',
    handle: '@a',
    article: true,
    blocks: [
      { type: 'p', runs: [{ text: '正文', bold: true }] },
      { type: 'image', src: 'https://pbs.twimg.com/media/example.jpg' },
    ],
  };
  const sender = {
    id: 'demo',
    url: note.url,
    tab: { id: 77 },
  };
  const start = connected.length;
  const saving = chrome.runtime.__send({ kind: 'zy-feishu-inline-save', note: raw }, sender);
  await waitFor(() => connected.length > start);
  const port = connected.at(-1);
  assert.equal(port.posted[0].kind, 'save');
  assert.equal(port.posted[0].folder, config.folder);
  assert.equal(port.posted[0].account, config.account);
  assert.equal(port.posted[0].note.id, note.id);
  assert.equal(port.posted[0].note.article, true);
  assert.deepEqual(port.posted[0].note.blocks.map((block) => block.type), ['p', 'image']);
  assert.equal(port.posted[0].note.blocks[0].runs[0].bold, true);
  port.onMessage.fire({ kind: 'progress', message: '正在上传飞书 3 / 8…' });
  await waitFor(() => tabMessages.some(([, message]) => message?.kind === 'zy-feishu-state'));
  const progress = tabMessages.findLast(([, message]) => message?.kind === 'zy-feishu-state');
  assert.equal(progress[0], 77);
  assert.equal(progress[1].id, note.id);
  assert.equal(progress[1].state.kind, 'progress');
  port.onMessage.fire({ kind: 'done', url: documentUrl });
  const result = await saving;
  assert.equal(result.kind, 'done');
  assert.equal(result.url, documentUrl);
  const state = await chrome.runtime.__send({ kind: 'zy-feishu-inline-state' }, sender);
  assert.equal(state.configured, true);
  assert.equal(state.state.kind, 'done');
  assert.equal(state.state.url, documentUrl);
  assert(!JSON.stringify(state).includes(config.folder));
  assert(!JSON.stringify(state).includes(config.account));
});

test('页面内推送只接受同一篇 X 帖子，普通网页和错配编号不会启动本机助手', async () => {
  localValues['zhiye.feishu'] = config;
  const raw = { ...note };
  const start = connected.length;
  for (const sender of [
    { id: 'demo', url: note.url },
    { id: 'demo', url: note.url, tab: { id: 78, url: 'https://x.com/a/status/121' } },
    { id: 'demo', url: note.url, origin: 'https://example.com', tab: { id: 78, url: note.url } },
    { id: 'demo', url: 'https://example.com/a/status/120', tab: { id: 78, url: 'https://example.com/a/status/120' } },
  ]) {
    const result = await chrome.runtime.__send({ kind: 'zy-feishu-inline-save', note: raw }, sender);
    assert.equal(result.kind, 'error');
  }
  const mismatch = await chrome.runtime.__send(
    { kind: 'zy-feishu-inline-save', note: { ...raw, id: '121', url: 'https://x.com/a/status/121' } },
    { id: 'demo', url: note.url, tab: { id: 78, url: note.url } }
  );
  assert.equal(mismatch.kind, 'error');
  assert.equal(connected.length, start);
});

test('未配置时点击只打开设置页，不创建云端或本机任务；文档链接只允许飞书域名', async () => {
  delete localValues['zhiye.feishu'];
  const sender = {
    id: 'demo',
    url: note.url,
    tab: { id: 79, url: note.url },
  };
  const start = connected.length;
  opened.length = 0;
  const result = await chrome.runtime.__send({ kind: 'zy-feishu-inline-save', note }, sender);
  assert.equal(result.kind, 'settings');
  assert.equal(connected.length, start);
  assert.match(opened.at(-1).url, /reader\.html\?settings=1#79$/);
  opened.length = 0;
  assert.equal((await chrome.runtime.__send({ kind: 'zy-feishu-open-settings' }, sender)).ok, true);
  assert.match(opened[0].url, /reader\.html\?settings=1#79$/);
  const missing = await chrome.runtime.__send({ kind: 'zy-feishu-inline-state' }, sender);
  assert.deepEqual(missing, { configured: false, state: null });
  opened.length = 0;
  assert.equal((await chrome.runtime.__send({ kind: 'zy-open-feishu-doc', url: documentUrl }, sender)).ok, true);
  assert.equal(opened[0].url, documentUrl);
  assert((await chrome.runtime.__send({ kind: 'zy-open-feishu-doc', url: 'https://evil.example/docx/a' }, sender)).error);
  assert.equal(opened.length, 1);
});

test('原页面关闭或无法接收进度时，后台仍会完成并记录文档链接', async () => {
  localValues['zhiye.feishu'] = config;
  const realSend = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async (tab, message) => {
    if (tab === 80) throw new Error('tab closed');
    return realSend(tab, message);
  };
  try {
    const sender = {
      id: 'demo',
      url: other.url,
      tab: { id: 80, url: other.url },
    };
    const start = connected.length;
    const saving = chrome.runtime.__send({ kind: 'zy-feishu-inline-save', note: other }, sender);
    await waitFor(() => connected.length > start);
    const port = connected.at(-1);
    port.onMessage.fire({ kind: 'progress', message: '正在写入正文…' });
    port.onMessage.fire({ kind: 'done', url: 'https://www.feishu.cn/docx/closedTab123' });
    const result = await saving;
    assert.equal(result.kind, 'done');
    assert.equal(result.url, 'https://www.feishu.cn/docx/closedTab123');
    const state = await chrome.runtime.__send({ kind: 'zy-feishu-inline-state' }, sender);
    assert.equal(state.state.url, result.url);
  } finally {
    chrome.tabs.sendMessage = realSend;
  }
});

test('多图保存会并行预取后续原图，限制并发并复用已下载结果', async (t) => {
  const { assistant } = await import('../x-notes/feishu.js');
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  const sources = [1, 2, 3, 4].map((n) => 'https://pbs.twimg.com/media/parallel' + n + '.jpg');
  const parallelNote = {
    id: '130',
    url: 'https://x.com/a/status/130',
    blocks: sources.map((src) => ({ type: 'image', src })),
  };
  const started = [],
    gates = [];
  let active = 0,
    peak = 0;
  globalThis.fetch = async (url) => {
    started.push(String(url));
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => gates.push(resolve));
    active--;
    return new Response(Uint8Array.from([255, 216, 255, 224]), {
      status: 200,
      headers: { 'content-type': 'image/jpeg', 'content-length': '4' },
    });
  };
  const start = connected.length;
  const pending = assistant({
    kind: 'save',
    folder: config.folder,
    account: config.account,
    note: parallelNote,
    previousUrl: '',
  });
  await waitFor(() => connected.length > start);
  const port = connected.at(-1);
  port.onMessage.fire({ kind: 'image', index: 0 });
  await tick();
  assert.equal(started.length, 3, '第一张请求后应预取当前和后续两张原图');
  assert.equal(peak, 3);
  for (const release of gates.splice(0)) release();
  await waitFor(() => port.posted.some((message) => message.kind === 'photo'));
  await waitFor(() => started.length === 4);
  assert.equal(peak, 3, '交付第一张后才继续下一张，避免无限并发');
  port.onMessage.fire({ kind: 'image', index: 1 });
  await waitFor(() => port.posted.filter((message) => message.kind === 'photo').length === 2);
  assert.equal(started.length, 4, '已预取的原图不能重复下载');
  for (const release of gates.splice(0)) release();
  port.onMessage.fire({ kind: 'image', index: 2 });
  await waitFor(() => port.posted.filter((message) => message.kind === 'photo').length === 3);
  port.onMessage.fire({ kind: 'image', index: 3 });
  await waitFor(() => port.posted.filter((message) => message.kind === 'photo').length === 4);
  port.onMessage.fire({ kind: 'done', url: documentUrl });
  const result = await pending;
  assert.equal(result.kind, 'done');
  assert.equal(port.posted.filter((message) => message.kind === 'photo').length, 4);
  assert(port.posted.filter((message) => message.kind === 'photo').every((message) => message.media?.ext === 'jpg'));
});

test('断开本机助手会取消尚未交付的原图预取且不产生未处理拒绝', async (t) => {
  const { assistant } = await import('../x-notes/feishu.js');
  const previousFetch = globalThis.fetch;
  const unhandled = [];
  const onUnhandled = (error) => unhandled.push(error);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => {
    globalThis.fetch = previousFetch;
    process.off('unhandledRejection', onUnhandled);
  });
  let aborts = 0;
  globalThis.fetch = (url, options) =>
    new Promise((resolve, reject) => {
      options.signal.addEventListener(
        'abort',
        () => {
          aborts++;
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    });
  const start = connected.length;
  const pending = assistant({
    kind: 'save',
    folder: config.folder,
    account: config.account,
    note: {
      id: '131',
      url: 'https://x.com/a/status/131',
      blocks: [1, 2, 3].map((n) => ({ type: 'image', src: 'https://pbs.twimg.com/media/abort' + n + '.jpg' })),
    },
    previousUrl: '',
  });
  await waitFor(() => connected.length > start);
  const port = connected.at(-1);
  port.onMessage.fire({ kind: 'image', index: 0 });
  await tick();
  assert.equal(aborts, 0);
  port.onDisconnect.fire();
  const result = await pending;
  await tick();
  assert.equal(result.kind, 'error');
  assert.equal(aborts, 3);
  assert.deepEqual(unhandled, []);
});

test('本机助手请求视频时只下载最高清晰度原 MP4 并回传原始字节', async (t) => {
  const { assistant } = await import('../x-notes/feishu.js');
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  const bytes = Uint8Array.from([
    0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x32,
  ]);
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    return new Response(bytes, {
      status: 200,
      headers: { 'content-length': String(bytes.length) },
    });
  };
  const video = {
    id: '132',
    url: 'https://x.com/a/status/132',
    title: '视频测试',
    videos: 1,
    blocks: [
      {
        type: 'video',
        index: 1,
        title: '原片',
        poster: '',
        options: [
          {
            url: 'https://video.twimg.com/ext_tw_video/132/pu/vid/avc1/1920x1080/original.mp4',
            width: 1920,
            height: 1080,
            title: '原片',
          },
          {
            url: 'https://video.twimg.com/ext_tw_video/132/pu/vid/avc1/1280x720/lower.mp4',
            width: 1280,
            height: 720,
            title: '低清',
          },
        ],
      },
    ],
  };
  const start = connected.length;
  const pending = assistant({
    kind: 'save',
    folder: config.folder,
    account: config.account,
    note: video,
    previousUrl: '',
  });
  await waitFor(() => connected.length > start);
  const port = connected.at(-1);
  port.onMessage.fire({ kind: 'video', index: 0 });
  await waitFor(() => port.posted.some((message) => message.kind === 'video'));
  const message = port.posted.find((item) => item.kind === 'video');
  assert.deepEqual(requested, [video.blocks[0].options[0].url]);
  assert.equal(message.media.ext, 'mp4');
  assert(Buffer.from(message.media.data, 'base64').equals(Buffer.from(bytes)));
  port.onMessage.fire({ kind: 'done', url: documentUrl, missing: 0 });
  const result = await pending;
  assert.equal(result.kind, 'done');
});

const mediaCases = [
  [{ type: 'image', src: 'https://pbs.twimg.com/media/file.jpg?name=orig' }, 'jpg', [255, 216, 255], 24577],
  [
    { type: 'video', options: [{ url: 'https://video.twimg.com/vid/test.mp4' }] },
    'mp4',
    [0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109],
    24578,
  ],
];

async function transferredMedia(block) {
  const { assistant } = await import('../x-notes/feishu.js');
  const task = assistant({ kind: 'save', note: { blocks: [block] } });
  const port = connected.pop();
  let reply;
  port.postMessage = (message) => {
    reply = message;
    port.onMessage.fire({ kind: 'done', url: documentUrl });
  };
  port.onMessage.fire({ kind: block.type, index: 0 });
  assert.equal((await task).kind, 'done');
  assert.equal(reply.kind, block.type === 'image' ? 'photo' : 'video');
  return reply.media;
}

test('原生 Base64 和旧版分块编码都完整传输跨分块的图片和视频字节及尾部填充', async (t) => {
  const original = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64');
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (original) Object.defineProperty(Uint8Array.prototype, 'toBase64', original);
    else delete Uint8Array.prototype.toBase64;
  });
  const calls = [];
  function toBase64() {
    calls.push(this.length);
    return original ? original.value.call(this) : Buffer.from(this).toString('base64');
  }
  for (const method of [toBase64, undefined]) {
    Object.defineProperty(Uint8Array.prototype, 'toBase64', { value: method, configurable: true });
    for (const [block, ext, header, length] of mediaCases) {
      const bytes = Buffer.alloc(length, 251);
      bytes.set(header);
      globalThis.fetch = async () => new Response(bytes);
      assert.deepEqual(await transferredMedia(block), { ext, data: bytes.toString('base64') });
    }
  }
  assert.deepEqual(calls, [24577, 24578]);
});

test('没有 Content-Length 时按流累计，恰好 20 MiB 的原图和视频完整回传，多一字节则拒绝', async (t) => {
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  const bytes = Buffer.alloc(20 * 1024 * 1024);
  bytes[bytes.length - 1] = 253;
  for (const [block, ext, header] of mediaCases) {
    bytes.set(header);
    for (const overflow of [false, true]) {
      globalThis.fetch = async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(bytes.subarray(0, 7));
              controller.enqueue(bytes.subarray(7));
              if (overflow) controller.enqueue(Uint8Array.of(1));
              controller.close();
            },
          })
        );
      const media = await transferredMedia(block);
      if (overflow) assert(media === null, '超限媒体不得传输到本机助手');
      else {
        assert.equal(media.ext, ext);
        assert(Buffer.from(media.data, 'base64').equals(bytes));
      }
    }
  }
});

test('超过 20 MB 的 X 视频不会进入本机传输并原位回退原帖', async (t) => {
  const { assistant } = await import('../x-notes/feishu.js');
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async () =>
    new Response(Uint8Array.from([0]), {
      status: 200,
      headers: { 'content-length': String(20 * 1024 * 1024 + 1) },
    });
  const start = connected.length;
  const pending = assistant({
    kind: 'save',
    folder: config.folder,
    account: config.account,
    note: {
      id: '133',
      url: 'https://x.com/a/status/133',
      title: '大视频',
      videos: 1,
      blocks: [
        {
          type: 'video',
          index: 1,
          options: [
            {
              url: 'https://video.twimg.com/ext_tw_video/133/pu/vid/avc1/1920x1080/huge.mp4',
              width: 1920,
              height: 1080,
            },
          ],
        },
      ],
    },
    previousUrl: '',
  });
  await waitFor(() => connected.length > start);
  const port = connected.at(-1);
  port.onMessage.fire({ kind: 'video', index: 0 });
  await waitFor(() => port.posted.some((message) => message.kind === 'video'));
  assert.equal(port.posted.find((message) => message.kind === 'video').media, null);
  port.onMessage.fire({ kind: 'done', url: documentUrl, missing: 1 });
  const result = await pending;
  assert.equal(result.kind, 'done');
  assert.equal(result.missing, 1);
});

test('页面没有拿到视频直链时，后台保存前从 X 公开信息补全最高清晰度 MP4', async (t) => {
  localValues['zhiye.feishu'] = config;
  const previousFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    return Response.json({
      id_str: '134',
      mediaDetails: [
        {
          type: 'video',
          media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/134/a.jpg',
          video_info: {
            variants: [
              {
                url: 'https://video.twimg.com/ext_tw_video/134/pu/vid/avc1/1280x720/lower.mp4',
                bitrate: 1200000,
              },
              {
                url: 'https://video.twimg.com/ext_tw_video/134/pl/index.m3u8',
              },
              {
                url: 'https://video.twimg.com/ext_tw_video/134/pu/vid/avc1/1920x1080/original.mp4',
                bitrate: 3200000,
              },
            ],
          },
        },
      ],
    });
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  const raw = {
    url: 'https://x.com/a/status/134',
    id: '134',
    title: '视频笔记',
    author: '原作者',
    handle: '@a',
    videos: 1,
    blocks: [
      { type: 'p', runs: [{ text: '视频说明' }] },
      {
        type: 'video',
        index: 1,
        title: '',
        poster: 'https://pbs.twimg.com/ext_tw_video_thumb/134/a.jpg',
        options: [],
      },
    ],
  };
  const sender = {
    id: 'demo',
    url: raw.url,
    tab: { id: 83, url: raw.url },
  };
  const start = connected.length;
  const saving = chrome.runtime.__send({ kind: 'zy-feishu-inline-save', note: raw }, sender);
  await waitFor(() => connected.length > start);
  const port = connected.at(-1);
  const saved = port.posted[0];
  assert.equal(saved.kind, 'save');
  assert.equal(
    saved.note.blocks.find((block) => block.type === 'video').options[0].url,
    'https://video.twimg.com/ext_tw_video/134/pu/vid/avc1/1920x1080/original.mp4'
  );
  assert.equal(requested.length, 1);
  assert.match(requested[0], /cdn\.syndication\.twimg\.com\/tweet-result/);
  assert.match(requested[0], /features=/);
  port.onMessage.fire({ kind: 'done', url: documentUrl });
  const result = await saving;
  assert.equal(result.kind, 'done');
  assert.equal(result.url, documentUrl);
});

test('X 公开嵌入接口拒绝时改用 FixTweet 的公开视频地址，仍核对原帖编号', async (t) => {
  const { publicVideos } = await import('../x-notes/public-video.js');
  const previousFetch = globalThis.fetch;
  const low = 'https://video.twimg.com/ext_tw_video/137/vid/640x360/low.mp4?tag=12';
  const high = 'https://video.twimg.com/ext_tw_video/137/vid/1920x1080/high.mp4?tag=12';
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  const requested = [];
  globalThis.fetch = async (input, options) => {
    const url = input instanceof URL ? input : new URL(String(input));
    requested.push(url.href);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    if (url.hostname === 'cdn.syndication.twimg.com') {
      return new Response('{"error":"Forbidden."}', { status: 403 });
    }
    assert.equal(url.origin, 'https://api.fxtwitter.com');
    assert.equal(url.pathname, '/status/137');
    return Response.json({
      code: 200,
      tweet: {
        id: '137',
        media: {
          videos: [
            {
              thumbnail_url: 'https://pbs.twimg.com/ext_tw_video_thumb/137/a.jpg',
              variants: [
                { content_type: 'video/mp4', bitrate: 832000, url: low },
                { content_type: 'application/x-mpegURL', url: high.replace('.mp4', '.m3u8') },
                { content_type: 'video/mp4', bitrate: 2176000, url: high },
              ],
            },
          ],
        },
      },
    });
  };
  const rows = await publicVideos('137');
  assert.equal(requested.length, 2);
  assert.match(requested[0], /cdn\.syndication\.twimg\.com\/tweet-result/);
  assert.equal(requested[1], 'https://api.fxtwitter.com/status/137');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].poster, 'https://pbs.twimg.com/ext_tw_video_thumb/137/a.jpg');
  assert.deepEqual(
    Zhiye.matchVideo(rows, { index: 1, poster: 'https://pbs.twimg.com/ext_tw_video_thumb/137/a.jpg' }, 1).map(
      (option) => option.width
    ),
    [1920, 640]
  );
});

test('FixTweet 返回其他帖子或没有可用视频时不补入当前帖子', async (t) => {
  const { publicVideos } = await import('../x-notes/public-video.js');
  const previousFetch = globalThis.fetch;
  const low = 'https://video.twimg.com/ext_tw_video/138/vid/640x360/low.mp4?tag=12';
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async (input) => {
    const url = input instanceof URL ? input : new URL(String(input));
    if (url.hostname === 'cdn.syndication.twimg.com') return new Response('{"error":"Forbidden."}', { status: 403 });
    return Response.json({ tweet: { id: '999', media: { videos: [{ url: low }] } } });
  };
  assert.deepEqual(await publicVideos('138'), []);
  globalThis.fetch = async (input) => {
    const url = input instanceof URL ? input : new URL(String(input));
    if (url.hostname === 'cdn.syndication.twimg.com') return new Response('{"error":"Forbidden."}', { status: 403 });
    return Response.json({ tweet: { id: '139', media: { videos: [] } } });
  };
  assert.deepEqual(await publicVideos('139'), []);
});

test('公开视频补查在缺少长度头时也按实际字节限流，不解析超限响应', async (t) => {
  const { publicVideos } = await import('../x-notes/public-video.js');
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  const encoded = new TextEncoder().encode(
    JSON.stringify({
      id_str: '135',
      pad: 'x'.repeat(3_000_100),
      mediaDetails: [
        {
          type: 'video',
          video_info: {
            variants: [
              {
                url: 'https://video.twimg.com/ext_tw_video/135/pu/vid/avc1/1920x1080/original.mp4',
              },
            ],
          },
        },
      ],
    })
  );
  let offset = 0,
    canceled = false;
  globalThis.fetch = async () => ({
    ok: true,
    headers: { get: () => null },
    body: {
      getReader() {
        return {
          async read() {
            if (offset >= encoded.length) return { done: true };
            const value = encoded.slice(offset, (offset += 65536));
            return { done: false, value };
          },
          async cancel() {
            canceled = true;
          },
        };
      },
    },
    json: async () => JSON.parse(new TextDecoder().decode(encoded)),
  });
  assert.deepEqual(await publicVideos('135'), []);
  assert.equal(canceled, true);
});

test('阅读页在视频公开补查完成前不会抢先保存回退链接', async (t) => {
  const previousFetch = globalThis.fetch;
  let release, requested = false;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  globalThis.fetch = async () => {
    requested = true;
    await gate;
    return Response.json({
      id_str: '136',
      mediaDetails: [
        {
          type: 'video',
          video_info: {
            variants: [
              {
                url: 'https://video.twimg.com/ext_tw_video/136/pu/vid/avc1/1920x1080/original.mp4',
                bitrate: 3200000,
              },
            ],
          },
        },
      ],
    });
  };
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  const raw = {
    url: 'https://x.com/a/status/136',
    id: '136',
    title: '即时保存视频',
    videos: 1,
    blocks: [
      { type: 'p', runs: [{ text: '说明' }] },
      {
        type: 'video',
        index: 1,
        title: '',
        poster: '',
        options: [],
      },
    ],
  };
  const start = connected.length;
  const saving = chrome.runtime.__send({ kind: 'zy-feishu-save', note: raw, config }, { id: 'demo', url: reader });
  await waitFor(() => requested);
  assert.equal(connected.length, start);
  release();
  await waitFor(() => connected.length > start);
  const port = connected.at(-1);
  assert.equal(
    port.posted[0].note.blocks.find((block) => block.type === 'video').options[0].url,
    'https://video.twimg.com/ext_tw_video/136/pu/vid/avc1/1920x1080/original.mp4'
  );
  port.onMessage.fire({ kind: 'done', url: documentUrl });
  assert.equal((await saving).kind, 'done');
});

test('X 首页信息流可为不同主帖后台保存并各自恢复状态', async () => {
  localValues['zhiye.feishu'] = config;
  const home = { id: 'demo', url: 'https://x.com/home', tab: { id: 81, url: 'https://x.com/home' } };
  const rawA = {
    url: note.url,
    id: note.id,
    author: '原作者',
    handle: '@a',
    timeLabel: '1h',
    blocks: [
      { type: 'p', runs: [{ text: '第一篇' }] },
      { type: 'image', src: 'https://pbs.twimg.com/media/feedA.jpg' },
    ],
  };
  const rawB = {
    ...rawA,
    url: other.url,
    id: other.id,
    blocks: [{ type: 'p', runs: [{ text: '第二篇' }] }],
  };
  const start = connected.length;
  const savingA = chrome.runtime.__send({ kind: 'zy-feishu-inline-save', note: rawA }, home);
  await waitFor(() => connected.length > start);
  const portA = connected.at(-1);
  const savingB = chrome.runtime.__send({ kind: 'zy-feishu-inline-save', note: rawB }, home);
  await waitFor(() => connected.length > start + 1);
  const portB = connected.at(-1);
  assert.notEqual(portA, portB);
  assert.equal(portA.posted[0].note.id, '120');
  assert.equal(portB.posted[0].note.id, '122');
  portA.onMessage.fire({ kind: 'progress', message: '正在上传飞书 1 / 2…' });
  await waitFor(() =>
    tabMessages.some(([tab, message]) => tab === 81 && message?.id === '120' && message?.state?.kind === 'progress')
  );
  portB.onMessage.fire({ kind: 'done', url: 'https://www.feishu.cn/docx/feedB122' });
  const resultB = await savingB;
  assert.equal(resultB.kind, 'done');
  assert.equal(resultB.url, 'https://www.feishu.cn/docx/feedB122');
  const stateB = await chrome.runtime.__send({ kind: 'zy-feishu-inline-state', id: '122', url: other.url }, home);
  assert.equal(stateB.configured, true);
  assert.equal(stateB.state.kind, 'done');
  assert.equal(stateB.state.url, 'https://www.feishu.cn/docx/feedB122');
  const stateA = await chrome.runtime.__send({ kind: 'zy-feishu-inline-state', id: '120', url: note.url }, home);
  assert.equal(stateA.state.kind, 'progress');
  assert(!JSON.stringify(stateA).includes(config.folder));
  portA.onMessage.fire({ kind: 'done', url: 'https://www.feishu.cn/docx/feedA120' });
  const resultA = await savingA;
  assert.equal(resultA.kind, 'done');
  assert.equal(resultA.url, 'https://www.feishu.cn/docx/feedA120');
  const finalA = await chrome.runtime.__send({ kind: 'zy-feishu-inline-state', id: '120', url: note.url }, home);
  assert.equal(finalA.state.kind, 'done');
  assert.equal(finalA.state.url, 'https://www.feishu.cn/docx/feedA120');
});

test('首页信息流只接受 X 页面发来的合法主帖，状态查询要求编号与链接一致', async () => {
  localValues['zhiye.feishu'] = config;
  const start = connected.length;
  for (const sender of [
    { id: 'demo', url: 'https://x.com/home', tab: { id: 82, url: 'https://x.com/a/status/121' } },
    { id: 'demo', url: 'https://example.com/home', tab: { id: 82, url: 'https://example.com/home' } },
    { id: 'demo', url: 'https://x.com/home', origin: 'https://example.com', tab: { id: 82, url: 'https://x.com/home' } },
    { id: 'demo', url: 'https://x.com/home' },
  ]) {
    const result = await chrome.runtime.__send({ kind: 'zy-feishu-inline-save', note }, sender);
    assert.equal(result.kind, 'error');
  }
  assert.equal(connected.length, start);
  const home = { id: 'demo', url: 'https://x.com/home', tab: { id: 82, url: 'https://x.com/home' } };
  for (const request of [
    { kind: 'zy-feishu-inline-state', id: '120', url: 'https://x.com/a/status/121' },
    { kind: 'zy-feishu-inline-state', id: '121', url: 'https://example.com/a/status/121' },
    { kind: 'zy-feishu-inline-state' },
  ]) {
    const result = await chrome.runtime.__send(request, home);
    assert.equal(result.kind, 'error');
  }
  const empty = await chrome.runtime.__send(
    { kind: 'zy-feishu-inline-state', id: '140', url: 'https://x.com/a/status/140' },
    home
  );
  assert.deepEqual(empty, { configured: true, state: null });
  opened.length = 0;
  assert.equal((await chrome.runtime.__send({ kind: 'zy-open-feishu-doc', url: documentUrl }, home)).ok, true);
  assert.equal(opened[0].url, documentUrl);
  assert((await chrome.runtime.__send({ kind: 'zy-open-feishu-doc', url: 'https://evil.example/docx/a' }, home)).error);
  assert.equal(opened.length, 1);
});

test('预览页不会连接飞书保存未展开的截断正文', async (t) => {
  const html = readFileSync(new URL('../x-notes/reader.html', import.meta.url), 'utf8');
  const w = new JSDOM(html, { url: reader.replace('#42', '?truncated#42'), pretendToBeVisual: true }).window;
  t.after(() => w.close());
  const storage = new Map();
  Object.defineProperty(w, 'localStorage', {
    value: {
      getItem: (k) => storage.get(k),
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
  });
  w.scrollTo = () => {};
  Object.assign(globalThis, { window: w, document: w.document, Option: w.Option, location: w.location });
  const realSend = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = async () => ({
    notes: [{ ...note, truncated: true }],
  });
  t.after(() => {
    chrome.tabs.sendMessage = realSend;
  });
  await import('../x-notes/reader.js?feishu-truncated');
  await tick();
  localValues['zhiye.feishu'] = config;
  const start = connected.length;
  document.getElementById('feishu').click();
  await tick();
  assert.equal(connected.length, start);
  assert.match(document.getElementById('feishuStatus').textContent, /展开全文/);
});
