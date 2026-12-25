import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { feishuFolder } from '../x-notes/feishu-folder.js';
import { saveNote } from '../feishu-mac/save.mjs';

const folder = 'AbCdef1234567890';
const url = 'https://x.com/a/status/123';
const docPath = '/open-apis/docx/v1/documents';
const uploadPath = '/open-apis/drive/v1/medias/upload_all';
const image = { type: 'image', src: 'https://pbs.twimg.com/media/abc.jpg' };
const p = (text) => ({ type: 'p', runs: [{ text }] });
const note = { title: '采集样例', url, time: '2026年12月12日', blocks: [p('上'), image, p('下')] };
const request = { note, folder };
const jpg = Buffer.from([255, 216, 255, 224]);
const jpg64 = jpg.toString('base64');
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
const option = (args, name) => args[args.indexOf(name) + 1];

function simulatedRun(overrides = {}) {
  let block = 0;
  let upload = 0;
  const calls = [];
  async function run(args, options = {}) {
    calls.push(args);
    const method = args[1];
    const path = args[2];
    if (method === 'POST' && path === docPath) {
      return overrides.create ? overrides.create(args, calls) : created;
    }
    if (method === 'POST' && path === uploadPath) {
      if (overrides.upload) return overrides.upload(args, options, calls, ++upload);
      return { code: 0, data: { file_token: 'imageTok' + upload++ } };
    }
    if (method === 'POST' && path?.endsWith('/children')) {
      const body = payload(args);
      if (overrides.children) {
        const custom = await overrides.children(args, body, calls);
        if (custom !== undefined) return custom;
      }
      const children = body.children.map((child) => ({ ...child, block_id: 'block' + block++ }));
      return { code: 0, data: { children } };
    }
    if (method === 'PATCH' && path?.endsWith('/batch_update')) {
      return overrides.bind ? overrides.bind(args, calls) : { code: 0, data: {} };
    }
    if (method === 'DELETE') return overrides.remove ? overrides.remove(args, calls) : { code: 0, data: {} };
    throw new Error('unexpected command ' + method + ' ' + path);
  }
  return { run, calls, payload };
}

test('只认飞书云空间目录或单个 Token，不将文档、伪造域名或路径当作文件夹', () => {
  for (const value of [
    folder,
    ' https://team.feishu.cn/drive/folder/' + folder + '/?from=copylink ',
    'https://feishu.cn/drive/folder/' + folder,
  ])
    assert.equal(feishuFolder(value), folder);
  for (const value of [
    '',
    '--flag',
    '../abc',
    'https://x.feishu.cn.invalid/drive/folder/' + folder,
    'https://x.feishu.cn/wiki/' + folder,
    'https://x.feishu.cn/docx/' + folder,
    'https://bad@x.feishu.cn/drive/folder/' + folder,
    'https://feishu.cn/drive/folder/a/b',
    'ab cd',
  ])
    assert.equal(feishuFolder(value), '');
});

test('一次写入图文占位，按原顺序上传原图字节并一次绑定，保留署名时间和完整正文', async () => {
  const uploads = [],
    states = [],
    paths = [];
  const fixture = simulatedRun({
    async upload(args, options) {
      const file = option(args, '--file');
      const path = join(options.cwd, file);
      paths.push(path);
      const bytes = await readFile(path);
      uploads.push({ body: payload(args), file, bytes });
      return { code: 0, data: { file_token: 'imageTok123' } };
    },
  });
  const { run, calls } = fixture;
  const clock = virtualClock();
  const result = await saveNote(
    request,
    run,
    async (index) => {
      assert.equal(index, 0);
      return { data: jpg64, ext: 'jpg' };
    },
    (state) => states.push(state),
    clock.sleep,
    undefined,
    clock.now
  );
  assert.match(result.url, /\/docx\/Doc98765432$/);
  assert.equal(result.missing, 0);
  assert.equal(result.warning, '');
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map((args) => args[1] + ' ' + args[2]), [
    'POST ' + docPath,
    'POST ' + docPath + '/Doc98765432/blocks/Doc98765432/children',
    'POST ' + uploadPath,
    'PATCH ' + docPath + '/Doc98765432/blocks/batch_update',
  ]);
  const body = payload(calls[1]).children;
  assert.equal(body.length, 7);
  assert.match(JSON.stringify(body), /2026年12月12日.*上/);
  assert.equal(body[0].block_type, 15);
  assert.match(JSON.stringify(body[0]), /原文链接/);
  assert.match(JSON.stringify(body[1]), /剪存时间/);
  assert.deepEqual(body[5], { block_type: 27, image: {} });
  assert.equal(body[6].text.elements[0].text_run.content, '下');
  assert.deepEqual(uploads[0].body, {
    file_name: 'image.jpg',
    parent_node: 'block5',
    parent_type: 'docx_image',
    size: jpg.length,
  });
  assert.equal(uploads[0].file, 'image.jpg');
  assert.deepEqual(uploads[0].bytes, jpg);
  assert.deepEqual(payload(calls[3]).requests, [
    { block_id: 'block5', replace_image: { token: 'imageTok123' } },
  ]);
  assert(states.some((state) => state.url === result.url));
  assert(!clock.waits.includes(370) && !clock.waits.includes(720));
  await assert.rejects(readFile(paths[0]), { code: 'ENOENT' });
});

