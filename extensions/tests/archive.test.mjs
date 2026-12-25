import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildArchive, zip } from '../x-notes/archive.js';
import { normalize, format } from '../x-notes/layout.js';
const css = readFileSync(new URL('../x-notes/note.css', import.meta.url), 'utf8');
const jpg = 'https://pbs.twimg.com/media/x?format=jpg&name=small';
const file = 'https://video.twimg.com/amplify_video/234/vid/avc1/1280x720/h.mp4?tag=1';
const small = file.replace('1280x720', '640x360');
const paragraph = (text) => ({ type: 'p', runs: [{ text }] });
const note = normalize({
  title: '图文 <script> 标题', author: '作者', url: 'https://x.com/example/status/12345', article: true,
  blocks: [paragraph('一、全景'), { type: 'image', src: jpg, alt: '院子' }, paragraph('二、看视频'),
    { type: 'video', options: [{ url: file }, { url: small }], poster: jpg }, paragraph('三、结束')],
});
const image = Buffer.from([255, 216, 255, 224, 0, 16]);
const mp4 = Buffer.from('\x00\x00\x00\x18ftypisom');
function mockFetch(t, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = fn;
  t.after(() => { globalThis.fetch = real; });
}
async function unpack(t, blob) {
  const dir = mkdtempSync(join(tmpdir(), 'zy-note-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = join(dir, 'note.zip');
  writeFileSync(filename, new Uint8Array(await blob.arrayBuffer()));
  execFileSync('unzip', ['-t', filename]);
  return (path) => execFileSync('unzip', ['-p', filename, path]);
}

test('离线 ZIP 通过解压与 CRC 校验，图文顺序不变，媒体路径指向原始字节', async (t) => {
  const requested = [];
  mockFetch(t, async (url, opts) => {
    assert.equal(opts.credentials, 'omit');
    requested.push(url);
    return new Response(url.includes('pbs.') ? image : mp4);
  });
  const { blob, failed } = await buildArchive(note, css);
  assert.deepEqual(failed, []);
  assert.deepEqual(requested, [jpg.replace('small', 'orig'), file]);
  const read = await unpack(t, blob);
  const html = read('index.html').toString();
  assert.match(decodeURIComponent(html.split('<body>')[1]), /一、全景[\s\S]+media\/01.jpg[\s\S]+二、看视频[\s\S]+media\/图文 script 标题\.mp4[\s\S]+三、结束/);
  assert.doesNotMatch(html, /<script>|twimg\.com|blob:/);
  assert.match(decodeURIComponent(read('note.md').toString()), /\[视频 01 · MP4\]\(media\/图文 script 标题\.mp4\)/);
  assert.deepEqual(read('media/01.jpg'), image);
  assert.deepEqual(read('media/*.mp4'), mp4);
});

test('原图不可用时回退，清晰度可选，错误页不能冒充 mp4', async (t) => {
  const requests = [];
  mockFetch(t, async (url) => {
    requests.push(url);
    if (url.includes('orig')) return new Response('', { status: 404 });
    if (url === jpg) return new Response(image);
    return new Response('<html>error</html>');
  });
  const { blob, failed } = await buildArchive(note, css, { selections: new Map([[1, 1]]) });
  assert.deepEqual(failed, ['视频 01']);
  assert(requests.includes(small) && !requests.includes(file) && requests.includes(jpg));
  const read = await unpack(t, blob);
  const html = read('index.html').toString();
  assert.match(html, /media\/02-cover.jpg/);
  assert.match(html, /未保存，查看原帖/);
  assert.doesNotMatch(html, /<video|twimg.com/);
});

test('拒绝跨站下载、伪造域名、临时 URL 和不受信任标签', () => {
  for (const u of ['https://video.twimg.com.evil.test/a.mp4', 'https://video.twimg.com@evil.test/a.mp4', 'data:video/mp4,0',
    'https://video.twimg.com/a.m3u8', 'https://video.twimg.com/init.mp4', 'blob:https://x.com/1', 'https://evil.test/a.mp4']) {
    assert.equal(Zhiye.mp4(u), '');
  }
  assert.equal(Zhiye.mp4(file.replace('video.', 'video-s.')), file.replace('video.', 'video-s.'));
  assert.equal(Zhiye.fileKey('../../escape', -1), 'X-note-video-01.mp4');
  assert.equal(normalize({ url: 'https://x.com.evil.test/status/123', blocks: [paragraph('hi')] }), null);
  const n = normalize({ url: 'https://x.com/w/status/111', blocks: [{ type: 'script', runs: [] }, paragraph('<img onerror="go()">')] });
  assert.doesNotMatch(format(n), /<img|<script/);
});

test('取消打包立即停止，不会保存残缺 ZIP', async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(buildArchive(note, css, { signal: ctrl.signal }), { name: 'AbortError' });
  await assert.rejects(zip([{ name: 'bad', data: { size: 2 ** 32 } }]), RangeError);
});

test('无媒体帖子也可单独打包', async (t) => {
  const { blob } = await buildArchive(normalize({ url: note.url, blocks: [paragraph('单独的文本')] }), css);
  const read = await unpack(t, blob);
  assert.match(read('index.html').toString(), /单独的文本/);
});

test('单独导出 MD 为 UTF-8 文档，原图与所选视频直接内联，原帖地址可回查', async () => {
  const { standaloneMarkdown } = await import('../x-notes/layout.js');
  const { blob, filename } = standaloneMarkdown(note, new Map([[1, 1]]));
  assert.match(filename, /^X-图文-.*12345\.md$/);
  assert.equal(blob.type, 'text/markdown;charset=utf-8');
  const content = await blob.text();
  assert.match(content, /一、全景[\s\S]+name=orig[\s\S]+二、看视频[\s\S]+<video[\s\S]+640x360[\s\S]+三、结束/);
  assert.match(content, /\[视频 01 · MP4\]\(https:\/\/video\.twimg\.com/);
  assert(content.includes(note.url));
  assert.doesNotMatch(content, /1280x720|<script>|blob:|\(media\//);
});

test('文件名清理路径、控制字符与保留名称，避免过长、重复后缀及重名', () => {
  assert.equal(Zhiye.fileKey(123, 1, '.../成片: 民宿? "正片".mp4'), '成片 民宿 正片.mp4');
  assert.equal(Zhiye.fileKey(123, 2, 'CON', 2), '_CON-02.mp4');
  assert.equal(Zhiye.fileKey(123, 1, '\u202e \t/\\'), 'X-123-video-01.mp4');
  assert(Buffer.byteLength(Zhiye.fileKey(123, 1, '庭院🌷'.repeat(200), 4)) <= 190);
  assert.equal(Zhiye.fileKey(123, 1, '庭院', 2), '庭院-01.mp4');
  assert.equal(Zhiye.fileKey(123, 2, '庭院', 2), '庭院-02.mp4');
});

test('手动改名在 ZIP 中生效，文件路径的空格、井号、百分号正确编码', async (t) => {
  const edited = structuredClone(note);
  edited.blocks[3].customTitle = '露台 #3 100%';
  mockFetch(t, async (url) => new Response(url.includes('pbs.') ? image : mp4));
  const { blob } = await buildArchive(edited, css);
  const read = await unpack(t, blob);
  const path = 'media/' + encodeURIComponent('露台 #3 100%.mp4');
  assert(read('note.md').toString().includes('](' + path + ')'));
  assert(read('index.html').toString().includes('src="' + path + '"'));
  assert.deepEqual(read('media/*.mp4'), mp4);
});
