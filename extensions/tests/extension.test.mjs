import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const load = (file) => readFileSync(new URL('../x-notes/' + file, import.meta.url), 'utf8');
const manifest = JSON.parse(load('manifest.json'));
const source = 'https://x.com/user/status/989';
const ext = 'chrome-extension://test/';
const high = 'https://video.twimg.com/ext_tw_video/66/vid/1920x1080/hd.mp4?tag=12';
const low = high.replace('1920x1080', '640x360');
const id = 'test';
let worker, action;
const downloads = [];
let opened;
globalThis.chrome = {
  action: { onClicked: { addListener(fn) { action = fn; } } },
  tabs: { create(opts) { opened = opts; } },
  downloads: { async download(opts) { downloads.push(opts); return downloads.length; } },
  runtime: { id, getURL: (path) => ext + path, onMessage: { addListener(fn) { worker = fn; } } },
};
await import('../x-notes/worker.js');
function send(message, url) {
  return new Promise((resolve) => worker(message, { id, url }, resolve));
}
test('MV3 只申请下载、任务状态、本机助手和必要媒体查询域权限，安装文件齐全，工具栏打开对应的阅读页', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['downloads', 'storage', 'nativeMessaging']);
  assert.deepEqual([...manifest.host_permissions].sort(), [
    'https://api.fxtwitter.com/*',
    'https://cdn.syndication.twimg.com/*',
    'https://pbs.twimg.com/*',
    'https://video-s.twimg.com/*',
    'https://video.twimg.com/*',
  ]);
  assert.match(manifest.content_security_policy.extension_pages, /connect-src[^;]*https:\/\/api\.fxtwitter\.com/);
  for (const file of [manifest.background.service_worker, ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap((s) => [...s.js, ...(s.css || [])])]) assert(load(file).length);
  action({ id: 19 });
  assert.equal(opened.url, ext + 'reader.html#19');
  assert.equal(opened.openerTabId, 19);
});

