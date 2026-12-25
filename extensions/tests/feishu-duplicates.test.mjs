import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveNote } from '../feishu-mac/save.mjs';
import { normalize } from '../x-notes/layout.js';
import { feishuDocument, feishuImageLink } from '../x-notes/feishu-blocks.js';

const folder = 'folder12345',
  title = '同名长文',
  owner = 'owner1';
const access = { owner, canList: true, canDelete: true };
const image = { type: 'image', src: 'https://pbs.twimg.com/media/abc.jpg' };
const text = (value) => ({ type: 'p', runs: [{ text: value }] });
const note = { url: 'https://x.com/writer/status/1234', title, blocks: [text('甲'), image, text('乙')] };
const source = feishuDocument(normalize(note));
const { blocks, header } = source;
const byline = blocks[header];
const first = blocks[header + 1];
const last = blocks[header + 3];
const full = [...blocks.slice(0, header), byline, first, { block_type: 27, image: { token: 'image' } }, last];
const partial = full.slice(0, header + 2);

function setup(documents, overrides = {}) {
  const removed = [],
    written = [],
    created = [];
  let scans = 0,
    uploads = 0,
    serial = 0;
  const ids = new WeakMap();
  const idOf = (block) => {
    if (!ids.has(block)) ids.set(block, 'stable' + ++serial);
    return ids.get(block);
  };
  async function run(args, options) {
    const [, method, path] = args;
    const params = args.includes('--params') ? JSON.parse(args[args.indexOf('--params') + 1]) : {};
    const data = args.includes('--data') ? JSON.parse(args[args.indexOf('--data') + 1]) : {};
    const ok = (v) => ({ code: 0, data: v });
    if (method === 'GET' && path === '/open-apis/drive/v1/files') {
      assert.equal(params.folder_token, folder);
      if (overrides.failList) return { code: 99991672 };
      if (!params.page_token) {
        overrides.scan?.(++scans, documents);
        return ok({ files: [], has_more: true, next_page_token: '2' });
      }
      assert.equal(params.page_token, '2');
      return ok({
        files: Object.keys(documents).map((token) => ({
          type: 'docx',
          name: title,
          owner_id: owner,
          parent_token: folder,
          token,
          modified_time: '11',
          ...overrides[token],
        })),
        has_more: false,
      });
    }
    if (method === 'GET' && path.endsWith('/blocks')) {
      const id = path.split('/').at(-2);
      const children = documents[id].map((b) => ({ ...b, block_id: idOf(b), parent_id: id }));
      const page = {
        block_id: id,
        block_type: 1,
        page: { elements: [{ text_run: { content: title } }] },
        children: children.map((b) => b.block_id),
      };
      return params.page_token
        ? ok({ items: children, has_more: false })
        : ok({ items: [page], has_more: true, page_token: 'p2' });
    }
    if (method === 'GET' && path.endsWith('/download')) {
      const file = args[args.indexOf('--output') + 1];
      const data = overrides.identical ? 'photo' : path;
      await writeFile(join(options.cwd, file), data);
      return { saved_path: file, size_bytes: data.length };
    }
    if (method === 'DELETE' && path.startsWith('/open-apis/drive/v1/files/')) {
      assert.equal(params.type, 'docx');
      const token = path.split('/').pop();
      removed.push(token);
      if (overrides.failDelete) return { code: overrides.deleteCode || 99991672 };
      delete documents[token];
      return ok({});
    }
    if (path?.endsWith('/documents')) {
      created.push(data);
      documents.newDoc = [];
      return ok({ document: { document_id: 'newDoc' } });
    }
    if (method === 'POST' && path === '/open-apis/drive/v1/medias/upload_all') {
      const file = args[args.indexOf('--file') + 1];
      assert(file);
      assert(options.cwd);
      uploads++;
      const failure = overrides.upload?.(uploads, args);
      if (failure) return failure;
      return ok({ file_token: 'uploaded' + uploads });
    }
    if (method === 'PATCH' && path.endsWith('/blocks/batch_update')) {
      const id = path.split('/')[5];
      assert(Array.isArray(data.requests));
      for (const request of data.requests) {
        const block = documents[id].find((candidate) => idOf(candidate) === request.block_id);
        assert(block);
        const updated = { ...block, image: { token: request.replace_image.token } };
        ids.set(updated, ids.get(block));
        documents[id] = documents[id].map((candidate) => (candidate === block ? updated : candidate));
      }
      return ok({});
    }
    if (method === 'DELETE' && path.endsWith('/children/batch_delete')) {
      const id = path.split('/')[5];
      const failure = overrides.batchDelete?.(id, data);
      if (failure) return failure;
      documents[id] = [
        ...documents[id].slice(0, data.start_index),
        ...documents[id].slice(data.end_index),
      ];
      return ok({});
    }
    assert(path.endsWith('/children'));
    const parts = path.split('/');
    const id = parts[5],
      parent = parts[7];
    assert.equal(parent, id);
    assert.equal(method, 'POST');
    if (data.index === -1) {
      const inserted = [];
      const rows = data.children.map((child) => {
        const block = { ...child };
        inserted.push(block);
        return { ...block, block_id: idOf(block) };
      });
      documents[id] = [...documents[id], ...inserted];
      written.push(id);
      return ok({ children: rows });
    }
    assert(Number.isInteger(data.index));
    const blocksToInsert = data.children.map((child) => ({ ...child }));
    documents[id] = [
      ...documents[id].slice(0, data.index),
      ...blocksToInsert,
      ...documents[id].slice(data.index),
    ];
    const rows = blocksToInsert.map((block) => ({ ...block, block_id: idOf(block) }));
    written.push(id);
    return ok({ children: rows });
  }
  const save = (options = access, read = async () => ({ ext: 'jpg', data: 'YWJj' })) =>
    saveNote(
      { folder, note: overrides.note || note, previousUrl: overrides.previousUrl },
      run,
      read,
      () => {},
      async () => {},
      options
    );
  return { save, created, written, removed };
}

