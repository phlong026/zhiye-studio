import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { state } from '../public/src/core/state.js';
import { JOB_POLL_INTERVAL_MS } from '../public/src/core/constants.js';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const batch = { id: 'writing', batch_date: '2026-08-08' };
const candidates = [1, 2].map(id => ({ id, candidate_id: 'C00' + id, hotspot_title: '选题 ' + id, status: 'locked' }));
const final = id => ({ id: 10 + id, kind: 'final', candidate_row_id: id, batch_id: batch.id });
const artifact = (id, version) => ({
  id: 20 + id, name: 'article.ai.html', kind: '门禁后 HTML', batch_id: batch.id,
  file_path: 'articles/' + batch.batch_date + '-C00' + id + '/article.ai.html', modified_at: version,
});

// 从实际页面取控件，不为拼错的 ID 或不带 # 的选择器创建假元素。
async function desk(t) {
  const initial = { ...state };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    for (const key of Object.keys(state)) if (!Object.hasOwn(initial, key)) delete state[key];
    Object.assign(state, initial);
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const nodes = new Map();
  const node = id => nodes.get(id) ?? null;
  for (const [tag, id] of html.matchAll(/<[^<>]*\sid="([^"]+)"[^<>]*>/g)) {
    nodes.set(id, Object.assign(new EventTarget(), {
      id, value: '', textContent: '', innerHTML: '', options: [], dataset: {},
      disabled: tag.includes(' disabled'), hidden: tag.includes(' hidden'),
      classList: { remove() {}, add() {}, toggle() {} },
      setAttribute(key, value) { this[key] = value; },
      removeAttribute(key) { delete this[key]; },
      replaceChildren() {},
    }));
  }
  globalThis.document = Object.assign(new EventTarget(), {
    getElementById: node, querySelector: selector => selector.startsWith('#') ? node(selector.slice(1)) : null,
    querySelectorAll: () => [],
  });
  globalThis.window = Object.assign(new EventTarget(), { go: t.mock.fn(), __models: { providers: [{ name: 'test-model', configured: true }] } });
  Object.assign(state, { batches: [batch], activeBatchId: batch.id, models: { providers: [] } });
  const calls = [];
  const api = {
    '/api/batches/writing/candidates': candidates,
    '/api/batches/writing/candidates?kind=hotspot': candidates,
    '/api/batches/writing/documents': [],
    '/api/artifacts?limit=500': [],
    '/api/security/session': { csrfToken: 'local-test' },
    '/api/candidates/1/images': { planned: true, items: [] },
    '/api/candidates/2/images': { planned: false, items: [] },
    '/api/candidates/1/cover': { exists: false },
    '/api/candidates/2/cover': { exists: false },
    '/api/documents/11/delivery-check': { layout: 'current', images: { missing: [] } },
    '/api/documents/12/delivery-check': { layout: 'current', images: { missing: [] } },
  };
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body && JSON.parse(options.body) });
    assert.ok(Object.hasOwn(api, url), '意外的请求 ' + url);
    const answer = api[url];
    return typeof answer === 'function' ? answer(options) : Response.json(answer);
  });
  const suffix = '?' + encodeURIComponent(t.name);
  const { default: preview } = await import('../public/src/views/preview.js' + suffix);
  const { default: cover } = await import('../public/src/views/cover.js' + suffix);
  const click = async id => {
    assert.equal(node(id).disabled, false, id + ' 应可点击');
    node(id).dispatchEvent(new Event('click'));
    await setImmediate();
  };
  const choose = async (id, value) => {
    assert.ok(node(id).innerHTML.includes('value="' + value + '"'));
    node(id).value = String(value);
    node(id).dispatchEvent(new Event('change'));
    await setImmediate();
  };
  return { node, api, preview, cover, click, choose, calls };
}