test('飞书内联按钮的实色状态与白字保持可读对比度', () => {
  const css = load('inline.css');
  const start = css.indexOf('button[data-zy-x-feishu]');
  const block = css.slice(start, css.indexOf('@media (max-width: 520px)', start));
  const colors = [...block.matchAll(/background:\s*(#[0-9a-f]{6})/gi)].map((match) => match[1]);
  const luminance = (hex) => {
    const values = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const linear = values.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  assert(colors.length >= 4);
  for (const color of colors) assert(1.05 / (luminance(color) + 0.05) >= 4.5, color);
});

test('下载任务拒绝外部页面、伪造媒体地址、HLS 和不安全文件名', async () => {
  const msg = { kind: 'zy-download', index: 2, id: '989', url: high };
  downloads.length = 0;
  assert((await send(msg, 'https://other.example/')).error);
  assert((await send({ ...msg, url: 'https://example.com/movie.mp4' }, source)).error);
  assert((await send({ ...msg, url: high.replace('.mp4', '.m3u8') }, source)).error);
  assert.equal(downloads.length, 0);
  assert.equal((await send(msg, source)).id, 1);
  assert.equal(downloads[0].filename, 'X-989-video-02.mp4');
  assert.equal(downloads[0].url, high);
  await send({ ...msg, id: '../../abc' }, ext + 'reader.html#19');
  assert.equal(downloads[1].filename, 'X-note-video-02.mp4');
});

test('模拟 XHR 数据到页面按钮再到浏览器下载 API，默认选中 1080p', async (t) => {
  downloads.length = 0;
  const w = new JSDOM('<main><article data-testid="tweet"><a href="/user/status/989"><time></time></a>' +
    '<div data-testid="videoPlayer"><video src="blob:https://x.com/42"></video></div></article></main>',
    { url: source, runScripts: 'outside-only', pretendToBeVisual: true }).window;
  t.after(() => { w.dispatchEvent(new w.Event('pagehide')); w.close(); });
  class XHR extends w.EventTarget {
    open(_method, url) { this.responseURL = url; }
    send() {
      this.status = 200;
      this.response = JSON.stringify({ data: { tweet: { rest_id: '989', legacy: { extended_entities: {
        media: [{ video_info: { variants: [{ url: low }, { url: high }] } }],
      } } } } });
      this.dispatchEvent(new w.Event('load'));
    }
  }
  w.XMLHttpRequest = XHR;
  w.chrome = { runtime: { id, sendMessage: (msg) => send(msg, source), onMessage: { addListener() {} } } };
  w.eval(load('media-index.js'));
  const xhr = new w.XMLHttpRequest();
  xhr.open('GET', '/i/api/graphql/abc/TweetDetail');
  xhr.send();
  // Capture this listener for a unit-level gesture stub. Real DOM dispatch
  // remains untrusted in jsdom and is verified separately in page.test.mjs.
  const on = w.document.addEventListener.bind(w.document);
  let click;
  w.document.addEventListener = (event, fn, ...args) => {
    if (event === 'click') click = fn;
    on(event, fn, ...args);
  };
  for (const file of ['shared.js', 'capture.js', 'inline.js']) w.eval(load(file));
  const btn = w.document.querySelector('[data-zy-x-download]');
  assert.equal(btn.textContent, '下载视频');
  const gesture = { isTrusted: true, target: btn.querySelector('path'), type: 'click', preventDefault() {}, stopPropagation() {} };
  click(gesture);
  click(gesture);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].url, high);
  assert.equal(downloads[0].filename, '@user-989.mp4');
  assert.equal(btn.textContent, '已开始下载');
});

test('预览页可切换信息流帖子、清晰度，单独下载时使用所选 URL', async (t) => {
  downloads.length = 0;
  const w = new JSDOM(load('reader.html'), { url: ext + 'reader.html#19', pretendToBeVisual: true }).window;
  const note = { author: '作者', url: source, blocks: [{ type: 'p', runs: [{ text: '简介' }] },
    { type: 'video', options: [{ url: low }, { url: high }] }] };
  const plain = { author: '第二篇', url: 'https://x.com/a/status/124', blocks: [{ type: 'p', runs: [{ text: '纯文字' }] }] };
  const doc = w.document;
  const el = (key) => doc.getElementById(key);
  Object.assign(globalThis, { window: w, document: doc, Option: w.Option, location: w.location });
  w.scrollTo = () => {};
  chrome.tabs.sendMessage = async (tab, msg) => {
    assert.equal(tab, 19);
    assert.equal(msg.kind, 'zy-read');
    return { notes: [note, plain] };
  };
  chrome.runtime.sendMessage = (msg) => send(msg, w.location.href);
  t.after(() => w.close());
  await import('../x-notes/reader.js');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(el('workspace').hidden, false);
  assert.equal(el('switcher').hidden, false);
  assert.equal(doc.querySelector('video').src, high);
  const select = el('list').querySelector('select');
  select.selectedIndex = 1;
  select.dispatchEvent(new w.Event('change'));
  assert.equal(doc.querySelector('video').src, low);
  el('list').querySelector('button[aria-label]').click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(downloads[0].url, low);
  assert.equal(downloads[0].filename, '简介.mp4');
  assert.equal(el('list').querySelector('.video-name').value, '简介');
  el('markdown').click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(downloads[1].filename, /989\.md$/);
  const docText = await (await fetch(downloads[1].url)).text();
  assert(docText.includes(low) && !docText.includes(high));
  URL.revokeObjectURL(downloads[1].url);
  el('posts').selectedIndex = 1;
  el('posts').dispatchEvent(new w.Event('change'));
  assert.equal(el('videos').hidden, true);
  assert.match(el('preview').textContent, /纯文字/);
  assert(!doc.querySelector('video'));
});

test('未观察到页面媒体时只查询对应的公开帖子，核对视频编号并拒绝错配', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  let count = 0;
  globalThis.fetch = async (url, options) => {
    count++;
    assert.equal(url.origin, 'https://cdn.syndication.twimg.com');
    assert.equal(url.searchParams.get('id'), '989');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    return Response.json({ id_str: '989', mediaDetails: [
      { type: 'photo' }, { type: 'video', video_info: { variants: [{ url: low }, { url: high }] } },
    ] });
  };
  const [a, b] = await Promise.all([send({ kind: 'zy-lookup', id: '989' }, source), send({ kind: 'zy-lookup', id: '989' }, source)]);
  assert.equal(count, 1);
  assert.deepEqual(a, b);
  assert.equal(Zhiye.matchVideo(a.videos, { index: 1, poster: 'https://pbs.twimg.com/ext_tw_video_thumb/66/a.jpg' }, 1)[0].url, high);
  assert.deepEqual(Zhiye.matchVideo(a.videos, { index: 1, poster: 'https://pbs.twimg.com/ext_tw_video_thumb/67/b.jpg' }, 1), []);
  assert.deepEqual((await send({ kind: 'zy-lookup', id: '../bad' }, source)).videos, []);
  assert.equal(count, 1);
});

test('预览页支持自定义文件名，勾选补写后走本地文件下载，关闭时保留直链', async (t) => {
  downloads.length = 0;
  const w = new JSDOM(load('reader.html'), { url: ext + 'reader.html#20', pretendToBeVisual: true }).window;
  t.after(() => w.close());
  const doc = w.document;
  Object.assign(globalThis, { window: w, document: doc, Option: w.Option, location: w.location });
  w.scrollTo = () => {};
  const note = { url: source, blocks: [{ type: 'video', options: [{ url: high, title: '原片标题' }] }] };
  chrome.tabs.sendMessage = async () => ({ notes: [note] });
  chrome.runtime.sendMessage = (msg) => send(msg, w.location.href);
  await import('../x-notes/reader.js?custom');
  await new Promise((resolve) => setImmediate(resolve));
  const name = doc.querySelector('.video-name');
  assert.equal(name.value, '原片标题');
  const tag = doc.querySelector('#embedTitle');
  assert.equal(tag.checked, false);
  name.value = '一楼：全景';
  name.dispatchEvent(new w.Event('input'));
  const btn = doc.querySelector('#list button[aria-label]');
  await btn.onclick();
  assert.equal(downloads[0].filename, '一楼：全景.mp4');
  assert.equal(downloads[0].url, high);
  tag.checked = true;
  const savedFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = savedFetch; });
  globalThis.fetch = async () => new Response(Buffer.from('\x00\x00\x00\x18ftypisom'));
  await btn.onclick();
  assert.equal(downloads[1].filename, '一楼：全景.mp4');
  assert(downloads[1].url.startsWith('blob:'));
  assert.match(doc.getElementById('status').textContent, /已保留原文件内容/);
  URL.revokeObjectURL(downloads[1].url);
});
