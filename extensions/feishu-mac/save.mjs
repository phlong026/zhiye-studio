import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { matchingNotes, cleanPartial } from './duplicates.mjs';
import { normalize } from '../x-notes/layout.js';
import { feishuDocument, feishuImageLink, feishuVideoLink } from '../x-notes/feishu-blocks.js';
import { feishuFolder } from '../x-notes/feishu-folder.js';

const docPath = '/open-apis/docx/v1/documents';
const uploadPath = '/open-apis/drive/v1/medias/upload_all';
const api = (method, path, body, params) => {
  const args = ['api', method, path, '--as', 'user', '--data', JSON.stringify(body)];
  if (params) args.push('--params', JSON.stringify(params));
  return args;
};
const validIdentifier = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{5,256}$/.test(value);
const mediaLimit = 20 * 1024 * 1024;

function filePlaceholder(row) {
  if (
    row?.block_type !== 33 ||
    row.view?.view_type !== 1 ||
    !Array.isArray(row.children) ||
    row.children.length !== 1 ||
    !validIdentifier(row.block_id) ||
    !validIdentifier(row.children[0]) ||
    row.comment_ids?.length
  )
    return null;
  return { blockId: row.block_id, uploadId: row.children[0] };
}

function videoName(value) {
  return typeof value === 'string' &&
    Buffer.byteLength(value) <= 250 &&
    /\.mp4$/i.test(value) &&
    !/[\\/\u0000-\u001f\u007f]/.test(value) &&
    !value.startsWith('.')
    ? value
    : '';
}

function mp4(bytes) {
  if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') return false;
  return !/avif|avis|heic|mif1|msf1/i.test(bytes.toString('ascii', 8, 12));
}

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