test('完整稿优先于同长度空图片占位残稿，直接复用完整稿且不改写', async () => {
  const placeholder = [...partial, { block_type: 27, image: {} }, last];
  const docs = { pendingDoc: placeholder, goodDoc: full };
  const f = setup(docs);
  const result = await f.save(access, async () => {
    assert.fail('不应重新取图');
  });
  assert.match(result.url, /goodDoc$/);
  assert.equal(result.reused, true);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.written, []);
  assert.deepEqual(f.removed, []);
  assert(docs.goodDoc.every((row) => row.block_id === undefined));
});

test('回退链接写入后删除占位限流，再次保存复用同一文档上传并清理多余链接', async () => {
  const docs = { recoverDoc: structuredClone(blocks) };
  const behavior = { failUpload: true, failDelete: true };
  const f = setup(docs, {
    upload: () => (behavior.failUpload ? { code: 500 } : undefined),
    batchDelete: () => (behavior.failDelete ? { code: 99991400 } : undefined),
  });
  const first = await f.save();
  assert.match(first.url, /recoverDoc$/);
  assert.equal(first.missing, 1);
  assert(first.warning);
  assert.equal(first.removed, undefined);
  assert.equal(docs.recoverDoc.length, 8);
  assert.equal(docs.recoverDoc[5].block_type, 27);
  assert(!docs.recoverDoc[5].image?.token);
  assert.equal(docs.recoverDoc[6].block_type, 2);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.removed, []);

  behavior.failUpload = false;
  behavior.failDelete = false;
  const readsBefore = docs.recoverDoc.length;
  const second = await f.save(access, async () => ({ ext: 'jpg', data: 'YWJj' }));
  assert.match(second.url, /recoverDoc$/);
  assert.equal(second.resumed, true);
  assert.equal(second.missing, 0);
  assert.equal(second.warning, '');
  assert.equal(docs.recoverDoc.length, 7);
  assert.equal(docs.recoverDoc[5].image.token, 'uploaded2');
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.removed, []);
  assert(readsBefore);
});

