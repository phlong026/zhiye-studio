import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { feishuImageLink } from '../x-notes/feishu-blocks.js';

const files = '/open-apis/drive/v1/files';
const request = (method, path, params) => ['api', method, path, '--as', 'user', '--params', JSON.stringify(params)];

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
  return (
    !!actual &&
    actual.length === submitted.length &&
    actual.every((run, i) => run.signature === submitted[i].signature && run.content === submitted[i].content)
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
    (!body.length && !(untouched && expected.previousUrl === 'https://www.feishu.cn/docx/' + id)) ||
    body.length > expected.blocks.length
  )
    return;
  let fallback = false;
  const photos = [];
  for (const [i, row] of body.entries()) {
    if (row.parent_id !== id || row.block_id !== page.children[i]) return;
    if (sameBlock(row, expected.blocks[i])) {
      if (row.block_type === 27) photos.push({ index: i, token: row.image.token });
      continue;
    }
    const image = expected.images.find((m) => m.index === i);
    if (!image || !sameBlock(row, feishuImageLink(image.src))) return;
    fallback = true;
  }
  return { id, photos, length: body.length, fallback, complete: !fallback && body.length === expected.blocks.length };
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
  return found.sort((a, b) => b.length - a.length);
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