test('多图最多三路并发上传，所有原图字节、位置和绑定顺序保持不变', async () => {
  const photos = Array.from({ length: 5 }, (_, i) => ({
    type: 'image',
    src: 'https://pbs.twimg.com/media/photo' + i + '.png',
  }));
  const multi = { ...note, blocks: [p('开头'), ...photos, p('结尾')] };
  const expected = Array.from({ length: 5 }, (_, i) => Buffer.from([137, 80, 78, 71, i]));
  let active = 0,
    peak = 0,
    reads = 0,
    readPeak = 0;
  const seen = new Map();
  const fixture = simulatedRun({
    async upload(args, options) {
      active++;
      peak = Math.max(peak, active);
      const body = payload(args);
      const bytes = await readFile(join(options.cwd, option(args, '--file')));
      seen.set(body.parent_node, bytes);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active--;
      return { code: 0, data: { file_token: 'imageTok' + String(seen.size).padStart(3, '0') } };
    },
  });
  const clock = virtualClock();
  const result = await saveNote(
    { folder, note: multi },
    fixture.run,
    async (index) => {
      reads++;
      readPeak = Math.max(readPeak, reads);
      await new Promise((resolve) => setTimeout(resolve, 5));
      reads--;
      return { data: expected[index].toString('base64'), ext: 'png' };
    },
    () => {},
    clock.sleep,
    undefined,
    clock.now
  );
  assert.equal(result.missing, 0);
  assert.equal(peak, 3);
  assert.equal(readPeak, 1);
  assert.equal(seen.size, 5);
  for (let i = 0; i < 5; i++) assert.deepEqual(seen.get('block' + (i + 5)), expected[i]);
  const bind = fixture.calls.find((args) => args[1] === 'PATCH');
  assert.deepEqual(
    payload(bind).requests.map((entry) => entry.block_id),
    ['block5', 'block6', 'block7', 'block8', 'block9']
  );
  assert.equal(payload(bind).requests.length, 5);
  assert(!clock.waits.includes(370) && !clock.waits.includes(720));
});

test('图片获取或上传失败，原位写入原图链接并删除空占位，后文不丢失', async () => {
  for (const failure of ['read', 'upload']) {
    const fixture = simulatedRun({
      upload() {
        if (failure === 'upload') return { ok: false, error: { code: 500 } };
      },
    });
    const clock = virtualClock();
    const result = await saveNote(
      request,
      fixture.run,
      async () => (failure === 'read' ? null : { data: jpg64, ext: 'jpg' }),
      () => {},
      clock.sleep,
      undefined,
      clock.now
    );
    assert.equal(result.missing, 1);
    const inserts = fixture.calls.filter((args) => {
      const body = payload(args);
      return args[1] === 'POST' && args[2].endsWith('/children') && body.index !== -1;
    });
    assert.equal(inserts.length, 1);
    const fallback = payload(inserts[0]);
    assert.equal(fallback.index, 6);
    assert.match(JSON.stringify(fallback.children[0]), /图片未能保存，查看原图/);
    assert.equal(
      decodeURIComponent(fallback.children[0].text.elements[0].text_run.text_element_style.link.url),
      image.src
    );
    const remove = fixture.calls.find((args) => args[1] === 'DELETE');
    assert.deepEqual(payload(remove), { start_index: 5, end_index: 6 });
    assert.equal(fixture.calls.filter((args) => args[1] === 'PATCH').length, 0);
  }
});

