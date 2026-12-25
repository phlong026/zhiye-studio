import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { feishuFolder } from '../x-notes/feishu-folder.js';
import { saveNote } from '../feishu-mac/save.mjs';

const folder = 'AbCdef1234567890';
const url = 'https://x.com/a/status/123';
const image = { type: 'image', src: 'https://pbs.twimg.com/media/abc.jpg' };
const p = (text) => ({ type: 'p', runs: [{ text }] });
const note = { title: '采集样例', url, time: '2026年12月12日', blocks: [p('上'), image, p('下')] };
const request = { note, folder };
const jpg = Buffer.from([255, 216, 255, 224]).toString('base64');
const noWait = async () => {};
function virtualClock() {
  let time = 0;
  const waits = [];
  return {
    waits,
    now: () => time,
    sleep: async (milliseconds) => {
      waits.push(milliseconds);
      time += milliseconds;
    },
  };
}
const created = { code: 0, data: { document: { document_id: 'Doc98765432' } } };
const payload = (args) => JSON.parse(args[args.indexOf('--data') + 1]);

test('只认飞书云空间目录或单个 Token，不将文档、伪造域名或路径当作文件夹', () => {
  for (const v of [
    folder,
    ' https://team.feishu.cn/drive/folder/' + folder + '/?from=copylink ',
    'https://feishu.cn/drive/folder/' + folder,
  ]) {
    assert.equal(feishuFolder(v), folder);
  }
  for (const v of [
    '',
    '--flag',
    '../abc',
    'https://x.feishu.cn.invalid/drive/folder/' + folder,
    'https://x.feishu.cn/wiki/' + folder,
    'https://x.feishu.cn/docx/' + folder,
    'https://bad@x.feishu.cn/drive/folder/' + folder,
    'https://feishu.cn/drive/folder/a/b',
    'ab cd',
  ]) {
    assert.equal(feishuFolder(v), '');
  }
});

test('在个人指定文件夹建一篇文档，图文有序，临时图片立即清理，保留署名时间', async () => {
  const calls = [],
    states = [];
  let path;
  async function run(args, opts) {
    calls.push(args);
    assert.equal(args[args.indexOf('--as') + 1], 'user');
    if (calls.length === 1) {
      assert.deepEqual(payload(args), { title: note.title, folder_token: folder });
      return created;
    }
    if (args[0] === 'docs') {
      assert.equal(args[1], '+media-insert');
      assert.equal(args[args.indexOf('--doc') + 1], 'Doc98765432');
      path = join(opts.cwd, args[args.indexOf('--file') + 1]);
      assert.equal((await readFile(path)).toString('base64'), jpg);
    }
    return { code: 0 };
  }
  const clock = virtualClock();
  const result = await saveNote(
    request,
    run,
    async (index) => {
      assert.equal(index, 0);
      return { data: jpg, ext: 'jpg' };
    },
    (s) => states.push(s),
    clock.sleep,
    undefined,
    clock.now
  );
  assert.match(result.url, /\/docx\/Doc98765432$/);
  assert.equal(result.missing, 0);
  assert.equal(calls.length, 4);
  assert.match(JSON.stringify(payload(calls[1])), /2026年12月12日.*上/);
  assert.equal(payload(calls[3]).children[0].text.elements[0].text_run.content, '下');
  assert(states.some((s) => s.url === result.url));
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});

test('图片获取或上传失败，原位保留链接，后文不丢失', async () => {
  for (const media of [null, { data: jpg, ext: 'jpg' }]) {
    const rows = [];
    const run = async (args) => {
      if (args[0] === 'docs') throw new Error('upload failed');
      if (args[2].endsWith('/documents')) return created;
      rows.push(...payload(args).children);
      return { code: 0 };
    };
    const clock = virtualClock();
    const r = await saveNote(
      request,
      run,
      async () => media,
      () => {},
      clock.sleep,
      undefined,
      clock.now
    );
    assert.equal(r.missing, 1);
    assert.equal(rows.length, 4);
    assert.equal(decodeURIComponent(rows[2].text.elements[0].text_run.text_element_style.link.url), image.src);
    assert.match(JSON.stringify(rows[3]), /下/);
  }
});

test('多批写入单批不超过 50，受限重试沿用同一请求标记，不重复建档', async () => {
  const called = [];
  const run = async (args) => {
    if (args[2].endsWith('/documents')) return created;
    called.push(args);
    if (called.length === 1) return { code: 99991400 };
    return { code: 0 };
  };
  await saveNote(
    { folder, note: { url, blocks: Array.from({ length: 115 }, () => p('段落')) } },
    run,
    null,
    () => {},
    noWait
  );
  assert.deepEqual(
    called.map((c) => payload(c).children.length),
    [50, 50, 50, 16]
  );
  assert.deepEqual(called[0], called[1]);
  assert.notDeepEqual(called[1], called[2]);
});

