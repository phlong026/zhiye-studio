import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createStudio } from '../studio.mjs';

const article = {
  title: '编辑部试点新流程',
  url: 'https://example.com/post',
  summary: '周六试运行',
  publishedAt: '2026-12-12T07:50:00Z',
};
const feed = { name: '周刊', type: 'rss', value: 'https://example.com/feed' };
const sample = { title: '新选题', angle: '给创作者的具体建议', itemIds: [] };

function open(t, opt = {}) {
  const studio = createStudio({ filename: ':memory:', defaults: false, collect: async () => [article], ...opt });
  t.after(() => studio.close());
  return studio;
}

test('初次可订阅公开来源，重复同步保留收藏、已读与原始出处，取消订阅不清除历史', async (t) => {
  const s = open(t);
  const source = s.addSource(feed);
  assert.throws(() => s.addSource(feed), /已存在/);
  assert.equal((await s.refresh(source.id)).added, 1);
  const [item] = s.feed().items;
  assert.equal(item.sourceName, '周刊');
  s.mark({ id: item.id, saved: true, read: true });
  assert.equal((await s.refresh()).added, 0);
  assert.equal(s.feed({ filter: 'unread' }).total, 0);
  assert.equal(s.feed({ filter: 'saved' }).items[0].id, item.id);
  assert.equal(s.feed({ q: '周六' }).total, 1);
  assert.equal(s.feed({ q: '%' }).total, 0);
  s.changeSource({ id: source.id, remove: true });
  assert.equal(s.state().sources.length, 0);
  assert.equal(s.feed().items[0].sourceName, '周刊');
});

test('多源同步隔离错误，开关、定时与重复点击遵守单次采集', async (t) => {
  let count = 0;
  const s = open(t, {
    collect: async (source) => {
      count++;
      if (source.name === '故障') throw Error('上游返回 503');
      return [article];
    },
  });
  const first = s.addSource(feed);
  const other = s.addSource({ ...feed, name: '故障', value: 'https://other.example.com/news' });
  const [r] = await Promise.all([s.refresh(), s.refresh(first.id)]);
  assert.equal(r.added, 1);
  assert.equal(count, 2);
  assert.match(s.state().sources.find((x) => x.id === other.id).error, /503/);
  await s.refresh(null, true);
  assert.equal(count, 2);
  s.changeSource({ id: first.id, enabled: false });
  await s.refresh();
  assert.equal(count, 3);
});

