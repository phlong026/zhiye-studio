import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { state } from '../public/src/core/state.js';
import { AUTOSAVE_DELAY_MS } from '../public/src/core/constants.js';

const article = (id, kind = 'draft') => ({
  id, kind, candidate_row_id: id, batch_id: 'a', title: '文章' + id, content: '正文' + id + kind,
});
const missing = () => Response.json({ code: 'DOCUMENT_NOT_FOUND', error: '尚无文稿' }, { status: 404 });

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

async function desk(t) {
  const initial = { ...state };
  t.after(() => { delete globalThis.window; delete globalThis.document; Object.assign(state, initial); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const nodes = new Map();
  function node(id) {
    if (id === 'markdown-preview') return null;
    if (nodes.has(id)) return nodes.get(id);
    const el = Object.assign(new EventTarget(), {
      value: '', textContent: '', className: '', dataset: {}, setAttribute() {},
      classList: { add() {}, remove() {}, toggle() {}, contains: name => el.className.split(' ').includes(name) },
      querySelectorAll: selector => selector.split(',').filter(s => s.startsWith('#')).map(s => node(s.slice(1))),
    });
    nodes.set(id, el);
    return el;
  }
  const select = node('writing-candidate');
  select.options = ['1', '2'].map(value => ({ value }));
  const radio = node('kind');
  radio.value = 'draft';
  globalThis.window = new EventTarget();
  globalThis.document = {
    getElementById: node, querySelectorAll: () => [],
    querySelector: s => s.includes('doc-kind') ? radio : node(s),
  };
  Object.assign(state, { activeBatchId: 'a', batches: [{ id: 'a' }], articleTopicBatchId: 'a', articleTopicId: 1 });
  const candidates = [1, 2].map(id => ({ id, status: 'locked', hotspot_title: '文章' + id }));
  const puts = [];
  const api = { load: (id, kind) => Response.json(article(id, kind)), save: body => Response.json({ ...article(body.candidateId, body.kind), ...body }) };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname, searchParams } = new URL(url, 'http://localhost');
    if (pathname.endsWith('/candidates')) return Response.json(candidates);
    if (pathname.endsWith('/documents')) {
      if (options.method === 'PUT') {
        const body = JSON.parse(options.body);
        puts.push({ pathname, ...body });
        return api.save(body);
      }
      if (!searchParams.has('candidateId')) return api.list?.() ?? Response.json([]);
      return api.load(Number(searchParams.get('candidateId')), searchParams.get('kind'));
    }
    return Response.json({ providers: [] });
  });
  const { default: open } = await import('../public/src/views/editor.js?' + encodeURIComponent(t.name));
  await open();
  const load = (id, kind = 'draft') => {
    select.value = String(id);
    radio.value = kind;
    return window.loadSelectedDocument();
  };
  const editor = node('markdown-editor');
  const click = id => node(id).dispatchEvent(new Event('click'));
  const type = value => { editor.value = value; editor.dispatchEvent(new Event('input')); };
  assert.equal(editor.value, article(1).content);
  return { node, load, editor, api, puts, click, type };
}

test('切换文章时禁止保存旧正文，普通 404 保留原文，点击重试只重新加载', async t => {
  const { node, load, editor, api, puts, click } = await desk(t);
  const pending = deferred();
  api.load = () => pending.promise;
  const loading = load(2);
  click('save-document');
  await setImmediate();
  assert.deepEqual(puts, []);
  pending.resolve(Response.json({ error: '候选不存在' }, { status: 404 }));
  await loading;
  assert.equal(editor.value, article(1).content);
  assert.match(node('toast').textContent, /加载失败/);
  assert.match(node('document-save-state').textContent, /重试/);
  click('save-document');
  api.load = () => Response.json(article(2));
  click('document-save-state');
  await setImmediate();
  assert.deepEqual(puts, []);
  assert.equal(editor.value, article(2).content);
  assert.equal(editor.disabled, false);
  click('save-document');
  await setImmediate();
  assert.deepEqual(puts.map(p => [p.candidateId, p.content]), [[2, article(2).content]]);
});

