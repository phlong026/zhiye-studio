import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { feishuImageLink, feishuVideoLink } from '../x-notes/feishu-blocks.js';

const files = '/open-apis/drive/v1/files';
const request = (method, path, params) => ['api', method, path, '--as', 'user', '--params', JSON.stringify(params)];
const saveTime = /^⏰ 剪存时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \(UTC[+-]\d{1,2}(?::\d{2})?\)$/;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])])
  );
}

function snapshot(rows) {
  return createHash('sha256').update(JSON.stringify(canonical(rows))).digest('hex');
}

async function pages(call, path, params, field) {
  const results = [],
    seen = new Set();
  for (;;) {
    const data = await call(request('GET', path, params));
    if (!Array.isArray(data?.[field])) throw new Error('无法核对云端数据');
    results.push(...data[field]);
    if (!data.has_more) return results;
    const token = data.next_page_token || data.page_token;
    if (!token || seen.has(token)) throw new Error('分页不完整');
    seen.add(token);
    params.page_token = token;
  }
}

// Compare the ordered text and formatting, ignoring default style fields supplied by Feishu.
function textRuns(elements) {
  if (!Array.isArray(elements)) return null;
  const runs = [];
  for (const item of elements) {
    const run = item?.text_run;
    if (!run || typeof run.content !== 'string') return null;
    const source = run.text_element_style || {};
    const style = {
      bold: !!source.bold,
      italic: !!source.italic,
      strikethrough: !!source.strikethrough,
      inline_code: !!source.inline_code,
      underline: !!source.underline,
      text_color: source.text_color || false,
      background_color: source.background_color || false,
      link: source.link?.url || '',
    };
    const signature = JSON.stringify(style);
    // Feishu may split one submitted run at a newline. Join adjacent pieces
    // with identical formatting before comparing the ordered text and styles.
    if (runs.at(-1)?.signature === signature) runs.at(-1).content += run.content;
    else runs.push({ signature, content: run.content });
  }
  return runs;
}

function sameByline(actual, submitted, prefix) {
  if (!prefix || actual.length !== 2 || submitted.length !== 2) return false;
  if (actual[0].signature !== submitted[0].signature || actual[1].signature !== submitted[1].signature) return false;
  if (actual[1].content !== submitted[1].content) return false;
  const date = (value) => {
    const head = prefix + ' · ';
    if (value === head) return true;
    if (!value.startsWith(head) || !value.endsWith(' · ')) return false;
    const detail = value.slice(head.length, -3);
    return !!detail && detail.length <= 80 && !/[\r\n]|https?:\/\//i.test(detail);
  };
  return date(actual[0].content) && date(submitted[0].content);
}

function sameBlock(row, expected, { byline, generatedTime, prefix } = {}) {
  if (!row || row.block_type !== expected.block_type || row.children?.length || row.comment_ids?.length) return false;
  if (row.block_type === 27) return !!row.image?.token && !row.image.caption?.content;
  if (row.block_type === 22) return !!row.divider;
  const key = Object.keys(expected).find((k) => k !== 'block_type');
  const style = row[key]?.style;
  if ((style?.align && style.align !== 1) || style?.folded) return false;
  const actual = textRuns(row[key]?.elements),
    submitted = textRuns(expected[key].elements);
  if (!actual || !submitted) return false;
  if (prefix) {
    return actual.length > 0 && actual.length <= submitted.length && actual.every((run, i) =>
      run.content && run.signature === submitted[i].signature &&
      (i === actual.length - 1 ? submitted[i].content.startsWith(run.content) : submitted[i].content === run.content)
    );
  }
  if (actual.length !== submitted.length) return false;
  // 剪存时间随保存时刻变化，只核对固定前缀、时分秒格式和时区，避免重复推送被当成另一篇。
  const timeBlock = generatedTime &&
    expected.block_type === 15 &&
    submitted.length === 1 &&
    saveTime.test(submitted[0].content);
  const exact = actual.every(
    (run, i) =>
      run.signature === submitted[i].signature &&
      (timeBlock && i === 0 ? saveTime.test(run.content) : run.content === submitted[i].content)
  );
  return exact || sameByline(actual, submitted, byline);
}