test('用户手动素材与多技能按选中顺序进入三种平台，草稿跨重启保存且并发编辑不丢内容', async (t) => {
  const path = mkdtempSync(join(tmpdir(), 'zy-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const filename = join(path, 'test.sqlite');
  const s = open(t, { filename });
  const item = s.addItem({ title: '手工记录', summary: '我在试用草稿箱' });
  assert.throws(() => s.addItem({ ...article, url: 'javascript:alert(1)' }));
  const topic = s.saveTopic({ ...sample, itemIds: [item.id] });
  const skill = s.saveSkill({ name: '品牌语气', instructions: '以现场细节开篇。', platforms: ['x', 'xhs', 'wechat'] });
  for (const platform of ['x', 'wechat', 'xhs']) {
    const input = { ...sample, itemIds: [item.id], topicId: topic.id, platform, skillIds: [skill.id, platform] };
    const prompt = s.prompt(input);
    assert.ok(prompt.includes('以现场细节开篇。') && prompt.includes('我在试用草稿箱'));
    const draft = await s.compose({ ...input, mode: 'outline' });
    assert.equal(draft.platform, platform);
    assert.ok(draft.body.includes('手工记录'));
    assert.ok(platform === 'xhs' ? draft.cards.length >= 3 : !draft.cards.length);
    s.editDraft({ ...draft, title: '已完成' + platform, body: '新的版本' });
    assert.throws(() => s.editDraft({ ...draft, body: '过期的输入' }), /更新|版本/);
  }
  s.close();
  const reopened = open(t, { filename });
  assert.equal(reopened.state().drafts.length, 3);
  assert.equal(reopened.state().topics[0].items[0].id, item.id);
  assert.equal(reopened.draft(reopened.state().drafts[0].id).body, '新的版本');
  assert.equal(reopened.state().skills.at(-1).id, skill.id);
});

test('拒绝不存在的文章或不适用的技能，模型失败不替换为本地稿', async (t) => {
  const s = open(t, {
    generate: async () => {
      throw Error('服务暂时不可用');
    },
  });
  const req = { ...sample, platform: 'x', skillIds: ['x'], mode: 'ai' };
  await assert.rejects(s.compose({ ...req, itemIds: ['missing'] }));
  await assert.rejects(s.compose({ ...req, skillIds: ['xhs'] }));
  await assert.rejects(s.compose(req), /服务暂时不可用/);
  assert.equal(s.state().drafts.length, 0);
});

test('首次启动为三个公开订阅设置小时更新，清空订阅后重启不恢复默认值', (t) => {
  const path = mkdtempSync(join(tmpdir(), 'zy-start-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const config = { filename: join(path, 'test.sqlite'), defaults: true };
  const s = open(t, config);
  const list = s.state().sources;
  assert.equal(list.length, 3);
  assert.ok(list.every((row) => row.type === 'rss' && row.minutes === 60));
  list.forEach((row) => s.changeSource({ id: row.id, remove: true }));
  s.close();
  assert.equal(open(t, config).state().sources.length, 0);
});

test('等待前一个来源时，跳过已取消、暂停、关闭定时或刚完成手动刷新的来源', async (t) => {
  for (const action of ['remove', 'pause', 'manual-only', 'refresh']) {
    const wait = Promise.withResolvers();
    const calls = [];
    const s = open(t, {
      collect: async (source) => {
        calls.push(source.type);
        if (source.type === 'rss') await wait.promise;
        return [];
      },
    });
    s.addSource({ ...feed, minutes: 30 });
    const { id } = s.addSource({ type: 'x', value: '@example', minutes: 30 });
    const pending = s.refresh(null, true);
    if (action === 'refresh') await s.refresh(id);
    else
      s.changeSource({
        id,
        ...{ remove: { remove: true }, pause: { enabled: false }, 'manual-only': { minutes: 0 } }[action],
      });
    wait.resolve();
    await pending;
    assert.deepEqual(calls, action === 'refresh' ? ['rss', 'x'] : ['rss'], action);
  }
});

test('两个刷新队列交叠时，已单独刷新过的来源不会再次请求', async (t) => {
  const wait = Promise.withResolvers();
  const calls = [];
  const s = open(t, {
    collect: async (source) => {
      calls.push(source.type);
      if (source.type === 'rss') await wait.promise;
      return [];
    },
  });
  s.addSource(feed);
  const { id } = s.addSource({ type: 'x', value: '@example' });
  const pending = s.refresh();
  await s.refresh(id);
  wait.resolve();
  await pending;
  assert.deepEqual(calls, ['rss', 'x']);
});

test('密钥变更不让等待中的任务借用新密钥，执行中只传入同一平台的密钥快照', async (t) => {
  const wait = Promise.withResolvers();
  const seen = [];
  const s = open(t, {
    collect: async (source, { keys }) => {
      if (source.type === 'x') await wait.promise;
      seen.push({ ...keys });
      return [article];
    },
  });
  s.configure({ type: 'x', key: 'mock-x-1' });
  s.configure({ type: 'wechat', key: 'mock-wechat-1' });
  s.addSource({ type: 'x', value: '@example' });
  s.addSource({ type: 'wechat', value: '微信派' });
  const pending = s.refresh();
  s.configure({ type: 'x', key: 'mock-x-2' });
  s.configure({ type: 'wechat', key: 'mock-wechat-2' });
  wait.resolve();
  await pending;
  assert.deepEqual(seen, [{ x: 'mock-x-1' }]);
  assert.equal(s.feed().total, 0);
  await s.refresh();
  assert.deepEqual(seen.slice(1), [{ x: 'mock-x-2' }, { wechat: 'mock-wechat-2' }]);
  assert.doesNotMatch(JSON.stringify(s.state()), /mock-/);
});

test('固定链接内容更新保留素材 ID、来源、发布时间、收藏和已读，不串改手工录入和其他订阅', async (t) => {
  const page = { type: 'web', name: '公告', value: article.url };
  let latest = { ...article };
  const manual = { ...article, url: 'https://example.com/notes', title: '手工写下的原文' };
  const s = open(t, {
    collect: async (source) => [
      source.type === 'web' ? latest : { ...latest, title: '别的订阅' },
      { ...manual, title: '其他版本' },
    ],
  });
  const original = s.addItem(manual);
  const first = s.addSource(page);
  const other = s.addSource(feed);
  assert.equal((await s.refresh(first.id)).added, 1);
  const [saved] = s.feed({ sourceId: first.id }).items;
  s.mark({ id: saved.id, saved: true, read: true });
  latest = { ...latest, title: '新公告', summary: '内容已修订', publishedAt: '2026-12-13T12:00:00Z' };
  const updated = await s.refresh(first.id);
  assert.equal(updated.added, 0);
  assert.equal(updated.updated, 1);
  assert.equal((await s.refresh(first.id)).updated, 0);
  assert.equal((await s.refresh(other.id)).updated, 0);
  const [newer] = s.feed({ filter: 'saved' }).items;
  assert.equal(newer.id, saved.id);
  assert.equal(newer.title, latest.title);
  assert.equal(newer.summary, latest.summary);
  assert.equal(newer.publishedAt, saved.publishedAt);
  assert.equal(newer.read, 1);
  assert.equal(newer.sourceId, first.id);
  assert.equal(s.feed().items.find((item) => item.id === original.id).title, manual.title);
});

test('取消订阅保留历史，重启并重订同源后可继续用原来归属查询，取消期间不会刷新', async (t) => {
  const path = mkdtempSync(join(tmpdir(), 'zy-resubscribe-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const filename = join(path, 'test.sqlite');
  const s = open(t, { filename });
  const first = s.addSource(feed);
  await s.refresh();
  const [item] = s.feed().items;
  s.changeSource({ id: first.id, remove: true });
  assert.equal(s.state().sources.length, 0);
  await assert.rejects(s.refresh(first.id), /找不到订阅源/);
  s.close();
  const reopened = open(t, { filename });
  assert.equal(reopened.state().sources.length, 0);
  const resubscribed = reopened.addSource({ ...feed, name: '重订周刊', minutes: 60 });
  assert.equal(resubscribed.id, first.id);
  assert.equal(reopened.feed({ sourceId: resubscribed.id }).items[0].id, item.id);
  assert.equal(reopened.state().sources[0].count, 1);
  assert.equal((await reopened.refresh()).added, 0);
});

test('换密钥后可立即重试，旧请求完成不会清除新请求、写入旧结果或回显凭据', async (t) => {
  const old = Promise.withResolvers();
  const fresh = Promise.withResolvers();
  let calls = 0;
  const s = open(t, {
    collect: async (source, { keys }) => {
      calls++;
      if (keys.x === 'mock-old') {
        await old.promise;
        throw Error('旧任务失败 ' + keys.x);
      }
      if (keys.x === 'mock-error') throw Error('接口异常 ' + keys.x);
      await fresh.promise;
      return [article];
    },
  });
  const { id } = s.addSource({ type: 'x', value: '@example' });
  s.configure({ type: 'x', key: 'mock-old' });
  const stale = s.refresh(id);
  s.configure({ type: 'x', key: 'mock-new' });
  const retry = s.refresh(id);
  old.resolve();
  assert.deepEqual((await stale).errors, []);
  assert.deepEqual(s.state().syncing, [id]);
  const joined = s.refresh(id);
  fresh.resolve();
  await Promise.all([retry, joined]);
  assert.equal(calls, 2);
  assert.equal(s.feed().total, 1);
  s.configure({ type: 'x', key: 'mock-error' });
  const failed = await s.refresh(id);
  assert.match(failed.errors[0], /接口异常/);
  assert.doesNotMatch(JSON.stringify([s.state(), failed]), /mock-/);
});

test('同批次的新条目校验失败时，撤销本批次对旧素材的修改并重置计数', async (t) => {
  let rows = [article];
  const s = open(t, { collect: async () => rows });
  s.addSource(feed);
  await s.refresh();
  rows = [
    { ...article, title: '新版' },
    { ...article, title: '', url: 'https://example.com/invalid' },
  ];
  const result = await s.refresh();
  assert.equal(result.added, 0);
  assert.equal(result.updated, 0);
  assert.equal(result.errors.length, 1);
  assert.equal(s.feed().items[0].title, article.title);
});

test('给出主题建议但不自动创建选题，不把手工笔记交给建议服务', async (t) => {
  const suggestions = [];
  const s = open(t, {
    suggest: async (items) => {
      suggestions.push(items);
      return [{ title: '周六的窗口', angle: '为什么选在周六', itemIds: [items[0].id] }];
    },
  });
  s.addSource(feed);
  await s.refresh();
  const item = s.feed().items[0];
  const own = s.addItem({ title: '私人笔记', summary: '私有示例' });
  const [idea] = await s.ideas({ itemIds: [item.id] });
  assert.deepEqual(idea.itemIds, [item.id]);
  assert.equal(s.state().topics.length, 0);
  await assert.rejects(s.ideas({ itemIds: [own.id] }), /公开/);
  assert.equal(suggestions.length, 1);
  assert.equal(s.saveTopic(idea).items[0].title, article.title);
});

test('DSH 等外部助手交回的结构化成稿只做校验和保存，不调用模型', async (t) => {
  const s = open(t, { generate: () => assert.fail('不应生成') });
  const input = { title: '原始选题', itemIds: [], skillIds: ['xhs'], platform: 'xhs', mode: 'import' };
  assert.match(s.prompt(input), /"cards"/);
  const result = { title: '外部成稿', body: '从剪贴板粘贴的正文', cards: [], ignored: '外部扩展' };
  await assert.rejects(s.compose({ ...input, result }), /图卡/);
  result.cards = Array.from({ length: 3 }, (_, n) => ({ title: '页面' + n, text: '内容' }));
  const saved = await s.compose({ ...input, result });
  assert.equal(saved.title, '外部成稿');
  assert.equal(saved.mode, 'import');
  assert.equal(saved.cards.length, 3);
  assert.equal(saved.ignored, undefined);
});

test('小红书图卡保存主题色与署名，旧稿可使用默认值', async (t) => {
  const s = open(t);
  const draft = await s.compose({ ...sample, mode: 'outline', platform: 'xhs', skillIds: ['xhs'] });
  s.editDraft({ ...draft, theme: 'paper', signature: '晴天编辑部' });
  const saved = s.draft(draft.id);
  assert.equal(saved.theme, 'paper');
  assert.equal(saved.signature, '晴天编辑部');
  assert.throws(() => s.editDraft({ ...saved, signature: '长'.repeat(100) }), /署名/);
});

test('订阅改名立即影响既有资讯的展示和搜索，不改变手动录入的内容', async (t) => {
  const s = open(t);
  const src = s.addSource(feed);
  await s.refresh();
  s.addItem({ title: '我的摘录' });
  s.changeSource({ id: src.id, name: '资讯笔记' });
  assert.equal(s.feed({ q: '资讯笔记' }).total, 1);
  assert.equal(s.feed({ q: '周刊' }).total, 0);
  assert.equal(s.feed({ q: '我的摘录' }).items[0].sourceName, '手动录入');
  s.changeSource({ id: src.id, remove: true });
  s.addSource({ ...feed, name: '每日编辑选读' });
  assert.equal(s.feed({ q: '每日编辑选读' }).total, 1);
});

test('同一发布时间的分页、标记和计数在重开后，与完整素材逐条过滤一致', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'studio-page-'));
  const filename = join(root, 'studio.sqlite');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const rows = Array.from({ length: 93 }, (_, i) => ({ ...article, title:'稿件' + i, url:article.url + i }));
  const db = createStudio({filename,defaults:false,collect:async()=>rows});
  const {id} = db.addSource(feed);
  await db.refresh(id);
  const all = [0,30,60,90].flatMap(offset => db.feed({offset}).items);
  assert.deepEqual(all.map(row=>row.title), rows.map(row=>row.title).reverse());
  for (const [i,row] of all.entries()) {
    row.saved = Number(i%2===0);
    row.read = Number(i%3===0);
    db.mark({id:row.id,saved:!!row.saved,read:!!row.read});
  }
  db.close();
  const reopened = createStudio({filename,defaults:false});
  t.after(()=>reopened.close());
  for (const filter of ['saved','unread']) {
    const selected = all.filter(row => filter==='saved'?row.saved:!row.read);
    assert.equal(reopened.state().counts[filter],selected.length);
    for(const offset of [0,30,60,90,120]){
      const page = reopened.feed({filter,sourceId:id,offset});
      assert.equal(page.total,selected.length);
      assert.deepEqual(page.items,selected.slice(offset,offset+30));
    }
  }
});

test('草稿列表保留同毫秒插入顺序、正文可取和版本校验，标记变化立即可见',async t=>{
  const s=open(t);
  const original=Date.now;
  const input={...sample,mode:'import',platform:'wechat',skillIds:[s.state().skills.find(x=>x.platforms.includes('wechat')).id]};
  const expected=[];
  try{
    Date.now=()=>1800000000000;
    for(const title of ['乙','甲','丙']){
      const draft=await s.compose({...input,result:{title,body:title.repeat(2000)}});
      expected.unshift(draft.id);
    }
    assert.deepEqual(s.state().drafts.map(d=>d.id),expected);
    const chosen=s.draft(expected[1]);
    const changed=s.editDraft({...chosen,title:'新标题'});
    assert.throws(()=>s.editDraft(chosen),/已更新/);
    const entry=s.state().drafts[1];
    assert.equal(entry.title,changed.title);
    assert.equal(entry.version,changed.version);
    assert.equal('body' in entry,false);
    assert.equal(s.draft(entry.id).body,chosen.body);
  } finally {Date.now=original;}
});
