import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveNote } from '../feishu-mac/save.mjs';
import { normalize } from '../x-notes/layout.js';
import { feishuDocument, feishuImageLink, feishuVideoLink } from '../x-notes/feishu-blocks.js';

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
const videoNote = {
  ...note,
  videos: 1,
  blocks: [
    text('视频前'),
    {
      type: 'video',
      index: 1,
      title: '原片',
      poster: '',
      options: [
        {
          url: 'https://video.twimg.com/ext_tw_video/1234/pu/vid/avc1/1920x1080/original.mp4',
          width: 1920,
          height: 1080,
          title: '原片',
        },
      ],
    },
    text('视频后'),
  ],
};
const unavailableVideoNote = {
  ...videoNote,
  blocks: videoNote.blocks.map((block) =>
    block.type === 'video'
      ? {
          ...block,
          options: [
            {
              url: 'https://video.twimg.com/ext_tw_video/1234/pu/vid/avc1/1280x720/playlist.m3u8',
              width: 1280,
              height: 720,
            },
          ],
        }
      : block
  ),
};
const videoSource = feishuDocument(normalize(videoNote));
const mp4 = Buffer.from([
  0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
  0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x32,
]);

function materializeVideo(source, token) {
  const result = [];
  for (let index = 0; index < source.blocks.length; index++) {
    const block = source.blocks[index];
    if (block.block_type !== 23) {
      result.push(structuredClone(block));
      continue;
    }
    const video = source.videos.find((entry) => entry.index === index);
    const wrapper = 'viewVideo' + index;
    const child = 'fileVideo' + index;
    result.push({
      block_type: 33,
      block_id: wrapper,
      children: [child],
      view: { view_type: 1 },
    });
    result.push({
      block_type: 23,
      block_id: child,
      parent_id: wrapper,
      file: { name: video.name, token },
    });
  }
  return result;
}

