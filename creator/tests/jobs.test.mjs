import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { studioServer } from '../server.mjs';
import { createStudio } from '../studio.mjs';

const article = (title) => ({ title, body: '模拟正文', cards: [] });
const idea = (id) => ({ title: '从读者需求切入', angle: '谁需要晚间服务？', itemIds: [id] });
const find = (state, job) => state.jobs.find((row) => row.id === job.id);

async function start(t) {
  // 模型只能由测试主动放行。任务提交和排队的断言不依赖机器速度。
  const calls = { draft: [], ideas: [] };
  const hold = (kind) => (input, { signal }) => {
    const pending = Promise.withResolvers();
    calls[kind].push({ ...pending, input, signal });
    return pending.promise;
  };
  const studio = createStudio({
    filename: ':memory:',
    defaults: false,
    generate: hold('draft'),
    suggest: hold('ideas'),
    collect: async () => [
      { title: '图书馆延时开放', url: 'https://example.org/1', summary: '素材原文不应出现在任务列表' },
      { title: '公交车增加晚班', url: 'https://example.org/2', summary: '下月试行' },
    ],
  });
  const source = studio.addSource({ type: 'rss', value: 'https://example.org/rss' });
  await studio.refresh(source.id);
  const itemIds = studio.feed().items.map((item) => item.id);
  const skill = studio.saveSkill({ name: '改写', platforms: ['x'], instructions: '写作规则仅传给模型' });
  const server = studioServer(studio).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
    studio.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function api(path, body, expected) {
    // 每次重新建立连接，模拟用户提交后关闭页面、再打开查看。
    const response = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin, connection: 'close', 'content-type': 'application/json', 'x-zhiyestudio': '1' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2500),
    });
    const data = await response.json();
    if (expected) assert.equal(response.status, expected, path + ' ' + JSON.stringify(data));
    else assert.ok(response.ok, path + ' ' + JSON.stringify(data));
    return data;
  }
  async function submit(body) {
    const job = await api('jobs', body, 202);
    assert.equal(job.kind, body.kind);
    assert.ok(job.id && ['queued', 'running'].includes(job.status));
    return job;
  }
  const wait = (predicate) => t.waitFor(async () => {
    const state = await api('state');
    assert.ok(predicate(state));
    return state;
  }, { interval: 10, timeout: 2000 });
  const draft = { kind: 'draft', title: '夜间服务', angle: '给上班族', itemIds, platform: 'x', skillIds: [skill.id] };
  return { api, submit, wait, calls, draft, itemIds };
}

test('提交立即返回且断开连接不影响任务，写作和选题可并行，同类按顺序执行', async (t) => {
  const { api, submit, wait, calls, draft, itemIds } = await start(t);
  const a = await submit(draft);
  const b = await submit({ ...draft, title: '夜读日程' });
  const c = await submit({ kind: 'ideas', itemIds: [itemIds[0]] });
  const d = await submit({ kind: 'ideas', itemIds: [itemIds[1]] });
  await wait((s) => find(s, a)?.status === 'running' && find(s, c)?.status === 'running');
  const list = await api('jobs');
  assert.deepEqual([a, b, c, d].map((job) => find(list, job).status), ['running', 'queued', 'running', 'queued']);
  assert.equal(calls.draft.length, 1);
  assert.equal(calls.ideas.length, 1);
  assert.equal(calls.draft[0].input.topic, draft.title);
  assert.equal(calls.ideas[0].input[0].id, itemIds[0]);
  assert.doesNotMatch(JSON.stringify([a, b, c, d, list]), /素材原文不应出现在任务列表|写作规则仅传给模型/);

  calls.draft[0].resolve(article('第一稿'));
  const state = await wait((s) => find(s, b)?.status === 'running' && s.drafts.length === 1);
  assert.equal(find(state, a), undefined);
  assert.equal(state.drafts[0].id, a.id);
  assert.equal((await api('draft?id=' + a.id)).body, '模拟正文');
  assert.equal(calls.draft[1].input.topic, '夜读日程');
  assert.equal(calls.ideas.length, 1);
  calls.ideas[0].resolve([idea(itemIds[0])]);
  await wait((s) => find(s, c)?.status === 'ready' && find(s, d)?.status === 'running');
  assert.equal(calls.ideas[1].input[0].id, itemIds[1]);
  calls.ideas[1].resolve([idea(itemIds[1])]);
  calls.draft[1].resolve(article('第二稿'));
  const done = await wait((s) => s.drafts.length === 2 && find(s, d)?.status === 'ready');
  assert.deepEqual(done.drafts.map((row) => row.id).sort(), [a.id, b.id].sort());
  assert.equal(done.jobs.length, 2);
  assert.equal(done.topics.length, 0);
  await api('job-cancel', { id: c.id });
  assert.deepEqual((await api('jobs')).jobs.map((job) => job.id), [d.id]);
});