test('删除结果不明但实际生效时，下次保存恢复占位、重新绑定并清理原图链接', async () => {
  const docs = { ambiguousDoc: structuredClone(blocks) };
  const behavior = { failUpload: true, ambiguousOnce: true };
  const f = setup(docs, {
    upload: () => (behavior.failUpload ? { code: 500 } : undefined),
    batchDelete(id, data) {
      if (!behavior.ambiguousOnce) return;
      behavior.ambiguousOnce = false;
      docs[id].splice(data.start_index, data.end_index - data.start_index);
      return { code: 99991400 };
    },
  });
  const first = await f.save();
  assert.match(first.url, /ambiguousDoc$/);
  assert.equal(first.missing, 1);
  assert(first.warning);
  assert.equal(docs.ambiguousDoc.length, 7);
  assert.equal(docs.ambiguousDoc[5].block_type, 2);

  behavior.failUpload = false;
  const second = await f.save(access, async () => ({ ext: 'jpg', data: 'YWJj' }));
  assert.match(second.url, /ambiguousDoc$/);
  assert.equal(second.missing, 0);
  assert.equal(second.warning, '');
  assert.equal(docs.ambiguousDoc.length, 7);
  assert.equal(docs.ambiguousDoc[5].image.token, 'uploaded2');
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.removed, []);
});

test('已绑定原图旁遗留的回退链接可恢复清理，不重复取图上传', async () => {
  const docs = {
    boundDoc: [
      ...partial,
      { block_type: 27, image: { token: 'boundToken123' } },
      feishuImageLink(image.src),
      last,
    ],
  };
  const f = setup(docs);
  const result = await f.save(access, async () => assert.fail('不应重新取图'));
  assert.match(result.url, /boundDoc$/);
  assert.equal(result.missing, 0);
  assert.equal(result.warning, '');
  assert.equal(docs.boundDoc.length, 7);
  assert.equal(docs.boundDoc[5].image.token, 'boundToken123');
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.written, []);
  assert.deepEqual(f.removed, []);
});

test('恢复状态下原图仍上传失败时保留原配对，不重复插入第二条链接', async () => {
  const original = [
    ...partial,
    { block_type: 27, image: {} },
    feishuImageLink(image.src),
    last,
  ];
  const docs = { recoverDoc: structuredClone(original) };
  const f = setup(docs, { upload: () => ({ code: 500 }) });
  const result = await f.save();
  assert.match(result.url, /recoverDoc$/);
  assert.equal(result.missing, 1);
  assert(result.warning);
  assert.deepEqual(docs.recoverDoc, original);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.written, []);
  assert.deepEqual(f.removed, []);
});

test('非相邻、错位、内容不符或含额外块的残稿不视为可恢复状态', async () => {
  const placeholder = { block_type: 27, image: {} };
  const fallback = feishuImageLink(image.src);
  const cases = [
    [...partial, placeholder, last, fallback],
    [...blocks.slice(0, header), byline, placeholder, fallback, first, last],
    [...partial, placeholder, feishuImageLink('https://pbs.twimg.com/media/other.jpg'), last],
    [...full, text('多余')],
  ];
  for (const malformed of cases) {
    const docs = { badDoc: structuredClone(malformed) };
    const f = setup(docs);
    const result = await f.save();
    assert.match(result.url, /newDoc$/);
    assert.equal(f.created.length, 1);
    assert.equal(docs.badDoc.length, malformed.length);
  }
});