test('排版入口按当前终稿启用封面，切换已成稿候选后正确交接到封面页', async t => {
  const { node, api, preview, cover, click, choose, calls } = await desk(t);
  await preview();
  assert.equal(node('goto-cover').disabled, true);
  assert.equal(node('run-local-typeset').disabled, true);
  assert.equal(node('image-stage').hidden, true);
  assert.match(node('proof-empty').innerHTML, /尚未生成终稿/);
  api['/api/batches/writing/documents'] = [final(1)];
  await click('refresh-preview');
  assert.equal(node('goto-cover').disabled, false);
  assert.equal(node('run-local-typeset').disabled, false);
  assert.equal(node('typeset-candidate').value, '1');
  api['/api/batches/writing/documents'].push(final(2));
  await preview();
  await choose('typeset-candidate', 2);
  await click('goto-cover');
  assert.deepEqual(window.go.mock.calls.map(call => call.arguments), [['cover']]);
  assert.equal(state.coverCandidateId, '2');
  await cover();
  assert.equal(node('cover-candidate').value, '2');
  assert.match(node('cover-article-info').innerHTML, /选题 2/);
  assert.equal(calls.at(-1).url, '/api/candidates/2/cover');
  assert.equal(state.coverCandidateId, null);
});

test('排版预览在缺少产物、交付完成和缺图时同步切换手机预览、门禁与复制权限', async t => {
  const { node, api, preview, choose, click } = await desk(t);
  api['/api/batches/writing/documents'] = [final(1), final(2)];
  api['/api/artifacts?limit=500'] = [{ ...artifact(1, '旧稿'), batch_id: 'other' }, artifact(2, '另一个候选')];
  await preview();
  await setImmediate();
  assert.equal(node('proof-frame').hidden, true);
  assert.equal(node('proof-frame').src, 'about:blank');
  assert.equal(node('proof-empty').hidden, false);
  assert.equal(node('copy-typeset-html').disabled, true);
  assert.match(node('production-checklist').innerHTML, /缺少 article.ai.html/);
  assert.equal(node('image-stage').hidden, false);
  api['/api/artifacts?limit=500'].push(artifact(1, 'v 2'));
  await click('refresh-preview');
  assert.equal(node('proof-frame').src, '/api/artifacts/21/content?preview=phone&v=v%202');
  assert.equal(node('proof-empty').hidden, true);
  assert.equal(node('proof-frame').hidden, false);
  assert.match(node('production-checklist').innerHTML, /门禁后 HTML<\/b><small>已生成/);
  assert.match(node('delivery-links').innerHTML, /href="\/api\/artifacts\/21\/content"/);
  assert.equal(node('copy-typeset-html').disabled, false);
  assert.equal(node('export-typeset-docx').disabled, false);
  api['/api/candidates/2/images'] = { planned: true, total: 1, manualUnresolved: ['S2'], items: [{ id: 'S2', status: 'missing' }] };
  api['/api/documents/12/delivery-check'].images.missing = ['S2'];
  await choose('typeset-candidate', 2);
  assert.ok(node('proof-frame').src.startsWith('/api/artifacts/22/content?preview=phone'));
  assert.match(node('typeset-status').textContent, /缺少配图：S2/);
  assert.match(node('image-slot-list').innerHTML, /等待供图/);
  assert.equal(node('copy-typeset-html').disabled, true);
  await window.loadImageWorkspace('');
  assert.equal(node('image-stage').hidden, true);
  assert.equal(node('run-local-typeset').disabled, true);
});

test('预览重进只绑定一次，扫描失败后自动刷新且仍能手动刷新和响应排版完成', async t => {
  const { api, preview, node, calls, click } = await desk(t);
  api['/api/batches/writing/documents'] = [final(1)];
  api['/api/artifacts/reindex'] = () => Response.json({ error: '产物目录忙' }, { status: 503 });
  await preview();
  await preview();
  await setImmediate();
  calls.length = 0;
  await click('preview-reindex');
  assert.equal(node('preview-reindex').disabled, false);
  assert.equal(node('toast').textContent, '产物目录忙');
  assert.deepEqual(calls.filter(call => call.method === 'POST').map(call => call.url), ['/api/artifacts/reindex']);
  const scans = () => calls.filter(call => call.url === '/api/artifacts?limit=500').length;
  assert.equal(scans(), 1);
  api['/api/artifacts?limit=500'] = [artifact(1, 'v1')];
  await click('refresh-preview');
  assert.equal(scans(), 2);
  assert.equal(node('proof-frame').src, '/api/artifacts/21/content?preview=phone&v=v1');
  api['/api/artifacts?limit=500'] = [artifact(1, 'v2')];
  document.dispatchEvent(new Event('typeset:completed'));
  await setImmediate();
  assert.equal(scans(), 3);
  assert.equal(node('proof-frame').src, '/api/artifacts/21/content?preview=phone&v=v2');
});