test('校验失败不写入，正文意外失败带已创建链接，屏蔽外部错误原文', async () => {
  const fail = async () => {
    assert.fail('不能调用');
  };
  await assert.rejects(saveNote({ ...request, folder: '' }, fail), /文件夹/);
  await assert.rejects(saveNote({ ...request, note: { ...note, url: 'https://example.org' } }, fail), /原帖/);
  let calls = 0;
  const run = async () => {
    if (++calls === 1) return created;
    throw new Error('private-content');
  };
  await assert.rejects(
    saveNote(request, run, null, () => {}, noWait),
    (e) => {
      assert.match(e.url, /Doc98765432/);
      assert.doesNotMatch(e.message, /private-content/);
      return true;
    }
  );
  assert.equal(calls, 2);
});

test('不因 CLI 含糊的回包把空文档当成已保存，不在图片上传失败后重复插图', async () => {
  let count = 0;
  const malformed = async () => (++count === 1 ? created : {});
  await assert.rejects(
    saveNote({ folder, note: { url, blocks: [p('测试')] } }, malformed, null, () => {}, noWait),
    /不完整/
  );
  let inserted = 0;
  const throttled = async (args) => {
    if (args[2]?.endsWith('/documents')) return created;
    if (args[1] === '+media-insert') {
      inserted++;
      return { ok: false, code: 99991400 };
    }
    return { code: 0 };
  };
  const clock = virtualClock();
  const result = await saveNote(
    request,
    throttled,
    async () => ({ ext: 'jpg', data: jpg }),
    () => {},
    clock.sleep,
    undefined,
    clock.now
  );
  assert.equal(inserted, 1);
  assert.equal(result.missing, 1);
});

test('令牌失效、文件夹无权、目录繁忙与网络异常分别处理，不回显飞书诊断', async () => {
  for (const [code, message] of [
    [99991677, /重新登录/],
    [1770040, /编辑权限/],
    [1770039, /不存在/],
    [99991672, /应用权限/],
  ]) {
    await assert.rejects(
      saveNote(
        request,
        async () => ({ ok: false, error: { code, message: 'private-content' } }),
        null,
        () => {},
        noWait
      ),
      (error) => {
        assert.match(error.message, message);
        assert.doesNotMatch(error.message, /private-content/);
        return true;
      }
    );
  }
  let count = 0;
  const busy = async (args) =>
    args[2].endsWith('/documents') ? (++count === 1 ? { code: 1770036 } : created) : { code: 0 };
  const done = await saveNote({ folder, note: { url, blocks: [p('测试')] } }, busy, null, () => {}, noWait);
  assert.match(done.url, /Doc98765432/);
  assert.equal(count, 2);
});

test('图片上传成功后不额外等待固定间隔，仍保留正文分批间的节流', async () => {
  const clock = virtualClock();
  const run = async (args) => {
    if (args[2]?.endsWith('/documents')) return created;
    return { code: 0 };
  };
  const result = await saveNote(
    request,
    run,
    async () => ({ ext: 'jpg', data: jpg }),
    () => {},
    clock.sleep,
    undefined,
    clock.now
  );
  assert.equal(result.missing, 0);
  assert(!clock.waits.includes(720));
  assert(clock.waits.includes(370));
});

test('相邻两张图片按至少一秒的写入启动间隔节流', async () => {
  const clock = virtualClock();
  const run = async (args) => {
    if (args[2]?.endsWith('/documents')) return created;
    return { code: 0 };
  };
  const result = await saveNote(
    { folder, note: { ...note, blocks: [image, { ...image, src: image.src + '?second=1' }] } },
    run,
    async () => ({ ext: 'jpg', data: jpg }),
    () => {},
    clock.sleep,
    undefined,
    clock.now
  );
  assert.equal(result.missing, 0);
  assert(clock.waits.some((milliseconds) => milliseconds >= 900 && milliseconds <= 1000));
  assert(!clock.waits.includes(720));
});

test('正文与图片共用滚动一秒最多三次编辑的预算', async () => {
  const clock = virtualClock();
  const edits = [];
  const run = async (args) => {
    if (args[2]?.endsWith('/documents')) return created;
    if (args[0] === 'docs' && args[1] === '+media-insert') edits.push({ at: clock.now(), cost: 2 });
    else if (payload(args).children) edits.push({ at: clock.now(), cost: 1 });
    return { code: 0 };
  };
  const result = await saveNote(
    request,
    run,
    async () => ({ ext: 'jpg', data: jpg }),
    () => {},
    clock.sleep,
    undefined,
    clock.now
  );
  assert.equal(result.missing, 0);
  assert.deepEqual(edits, [
    { at: 0, cost: 1 },
    { at: 370, cost: 2 },
    { at: 1000, cost: 1 },
  ]);
  for (const start of edits) {
    const used = edits.filter((edit) => edit.at >= start.at && edit.at < start.at + 1000);
    assert(used.reduce((sum, edit) => sum + edit.cost, 0) <= 3);
  }
});