function setup(documents, overrides = {}) {
  const removed = [],
    written = [],
    created = [];
  let scans = 0,
    uploads = 0,
    serial = 0;
  const ids = new WeakMap();
  const uploadNames = new Map();
  const idOf = (block) => {
    if (!ids.has(block)) ids.set(block, 'stable' + ++serial);
    return ids.get(block);
  };
  function topIndexes(rows) {
    const wrappers = new Set(
      rows.filter((row) => Array.isArray(row.children) && row.block_id).map((row) => row.block_id)
    );
    return rows.flatMap((row, index) => (row.parent_id && wrappers.has(row.parent_id) ? [] : [index]));
  }
  function insertAt(rows, index, children) {
    const inserted = [];
    const returned = [];
    for (const child of children) {
      if (child.block_type === 23) {
        const outer = {
          ...child,
          block_id: 'mockView' + ++serial,
          block_type: 33,
          children: [],
          view: { view_type: 1 },
        };
        const inner = {
          block_type: 23,
          block_id: 'mockFile' + ++serial,
          parent_id: outer.block_id,
          file: { token: '' },
        };
        outer.children = [inner.block_id];
        inserted.push(outer, inner);
        returned.push({ ...outer });
      } else {
        const block = { ...child };
        inserted.push(block);
        returned.push({ ...block, block_id: idOf(block) });
      }
    }
    const at =
      index === -1
        ? rows.length
        : (() => {
            const top = topIndexes(rows);
            return index >= top.length ? rows.length : top[index];
          })();
    return {
      rows: [...rows.slice(0, at), ...inserted, ...rows.slice(at)],
      returned,
    };
  }
  function deleteRange(rows, start, end) {
    const top = topIndexes(rows);
    const indexes = top.slice(start, end);
    const idsToRemove = new Set(indexes.map((index) => rows[index].block_id).filter(Boolean));
    const remove = new Set(indexes);
    rows.forEach((row, index) => {
      if (row.parent_id && idsToRemove.has(row.parent_id)) remove.add(index);
    });
    return rows.filter((_, index) => !remove.has(index));
  }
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
      const children = documents[id].map((b) => ({
        ...b,
        block_id: b.block_id || idOf(b),
        parent_id: b.parent_id ?? id,
      }));
      const top = children.filter((row) => row.parent_id === id);
      const page = {
        block_id: id,
        block_type: 1,
        page: { elements: [{ text_run: { content: title } }] },
        children: top.map((b) => b.block_id),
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
      const token = 'uploaded' + uploads;
      uploadNames.set(token, data.file_name);
      return ok({ file_token: token });
    }
    if (method === 'PATCH' && path.endsWith('/blocks/batch_update')) {
      const id = path.split('/')[5];
      assert(Array.isArray(data.requests));
      for (const request of data.requests) {
        const block = documents[id].find(
          (candidate) => (candidate.block_id || idOf(candidate)) === request.block_id
        );
        assert(block);
        const updated = request.replace_file
          ? {
              ...block,
              file: {
                ...(block.file || {}),
                token: request.replace_file.token,
                name: uploadNames.get(request.replace_file.token) || block.file?.name || '',
              },
            }
          : { ...block, image: { token: request.replace_image.token } };
        ids.set(updated, ids.get(block));
        documents[id] = documents[id].map((candidate) => (candidate === block ? updated : candidate));
      }
      return ok({});
    }
    if (method === 'DELETE' && path.endsWith('/children/batch_delete')) {
      const id = path.split('/')[5];
      const failure = overrides.batchDelete?.(id, data);
      if (failure) return failure;
      documents[id] = deleteRange(documents[id], data.start_index, data.end_index);
      return ok({});
    }
    assert(path.endsWith('/children'));
    const parts = path.split('/');
    const id = parts[5],
      parent = parts[7];
    assert.equal(parent, id);
    assert.equal(method, 'POST');
    const failure = overrides.children?.(args, data);
    if (failure) return failure;
    if (data.index === -1) {
      const { rows, returned } = insertAt(documents[id], -1, data.children);
      documents[id] = rows;
      written.push(id);
      return ok({ children: returned });
    }
    assert(Number.isInteger(data.index));
    const { rows, returned } = insertAt(documents[id], data.index, data.children);
    documents[id] = rows;
    written.push(id);
    return ok({ children: returned });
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

test('首页与详情页署名日期详略不同，同一原帖仍复用完整文档', async () => {
  const timed = { ...note, time: '2:38 PM · Dec 25, 2026' };
  for (const [existing, current] of [
    [note, timed],
    [timed, note],
  ]) {
    const existingNote = normalize({
      ...existing,
      timeLabel: existing.time || existing.timeLabel || '',
    });
    const doc = feishuDocument(existingNote).blocks.map((block) =>
      block.block_type === 27 ? { ...block, image: { token: 'image' } } : block
    );
    const docs = { datedDoc: structuredClone(doc) };
    const f = setup(docs, { note: current });
    const result = await f.save(access, async () => assert.fail('不应重新取图'));
    assert.match(result.url, /datedDoc$/);
    assert.equal(result.reused, true);
    assert.deepEqual(f.created, []);
    assert.deepEqual(f.written, []);
    assert.deepEqual(f.removed, []);
  }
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
  const result = await f.save();
  assert.equal(result.warning, '');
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

test('包含视频的完整同名文档直接复用文件块，不重新下载或上传视频', async () => {
  const docs = { videoDoc: materializeVideo(videoSource, 'videoToken123') };
  const f = setup(docs, { note: videoNote });
  const result = await f.save(access, async () => assert.fail('不应重新读取视频'));
  assert.match(result.url, /videoDoc$/);
  assert.equal(result.reused, true);
  assert.equal(result.missing, 0);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.written, []);
  assert.deepEqual(f.removed, []);
  assert.equal(docs.videoDoc[videoSource.videos[0].index + 1].file.token, 'videoToken123');
});

test('当前读取不到视频地址时仍复用已有的完整视频文件块', async () => {
  const docs = { videoDoc: materializeVideo(videoSource, 'videoToken123') };
  const f = setup(docs, { note: unavailableVideoNote });
  const result = await f.save(access, async () => assert.fail('不应重新读取视频'));
  assert.match(result.url, /videoDoc$/);
  assert.equal(result.reused, true);
  assert.equal(result.missing, 0);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.written, []);
  assert.deepEqual(f.removed, []);
});

test('已有完整视频文件块时，同一帖仅保留视频链接的副本可确认清理', async () => {
  const videoIndex = videoSource.videos[0].index;
  const materialized = materializeVideo(videoSource, 'videoToken123');
  const fallbackDoc = [
    ...materialized.slice(0, videoIndex),
    feishuVideoLink(videoSource.url, videoSource.videos[0].videoIndex),
    ...materialized.slice(videoIndex + 2),
  ];
  const docs = { goodDoc: materialized, badDoc: fallbackDoc };
  const f = setup(docs, { note: unavailableVideoNote });
  const result = await f.save(access, async () => assert.fail('不应重新读取视频'));
  assert.match(result.url, /goodDoc$/);
  assert.equal(result.reused, true);
  assert.equal(result.warning, '');
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.removed, ['badDoc']);
});