test('封面页重复挂载后切换文章，生成失败可重试且只轮询当前文章并展示下载链接', async t => {
  const { api, cover, node, calls, click, choose } = await desk(t);
  await cover();
  assert.equal(node('generate-cover').disabled, true);
  assert.match(node('cover-empty').innerHTML, /尚未生成终稿/);
  api['/api/batches/writing/documents'] = [final(1), final(2)];
  await cover();
  await choose('cover-candidate', 2);
  assert.equal(node('cover-status').textContent, '尚未生成封面图');
  assert.match(node('cover-provider').innerHTML, /test-model/);
  node('cover-provider').value = 'test-model';
  const endpoint = '/api/candidates/2/cover/generate';
  api[endpoint] = () => Response.json({ error: '临时不可用' }, { status: 503 });
  await click('generate-cover');
  assert.match(node('cover-status').textContent, /生成失败：临时不可用/);
  assert.equal(node('generate-cover').disabled, false);
  api[endpoint] = { id: 'second' };
  api['/api/jobs/second'] = { status: 'completed', candidateId: 2 };
  await click('generate-cover');
  assert.equal(node('generate-cover').disabled, true);
  api['/api/candidates/2/cover'] = { exists: true, mode: 'ai-visual', modifiedAt: '2026-08-08T00:00:00Z', aiVisualHtmlAvailable: true };
  t.mock.timers.tick(JOB_POLL_INTERVAL_MS);
  await setImmediate();
  const writes = calls.filter(call => call.method === 'POST');
  assert.deepEqual(writes.map(call => [call.url, call.body]), [[endpoint, { provider: 'test-model' }], [endpoint, { provider: 'test-model' }]]);
  assert.equal(calls.filter(call => call.url === '/api/jobs/second').length, 1);
  assert.equal(node('generate-cover').disabled, false);
  assert.equal(node('cover-image').hidden, false);
  assert.equal(node('cover-image').src, '/api/candidates/2/cover/local?v=2026-08-08T00%3A00%3A00Z');
  assert.equal(node('download-cover').href, node('cover-image').src);
  assert.equal(node('cover-ai-html').href, '/api/candidates/2/cover/ai-html');
});

test('排版页由终稿切到草稿清空前文预览并关闭交付入口，切回终稿可恢复', async t => {
  const { api, preview, node, choose } = await desk(t);
  api['/api/batches/writing/documents'] = [final(1), { ...final(2), kind: 'draft' }];
  api['/api/artifacts?limit=500'] = [artifact(1, 'v1')];
  await preview();
  await setImmediate();
  assert.equal(node('proof-frame').hidden, false);
  await choose('typeset-candidate', 2);
  assert.equal(node('proof-frame').src, 'about:blank');
  assert.equal(node('proof-frame').hidden, true);
  assert.match(node('proof-empty').innerHTML, /选题 2/);
  assert.doesNotMatch(node('delivery-links').innerHTML, /artifacts\/21/);
  assert.equal(node('image-stage').hidden, true);
  const actions = ['goto-cover', 'run-local-typeset', 'copy-typeset-html', 'export-typeset-docx'];
  for (const id of actions) assert.equal(node(id).disabled, true, id);
  await choose('typeset-candidate', 1);
  assert.equal(node('proof-frame').src, '/api/artifacts/21/content?preview=phone&v=v1');
  for (const id of actions) assert.equal(node(id).disabled, false, id);
});