async function inspect(call, id, expected, untouched) {
  const rows = await pages(call, '/open-apis/docx/v1/documents/' + id + '/blocks', { page_size: 500 }, 'items');
  const fingerprint = snapshot(rows);
  const [page, ...body] = rows;
  // A blank page or a name match alone provides no proof this is our clipping.
  const top = body.filter((row) => row.parent_id === id);
  if (
    page?.block_id !== id ||
    page.block_type !== 1 ||
    page.page?.elements?.map((e) => e.text_run?.content).join('') !== expected.title ||
    (page.children?.length || 0) !== top.length ||
    top.some((row, index) => row.block_id !== page.children[index]) ||
    page.comment_ids?.length ||
    (!body.length && !(untouched && expected.previousUrl === 'https://www.feishu.cn/docx/' + id))
  )
    return;

  const imageAt = new Map(expected.images.map((image) => [image.index, image]));
  const videoAt = new Map((expected.videos || []).map((video) => [video.index, video]));
  function fileState(row, child, video) {
    if (
      row?.block_type !== 33 ||
      row.view?.view_type !== 1 ||
      row.comment_ids?.length ||
      !Array.isArray(row.children) ||
      row.children.length !== 1 ||
      !child ||
      child.block_id !== row.children[0] ||
      child.parent_id !== row.block_id ||
      child.block_type !== 23 ||
      child.children?.length ||
      child.comment_ids?.length
    )
      return null;
    const token = child.file?.token || '';
    const name = child.file?.name || '';
    if (token && (!/^[a-zA-Z0-9_-]{5,256}$/.test(token) || name !== video.name)) return null;
    return { blockId: row.block_id, uploadId: child.block_id, token };
  }
  function imageState(row, expectedBlock) {
    if (
      expectedBlock.block_type !== 27 ||
      row.block_type !== 27 ||
      row.image?.caption?.content ||
      row.children?.length ||
      row.comment_ids?.length
    )
      return;
    const token = row.image?.token || '';
    if (token && !sameBlock(row, expectedBlock)) return;
    return { blockId: row.block_id, token };
  }
  function matches(row, index) {
    return sameBlock(row, expected.blocks[index], {
      byline: index === expected.header ? expected.byline : '',
      generatedTime: expected.header > 1 && index === 1,
    });
  }
  function inspectContent(offset) {
    const content = expected.blocks.slice(offset);
    function result(state, matched) {
      const imageFallbacks = state.fallbacks.filter((fallback) => fallback.kind !== 'video').length;
      const videoFallbacks = state.fallbacks.filter((fallback) => fallback.kind === 'video').length;
      const complete =
        matched === content.length &&
        !state.fallback &&
        state.photos.length === expected.images.length &&
        state.videos.length === (expected.videos || []).length &&
        state.photos.every((photo) => photo.token) &&
        state.videos.every((video) => video.token);
      const recoverable =
        matched === content.length &&
        state.fallback &&
        state.photos.length + imageFallbacks === expected.images.length &&
        state.videos.length + videoFallbacks === (expected.videos || []).length;
      return {
        photos: state.photos,
        videos: state.videos,
        length: offset + matched,
        fallbacks: state.fallbacks,
        fallback: state.fallback,
        recoverable,
        complete,
      };
    }

    const initial = { k: 0, top: 0, photos: [], videos: [], fallbacks: [], fallback: false };
    let states = new Map([[0, initial]]);
    let prefix = body.length ? null : { state: initial, matched: 0 };
    let completed = true;
    for (let index = 0; index < content.length; index++) {
      const next = new Map();
      let ambiguous = false;
      function add(state) {
        const prior = next.get(state.k);
        if (prior) {
          if (JSON.stringify(prior) !== JSON.stringify(state)) ambiguous = true;
          return;
        }
        next.set(state.k, state);
      }
      for (const state of states.values()) {
        if (state.k >= body.length) continue;
        const expectedIndex = offset + index;
        const expectedBlock = content[index];
        const row = body[state.k];
        const video = expectedBlock.block_type === 23;
        if (!video && expectedBlock.block_type !== 27) {
          if (matches(row, expectedIndex)) add({ ...state, k: state.k + 1, top: state.top + 1 });
          continue;
        }
        const media = (video ? videoAt : imageAt).get(expectedIndex);
        if (!media) continue;
        const link = video ? feishuVideoLink(expected.url, media.videoIndex) : feishuImageLink(media.src);
        const matched = video ? fileState(row, body[state.k + 1], media) : imageState(row, expectedBlock);
        const position = state.top;
        if (matched) {
          // A video occupies a view + child but only one position on the page.
          // Branches share immutable prefixes, including for a partially recovered pair.
          const k = state.k + (video ? 2 : 1);
          const field = video ? 'videos' : 'photos';
          const item = { index: expectedIndex, ...matched, position };
          add({ ...state, k, top: position + 1, [field]: [...state[field], item] });
          if (sameBlock(body[k], link)) {
            add({ ...state, k: k + 1, top: position + 2, fallback: true,
              [field]: [...state[field], { ...item, extraIndex: position + 1 }] });
          }
        }
        if (sameBlock(row, link)) {
          const fallback = video
            ? { kind: 'video', index: expectedIndex, position, videoIndex: media.videoIndex }
            : { kind: 'image', index: expectedIndex, position };
          add({ ...state, k: state.k + 1, top: position + 1, fallback: true,
            fallbacks: [...state.fallbacks, fallback] });
        }
      }
      if (ambiguous || !next.size) {
        completed = false;
        states = next;
        break;
      }
      states = next;
      const ending = [...states.values()].filter((state) => state.k === body.length);
      if (ending.length > 1) return;
      if (ending.length === 1) prefix = { state: ending[0], matched: index + 1 };
    }
    if (completed) {
      const ending = [...states.values()].filter((state) => state.k === body.length);
      if (ending.length > 1) return;
      if (ending.length === 1) return result(ending[0], content.length);
    }
    return prefix ? result(prefix.state, prefix.matched) : undefined;
  }

  const current = inspectContent(0);
  if (current) return { id, ...current, fingerprint, legacy: false };
  if (expected.header > 0) {
    const previous = inspectContent(expected.header);
    if (previous) return { id, ...previous, fingerprint, legacy: true };
  }
  // Only the generated warning directly below the byline identifies a truncated clip.
  // Never merge text across paragraphs: a heading or manual paragraph break is an edit.
  const marker = expected.header + 1;
  if (expected.truncated || top.length <= marker + 1 || top.length > expected.blocks.length + 1) return;
  for (let i = 0; i < marker; i++) if (!matches(top[i], i)) return;
  if (!sameBlock(top[marker], {
    block_type: 15,
    quote: { elements: [{ text_run: { content: '原帖尚未完全展开，仅保留已显示的部分。' } }] },
  })) return;
  const photos = [], videos = [];
  let shortened = false;
  for (let position = marker + 1; position < top.length; position++) {
    const index = position - 1;
    const row = top[position];
    const block = expected.blocks[index];
    if (block.block_type === 27) {
      const image = imageState(row, block);
      if (!image?.token) return;
      photos.push({ index, ...image, position });
    } else if (block.block_type === 23) {
      const video = videoAt.get(index);
      if (!video) return;
      const file = fileState(row, body[position + videos.length + 1], video);
      if (!file?.token) return;
      videos.push({ index, ...file, position });
    } else if (!matches(row, index)) {
      if (position !== top.length - 1 || !sameBlock(row, block, { prefix: true })) return;
      shortened = true;
    }
  }
  if (body.length !== top.length + videos.length) return;
  if (!shortened && top.length === expected.blocks.length + 1) return;
  return {
    id,
    photos,
    videos,
    length: top.length - 1,
    fallbacks: [],
    fallback: false,
    recoverable: false,
    complete: false,
    stale: true,
    fingerprint,
    legacy: false,
  };
}

