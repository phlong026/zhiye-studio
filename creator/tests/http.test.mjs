import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createStudio } from '../studio.mjs';
import { studioServer } from '../server.mjs';

async function start(t, options = {}) {
  const studio = createStudio({ filename: ':memory:', defaults: false, ...options });
  const server = studioServer(studio).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    studio.close();
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = (path, body, origin = url) =>
    fetch(url + '/api/' + path, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-zhiyestudio': '1' },
      body: JSON.stringify(body),
    });
  return { url, post };
}
test('只向工作台提供有效接口，跨站不可发起采集或创作，临时密钥不会返回', async (t) => {
  const { url, post } = await start(t);
  assert.equal((await fetch(url + '/creator/studio.mjs')).status, 404);
  assert.equal((await fetch(url + '/api/state', { headers: { origin: 'https://unrelated.example' } })).status, 403);
  assert.equal((await post('refresh', {}, 'https://example.org')).status, 403);
  assert.equal((await fetch(url + '/api/compose', { method: 'POST', body: '{}' })).status, 403);
  const r = await post('configure', { type: 'x', key: 'ephemeral-example' });
  assert.equal((await r.json()).x, true);
  const state = await (await fetch(url + '/api/state')).text();
  assert.equal(state.includes('ephemeral-example'), false);
});
test('从录入素材到保存草稿，输出可编辑的三个平台版本并可重新打开', async (t) => {
  const { url, post } = await start(t);
  const item = { title: '素材', summary: '今天的观察', url: 'https://example.org/source' };
  const result = await (await post('item', item)).json();
  assert.equal(typeof result.id, 'string');
  assert.equal((await post('item', item)).status, 400);
  const d = { title: '编辑的视角', itemIds: [result.id], angle: '我的观点' };
  const topic = await (await post('topic', d)).json();
  for (const platform of ['wechat', 'x', 'xhs']) {
    const req = { ...d, platform, skillIds: ['facts', platform], topicId: topic.id, mode: 'outline' };
    const prompt = await (await post('prompt', req)).json();
    assert.match(prompt.prompt, /今天的观察/);
    const draft = await (await post('compose', req)).json();
    assert.equal(draft.topicId, topic.id);
    assert.equal((await post('save', { ...draft, body: '重新编辑' })).status, 200);
    assert.equal((await (await fetch(url + '/api/draft?id=' + draft.id)).json()).body, '重新编辑');
  }
  const home = await fetch(url);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /知页/);
  for (const file of ['app.mjs', 'style.css', 'exports.mjs', 'icons.mjs', 'editor.mjs'])
    assert.equal((await fetch(url + '/' + file)).status, 200);
});

test('整组导出检查 3–9 张图卡的 PNG 文件头和尺寸，固定文件名，附上当前笔记', async (t) => {
  const { readStoredZip } = await import('../../server/platform/artifacts/backup-archive.mjs');
  const { post, url } = await start(t);
  assert.deepEqual(await (await fetch(url + '/api/health')).json(), { app: 'zhiyestudio' });
  const signature = Buffer.from('89504e470d0a1a0a0000000d4948445200000438000005a0', 'hex');
  const images = Array(3).fill(signature.toString('base64'));
  const input = { title: '春季/读物', body: '更新的正文', images };
  assert.equal((await post('bundle', { ...input, images: images.slice(0, 2) })).status, 400);
  assert.equal((await post('bundle', { ...input, images: [...images, '文件路径'] })).status, 400);
  assert.equal((await post('bundle', { ...input, images: Array(10).fill(images[0]) })).status, 400);
  const rsp = await post('bundle', input);
  assert.equal(rsp.status, 200);
  assert.equal(rsp.headers.get('content-type'), 'application/zip');
  const entries = readStoredZip(Buffer.from(await rsp.arrayBuffer()));
  assert.deepEqual([...entries.keys()], ['01.png', '02.png', '03.png', 'note.txt']);
  assert.deepEqual(entries.get('02.png'), signature);
  assert.equal(entries.get('note.txt').toString(), '春季/读物\n\n更新的正文\n');
});

test('兼容接口允许选题与写作同时执行，仍能建提纲和导入外部草稿', { timeout: 3000 }, async (t) => {
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  const { url, post } = await start(t, {
    collect: async () => [{ url: 'https://example.org/1', title: '一条资讯' }],
    suggest: async (items) => {
      started.resolve();
      await gate.promise;
      return [{ title: '如何使用', angle: '第一次使用的人', itemIds: [items[0].id] }];
    },
    generate: async () => ({ title: '生成标题', body: '正文', cards: [] }),
  });
  t.after(() => gate.resolve());
  await post('source', { type: 'rss', value: 'https://example.org/feed' });
  await post('refresh', {});
  const { items } = await (await fetch(url + '/api/feed')).json();
  const request = { itemIds: [items[0].id], platform: 'x', skillIds: ['x'], title: '一条资讯', mode: 'ai' };
  const pending = post('ideas', { itemIds: request.itemIds });
  await started.promise;
  const generated = await post('compose', request);
  assert.equal(generated.status, 200);
  assert.equal((await generated.json()).body, '正文');
  assert.equal((await post('compose', { ...request, mode: 'outline' })).status, 200);
  const result = { title: '已有稿件', body: '补充材料', cards: [] };
  assert.equal((await post('compose', { ...request, mode: 'import', result })).status, 200);
  gate.resolve();
  assert.equal((await (await pending).json())[0].title, '如何使用');
  const state = await (await fetch(url + '/api/state')).json();
  assert.equal(state.drafts.length, 3);
  assert.equal(state.topics.length, 0);
});