test('封面页在已有封面的终稿和只有草稿的选题间切换时同步下载和生成门禁', async t => {
  const { api, cover, node, choose } = await desk(t);
  api['/api/batches/writing/documents'] = [final(1), { ...final(2), kind: 'draft' }];
  api['/api/candidates/1/cover'] = { exists: true, modifiedAt: '2026-08-08', aiVisualHtmlAvailable: true };
  await cover();
  assert.equal(node('download-cover').hidden, false);
  await choose('cover-candidate', 2);
  assert.equal(node('generate-cover').disabled, true);
  assert.equal(node('cover-image').hidden, true);
  assert.equal(node('download-cover').hidden, true);
  assert.equal(node('cover-ai-html').hidden, true);
  assert.match(node('cover-empty').innerHTML, /选题 2/);
  assert.match(node('cover-status').textContent, /终稿/);
  await choose('cover-candidate', 1);
  assert.equal(node('generate-cover').disabled, false);
  assert.equal(node('download-cover').hidden, false);
  assert.equal(node('cover-image').src, '/api/candidates/1/cover/local?v=2026-08-08');
});

async function designInput(t, documentRow) {
  const candidateId = documentRow.kind === 'daily-final' ? null : 1;
  const { runCoverImageJob } = await import('../server/features/articles/application/cover-image-generator.mjs');
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'history-cover-'));
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  // 在真实封面入口发出第一条设计请求后停止，不访问模型、运行截图或写入产物。
  const store = {
    getBatch: id => id === batch.id && batch,
    getCandidate: id => candidates.find(item => item.id === id),
    getDocument: (batchId, id, kind) => batchId === batch.id && id === candidateId && kind === documentRow.kind && documentRow,
  };
  const stop = new Error('已捕获封面输入');
  const gateway = { complete: t.mock.fn(async () => { throw stop; }) };
  await assert.rejects(runCoverImageJob({ gateway, store, batchId: batch.id, candidateId, workspaceRoot }), error => error === stop);
  assert.equal(gateway.complete.mock.callCount(), 1);
  const input = gateway.complete.mock.calls[0].arguments[0];
  assert.equal(input.purpose, 'cover-design-scheme');
  return JSON.parse(input.messages.find(message => message.role === 'user').content);
}

test('编辑器重存终稿时用正文一级标题替换旧标题，封面设计收到同一标题与首段', async t => {
  const { api, node, click, calls } = await desk(t);
  // 只挂编辑控件，不创建富文本区。模拟本地文稿服务，保留编辑器提交的原始标题。
  const find = document.getElementById;
  document.getElementById = id => id === 'markdown-preview' ? null : find(id);
  document.querySelector = selector => {
    if (selector.includes('doc-kind')) return { value: 'final', checked: true };
    if (selector.startsWith('#')) return node(selector.slice(1));
    return new EventTarget();
  };
  node('view-editor').querySelectorAll = selectors => selectors.split(',').map(item => node(item.slice(1))).filter(Boolean);
  node('writing-candidate').options = [{ value: '1' }];
  const summary = '这是新版本发布后可以直接核实的一段正文摘要。';
  let documentRow = { ...final(1), title: '过期的旧标题', content: '# 正文里的发布标题\n\n' + summary };
  api['/api/system/settings'] = {};
  api['/api/documents/11/review-issues'] = { issues: [] };
  api['/api/batches/writing/documents?candidateId=1&kind=final'] = documentRow;
  api['/api/batches/writing/documents'] = ({ method, body }) => {
    if (method !== 'PUT') return Response.json([documentRow]);
    documentRow = { ...documentRow, ...JSON.parse(body) };
    return Response.json(documentRow);
  };
  const { default: editor } = await import('../public/src/views/editor.js?history-cover');
  await editor();
  await setImmediate();
  assert.equal(node('article-title').value, '过期的旧标题');
  await click('save-document');
  const saved = calls.filter(call => call.method === 'PUT');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].body.kind, 'final');
  assert.equal(saved[0].body.candidateId, 1);
  assert.equal(saved[0].body.title, '正文里的发布标题');
  assert.equal(saved[0].body.content, '# 正文里的发布标题\n\n' + summary);
  assert.equal(node('article-title').value, saved[0].body.title);
  const payload = await designInput(t, documentRow);
  assert.equal(payload.title, '正文里的发布标题');
  assert.equal(payload.summary, summary);

  window.markdownit = (await import('markdown-it')).default;
  const fenced = '~~~md\n# 示例标题\n~~~\n\n# 实际新标题\n\n' + summary;
  node('markdown-editor').value = fenced;
  node('markdown-editor').dispatchEvent(new Event('input'));
  await click('save-document');
  const update = calls.filter(call => call.method === 'PUT').at(-1);
  assert.equal(update.body.content, fenced);
  assert.equal(update.body.title, '实际新标题');
});