test('跨页找出同目录同名且同原帖的完整文档，复用它，只回收有确证的残本', async () => {
  const docs = {
    badDoc: partial,
    goodDoc: full,
    otherDoc: [...partial, text('修改')],
    blankDoc: [],
    movedDoc: partial,
    sharedDoc: partial,
    manualDoc: [...partial.slice(0, header + 1), { ...first, children: ['comment'] }],
    otherSource: [{ ...byline, text: { elements: [{ text_run: { content: '无来源' } }] } }],
    fallback: [...partial, feishuImageLink(image.src), last],
    extraFull: full,
  };
  const f = setup(docs, { movedDoc: { parent_token: 'other' }, sharedDoc: { owner_id: 'other' } });
  const result = await f.save();
  assert.match(result.url, /goodDoc|extraFull/);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.written, []);
  assert.deepEqual(f.removed.sort(), ['badDoc', 'fallback']);
  assert.equal(result.removed, 2);
  assert(result.reused);
});

test('优先从最长的完整前缀继续写，跳过已经上传的图，完成后核对再清理', async () => {
  const docs = { shortDoc: partial, longDoc: full.slice(0, header + 3) };
  const f = setup(docs);
  const result = await f.save(access, async () => assert.fail('不应重新取图'));
  assert.match(result.url, /longDoc/);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.written, ['longDoc']);
  assert.deepEqual(docs.longDoc, full);
  assert.deepEqual(f.removed, ['shortDoc']);
});

test('批量写入留下空图片占位时可续传并补写后文，不重复建档或重新上传已绑定图片', async () => {
  const docs = { pendingDoc: [...partial, { block_type: 27, image: {} }] };
  const f = setup(docs);
  let reads = 0;
  const result = await f.save(access, async () => {
    reads++;
    return { ext: 'jpg', data: 'YWJj' };
  });
  assert.match(result.url, /pendingDoc/);
  assert.equal(result.missing, 0);
  assert.equal(result.resumed, true);
  assert.equal(result.reused, false);
  assert.equal(reads, 1);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.written, ['pendingDoc']);
  assert.equal(docs.pendingDoc.length, 7);
  assert.equal(docs.pendingDoc[5].image.token, 'uploaded1');
  assert.deepEqual(f.removed, []);
});

test('图片未上传成功、目录读取失败、无授权、原文少于云端或人工变更时不清旧稿', async () => {
  const f = setup({ badDoc: partial, tinyDoc: full.slice(0, 1) });
  const result = await f.save(access, async () => null);
  assert.equal(result.missing, 1);
  assert.deepEqual(f.removed, []);
  for (const noList of [false, true]) {
    const g = setup({}, { failList: noList });
    await assert.rejects(g.save({ ...access, canList: noList }));
    assert.deepEqual(g.created, []);
  }
  for (const changed of ['edit', 'unauthorized', 'deleteFailed', 'longer']) {
    const docs = { goodDoc: full, badDoc: changed === 'longer' ? [...full, blocks[1]] : partial };
    const f = setup(docs, {
      failDelete: changed === 'deleteFailed',
      scan(i, d) {
        if (i === 2 && changed === 'edit') d.badDoc = [...partial, blocks[3]];
      },
    });
    const res = await f.save({ ...access, canDelete: changed !== 'unauthorized' });
    assert.match(res.url, /goodDoc/);
    assert('badDoc' in docs);
    if (changed === 'deleteFailed') assert(res.warning);
    else assert.deepEqual(f.removed, []);
  }
});

test('删除限流后不盲重试，文档移动或手动替换图片时停止清理', async () => {
  const d = setup({ goodDoc: full, badDoc: partial }, { failDelete: true, deleteCode: 429 });
  await d.save();
  assert.deepEqual(d.removed, ['badDoc']);
  const opts = {
    scan(i) {
      if (i === 3) opts.badDoc = { parent_token: 'changed' };
    },
  };
  const moved = setup({ goodDoc: full, badDoc: partial }, opts);
  await moved.save();
  assert.deepEqual(moved.removed, []);
  const different = setup({ goodDoc: full, badDoc: [...partial, { block_type: 27, image: { token: 'different' } }] });
  await different.save();
  assert.deepEqual(different.removed, []);
});