test('空文件块和已写前缀可以续存，只上传一次视频并补写后文', async () => {
  const videoIndex = videoSource.videos[0].index;
  const pending = materializeVideo(videoSource, '').slice(0, videoIndex + 2);
  const docs = { pendingVideo: structuredClone(pending) };
  const f = setup(docs, { note: videoNote });
  const reads = [];
  const result = await f.save(access, async (index, kind) => {
    reads.push([index, kind]);
    return { data: mp4.toString('base64'), ext: 'mp4' };
  });
  assert.match(result.url, /pendingVideo$/);
  assert.equal(result.reused, false);
  assert.equal(result.resumed, true);
  assert.equal(result.missing, 0);
  assert.deepEqual(f.created, []);
  assert.deepEqual(reads, [[0, 'video']]);
  assert.deepEqual(f.written, ['pendingVideo']);
  assert.equal(docs.pendingVideo[videoIndex + 1].file.token, 'uploaded1');
  assert.equal(docs.pendingVideo.at(-1).block_type, 2);
  assert.deepEqual(f.removed, []);
});

test('视频只有回退链接时原位恢复文件块、上传一次并删除链接', async () => {
  const videoIndex = videoSource.videos[0].index;
  const materialized = materializeVideo(videoSource, 'videoToken123');
  const fallback = feishuVideoLink(videoSource.url, videoSource.videos[0].videoIndex);
  const docs = {
    fallbackVideo: [
      ...materialized.slice(0, videoIndex),
      fallback,
      ...materialized.slice(videoIndex + 2),
    ],
  };
  const f = setup(docs, { note: videoNote });
  const reads = [];
  const result = await f.save(access, async (index, kind) => {
    reads.push([index, kind]);
    return { data: mp4.toString('base64'), ext: 'mp4' };
  });
  assert.match(result.url, /fallbackVideo$/);
  assert.equal(result.resumed, true);
  assert.equal(result.missing, 0);
  assert.equal(result.warning, '');
  assert.deepEqual(reads, [[0, 'video']]);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.removed, []);
  assert.equal(docs.fallbackVideo.length, materialized.length);
  assert.equal(docs.fallbackVideo[videoIndex].block_type, 33);
  assert.equal(docs.fallbackVideo[videoIndex + 1].file.token, 'uploaded1');
  assert(!JSON.stringify(docs.fallbackVideo).includes('在原帖观看'));
});

test('空文件块与紧邻视频链接可以直接恢复配对，绑定后只删除多余链接', async () => {
  const videoIndex = videoSource.videos[0].index;
  const materialized = materializeVideo(videoSource, '');
  const fallback = feishuVideoLink(videoSource.url, videoSource.videos[0].videoIndex);
  const docs = {
    pairedVideo: [
      ...materialized.slice(0, videoIndex + 2),
      fallback,
      ...materialized.slice(videoIndex + 2),
    ],
  };
  const f = setup(docs, { note: videoNote });
  const reads = [];
  const result = await f.save(access, async (index, kind) => {
    reads.push([index, kind]);
    return { data: mp4.toString('base64'), ext: 'mp4' };
  });
  assert.match(result.url, /pairedVideo$/);
  assert.equal(result.missing, 0);
  assert.equal(result.warning, '');
  assert.deepEqual(reads, [[0, 'video']]);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.removed, []);
  assert.equal(docs.pairedVideo.length, materialized.length);
  assert.equal(docs.pairedVideo.filter((block) => block.block_type === 33).length, 1);
  assert.equal(docs.pairedVideo[videoIndex + 1].file.token, 'uploaded1');
  assert(!JSON.stringify(docs.pairedVideo).includes('在原帖观看'));
});

