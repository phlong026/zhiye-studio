import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { feishuImageLink } from '../x-notes/feishu-blocks.js';

const files = '/open-apis/drive/v1/files';
const request = (method, path, params) => ['api', method, path, '--as', 'user', '--params', JSON.stringify(params)];
const saveTime = /^⏰ 剪存时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \(UTC[+-]\d{1,2}(?::\d{2})?\)$/;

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

function sameBlock(row, expected) {
  if (row.block_type !== expected.block_type || row.children?.length || row.comment_ids?.length) return false;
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
  return actual.every(
    (run, i) =>
      run.signature === submitted[i].signature &&
      (timeBlock && i === 0 ? saveTime.test(run.content) : run.content === submitted[i].content)
  );
}

async function inspect(call, id, expected, untouched) {
  const rows = await pages(call, '/open-apis/docx/v1/documents/' + id + '/blocks', { page_size: 500 }, 'items');
  const [page, ...body] = rows;
  // A blank page or a name match alone provides no proof this is our clipping.
  if (
    page?.block_id !== id ||
    page.block_type !== 1 ||
    page.page?.elements?.map((e) => e.text_run?.content).join('') !== expected.title ||
    (page.children?.length || 0) !== body.length ||
    page.comment_ids?.length ||
    (!body.length && !(untouched && expected.previousUrl === 'https://www.feishu.cn/docx/' + id))
  )
    return;
  for (const [index, row] of body.entries())
    if (row.parent_id !== id || row.block_id !== page.children[index]) return;

  const imageAt = new Map(expected.images.map((image) => [image.index, image]));
  function inspectContent(offset) {
    const contentLength = expected.blocks.length - offset;
    if (contentLength < 0 || body.length > contentLength + expected.images.length) return;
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
    function isFallback(row, index) {
      const image = imageAt.get(index);
      return !!image && sameBlock(row, feishuImageLink(image.src));
    }
    function matched(row, index) {
      const expectedBlock = expected.blocks[offset + index];
      if (expectedBlock.block_type === 27) {
        const state = imageState(row, expectedBlock);
        return state ? { kind: 'image', ...state } : isFallback(row, offset + index) ? { kind: 'fallback' } : null;
      }
      return sameBlock(row, expectedBlock) ? { kind: 'normal' } : null;
    }

    let photos = [],
      fallbacks = [],
      extras = [],
      fallback = false;

    if (body.length < contentLength) {
      // A prefix may contain already-bound images or finalized fallback links.
      for (const [index, row] of body.entries()) {
        const match = matched(row, index);
        if (!match) return;
        if (match.kind === 'image')
          photos.push({
            index: offset + index,
            blockId: match.blockId,
            token: match.token,
            position: index,
          });
        else if (match.kind === 'fallback') fallback = true;
      }
    } else {
      const extraCount = body.length - contentLength;
      if (extraCount > expected.images.length) return;
      // States are keyed by the number of extra fallback blocks consumed. Every
      // pairing must advance exactly one expected image and two adjacent rows.
      let states = new Map([[0, { photos: [], fallbacks: [], extras: [], fallback: false }]]);
      for (let index = 0; index < contentLength; index++) {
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
        for (const [k, state] of states) {
          const actualIndex = index + k;
          const row = body[actualIndex];
          if (!row) continue;
          const match = matched(row, index);
          if (match) {
            const copied = {
              k,
              photos: [...state.photos],
              fallbacks: [...state.fallbacks],
              extras: [...state.extras],
              fallback: state.fallback || match.kind === 'fallback',
            };
            if (match.kind === 'image')
              copied.photos.push({
                index: offset + index,
                blockId: match.blockId,
                token: match.token,
                position: actualIndex,
              });
            if (match.kind === 'fallback')
              copied.fallbacks.push({ index: offset + index, position: actualIndex });
            add(copied);
          }

          const expectedBlock = expected.blocks[offset + index];
          if (expectedBlock.block_type !== 27) continue;
          const image = imageState(row, expectedBlock);
          const paired = body[actualIndex + 1];
          if (!image || !paired || !isFallback(paired, offset + index)) continue;
          const copied = {
            k: k + 1,
            photos: [
              ...state.photos,
              {
                index: offset + index,
                blockId: image.blockId,
                token: image.token,
                position: actualIndex,
                extraIndex: actualIndex + 1,
              },
            ],
            fallbacks: [...state.fallbacks],
            extras: [...state.extras, actualIndex + 1],
            fallback: true,
          };
          add(copied);
        }
        if (ambiguous || !next.size) return;
        states = next;
      }
      const result = states.get(extraCount);
      if (!result) return;
      ({ photos, fallbacks, extras, fallback } = result);
    }

    const complete =
      !fallback &&
      body.length === contentLength &&
      photos.length === expected.images.length &&
      photos.every((photo) => photo.token);
    const recoverable =
      fallback &&
      body.length >= contentLength &&
      photos.length + fallbacks.length === expected.images.length;
    return {
      photos,
      length: offset + Math.min(body.length, contentLength),
      extras,
      fallbacks,
      fallback,
      recoverable,
      complete,
    };
  }

  const current = inspectContent(0);
  if (current) return { id, ...current, legacy: false };
  if (expected.header > 0) {
    const previous = inspectContent(expected.header);
    if (previous) return { id, ...previous, legacy: true };
  }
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
  const rank = (doc) => (doc.complete ? 0 : doc.fallback ? 2 : 1);
  return found.sort((a, b) => rank(a) - rank(b) || b.length - a.length);
}

// Separate uploads of the same bytes can have different file tokens.
// Download only when deciding whether a partial copy is safe to discard.
async function samePhoto(run, left, right) {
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
        candidate.fallback !== old.fallback
      )
        return { removed, warning: '无法确认副本未被改动，已保留。' };
      for (const [i, photo] of candidate.photos.entries()) {
        const kept = keeper.photos.find((k) => k.index === photo.index);
        if (photo.token !== old.photos[i]?.token || !(await samePhoto(run, photo.token, kept?.token)))
          return { removed, warning: '无法确认两份文档的插图相同，已保留副本。' };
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
      await call(request('DELETE', files + '/' + old.id, { type: 'docx' }));
      removed++;
    }
    return { removed };
  } catch {
    return { removed, warning: '清理副本的结果未确认，请检查文件夹。' };
  }
}