async function uploadMedia(run, { kind, blockId, name }, media, sleep) {
  const video = kind === 'video';
  if (!media || typeof media.data !== 'string') return null;
  if (video ? media.ext !== 'mp4' : !['jpg', 'png', 'gif', 'webp', 'avif'].includes(media.ext)) return null;
  const file = video ? 'video.mp4' : 'image.' + media.ext;
  const fileName = video ? videoName(name) : file;
  if (!fileName) return null;
  const bytes = Buffer.from(media.data, 'base64');
  if (!bytes.length || bytes.length > mediaLimit || (video && !mp4(bytes))) return null;
  const cwd = await mkdtemp(join(tmpdir(), video ? 'zhiye-video-' : 'zhiye-photo-'));
  try {
    await writeFile(join(cwd, file), bytes, { mode: 0o600 });
    const args = api('POST', uploadPath, {
      file_name: fileName,
      parent_node: blockId,
      parent_type: video ? 'docx_file' : 'docx_image',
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
  if (note.truncated) throw new Error('原帖正文尚未完全展开，请先展开全文再推送。');
  const expected = feishuDocument(note, new Date(now()));
  expected.previousUrl = request.previousUrl;
  const { title, blocks, images, videos = [], header = 0 } = expected;
  const videoSlotByIndex = new Map((expected.videoSlots || []).map((slot) => [slot.index, slot]));
  const call = (args) => execute(run, args, sleep);
  if (access && (!access.canList || !access.owner)) {
    throw Object.assign(new SaveError('请重新登录飞书，授权读取文件夹以避免重复保存。'), { settings: true });
  }
  if (access) report({ message: '正在核对文件夹里的同名文档…' });
  let matchingExpected = expected;
  let matches = [];
  if (access) {
    if (videoSlotByIndex.size > videos.length) {
      matchingExpected = {
        ...expected,
        blocks: expected.blocks.map((block, index) =>
          videoSlotByIndex.has(index) ? { block_type: 23, file: { token: '' } } : block
        ),
        videos: [...videoSlotByIndex.values()],
      };
    }
    matches = await matchingNotes(call, folder, access.owner, matchingExpected);
    // If the current page has not exposed a direct MP4, an older video block
    // is still the best match. Otherwise retry against the normal fallback form
    // so an existing link-only document can still be reused without modification.
    if (matchingExpected !== expected && !matches.some((match) => match.complete)) {
      matchingExpected = expected;
      matches = await matchingNotes(call, folder, access.owner, expected);
    }
  }
  const previous = matches.find((d) => !d.stale && (!d.fallback || d.recoverable));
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
  const missingMedia = new Set();
  const markMissing = (kind, index) => {
    const key = kind + ':' + index;
    if (missingMedia.has(key)) return;
    missingMedia.add(key);
    missing++;
  };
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
    const placeholders = new Map([
      ...(previous?.photos || []).map((photo) => [
        photo.index,
        {
          kind: 'image',
          index: photo.index,
          blockId: photo.blockId,
          token: photo.token || '',
          position: (photo.position ?? photo.index) + shift,
          extraIndex: photo.extraIndex === undefined ? undefined : photo.extraIndex + shift,
        },
      ]),
      ...(previous?.videos || []).map((entry) => [
        entry.index,
        {
          kind: 'video',
          index: entry.index,
          blockId: entry.blockId,
          uploadId: entry.uploadId,
          token: entry.token || '',
          position: (entry.position ?? entry.index) + shift,
          extraIndex: entry.extraIndex === undefined ? undefined : entry.extraIndex + shift,
        },
      ]),
    ]);
    const imageSources = new Map(images.map(({ index, src }) => [index, src]));
    const imageFallback = (index) => feishuImageLink(imageSources.get(index) || '');
    const videoByIndex = new Map(videos.map((video) => [video.index, video]));
    for (const placeholder of placeholders.values()) {
      if (placeholder.fallbackBlock) continue;
      placeholder.fallbackBlock =
        placeholder.kind === 'video'
          ? feishuVideoLink(expected.url, videoSlotByIndex.get(placeholder.index)?.videoIndex || 1)
          : imageFallback(placeholder.index);
    }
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
        const videoFallback = fallback.kind === 'video';
        const args = api(
          'POST',
          docPath + '/' + id + '/blocks/' + id + '/children',
          {
            index: fallback.position,
            children: [videoFallback ? { block_type: 23, file: { token: '' } } : { block_type: 27, image: {} }],
          },
          { client_token: randomUUID(), document_revision_id: -1 }
        );
        await pace(1);
        const result = await call(args);
        const row = result?.children?.[0];
        const parsed = videoFallback ? filePlaceholder(row) : null;
        const blockId = row?.block_id;
        if (videoFallback ? !parsed : !validIdentifier(blockId))
          throw new Error(videoFallback ? '飞书未返回恢复文件块的标识' : '飞书未返回恢复图片块的标识');
        for (const placeholder of placeholders.values()) {
          if (placeholder.position >= fallback.position) {
            placeholder.position++;
            if (placeholder.extraIndex !== undefined) placeholder.extraIndex++;
          }
        }
        placeholders.set(fallback.index, {
          kind: videoFallback ? 'video' : 'image',
          index: fallback.index,
          blockId: parsed?.blockId || blockId,
          uploadId: parsed?.uploadId,
          token: '',
          position: fallback.position,
          extraIndex: fallback.position + 1,
          fallbackBlock: videoFallback
            ? feishuVideoLink(
                expected.url,
                videoSlotByIndex.get(fallback.index)?.videoIndex || fallback.videoIndex || 1
              )
            : imageFallback(fallback.index),
        });
      } catch (error) {
        if (error instanceof SaveError && error.settings) throw error;
        unavailable.add(fallback.index);
        markMissing(fallback.kind === 'video' ? 'video' : 'image', fallback.index);
        warning = '部分媒体位置暂未恢复，请稍后重试。';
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
        const index = written + i;
        if (batch[i].block_type === 27) {
          const blockId = result.children[i]?.block_id;
          if (!validIdentifier(blockId)) throw new Error('飞书未返回新建图片块的标识');
          placeholders.set(index, {
            kind: 'image',
            index,
            blockId,
            token: '',
            position: index,
            fallbackBlock: imageFallback(index),
          });
        } else if (batch[i].block_type === 23) {
          const parsed = filePlaceholder(result.children[i]);
          if (!parsed) throw new Error('飞书未返回新建文件块的标识');
          const video = videoByIndex.get(index);
          if (!video) throw new Error('视频文件块与原帖顺序不一致');
          placeholders.set(index, {
            kind: 'video',
            index,
            blockId: parsed.blockId,
            uploadId: parsed.uploadId,
            token: '',
            position: index,
            fallbackBlock: feishuVideoLink(expected.url, video.videoIndex),
          });
        }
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
    if (videos.some((video) => !placeholders.has(video.index) && !unavailable.has(video.index)))
      throw new Error('正文中的视频位置不完整');

    const failed = new Map();
    const uploaded = new Map();
    for (const slot of expected.videoSlots || []) {
      if (videoByIndex.has(slot.index)) continue;
      const placeholder = placeholders.get(slot.index);
      if (placeholder?.token) continue;
      if (!placeholder) {
        markMissing('video', slot.index);
        warning = warning || '部分视频没有可用 MP4，已保留原帖链接。';
        continue;
      }
      failed.set(slot.index, {
        kind: 'video',
        placeholder,
        fallbackBlock: feishuVideoLink(expected.url, slot.videoIndex),
      });
    }

    async function uploadAndBind(kind, items) {
      const video = kind === 'video';
      const limit = video ? 2 : 3;
      const targetKey = video ? 'uploadId' : 'blockId';
      const replaceKey = video ? 'replace_file' : 'replace_image';
      const readLabel = video ? '正在读取视频 ' : '正在读取原图 ';
      const uploadLabel = video ? '正在上传飞书视频 ' : '正在上传飞书 ';
      const active = new Set();
      let completed = 0;
      let fatal = null;
      for (const { index } of items) {
        if (placeholders.get(index)?.token) completed++;
      }
      function record(placeholder, token) {
        completed++;
        if (token) uploaded.set(placeholder.index, token);
        else failed.set(placeholder.index, { kind, placeholder, fallbackBlock: placeholder.fallbackBlock });
        report({ url, message: uploadLabel + completed + ' / ' + items.length + '…' });
      }
      // Native messaging is a single ordered stream. Keep the original ordinal
      // even when resuming a note, and overlap only the uploads.
      for (const [ordinal, { index, name }] of items.entries()) {
        const placeholder = placeholders.get(index);
        if (!placeholder || placeholder.token) continue;
        while (active.size >= limit) await Promise.race(active);
        if (fatal) break;
        report({ url, message: readLabel + (ordinal + 1) + ' / ' + items.length + '…' });
        let media;
        try {
          media = video ? await readImage(ordinal, 'video') : await readImage(ordinal);
        } catch (error) {
          fatal = error;
          break;
        }
        if (!media) {
          record(placeholder, null);
          continue;
        }
        const task = uploadMedia(run, { kind, blockId: placeholder[targetKey], name }, media, sleep)
          .then((token) => record(placeholder, token))
          .catch((error) => {
            fatal = error;
          })
          .finally(() => active.delete(task));
        active.add(task);
      }
      await Promise.allSettled(active);
      if (fatal) throw fatal;

      // Bind in document order, independent of the order uploads completed.
      const ready = items.filter(({ index }) => uploaded.has(index));
      for (let start = 0; start < ready.length; start += 20) {
        const requests = ready.slice(start, start + 20).map(({ index }) => ({
          block_id: placeholders.get(index)[targetKey],
          [replaceKey]: { token: uploaded.get(index) },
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
    await uploadAndBind('image', images);
    await uploadAndBind('video', videos);

    for (const [index, { kind, placeholder }] of failed) {
      markMissing(kind, index);
      if (kind === 'video') warning = warning || '部分视频未能转存，已保留原帖链接。';
      else if (placeholder.extraIndex !== undefined)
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
      } else if (failed.has(placeholder.index)) {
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
            children: [failed.get(placeholder.index).fallbackBlock],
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
          throw new Error('飞书未返回新建回退链接的标识');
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
            ? '部分媒体已上传，但临时回退链接尚未清理，请稍后重试。'
            : '部分媒体位置未能写入回退链接，请检查文档。';
      }
    }
    const cleanup =
      missing || warning || !access
        ? {}
        : await cleanPartial(call, folder, access, matchingExpected, matches, id, run);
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