test('视频占位删除结果不明后，下次保存恢复文件块并重试上传', async () => {
  const videoIndex = videoSource.videos[0].index;
  const docs = { ambiguousVideo: materializeVideo(videoSource, '') };
  const behavior = { failUpload: true, ambiguousDelete: true };
  const f = setup(docs, {
    note: videoNote,
    upload: () => (behavior.failUpload ? { code: 500 } : undefined),
    batchDelete(id, data) {
      if (!behavior.ambiguousDelete || data.start_index !== videoIndex) return;
      behavior.ambiguousDelete = false;
      docs[id].splice(videoIndex, 2);
      return { code: 99991400 };
    },
  });
  const first = await f.save(access, async () => ({
    data: mp4.toString('base64'),
    ext: 'mp4',
  }));
  assert.match(first.url, /ambiguousVideo$/);
  assert.equal(first.missing, 1);
  assert(first.warning);
  assert.equal(docs.ambiguousVideo[videoIndex].block_type, 2);
  assert.match(JSON.stringify(docs.ambiguousVideo[videoIndex]), /在原帖观看/);
  assert.deepEqual(f.created, []);

  behavior.failUpload = false;
  const reads = [];
  const second = await f.save(access, async (index, kind) => {
    reads.push([index, kind]);
    return { data: mp4.toString('base64'), ext: 'mp4' };
  });
  assert.match(second.url, /ambiguousVideo$/);
  assert.equal(second.missing, 0);
  assert.equal(second.warning, '');
  assert.deepEqual(reads, [[0, 'video']]);
  assert.deepEqual(f.created, []);
  assert.equal(docs.ambiguousVideo[videoIndex].block_type, 33);
  assert.equal(docs.ambiguousVideo[videoIndex + 1].file.token, 'uploaded2');
  assert(!JSON.stringify(docs.ambiguousVideo).includes('在原帖观看'));
});

test('两份视频文件标识不同时下载比对字节，一致才清理残本', async () => {
  const videoIndex = videoSource.videos[0].index;
  for (const identical of [true, false]) {
    const complete = materializeVideo(videoSource, 'videoComplete');
    const partialVideo = materializeVideo(videoSource, 'videoUploaded').slice(0, videoIndex + 2);
    const docs = {
      goodDoc: complete,
      badDoc: partialVideo,
    };
    const f = setup(docs, { note: videoNote, identical });
    const result = await f.save(access, async () => assert.fail('不应重新读取视频'));
    assert.match(result.url, /goodDoc$/);
    assert.equal(result.reused, true);
    assert.deepEqual(f.created, []);
    if (identical) {
      assert.equal(result.warning, '');
      assert.deepEqual(f.removed, ['badDoc']);
    } else {
      assert.match(result.warning, /视频相同/);
      assert.deepEqual(f.removed, []);
      assert('badDoc' in docs);
    }
  }
});