test('仅已核实无正文的 404 开启新稿，自动保存到正确候选', async t => {
  const { load, editor, api, type, puts } = await desk(t);
  api.load = missing;
  await load(2);
  assert.equal(editor.value, '# 文章2\n\n');
  type('新的草稿');
  t.mock.timers.tick(AUTOSAVE_DELAY_MS);
  await setImmediate();
  assert.deepEqual(puts.map(p => [p.candidateId, p.kind, p.content]), [[2, 'draft', '新的草稿']]);
});

test('切换终稿失败后禁写，迟到的旧加载错误不覆盖新的成功结果', async t => {
  const { node, load, editor, api, puts, click } = await desk(t);
  api.load = async () => { throw new Error('断网'); };
  await load(1, 'final');
  click('save-document');
  await setImmediate();
  assert.deepEqual(puts, []);
  const pending = deferred();
  api.load = () => pending.promise;
  const stale = load(1, 'final');
  api.load = () => Response.json(article(2));
  await load(2);
  node('toast').textContent = '';
  pending.reject(new Error('旧请求失败'));
  await stale;
  assert.equal(node('toast').textContent, '');
  assert.equal(editor.value, article(2).content);
});

test('旧保存回执不能打断新文稿加载或把新稿标记为已保存', async t => {
  const { node, load, editor, api, click } = await desk(t);
  const saving = deferred();
  api.save = () => saving.promise;
  click('save-document');
  await setImmediate();
  const pending = deferred();
  api.load = () => pending.promise;
  const loading = load(2);
  saving.resolve(Response.json(article(1)));
  await setImmediate();
  pending.resolve(Response.json(article(2)));
  await loading;
  assert.equal(editor.value, article(2).content);
  assert.doesNotMatch(node('toast').textContent, /已保存/);
});

test('自动保存到期前跨批次切换，即使候选编号相同也不写入', async t => {
  const { type, puts } = await desk(t);
  type('旧批次正文');
  state.activeBatchId = 'b';
  t.mock.timers.tick(AUTOSAVE_DELAY_MS);
  await setImmediate();
  assert.deepEqual(puts, []);
});

test('迟到的候选列表和正文都不能覆盖后来打开的文稿', async t => {
  const { load, editor, api } = await desk(t);
  const list = deferred();
  api.list = () => list.promise;
  const opening = window.loadWritingDeskForCandidate(1, 'draft');
  await setImmediate();
  const pending = deferred();
  api.load = () => pending.promise;
  const stale = load(1);
  api.load = () => Response.json(article(2));
  await load(2);
  list.resolve(Response.json([]));
  pending.resolve(Response.json(article(1)));
  await Promise.all([opening, stale]);
  assert.equal(editor.value, article(2).content);
});

test('接口成功但文稿归属不匹配时仍保留原文并锁定保存', async t => {
  const { load, editor, api, puts, click } = await desk(t);
  api.load = () => Response.json(article(1, 'final'));
  await load(2, 'final');
  click('save-document');
  await setImmediate();
  assert.equal(editor.value, article(1).content);
  assert.equal(editor.disabled, true);
  assert.deepEqual(puts, []);
});

test('写入回执缺失或错配身份时不报成功，保留修改并允许原稿重试', async t => {
  const { node, api, editor, type, click, puts } = await desk(t);
  const save = api.save;
  type('未确认的修改');
  for (const wrong of [{ batch_id: 'b' }, { candidate_row_id: 2 }, { kind: 'final' }, { id: null }, { batch_id: undefined }, { content: "旧版本" }]) {
    api.save = body => Response.json({ ...article(1), ...body, ...wrong });
    click('save-document');
    await setImmediate();
    assert.match(node('document-save-state').className, /error/);
    assert.doesNotMatch(node('toast').textContent, /已保存/);
    assert.equal(editor.value, '未确认的修改');
  }
  api.save = save;
  click('document-save-state');
  await setImmediate();
  assert.match(node('document-save-state').className, /saved/);
  assert.equal(puts.length, 7);
  assert.ok(puts.every(p => p.candidateId === 1 && p.content === editor.value));
});