test('未重存旧终稿的标题字段与正文不一致时，封面取正文一级标题', async t => {
  const withoutHeading = await designInput(t, { ...final(1), title: '保留文稿标题', content: '## 小节\n\n正文' });
  assert.equal(withoutHeading.title, '保留文稿标题');
  const daily = await designInput(t, { kind: 'daily-final', title: '今日早报', content: '## 新闻一览\n\n正文' });
  assert.equal(daily.title, '今日早报');
  const payload = await designInput(t, { ...final(1), title: '过期的旧标题', content: '# 正文里的发布标题\n\n正文' });
  assert.equal(payload.title, '正文里的发布标题');
});

test('迟到的配图请求不能覆盖新候选的图位和复制门禁', async t => {
  const { api, preview, choose, node, calls } = await desk(t);
  const late = Promise.withResolvers();
  api['/api/batches/writing/documents'] = [final(1), final(2)];
  api['/api/artifacts?limit=500'] = [artifact(2, 'v2')];
  api['/api/candidates/1/images'] = () => late.promise;
  api['/api/candidates/2/images'] = { planned: true, total: 1, manualUnresolved: ['B'], items: [{ id: 'B', content: '当前封面', status: 'missing' }] };
  await preview();
  assert.ok(calls.some(call => call.url === '/api/candidates/1/images'));
  await choose('typeset-candidate', 2);
  assert.match(node('image-slot-list').innerHTML, /当前封面/);
  late.resolve(Response.json({ planned: true, items: [{ id: 'A', content: '旧图位' }] }));
  await setImmediate();
  assert.equal(String(state.imageWorkspace.candidateId), '2');
  assert.match(node('image-slot-list').innerHTML, /当前封面/);
  assert.equal(node('copy-typeset-html').disabled, true);
});

test('迟到的封面请求不能替换新候选的封面、下载和设计入口', async t => {
  const { api, cover, choose, node, calls } = await desk(t);
  const late = Promise.withResolvers();
  api['/api/batches/writing/documents'] = [final(1), final(2)];
  api['/api/candidates/1/cover'] = () => late.promise;
  api['/api/candidates/2/cover'] = { exists: true, modifiedAt: 'v2', aiVisualHtmlAvailable: true };
  const first = cover();
  await setImmediate();
  assert.ok(calls.some(call => call.url === '/api/candidates/1/cover'));
  await choose('cover-candidate', 2);
  assert.equal(node('cover-image').src, '/api/candidates/2/cover/local?v=v2');
  late.resolve(Response.json({ exists: true, modifiedAt: 'v1' }));
  await first;
  assert.equal(node('cover-image').src, '/api/candidates/2/cover/local?v=v2');
  assert.equal(node('download-cover').href, node('cover-image').src);
  assert.equal(node('cover-ai-html').href, '/api/candidates/2/cover/ai-html');
  assert.equal(node('cover-ai-html').hidden, false);
});