test('完整视频稿升级后，只清理视频字节一致的截断残稿', async () => {
  const videoIndex = videoSource.videos[0].index;
  const fallback = feishuVideoLink(videoSource.url, videoSource.videos[0].videoIndex);
  const fullFallback = [
    ...videoSource.blocks.slice(0, videoIndex),
    fallback,
    ...videoSource.blocks.slice(videoIndex + 1),
  ];
  const truncatedNote = {
    ...videoNote,
    truncated: true,
    blocks: videoNote.blocks.slice(0, 2),
  };
  const truncated = materializeVideo(feishuDocument(normalize(truncatedNote)), 'truncatedVideo');
  for (const identical of [true, false]) {
    const docs = {
      fullFallback: structuredClone(fullFallback),
      truncatedDoc: structuredClone(truncated),
    };
    const f = setup(docs, {
      note: videoNote,
      identical,
      truncatedDoc: { created_time: '10', modified_time: '11' },
    });
    const read = async (index, kind) => {
      assert.equal(kind, 'video');
      return { data: mp4.toString('base64'), ext: 'mp4' };
    };
    const result = await f.save(access, read);
    assert.match(result.url, /fullFallback$/);
    assert.equal(result.missing, 0);
    assert.equal(docs.fullFallback[videoIndex].block_type, 33);
    assert.equal(docs.fullFallback[videoIndex + 1].file.token, 'uploaded1');
    assert(!JSON.stringify(docs.fullFallback).includes('在原帖观看'));
    if (identical) {
      assert.equal(result.warning, '');
      assert.deepEqual(f.removed, ['truncatedDoc']);
      assert.equal(result.removed, 1);
    } else {
      assert.match(result.warning, /视频相同/);
      assert.deepEqual(f.removed, []);
      assert('truncatedDoc' in docs);
    }
  }
  const edited = {
    fullFallback: structuredClone(fullFallback),
    editedTruncated: [...structuredClone(truncated), text('人工补充')],
  };
  const f = setup(edited, {
    note: videoNote,
    identical: true,
    editedTruncated: { created_time: '10', modified_time: '11' },
  });
  await f.save(access, async () => ({ data: mp4.toString('base64'), ext: 'mp4' }));
  assert.deepEqual(f.removed, []);
  assert('editedTruncated' in edited);
});

test('完整图文稿升级后，只清理图片字节一致的截断残稿', async () => {
  const truncatedNote = {
    ...note,
    truncated: true,
    blocks: note.blocks.slice(0, 2),
  };
  const truncated = feishuDocument(normalize(truncatedNote)).blocks.map((block) =>
    block.block_type === 27 ? { ...block, image: { token: 'truncatedImage' } } : block
  );
  for (const identical of [true, false]) {
    const docs = {
      goodDoc: structuredClone(full),
      truncatedDoc: structuredClone(truncated),
    };
    const f = setup(docs, {
      note,
      identical,
      truncatedDoc: { created_time: '10', modified_time: '11' },
    });
    const result = await f.save(access, async () => assert.fail('不应重新读取图片'));
    assert.match(result.url, /goodDoc$/);
    assert.equal(result.missing, 0);
    if (identical) {
      assert.equal(result.warning, '');
      assert.deepEqual(f.removed, ['truncatedDoc']);
      assert.equal(result.removed, 1);
    } else {
      assert.match(result.warning, /插图相同/);
      assert.deepEqual(f.removed, []);
      assert('truncatedDoc' in docs);
    }
  }
});

test('正文已完整但缺少尾部图片的截断稿，也比对已有图片字节后回收', async () => {
  const tailNote = {
    ...note,
    blocks: [
      text('完整正文'),
      { type: 'image', src: 'https://pbs.twimg.com/media/tail-one.jpg' },
      { type: 'image', src: 'https://pbs.twimg.com/media/tail-two.jpg' },
    ],
  };
  let image = 0;
  const fullTail = feishuDocument(normalize(tailNote)).blocks.map((block) =>
    block.block_type === 27 ? { ...block, image: { token: 'keeperImage' + ++image } } : block
  );
  const truncated = feishuDocument(
    normalize({ ...tailNote, truncated: true, blocks: tailNote.blocks.slice(0, 2) })
  ).blocks.map((block) =>
    block.block_type === 27 ? { ...block, image: { token: 'truncatedImage' } } : block
  );
  for (const identical of [true, false]) {
    const docs = {
      goodDoc: structuredClone(fullTail),
      tailTruncated: structuredClone(truncated),
    };
    const f = setup(docs, {
      note: tailNote,
      identical,
      tailTruncated: { created_time: '10', modified_time: '11' },
    });
    const result = await f.save(access, async () => assert.fail('不应重新读取图片'));
    assert.match(result.url, /goodDoc$/);
    assert.equal(result.missing, 0);
    if (identical) {
      assert.equal(result.warning, '');
      assert.deepEqual(f.removed, ['tailTruncated']);
    } else {
      assert.match(result.warning, /插图相同/);
      assert.deepEqual(f.removed, []);
      assert('tailTruncated' in docs);
    }
  }
});

