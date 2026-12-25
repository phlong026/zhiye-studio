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

async function uploadImage(run, blockId, media, sleep) {
  if (!media || !['jpg', 'png', 'gif', 'webp', 'avif'].includes(media.ext) || typeof media.data !== 'string')
    return null;
  const bytes = Buffer.from(media.data, 'base64');
  if (!bytes.length || bytes.length > mediaLimit) return null;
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

async function uploadVideo(run, blockId, name, media, sleep) {
  const safeName = videoName(name);
  if (!safeName || !media || media.ext !== 'mp4' || typeof media.data !== 'string') return null;
  const bytes = Buffer.from(media.data, 'base64');
  if (!bytes.length || bytes.length > mediaLimit || !mp4(bytes)) return null;
  const cwd = await mkdtemp(join(tmpdir(), 'zhiye-video-'));
  try {
    const file = 'video.mp4';
    await writeFile(join(cwd, file), bytes, { mode: 0o600 });
    const args = api('POST', uploadPath, {
      file_name: safeName,
      parent_node: blockId,
      parent_type: 'docx_file',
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
  const call = (args) => execute(run, args, sleep);
  if (access && (!access.canList || !access.owner)) {
    throw Object.assign(new SaveError('请重新登录飞书，授权读取文件夹以避免重复保存。'), { settings: true });
  }
  if (access) report({ message: '正在核对文件夹里的同名文档…' });
  let matchingExpected = expected;
  let matches = [];
  if (access) {
    const slots = new Map((expected.videoSlots || []).map((slot) => [slot.index, slot]));
    if (slots.size > videos.length) {
      matchingExpected = {
        ...expected,
        blocks: expected.blocks.map((block, index) =>
          slots.has(index) ? { block_type: 23, file: { token: '' } } : block
        ),
        videos: [...slots.values()],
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
    const videoSlotByIndex = new Map((expected.videoSlots || []).map((slot) => [slot.index, slot]));
    const videoByIndex = new Map(videos.map((video) => [video.index, video]));
    for (const placeholder of placeholders.values()) {
      if (placeholder.fallbackBlock) continue;
      placeholder.fallbackBlock =
        placeholder.kind === 'video'
          ? feishuVideoLink(expected.url, videoSlotByIndex.get(placeholder.index)?.videoIndex || 1)
          : feishuImageLink(images.find((image) => image.index === placeholder.index)?.src || '');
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
            : feishuImageLink(images.find((image) => image.index === fallback.index)?.src || ''),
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
            fallbackBlock: feishuImageLink(images.find((image) => image.index === index)?.src || ''),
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

    const failed = [],
      uploadedImages = new Map(),
      uploadedVideos = new Map(),
      activeImages = new Set();
    for (const slot of expected.videoSlots || []) {
      if (videoByIndex.has(slot.index)) continue;
      const placeholder = placeholders.get(slot.index);
      if (placeholder?.token) continue;
      if (!placeholder) {
        markMissing('video', slot.index);
        warning = warning || '部分视频没有可用 MP4，已保留原帖链接。';
        continue;
      }
      failed.push({
        kind: 'video',
        index: slot.index,
        name: slot.name,
        videoIndex: slot.videoIndex,
        placeholder,
        fallbackBlock: feishuVideoLink(expected.url, slot.videoIndex),
      });
    }
    const pendingImages = images
      .map((image) => ({ ...image, placeholder: placeholders.get(image.index) }))
      .filter((image) => image.placeholder && !image.placeholder.token);
    let completedImages = images.filter((image) => placeholders.get(image.index)?.token).length,
      imageFatal = null;
    function recordImage(image, token) {
      completedImages++;
      if (token) uploadedImages.set(image.index, token);
      else failed.push({ kind: 'image', ...image, fallbackBlock: image.placeholder.fallbackBlock });
      report({ url, message: '正在上传飞书 ' + completedImages + ' / ' + images.length + '…' });
    }
    for (const image of pendingImages) {
      while (activeImages.size >= 3) await Promise.race(activeImages);
      if (imageFatal) break;
      const ordinal = images.findIndex((candidate) => candidate.index === image.index);
      report({ url, message: '正在读取原图 ' + (ordinal + 1) + ' / ' + images.length + '…' });
      let media;
      try {
        // Native messaging is a single ordered stream. Keep reads serialized
        // while already-received originals upload concurrently.
        media = await readImage(ordinal);
      } catch (error) {
        imageFatal = error;
        break;
      }
      if (!media) {
        recordImage(image, null);
        continue;
      }
      const task = uploadImage(run, image.placeholder.blockId, media, sleep)
        .then((token) => recordImage(image, token))
        .catch((error) => {
          imageFatal = error;
        })
        .finally(() => activeImages.delete(task));
      activeImages.add(task);
    }
    await Promise.allSettled(activeImages);
    if (imageFatal) throw imageFatal;

    if (uploadedImages.size) {
      const ready = images.filter((image) => uploadedImages.has(image.index));
      for (let start = 0; start < ready.length; start += 20) {
        const requests = ready.slice(start, start + 20).map((image) => ({
          block_id: placeholders.get(image.index).blockId,
          replace_image: { token: uploadedImages.get(image.index) },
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

    const pendingVideos = videos
      .map((video) => ({ ...video, placeholder: placeholders.get(video.index) }))
      .filter((video) => video.placeholder && !video.placeholder.token);
    const activeVideos = new Set();
    let completedVideos = videos.filter((video) => placeholders.get(video.index)?.token).length,
      videoFatal = null;
    function recordVideo(video, token) {
      completedVideos++;
      if (token) uploadedVideos.set(video.index, token);
      else failed.push({ kind: 'video', ...video, fallbackBlock: video.placeholder.fallbackBlock });
      report({ url, message: '正在上传飞书视频 ' + completedVideos + ' / ' + videos.length + '…' });
    }
    for (const video of pendingVideos) {
      while (activeVideos.size >= 2) await Promise.race(activeVideos);
      if (videoFatal) break;
      const ordinal = videos.findIndex((candidate) => candidate.index === video.index);
      report({ url, message: '正在读取视频 ' + (ordinal + 1) + ' / ' + videos.length + '…' });
      let media;
      try {
        media = await readImage(ordinal, 'video');
      } catch (error) {
        videoFatal = error;
        break;
      }
      if (!media) {
        recordVideo(video, null);
        continue;
      }
      const task = uploadVideo(run, video.placeholder.uploadId, video.name, media, sleep)
        .then((token) => recordVideo(video, token))
        .catch((error) => {
          videoFatal = error;
        })
        .finally(() => activeVideos.delete(task));
      activeVideos.add(task);
    }
    await Promise.allSettled(activeVideos);
    if (videoFatal) throw videoFatal;

    if (uploadedVideos.size) {
      const ready = videos.filter((video) => uploadedVideos.has(video.index));
      for (let start = 0; start < ready.length; start += 20) {
        const requests = ready.slice(start, start + 20).map((video) => ({
          block_id: placeholders.get(video.index).uploadId,
          replace_file: { token: uploadedVideos.get(video.index) },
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
    for (const entry of failed) {
      markMissing(entry.kind, entry.index);
      if (entry.kind === 'video')
        warning = warning || '部分视频未能转存，已保留原帖链接。';
      else if (entry.placeholder.extraIndex !== undefined)
        warning =
          warning ||
          '部分原图仍未上传成功，已保留原图链接。';
    }
    // Mutate from the end so saved positions of lower blocks stay valid until
    // they are handled. Remove pairs left by an earlier failed cleanup, and
    // convert newly failed placeholders to the normal in-place fallback link.
    const actions = [];
    for (const placeholder of placeholders.values()) {
      if (placeholder.extraIndex !== undefined) {
        if (placeholder.token || uploadedImages.has(placeholder.index) || uploadedVideos.has(placeholder.index))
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
            children: [failed.find((entry) => entry.index === placeholder.index).fallbackBlock],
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