test('配图文件读取期间切换选题，旧文件不得写入新候选的同名图位', async t => {
  const { api, preview, choose, calls, node } = await desk(t);
  const previous = { CSS: globalThis.CSS, FileReader: globalThis.FileReader };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  const readers = [];
  globalThis.CSS = { escape: value => value };
  globalThis.FileReader = class {
    readAsDataURL(file) {
      readers.push(() => { this.result = 'data:image/png;base64,WA=='; this.onload(); });
    }
  };
  api['/api/batches/writing/documents'] = [final(1), final(2)];
  for (const id of [1, 2]) {
    api['/api/candidates/' + id + '/images'] = { planned: true, items: [{ id: 'slot', status: 'missing' }] };
    api['/api/candidates/' + id + '/images/slot'] = { ok: true };
  }
  await preview();
  await setImmediate();
  const find = document.querySelector;
  const pickFile = async name => {
    assert.match(node('image-slot-list').innerHTML, /data-image-id="slot"/);
    const card = { dataset: { imageId: 'slot' }, querySelector: selector => selector === '[data-image-file]' ? input : null };
    const input = {
      files: [new File(['X'], name, { type: 'image/png' })],
      matches: selector => selector === '[data-image-file]',
      closest: selector => selector === '[data-image-id]' ? card : null,
    };
    document.querySelector = selector => selector === '[data-image-id="slot"]' ? card : find(selector);
    const change = new Event('change');
    Object.defineProperty(change, 'target', { value: input });
    document.dispatchEvent(change);
    await setImmediate();
    assert.equal(readers.length, 1);
    return readers.shift();
  };
  const completeA = await pickFile('first.png');
  await choose('typeset-candidate', 2);
  completeA();
  await setImmediate();
  assert.equal(String(state.imageWorkspace.candidateId), '2');
  const completeB = await pickFile('second.png');
  completeB();
  await setImmediate();
  const writes = calls.filter(call => call.method === 'POST');
  assert.deepEqual(writes.filter(call => call.url === '/api/candidates/2/images/slot').map(call => call.body.fileName), ['second.png']);
  for (const call of writes) {
    const owner = call.body.fileName === 'first.png' ? 1 : 2;
    assert.equal(call.url, '/api/candidates/' + owner + '/images/slot');
  }
});

test('排版按批次和完整候选目录找文件，排除编号前缀相同和已登记给另一篇的 HTML', async t => {
  const { api, preview, node } = await desk(t);
  api['/api/batches/writing/documents'] = [final(1)];
  api['/api/artifacts?limit=500'] = [
    { ...artifact(1, 'wrong'), candidate_row_id: 2 },
    { ...artifact(1, 'prefix'), file_path: 'articles/2026-08-08-C0010/article.ai.html' },
    { ...artifact(1, 'active'), file_path: 'articles/writing-c001/article.ai.html' },
  ];
  await preview();
  await setImmediate();
  assert.equal(node('proof-frame').src, '/api/artifacts/21/content?preview=phone&v=active');
  assert.equal(node('delivery-links').innerHTML.split('artifacts/21/content').length - 1, 1);
});

test('封面状态未返回前不能绕过覆盖确认，取消重生成不发起任务', async t => {
  const { api, node, cover, click, calls } = await desk(t);
  const pending = Promise.withResolvers();
  api['/api/batches/writing/documents'] = [final(1)];
  api['/api/candidates/1/cover'] = () => pending.promise;
  const opened = cover();
  await setImmediate();
  assert.equal(node('generate-cover').disabled, true);
  pending.resolve(Response.json({ exists: true, modifiedAt: 'v1' }));
  await opened;
  const original = document.getElementById;
  document.getElementById = id => id === 'confirm-dialog' ? null : original(id);
  window.confirm = t.mock.fn(() => false);
  await click('generate-cover');
  assert.equal(window.confirm.mock.callCount(), 1);
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
  assert.equal(node('generate-cover').disabled, false);
});