test('恢复视频占位失败时同一段未转存视频只计一次', async () => {
  const unavailable = feishuDocument(normalize(unavailableVideoNote));
  const docs = { recoverVideo: structuredClone(unavailable.blocks) };
  const f = setup(docs, {
    note: unavailableVideoNote,
    children(args, data) {
      if (data.children?.some((block) => block.block_type === 23)) return { code: 500 };
    },
  });
  const result = await f.save(access, async () => assert.fail('没有 MP4 不应读取视频'));
  assert.match(result.url, /recoverVideo$/);
  assert.equal(result.missing, 1);
  assert.match(result.warning, /视频/);
  assert.deepEqual(f.created, []);
});

test('正文相同但标题层级、原始链接或批注发生变化的截断稿永不清理', async () => {
  for (const edit of ['heading', 'style', 'link', 'comment', 'nested', 'marker']) {
    const copy = feishuDocument(normalize({ ...note, truncated:true, blocks:[text('甲')] })).blocks;
    const para=copy.at(-1);
    if (edit==='heading') copy[copy.length-1]={block_type:3, heading1:para.text};
    if (edit==='style') para.text.style={align:2};
    if (edit==='link') para.text.elements[0].text_run.text_element_style={link:{url:'https://example.org/changed'}};
    if (edit==='comment') para.comment_ids=['outside'];
    if (edit==='nested') para.children=['manual'];
    if (edit==='marker') copy.push(copy.splice(header+1,1)[0]);
    const docs={goodDoc:structuredClone(full),editedDoc:copy};
    const f=setup(docs);
    const result=await f.save(access);
    assert.equal(result.reused,true);
    assert.deepEqual(f.removed,[],edit);
    assert.deepEqual(f.written,[],edit);
  }
});

test('同字不同样式或链接不能复用或删除，保存时间宽容仅用于生成的引用区', async () => {
  for (const edit of ['bold', 'url', 'quote']) {
    const customNote={...note,blocks:[{type:'blockquote',runs:[{text:'⏰ 剪存时间：2026-12-22 10:10:10 (UTC+8)'}]}]};
    const copy=feishuDocument(normalize(customNote)).blocks;
    const run=copy.at(-1).quote.elements[0].text_run;
    if (edit==='quote') run.content=run.content.replace('10:10:10','12:34:56');
    else run.text_element_style=edit==='bold'?{bold:true}:{link:{url:'https://example.org/changed'}};
    const f=setup({editedDoc:copy},{note:customNote});
    const result=await f.save(access);
    assert.doesNotMatch(result.url,/editedDoc$/,edit);
    assert.deepEqual(f.removed,[]);
  }
});

test('删除前完整稿在同一秒被改动时保留残稿', async () => {
  const docs = { goodDoc: structuredClone(full), badDoc: structuredClone(partial) };
  const f = setup(docs, {
    scan(n, current) {
      if (n === 3) current.goodDoc.pop();
    },
  });
  const result = await f.save(access);
  assert.deepEqual(f.removed, []);
  assert.ok(result.warning);
});

test('截断稿只接受原位置的末段前缀，保留拆段、改写和缺失中段的文档', async () => {
  const fullNote = { ...note, blocks: [text('中文'), text('正文'), image] };
  const good = feishuDocument(normalize(fullNote)).blocks;
  good.at(-1).image.token = 'validImage';
  for (const [parts, remove] of [[['中文', '正'], true], [['中', '文正'], false], [['改写'], false], [['正文'], false]]) {
    const old = feishuDocument(normalize({ ...fullNote, truncated: true, blocks: parts.map(text) })).blocks;
    const f = setup({ goodDoc: structuredClone(good), oldDoc: old }, { note: fullNote });
    await f.save(access);
    assert.deepEqual(f.removed, remove ? ['oldDoc'] : [], parts.join('|'));
  }
});