test('手工素材不参与推荐，采纳一条可编辑建议只保存该条，任务列表不返回正文', async (t) => {
  const { api, submit, wait, calls, itemIds } = await start(t);
  const own = await api('item', { title: '私人笔记', summary: '本地记录' });
  await api('jobs', { kind: 'ideas', itemIds: [own.id, itemIds[0]] }, 400);
  assert.equal(calls.ideas.length, 0);
  const job = await submit({ kind: 'ideas', itemIds });
  await wait(() => calls.ideas.length === 1);
  calls.ideas[0].resolve([idea(itemIds[0]), { ...idea(itemIds[1]), title: '怎样赶上末班车' }]);
  const ready = await wait((s) => find(s, job)?.status === 'ready');
  assert.equal(ready.topics.length, 0);
  assert.doesNotMatch(JSON.stringify(ready.jobs), /素材原文不应出现在任务列表|写作规则仅传给模型/);
  const [first, second] = find(ready, job).suggestions;
  assert.ok(first.key && second.key && first.key !== second.key);
  assert.deepEqual(first.items.map((row) => row.id), first.itemIds);
  const adopt = {
    title: '修改后的标题',
    angle: first.angle,
    itemIds: first.itemIds,
    ideaJobId: job.id,
    ideaKey: first.key,
  };
  await api('topic', { ...adopt, itemIds: second.itemIds }, 400);
  await api('topic', adopt);
  await api('topic', adopt, 400);
  const state = await api('state');
  assert.deepEqual(state.topics.map((row) => row.title), ['修改后的标题']);
  assert.deepEqual(find(state, job).suggestions.map((row) => row.key), [second.key]);
  await api('topic', { ...second, ideaJobId: job.id, ideaKey: second.key });
  assert.equal((await api('jobs')).jobs.length, 0);
  assert.equal((await api('state')).topics.length, 2);
});

test('取消等待中和执行中的任务，忽略已取消的迟到结果，下一篇仍能保存', async (t) => {
  const { api, submit, wait, calls, draft } = await start(t);
  const running = await submit(draft);
  const queued = await submit({ ...draft, title: '待取消' });
  const next = await submit({ ...draft, title: '保留这一篇' });
  await wait(() => calls.draft.length === 1);
  await api('job-cancel', { id: queued.id });
  await api('job-cancel', { id: running.id });
  assert.ok(calls.draft[0].signal.aborted);
  calls.draft[0].resolve(article('已经取消的稿件'));
  await wait(() => calls.draft.length === 2);
  assert.equal(calls.draft[1].input.topic, '保留这一篇');
  calls.draft[1].resolve(article('保留这一篇'));
  const state = await wait((s) => !s.jobs.length);
  assert.deepEqual(state.drafts.map((row) => row.id), [next.id]);
});

test('失败不落稿，只有失败任务可以重试，重复点击不会多生成或保存', async (t) => {
  const { api, submit, wait, calls, draft } = await start(t);
  const { id } = await submit(draft);
  await wait(() => calls.draft.length === 1);
  await api('job-retry', { id }, 400);
  calls.draft[0].reject(new Error('模型暂不可用'));
  const failed = await wait((s) => s.jobs[0]?.status === 'failed');
  assert.ok(failed.jobs[0].error);
  assert.equal(failed.drafts.length, 0);
  await api('job-retry', { id });
  await wait(() => calls.draft.length === 2);
  await api('job-retry', { id }, 400);
  calls.draft[1].resolve(article('重试成功'));
  const done = await wait((s) => !s.jobs.length);
  assert.deepEqual(done.drafts.map((row) => row.id), [id]);
  assert.equal(calls.draft.length, 2);
});