test('只有早报终稿时预览、图位和封面沿用批次身份，不借用文章候选', async t => {
  const { api, preview, cover, node, calls } = await desk(t);
  api['/api/batches/writing/candidates'] = [];
  api['/api/batches/writing/candidates?kind=hotspot'] = [];
  api['/api/batches/writing/documents'] = [{ id: 11, kind: 'daily-final', candidate_row_id: null, title: '早报' }];
  api['/api/artifacts?limit=500'] = [{ ...artifact(1, 'daily'), file_path: 'articles/writing/daily/article.ai.html' }];
  api['/api/batches/writing/daily/images'] = { planned: true, items: [] };
  api['/api/batches/writing/daily/cover'] = { exists: true, modifiedAt: 'v2' };
  await preview();
  await setImmediate();
  assert.equal(node('proof-frame').src, '/api/artifacts/21/content?preview=phone&v=daily');
  assert.equal(state.imageWorkspace.daily, true);
  await cover();
  assert.equal(node('generate-cover').disabled, false);
  assert.equal(node('download-cover').href, '/api/batches/writing/daily/cover/local?v=v2');
  assert.equal(calls.some(call => call.url.startsWith('/api/candidates/')), false);
});
test('早报概览在同批普通稿已选中时仍能打开本期排版和封面，切回普通稿仍有效', async t => {
  const { api, node, preview, cover, click, choose } = await desk(t);
  const { renderDailyOverview } = await import('../public/src/views/daily-overview.js');
  api['/api/daily?batchId=writing'] = {};
  api['/api/batches/writing/documents'] = [final(1), { id: 12, kind: 'daily-final', candidate_row_id: null, title: '每日早报' }];
  api['/api/artifacts?limit=500'] = [artifact(1, 'one'), { ...artifact(2, 'daily'), file_path: 'articles/writing/daily/article.ai.html' }];
  api['/api/batches/writing/daily/images'] = { planned: true, items: [] };
  api['/api/batches/writing/daily/cover'] = { exists: true, modifiedAt: 'v3' };
  Object.assign(state, { articleTopicBatchId: batch.id, articleTopicId: 1 });
  await renderDailyOverview(batch);
  function open(action) {
    const event = new Event('click');
    const button = { dataset: { dailyOverviewAction: action } };
    Object.defineProperty(event, 'target', { value: { closest: s => s === '[data-daily-overview-action]' ? button : null } });
    document.dispatchEvent(event);
  }
  open('preview');
  assert.equal(state.previewCandidateId, 'daily');
  await preview();
  await setImmediate();
  assert.equal(node('typeset-candidate').value, 'daily');
  assert.equal(state.imageWorkspace.daily, true);
  assert.equal(node('proof-frame').src, '/api/artifacts/22/content?preview=phone&v=daily');
  await click('goto-cover');
  assert.equal(state.coverCandidateId, 'daily');
  await cover();
  assert.equal(node('cover-candidate').value, 'daily');
  assert.equal(node('download-cover').href, '/api/batches/writing/daily/cover/local?v=v3');
  await choose('cover-candidate', 1);
  assert.equal(node('download-cover').hidden, true);
  open('cover');
  assert.equal(state.coverCandidateId, 'daily');
  await choose('typeset-candidate', 1);
  assert.equal(node('proof-frame').src, '/api/artifacts/21/content?preview=phone&v=one');
});

test('导出中途换稿不能把前一篇的 HTML 和新候选配图拼成同一份 Word', async t => {
  const { api, preview, node, calls, click, choose } = await desk(t);
  const late = Promise.withResolvers();
  api['/api/batches/writing/documents'] = [final(1), final(2)];
  api['/api/artifacts?limit=500'] = [artifact(1, 'old'), artifact(2, 'new')];
  api['/api/artifacts/21/content?preview=phone&v=old'] = () => late.promise;
  window.docx = { Document: class {}, Packer: {} };
  await preview();
  await setImmediate();
  await click('export-typeset-docx');
  assert.ok(calls.some(call => call.url.includes('/artifacts/21/content')));
  await choose('typeset-candidate', 2);
  const before = calls.length;
  late.resolve(new Response('<h1>上一份</h1>'));
  await setImmediate();
  assert.equal(calls.length, before);
  assert.match(node('toast').textContent, /当前文章已切换/);
});

test('封面原题忽略 Markdown 围栏中的示例标题，未闭合的代码不能伪装成正文', async t => {
  for (const fence of ['```', '~~~~']) {
    const code = fence + 'md\n# 代码里的标题\n';
    const row = { ...final(1), title: '文稿名', content: code + fence + '\n\n# 真正标题\n\n正文' };
    assert.equal((await designInput(t, row)).title, '真正标题');
    assert.equal((await designInput(t, { ...row, content: code })).title, '文稿名');
  }
});
