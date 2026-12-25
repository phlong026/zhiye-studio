import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { matchingNotes, cleanPartial } from './duplicates.mjs';
import { normalize } from '../x-notes/layout.js';
import { feishuDocument, feishuImageLink } from '../x-notes/feishu-blocks.js';
import { feishuFolder } from '../x-notes/feishu-folder.js';

const docPath = '/open-apis/docx/v1/documents';
const uploadPath = '/open-apis/drive/v1/medias/upload_all';
const api = (method, path, body, params) => {
  const args = ['api', method, path, '--as', 'user', '--data', JSON.stringify(body)];
  if (params) args.push('--params', JSON.stringify(params));
  return args;
};
const validIdentifier = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{5,256}$/.test(value);

export class SaveError extends Error {}

function requestError(code, type) {
  if (type === 'auth' || [99991663, 99991668, 99991669, 99991677].includes(code)) {
    return Object.assign(new SaveError('飞书授权已失效，请重新登录。'), { code, settings: true });
  }
  const reason = {
    1770039: '文件夹不存在，请更换文件夹链接。',
    1770040: '没有目标文件夹的编辑权限，请更换目录或检查共享权限。',
    1770037: '目标文件夹已满，请更换目录。',
    1770036: '该文件夹正忙，请稍后再试。',
    99991672: '飞书应用权限不足，请检查云文档权限后重新登录。',
  }[code];
  return Object.assign(new SaveError(reason || '未确认保存成功，请检查网络，重试前先查看文件夹。'), { code });
}

// Only retry explicit throttling, a locked folder, or a safe media upload
// conflict. A timed-out create may already have succeeded.
async function execute(run, args, sleep, options) {
  for (let attempt = 0; ; attempt++) {
    const result = await run(args, options);
    const code = result?.code ?? result?.error?.code;
    // A media command spans multiple requests and may have already changed the document.
    const retryable =
      [99991400, 429, 1770036].includes(code) ||
      (args[0] === 'api' && args[1] === 'POST' && args[2] === uploadPath && code === 1061045);
    if (args[0] === 'api' && args[1] !== 'DELETE' && attempt < 2 && retryable) {
      await sleep(1200 * 2 ** attempt);
      continue;
    }
    if (!result || result.ok === false || result.error || (code !== undefined ? code !== 0 : result.ok !== true)) {
      throw requestError(code, result?.error?.type);
    }
    return result.data ?? result;
  }
}

