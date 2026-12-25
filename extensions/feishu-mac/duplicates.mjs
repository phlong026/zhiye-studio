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

function sameBlock(row, expected, byline = '') {
  if (!row || row.block_type !== expected.block_type || row.children?.length || row.comment_ids?.length) return false;
  if (row.block_type === 27) return !!row.image?.token && !row.image.caption?.content;
  if (row.block_type === 22) return !!row.divider;
  const key = Object.keys(expected).find((k) => k !== 'block_type');
  const style = row[key]?.style;
  if ((style?.align && style.align !== 1) || style?.folded) return false;
  const actual = textRuns(row[key]?.elements),
    submitted = textRuns(expected[key].elements);
  if (!actual || !submitted || actual.length !== submitted.length) return false;
  // 剪存时间随保存时刻变化，只核对固定前缀、时分秒格式和时区，避免重复推送被当成另一篇。
  const timeBlock =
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
  function inspectContent(offset) {
    const content = expected.blocks.slice(offset);
    if (offset < 0 || content.length < 0) return;
    function isImageFallback(row, index) {
      const image = imageAt.get(index);
      return !!image && sameBlock(row, feishuImageLink(image.src));
    }
    function isVideoFallback(row, index) {
      const video = videoAt.get(index);
      return !!video && sameBlock(row, feishuVideoLink(expected.url, video.videoIndex));
    }
    function copy(state, patch) {
      return {
        k: state.k,
        top: state.top,
        photos: state.photos.map((photo) => ({ ...photo })),
        videos: state.videos.map((video) => ({ ...video })),
        fallbacks: state.fallbacks.map((fallback) => ({ ...fallback })),
        fallback: state.fallback,
        ...patch,
      };
    }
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
        if (expectedBlock.block_type === 27) {
          const image = imageAt.get(expectedIndex);
          if (!image) continue;
          const matched = imageState(row, expectedBlock);
          if (matched) {
            const copied = copy(state, {
              k: state.k + 1,
              top: state.top + 1,
              photos: [
                ...state.photos,
                {
                  index: expectedIndex,
                  blockId: matched.blockId,
                  token: matched.token,
                  position: state.top,
                },
              ],
            });
            add(copied);
            if (isImageFallback(body[state.k + 1], expectedIndex)) {
              const paired = copy(copied, {
                k: state.k + 2,
                top: state.top + 2,
                fallback: true,
              });
              paired.photos.at(-1).extraIndex = state.top + 1;
              add(paired);
            }
          }
          if (isImageFallback(row, expectedIndex))
            add(
              copy(state, {
                k: state.k + 1,
                top: state.top + 1,
                fallback: true,
                fallbacks: [
                  ...state.fallbacks,
                  { kind: 'image', index: expectedIndex, position: state.top },
                ],
              })
            );
          continue;
        }
        if (expectedBlock.block_type === 23) {
          const video = videoAt.get(expectedIndex);
          if (!video) continue;
          const matched = fileState(row, body[state.k + 1], video);
          if (matched) {
            const copied = copy(state, {
              k: state.k + 2,
              top: state.top + 1,
              videos: [
                ...state.videos,
                {
                  index: expectedIndex,
                  blockId: matched.blockId,
                  uploadId: matched.uploadId,
                  token: matched.token,
                  position: state.top,
                },
              ],
            });
            add(copied);
            if (isVideoFallback(body[state.k + 2], expectedIndex)) {
              const paired = copy(copied, {
                k: state.k + 3,
                top: state.top + 2,
                fallback: true,
              });
              paired.videos.at(-1).extraIndex = state.top + 1;
              add(paired);
            }
          }
          if (isVideoFallback(row, expectedIndex))
            add(
              copy(state, {
                k: state.k + 1,
                top: state.top + 1,
                fallback: true,
                fallbacks: [
                  ...state.fallbacks,
                  {
                    kind: 'video',
                    index: expectedIndex,
                    position: state.top,
                    videoIndex: video.videoIndex,
                  },
                ],
              })
            );
          continue;
        }
        if (sameBlock(row, expectedBlock, expectedIndex === expected.header ? expected.byline : ''))
          add(copy(state, { k: state.k + 1, top: state.top + 1 }));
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
  if (expected.truncated || top.length <= expected.header + 1) return;
  const generatedHeader = expected.blocks.slice(0, expected.header + 1);
  if (!generatedHeader.every((block, index) => sameBlock(top[index], block, index === expected.header ? expected.byline : '')))
    return;
  const warning = '原帖尚未完全展开，仅保留已显示的部分。';
  const warningBlock = {
    block_type: 15,
    quote: { elements: [{ text_run: { content: warning } }] },
  };
  const textKeys = ['text', 'heading1', 'heading2', 'heading3', 'heading4', 'heading5', 'heading6',
    'bullet', 'ordered', 'code', 'quote'];
  const blockRuns = (block) => {
    const key = textKeys.find((name) => block?.[name]?.elements);
    return key ? textRuns(block[key].elements) : null;
  };
  const appendRuns = (target, source) => {
    for (const run of source) {
      if (target.at(-1)?.signature === run.signature) target.at(-1).content += run.content;
      else target.push({ ...run });
    }
  };
  const kind = (block) =>
    block.block_type === 23 ? 'video' : block.block_type === 27 ? 'image' : block.block_type === 22 ? 'divider' : 'text';
  const expectedItems = expected.blocks.slice(expected.header + 1).map(kind);
  const expectedBody = expected.blocks.slice(expected.header + 1);
  const expectedRuns = [];
  for (const block of expected.blocks.slice(expected.header + 1)) {
    const runs = blockRuns(block);
    if (runs) appendRuns(expectedRuns, runs);
  }
  let warnings = 0;
  const candidateItems = [];
  const candidateRuns = [];
  const imageFiles = [];
  const videoFiles = [];
  for (const [offset, row] of top.slice(expected.header + 1).entries()) {
    if (!row || row.comment_ids?.length) return;
    if (sameBlock(row, warningBlock)) {
      warnings++;
      continue;
    }
    const expectedItem = expectedBody[candidateItems.length];
    const expectedIndex = expected.header + 1 + candidateItems.length;
    const position = expected.header + 1 + offset;
    if (row.block_type === 27) {
      if (expectedItem?.block_type !== 27) return;
      const matched = imageState(row, expectedItem);
      if (!matched) return;
      imageFiles.push({
        index: expectedIndex,
        blockId: matched.blockId,
        token: matched.token,
        position,
      });
      candidateItems.push('image');
      continue;
    }
    if (row.block_type === 33) {
      if (expectedItem?.block_type !== 23) return;
      const video = videoAt.get(expectedIndex);
      if (!video) return;
      const child = rows.find((entry) => entry.block_id === row.children?.[0]);
      const matched = fileState(row, child, video);
      if (!matched) return;
      videoFiles.push({ ...matched, video, position });
      candidateItems.push('video');
      continue;
    }
    if (row.block_type === 22 && row.divider) {
      candidateItems.push('divider');
      continue;
    }
    const runs = blockRuns(row);
    if (!runs?.length) return;
    candidateItems.push('text');
    appendRuns(candidateRuns, runs);
  }
  if (
    warnings !== 1 ||
    candidateItems.length > expectedItems.length ||
    candidateItems.some((value, index) => value !== expectedItems[index])
  )
    return;
  const shortened = candidateRuns.map((run) => run.content).join('');
  const expectedText = expectedRuns.map((run) => run.content).join('');
  if (
    (!shortened && expectedText) ||
    shortened.length > expectedText.length ||
    candidateRuns.length > expectedRuns.length
  )
    return;
  let partial = false;
  for (let index = 0; index < candidateRuns.length; index++) {
    const actual = candidateRuns[index],
      submitted = expectedRuns[index];
    if (actual.signature !== submitted.signature) return;
    if (index < candidateRuns.length - 1) {
      if (actual.content !== submitted.content) return;
    } else if (!submitted.content.startsWith(actual.content)) return;
    else partial = actual.content.length < submitted.content.length;
  }
  if (
    !partial &&
    candidateRuns.length >= expectedRuns.length &&
    candidateItems.length >= expectedItems.length
  )
    return;
  const usedImages = new Set();
  const photos = [];
  for (const file of imageFiles) {
    if (usedImages.has(file.index) || !file.token) return;
    usedImages.add(file.index);
    photos.push({
      index: file.index,
      blockId: file.blockId,
      token: file.token,
      position: file.position,
    });
  }
  const usedVideos = new Set();
  const videos = [];
  for (const file of videoFiles) {
    if (usedVideos.has(file.video.index)) return;
    usedVideos.add(file.video.index);
    videos.push({
      index: file.video.index,
      blockId: file.blockId,
      uploadId: file.uploadId,
      token: file.token,
      position: file.position,
    });
  }
  return {
    id,
    photos,
    videos,
    length: shortened.length + candidateItems.length,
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