test('仅续存当前任务确认过且没有编辑记录的空稿，保留无关空文档', async () => {
  const docs = { blankDoc: [], otherBlank: [] };
  const f = setup(docs, {
    previousUrl: 'https://www.feishu.cn/docx/blankDoc',
    blankDoc: { created_time: '11' },
    otherBlank: { created_time: '11' },
  });
  const r = await f.save();
  assert.match(r.url, /blankDoc$/);
  assert.equal(docs.blankDoc.length, 7);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.removed, []);
});

test('两次独立上传的图片凭据不同，确认为同一文件后才允许清理', async () => {
  const f = setup(
    { goodDoc: full, badDoc: [...partial, { block_type: 27, image: { token: 'reupload' } }] },
    { identical: true }
  );
  await f.save();
  assert.deepEqual(f.removed, ['badDoc']);
});

test('飞书把同一格式的文本在换行处拆成多段时，仍复用完整文档', async () => {
  const styled = {
    type: 'p',
    runs: [
      { text: '重点', bold: true },
      { text: '：第一行\n第二行' },
    ],
  };
  const customNote = { ...note, blocks: [styled] };
  const source = feishuDocument(normalize(customNote)).blocks;
  const split = structuredClone(source);
  const plain = { bold: false, italic: false, strikethrough: false, inline_code: false, underline: false };
  split.at(-1).text.elements = [
    { text_run: { content: '重点', text_element_style: { ...plain, bold: true } } },
    { text_run: { content: '：第一行\n', text_element_style: plain } },
    { text_run: { content: '第二行', text_element_style: plain } },
  ];
  const f = setup({ serverSplit: split }, { note: customNote });
  const result = await f.save();
  assert.match(result.url, /serverSplit$/);
  assert.equal(result.reused, true);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.written, []);
});

test('旧版完整文档在下次推送时补齐引用块并直接复用，不改写正文和原图', async () => {
  const legacy = [byline, first, { block_type: 27, image: { token: 'image' } }, last];
  const docs = { legacyDoc: structuredClone(legacy) };
  const f = setup(docs);
  const result = await f.save(access, async () => assert.fail('不应重新取图'));
  assert.match(result.url, /legacyDoc$/);
  assert.equal(result.reused, true);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.written, ['legacyDoc']);
  assert.deepEqual(f.removed, []);
  assert.equal(docs.legacyDoc.length, header + legacy.length);
  assert.deepEqual(docs.legacyDoc.slice(header), legacy);
  assert.match(JSON.stringify(docs.legacyDoc[0]), /原文链接/);
  assert.match(JSON.stringify(docs.legacyDoc[1]), /剪存时间/);
  assert.equal(docs.legacyDoc[header + 2].image.token, 'image');
});

test('旧版残稿先补引用块，再按原位置续传正文并绑定原图', async () => {
  const legacyPending = [byline, first, { block_type: 27, image: {} }];
  const docs = { legacyPending: structuredClone(legacyPending) };
  const f = setup(docs);
  let reads = 0;
  const result = await f.save(access, async () => {
    reads++;
    return { ext: 'jpg', data: 'YWJj' };
  });
  assert.match(result.url, /legacyPending$/);
  assert.equal(result.resumed, true);
  assert.equal(result.missing, 0);
  assert.equal(reads, 1);
  assert.deepEqual(f.created, []);
  assert.equal(docs.legacyPending.length, header + legacyPending.length + 1);
  assert.match(JSON.stringify(docs.legacyPending[0]), /原文链接/);
  assert.equal(docs.legacyPending[header + 2].image.token, 'uploaded1');
  assert.deepEqual(docs.legacyPending.at(-1), last);
});