async function sameFolder(call, folder, owner, expected) {
  const entries = await pages(call, files, { folder_token: folder, page_size: 200 }, 'files');
  return entries.filter(
    (entry) =>
      entry.parent_token === folder &&
      entry.type === 'docx' &&
      entry.name === expected.title &&
      owner &&
      entry.owner_id === owner &&
      typeof entry.token === 'string' &&
      /^[a-zA-Z0-9]{5,128}$/.test(entry.token)
  );
}

export async function matchingNotes(call, folder, owner, expected) {
  const found = [];
  for (const entry of await sameFolder(call, folder, owner, expected)) {
    const doc = await inspect(
      call,
      entry.token,
      expected,
      !!entry.created_time && entry.created_time === entry.modified_time
    );
    if (doc) found.push({ ...doc, modified: entry.modified_time });
  }
  const rank = (doc) => (doc.complete ? 0 : doc.stale ? 3 : doc.fallback ? 2 : 1);
  return found.sort((a, b) => rank(a) - rank(b) || b.length - a.length);
}

// Separate uploads of the same bytes can have different media tokens.
// Download only when deciding whether a partial copy is safe to discard.
async function sameMedia(run, left, right) {
  if (!left || !right) return false;
  if (left === right) return true;
  if (![left, right].every((token) => /^[a-zA-Z0-9]{5,128}$/.test(token))) return false;
  const cwd = await mkdtemp(join(tmpdir(), 'zhiye-compare-'));
  try {
    async function download(token, file) {
      const result = await run(
        ['api', 'GET', '/open-apis/drive/v1/medias/' + token + '/download', '--as', 'user', '--output', file],
        { cwd }
      );
      if (!result?.saved_path || !result.size_bytes || result.size_bytes > 20 * 1024 * 1024) return;
      const path = join(cwd, file);
      if ((await stat(path)).size !== result.size_bytes) return;
      return readFile(path);
    }
    const a = await download(left, 'a.bin');
    if (!a) return false;
    const b = await download(right, 'b.bin');
    return !!b && a.equals(b);
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}

// The pre-save candidates are the only possible deletion targets. Check both sides afresh.
export async function cleanPartial(call, folder, access, expected, before, keep, run) {
  const partial = before.filter((d) => !d.complete && d.id !== keep);
  if (!partial.length) return {};
  let removed = 0;
  try {
    if (!access.canDelete) return { warning: '缺少删除权限，已保留残本。' };
    for (const old of partial) {
      const current = await matchingNotes(call, folder, access.owner, expected);
      const keeper = current.find((d) => d.id === keep && d.complete);
      const candidate = current.find((d) => d.id === old.id && !d.complete);
      if (
        !keeper ||
        !candidate ||
        candidate.length !== old.length ||
        old.modified !== candidate.modified ||
        !old.modified ||
        !old.fingerprint ||
        candidate.fingerprint !== old.fingerprint ||
        candidate.fallback !== old.fallback
      )
        return { removed, warning: '无法确认副本未被改动，已保留。' };
      for (const [i, photo] of candidate.photos.entries()) {
        const kept = keeper.photos.find((k) => k.index === photo.index);
        if (photo.token !== old.photos[i]?.token || !(await sameMedia(run, photo.token, kept?.token)))
          return { removed, warning: '无法确认两份文档的插图相同，已保留副本。' };
      }
      for (const [i, video] of (candidate.videos || []).entries()) {
        const kept = (keeper.videos || []).find((entry) => entry.index === video.index);
        if (video.token !== old.videos?.[i]?.token || !(await sameMedia(run, video.token, kept?.token)))
          return { removed, warning: '无法确认两份文档的视频相同，已保留副本。' };
      }
      const latest = await sameFolder(call, folder, access.owner, expected);
      if (
        ![keeper, candidate].every(
          (doc) =>
            doc.modified && latest.some((entry) => entry.token === doc.id && entry.modified_time === doc.modified)
        )
      ) {
        return { removed, warning: '文档位置或内容已变化，已停止清理。' };
      }
      const currentKeeper = await inspect(call, keep, expected, false);
      if (!currentKeeper?.complete || currentKeeper.fingerprint !== keeper.fingerprint)
        return { removed, warning: '完整稿已变化，已保留副本。' };
      const currentCandidate = await inspect(call, old.id, expected, false);
      if (
        !currentCandidate ||
        currentCandidate.complete ||
        currentCandidate.fingerprint !== old.fingerprint
      )
        return { removed, warning: '无法确认副本未被改动，已保留。' };
      await call(request('DELETE', files + '/' + old.id, { type: 'docx' }));
      removed++;
    }
    return { removed };
  } catch {
    return { removed, warning: '清理副本的结果未确认，请检查文件夹。' };
  }
}