async function uploadImage(run, blockId, media, sleep) {
  if (!media || !['jpg', 'png', 'gif', 'webp', 'avif'].includes(media.ext) || typeof media.data !== 'string')
    return null;
  const bytes = Buffer.from(media.data, 'base64');
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) return null;
  const cwd = await mkdtemp(join(tmpdir(), 'zhiye-photo-'));
  try {
    const file = 'image.' + media.ext;
    await writeFile(join(cwd, file), bytes, { mode: 0o600 });
    const args = api('POST', uploadPath, {
      file_name: file,
      parent_node: blockId,
      parent_type: 'docx_image',
      size: bytes.length,
    });
    args.push('--file', file);
    const result = await execute(run, args, sleep, { cwd });
    const token = result?.file_token;
    return validIdentifier(token) ? token : null;
  } catch (error) {
    if (error instanceof SaveError && error.code !== undefined && !error.settings) return null;
    throw error;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function saveNote(request, run, readImage, report, sleep = wait, access, now = Date.now) {
  const folder = feishuFolder(request.folder);
  if (!folder) throw new Error('请先设置飞书文件夹');
  const note = normalize({ ...request.note, timeLabel: request.note?.time || request.note?.timeLabel });
  if (!note?.id) throw new Error('请重新读取原帖');
  const expected = feishuDocument(note, new Date(now()));
  expected.previousUrl = request.previousUrl;
  const { title, blocks, images, header = 0 } = expected;
  const call = (args) => execute(run, args, sleep);
  if (access && (!access.canList || !access.owner)) {
    throw Object.assign(new SaveError('请重新登录飞书，授权读取文件夹以避免重复保存。'), { settings: true });
  }
  if (access) report({ message: '正在核对文件夹里的同名文档…' });
  const matches = access ? await matchingNotes(call, folder, access.owner, expected) : [];
  const previous = matches.find((d) => !d.fallback || d.recoverable);
  const start = previous?.length || 0;
  const recentEdits = [];
  // Feishu allows three document edits per rolling second. Every block batch,
  // image binding, fallback insertion and placeholder deletion is one edit.
  async function pace(cost) {
    for (;;) {
      const time = now();
      while (recentEdits.length && time - recentEdits[0].at >= 1000) recentEdits.shift();
      const used = recentEdits.reduce((sum, edit) => sum + edit.cost, 0);
      if (used + cost <= 3) {
        recentEdits.push({ at: time, cost });
        return;
      }
      let excess = used + cost - 3,
        releaseAt = time;
      for (const edit of recentEdits) {
        excess -= edit.cost;
        if (excess <= 0) {
          releaseAt = edit.at + 1000;
          break;
        }
      }
      await sleep(Math.max(1, releaseAt - time));
    }
  }
  let url,
    missing = 0;
  let warning = '';
  try {
    const id =
      previous?.id ||
      (await call(api('POST', docPath, { title, folder_token: folder })))?.document?.document_id;
    if (!/^[a-zA-Z0-9]{5,128}$/.test(id || '')) throw new Error();
    url = 'https://www.feishu.cn/docx/' + id;
    if (previous?.legacy) report({ url, message: '正在补齐引用原文…' });
    else if (!previous?.complete) report({ url, message: previous ? '正在续存正文…' : '正在写入正文…' });
    const shift = previous?.legacy ? header : 0;
    const placeholders = new Map(
      (previous?.photos || []).map((photo) => [
        photo.index,
        {
          index: photo.index,
          blockId: photo.blockId,
          token: photo.token || '',
          position: (photo.position ?? photo.index) + shift,
          extraIndex: photo.extraIndex === undefined ? undefined : photo.extraIndex + shift,
        },
      ])
    );
    const fallbacks = (previous?.fallbacks || []).map((fallback) => ({
      ...fallback,
      position: fallback.position + shift,
    }));
    if (shift) {
      await pace(1);
      const inserted = await call(
        api(
          'POST',
          docPath + '/' + id + '/blocks/' + id + '/children',
          { index: 0, children: blocks.slice(0, shift) },
          { client_token: randomUUID(), document_revision_id: -1 }
        )
      );
      if (!Array.isArray(inserted?.children) || inserted.children.length !== shift)
        throw new Error('飞书未完整返回新建引用块');
    }
    const unavailable = new Set();
    // An earlier failed cleanup may have removed the empty image block but
    // retained its exact fallback link. Put a placeholder back immediately
    // before that link, leaving the same recoverable pair handled below.
    for (const fallback of fallbacks.sort((a, b) => b.position - a.position)) {
      try {
        const args = api(
          'POST',
          docPath + '/' + id + '/blocks/' + id + '/children',
          { index: fallback.position, children: [{ block_type: 27, image: {} }] },
          { client_token: randomUUID(), document_revision_id: -1 }
        );
        await pace(1);
        const result = await call(args);
        const blockId = result?.children?.[0]?.block_id;
        if (!validIdentifier(blockId)) throw new Error('飞书未返回恢复图片块的标识');
        for (const placeholder of placeholders.values()) {
          if (placeholder.position >= fallback.position) {
            placeholder.position++;
            if (placeholder.extraIndex !== undefined) placeholder.extraIndex++;
          }
        }
        placeholders.set(fallback.index, {
          index: fallback.index,
          blockId,
          token: '',
          position: fallback.position,
          extraIndex: fallback.position + 1,
        });
      } catch (error) {
        if (error instanceof SaveError && error.settings) throw error;
        unavailable.add(fallback.index);
        missing++;
        warning = '部分图片位置暂未恢复，请稍后重试。';
      }
    }
    let batch = [],
      size = 0,
      written = start;
    async function flush() {
      if (!batch.length) return;
      const args = api('POST', docPath + '/' + id + '/blocks/' + id + '/children', {
        index: -1,
        children: batch,
      });
      args.push('--params', JSON.stringify({ client_token: randomUUID(), document_revision_id: -1 }));
      await pace(1);
      const result = await execute(run, args, sleep);
      if (!Array.isArray(result?.children) || result.children.length !== batch.length)
        throw new Error('飞书未完整返回新建正文块');
      for (let i = 0; i < batch.length; i++) {
        if (batch[i].block_type !== 27) continue;
        const blockId = result.children[i]?.block_id;
        if (!validIdentifier(blockId)) throw new Error('飞书未返回新建图片块的标识');
        placeholders.set(written + i, {
          index: written + i,
          blockId,
          token: '',
          position: written + i,
        });
      }
      written += batch.length;
      batch = [];
      size = 0;
    }
    for (let i = start; i < blocks.length; i++) {
      const item = blocks[i];
      // Leave headroom for the CLI argument limit, besides Docx's 50-block limit.
      const bytes = Buffer.byteLength(JSON.stringify(item));
      if (batch.length === 50 || size + bytes > 80000) await flush();
      batch.push(item);
      size += bytes;
    }
    await flush();
    if (images.some((image) => !placeholders.has(image.index) && !unavailable.has(image.index)))
      throw new Error('正文中的图片位置不完整');

    const pending = images
      .map((image) => ({ ...image, placeholder: placeholders.get(image.index) }))
      .filter((image) => image.placeholder && !image.placeholder.token);
    const failed = [],
      uploaded = new Map(),
      active = new Set();
    let completed = images.filter((image) => placeholders.get(image.index)?.token).length,
      fatal = null;
    function record(image, token) {
      completed++;
      if (token) uploaded.set(image.index, token);
      else failed.push(image);
      report({ url, message: '正在上传飞书 ' + completed + ' / ' + images.length + '…' });
    }
    for (const image of pending) {
      while (active.size >= 3) await Promise.race(active);
      if (fatal) break;
      const ordinal = images.findIndex((candidate) => candidate.index === image.index);
      report({ url, message: '正在读取原图 ' + (ordinal + 1) + ' / ' + images.length + '…' });
      let media;
      try {
        // Native messaging is a single ordered stream. Keep reads serialized
        // while already-received originals upload concurrently.
        media = await readImage(ordinal);
      } catch (error) {
        fatal = error;
        break;
      }
      if (!media) {
        record(image, null);
        continue;
      }
      const task = uploadImage(run, image.placeholder.blockId, media, sleep)
        .then((token) => record(image, token))
        .catch((error) => {
          fatal = error;
        })
        .finally(() => active.delete(task));
      active.add(task);
    }
    await Promise.allSettled(active);
    if (fatal) throw fatal;

    if (uploaded.size) {
      const ready = images.filter((image) => uploaded.has(image.index));
      for (let start = 0; start < ready.length; start += 20) {
        const requests = ready.slice(start, start + 20).map((image) => ({
          block_id: placeholders.get(image.index).blockId,
          replace_image: { token: uploaded.get(image.index) },
        }));
        await pace(1);
        await call(
          api(
            'PATCH',
            docPath + '/' + id + '/blocks/batch_update',
            { requests },
            { client_token: randomUUID() }
          )
        );
      }
    }

    const failedIndexes = new Set(failed.map((image) => image.index));
    for (const image of failed) {
      missing++;
      if (image.placeholder.extraIndex !== undefined)
        warning = warning || '部分原图仍未上传成功，已保留原图链接。';
    }
    // Mutate from the end so saved positions of lower blocks stay valid until
    // they are handled. Remove pairs left by an earlier failed cleanup, and
    // convert newly failed placeholders to the normal in-place fallback link.
    const actions = [];
    for (const placeholder of placeholders.values()) {
      if (placeholder.extraIndex !== undefined) {
        if (placeholder.token || uploaded.has(placeholder.index))
          actions.push({ kind: 'remove', placeholder });
      } else if (failedIndexes.has(placeholder.index)) {
        actions.push({ kind: 'convert', placeholder });
      }
    }
    for (const { kind, placeholder } of actions.sort((a, b) => b.placeholder.position - a.placeholder.position)) {
      try {
        if (kind === 'remove') {
          const remove = api(
            'DELETE',
            docPath + '/' + id + '/blocks/' + id + '/children/batch_delete',
            { start_index: placeholder.extraIndex, end_index: placeholder.extraIndex + 1 }
          );
          await pace(1);
          await call(remove);
          continue;
        }
        const insert = api(
          'POST',
          docPath + '/' + id + '/blocks/' + id + '/children',
          {
            index: placeholder.position + 1,
            children: [feishuImageLink(failed.find((image) => image.index === placeholder.index).src)],
          },
          { client_token: randomUUID(), document_revision_id: -1 }
        );
        await pace(1);
        const inserted = await call(insert);
        if (
          !Array.isArray(inserted?.children) ||
          inserted.children.length !== 1 ||
          !validIdentifier(inserted.children[0]?.block_id)
        )
          throw new Error('飞书未返回新建原图链接的标识');
        const remove = api(
          'DELETE',
          docPath + '/' + id + '/blocks/' + id + '/children/batch_delete',
          { start_index: placeholder.position, end_index: placeholder.position + 1 }
        );
        await pace(1);
        await call(remove);
      } catch (error) {
        if (error instanceof SaveError && error.settings) throw error;
        warning =
          kind === 'remove'
            ? '部分原图已上传，但临时原图链接尚未清理，请稍后重试。'
            : '部分图片位置未能写入原图链接，请检查文档。';
      }
    }
    const cleanup =
      missing || warning || !access ? {} : await cleanPartial(call, folder, access, expected, matches, id, run);
    return {
      url,
      missing,
      reused: !!previous?.complete,
      resumed: !!previous && !previous.complete,
      warning,
      ...cleanup,
    };
  } catch (error) {
    if (!url && error instanceof SaveError) throw error;
    throw Object.assign(
      new Error(
        url
          ? '文档已创建，内容可能不完整，请先打开检查。'
          : '未确认保存成功，请检查飞书登录、文件夹编辑权限及网络，重试前先查看文件夹。'
      ),
      { url }
    );
  }
}