test('多批写入单批不超过 50，受限重试沿用同一请求标记，不重复建档或插图', async () => {
  let childrenAttempt = 0;
  const fixture = simulatedRun({
    children(args, body) {
      if (body.index !== -1) return;
      if (++childrenAttempt === 1) return { code: 99991400 };
    },
  });
  const clock = virtualClock();
  const large = { ...note, blocks: Array.from({ length: 115 }, () => p('段落')) };
  const result = await saveNote(
    { folder, note: large },
    fixture.run,
    null,
    () => {},
    clock.sleep,
    undefined,
    clock.now
  );
  assert.match(result.url, /Doc98765432/);
  assert.equal(fixture.calls.filter((args) => args[2] === docPath).length, 1);
  const batches = fixture.calls.filter((args) => {
    const body = payload(args);
    return args[1] === 'POST' && args[2].endsWith('/children') && body.index === -1;
  });
  assert.deepEqual(
    batches.map((args) => payload(args).children.length),
    [50, 50, 50, 19]
  );
  assert.deepEqual(batches[0], batches[1]);
  assert.notDeepEqual(batches[1], batches[2]);
  assert(clock.waits.includes(1200));
  assert(!clock.waits.includes(370) && !clock.waits.includes(720));
});

test('正文、图片绑定和失败回退共用滚动一秒最多三次编辑的预算', async () => {
  const blocks = [...Array.from({ length: 150 }, (_, i) => p('段落' + i)), image];
  const fixture = simulatedRun();
  const clock = virtualClock();
  const edits = [];
  async function run(args, options) {
    const method = args[1];
    const path = args[2];
    if (
      (method === 'POST' && path.endsWith('/children')) ||
      (method === 'PATCH' && path.endsWith('/batch_update')) ||
      method === 'DELETE'
    )
      edits.push({ at: clock.now(), cost: 1 });
    return fixture.run(args, options);
  }
  const result = await saveNote(
    { folder, note: { ...note, blocks } },
    run,
    async () => ({ data: jpg64, ext: 'jpg' }),
    () => {},
    clock.sleep,
    undefined,
    clock.now
  );
  assert.equal(result.missing, 0);
  assert(edits.length >= 5);
  for (const start of edits) {
    const used = edits.filter((edit) => edit.at >= start.at && edit.at < start.at + 1000);
    assert(used.reduce((sum, edit) => sum + edit.cost, 0) <= 3);
  }
  assert(!clock.waits.includes(370) && !clock.waits.includes(720));
});

test('明确限流会重试原图上传，不重复绑定，仍在失败后保留原位链接', async () => {
  let uploads = 0;
  const fixture = simulatedRun({
    upload() {
      uploads++;
      return { code: 99991400 };
    },
  });
  const clock = virtualClock();
  const result = await saveNote(
    { folder, note: { ...note, blocks: [image, p('后文')] } },
    fixture.run,
    async () => ({ data: jpg64, ext: 'jpg' }),
    () => {},
    clock.sleep,
    undefined,
    clock.now
  );
  assert.equal(result.missing, 1);
  assert.equal(uploads, 3);
  assert.equal(fixture.calls.filter((args) => args[1] === 'PATCH').length, 0);
  assert(clock.waits.includes(1200) && clock.waits.includes(2400));
});

test('上传素材遇到事务冲突时有限退避重试，仍绑定原图而不降级为链接', async () => {
  let uploads = 0;
  const fixture = simulatedRun({
    upload() {
      uploads++;
      return uploads === 1 ? { code: 1061045 } : { code: 0, data: { file_token: 'imageTok123' } };
    },
  });
  const clock = virtualClock();
  const result = await saveNote(
    request,
    fixture.run,
    async () => ({ data: jpg64, ext: 'jpg' }),
    () => {},
    clock.sleep,
    undefined,
    clock.now
  );
  assert.equal(result.missing, 0);
  assert.equal(result.warning, '');
  assert.equal(uploads, 2);
  assert(clock.waits.includes(1200));
  assert.deepEqual(
    payload(fixture.calls.find((args) => args[1] === 'PATCH')).requests,
    [{ block_id: 'block5', replace_image: { token: 'imageTok123' } }]
  );
  assert.equal(
    fixture.calls.filter((args) => {
      const body = payload(args);
      return (
        args[1] === 'POST' &&
        args[2]?.endsWith('/children') &&
        body.index !== -1 &&
        Array.isArray(body.children) &&
        body.children[0]?.block_type === 2
      );
    }).length,
    0
  );
});

for (const [count, batches] of [
  [21, [20, 1]],
  [45, [20, 20, 5]],
]) {
  test(`${count} 张原图按每批最多 20 张绑定，顺序、字节和并发上限保持不变，重试沿用请求标记`, async () => {
    const photos = Array.from({ length: count }, (_, i) => ({
      type: 'image',
      src: 'https://pbs.twimg.com/media/photo' + i + '.png',
    }));
    const blocks = [p('开头'), ...photos, p('结尾')];
    const bytes = Array.from({ length: count }, (_, i) => Buffer.from([137, 80, 78, 71, i]));
    let active = 0,
      peak = 0,
      reads = 0,
      bindAttempts = 0,
      started = 0;
    const uploaded = new Map();
    const bindCalls = [];
    const fixture = simulatedRun({
      async upload(args, options) {
        active++;
        peak = Math.max(peak, active);
        const body = payload(args);
        const bytes = await readFile(join(options.cwd, option(args, '--file')));
        const delay = 4 + (2 - (started++ % 3)) * 12;
        await new Promise((resolve) => setTimeout(resolve, delay));
        active--;
        uploaded.set(body.parent_node, bytes);
        return { code: 0, data: { file_token: 'tok-' + body.parent_node } };
      },
      bind(args) {
        bindCalls.push(args);
        if (++bindAttempts === 1) return { code: 99991400 };
        return { code: 0, data: {} };
      },
    });
    const clock = virtualClock();
    const result = await saveNote(
      { folder, note: { ...note, blocks } },
      fixture.run,
      async (index) => {
        reads++;
        return { data: bytes[index].toString('base64'), ext: 'png' };
      },
      () => {},
      clock.sleep,
      undefined,
      clock.now
    );
    assert.equal(result.missing, 0);
    assert.equal(result.warning, '');
    assert.equal(reads, count);
    assert.equal(peak, 3);
    assert.equal(uploaded.size, count);
    assert.equal(bindAttempts, batches.length + 1);
    assert.deepEqual(bindCalls[0], bindCalls[1]);
    assert.deepEqual(bindCalls.slice(2).map((args) => payload(args).requests.length), batches.slice(1));
    assert.deepEqual(
      [bindCalls[0], ...bindCalls.slice(2)].map((args) => payload(args).requests.length),
      batches
    );
    const requests = bindCalls
      .filter((args, index) => index !== 1)
      .flatMap((args) => payload(args).requests);
    const blockIds = requests.map((entry) => entry.block_id);
    assert.notDeepEqual([...uploaded.keys()], blockIds);
    const numbers = blockIds.map((blockId) => Number(blockId.slice('block'.length)));
    assert.deepEqual(
      numbers,
      Array.from({ length: count }, (_, i) => numbers[0] + i)
    );
    assert.deepEqual(
      requests.map((entry) => entry.replace_image.token),
      requests.map((entry) => 'tok-' + entry.block_id)
    );
    blockIds.forEach((blockId, index) => assert.deepEqual(uploaded.get(blockId), bytes[index]));
    assert(clock.waits.includes(1200));
    assert(!clock.waits.includes(370) && !clock.waits.includes(720));
  });
}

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
    (error) => {
      assert.match(error.url, /Doc98765432/);
      assert.doesNotMatch(error.message, /private-content/);
      return true;
    }
  );
  assert.equal(calls, 2);
});

test('不因含糊回包把新建文档当成已保存', async () => {
  const fixture = simulatedRun({
    children() {
      return { code: 0 };
    },
  });
  await assert.rejects(
    saveNote({ folder, note: { url, blocks: [p('测试')] } }, fixture.run, null, () => {}, noWait),
    /不完整/
  );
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
});
