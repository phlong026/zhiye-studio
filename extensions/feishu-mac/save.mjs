import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { normalize } from '../x-notes/layout.js';
import { feishuDocument, feishuImageLink } from '../x-notes/feishu-blocks.js';
import { feishuFolder } from '../x-notes/feishu-folder.js';

const docPath = '/open-apis/docx/v1/documents';
const api = (path, body) => ['api', 'POST', path, '--as', 'user', '--data', JSON.stringify(body)];

export class SaveError extends Error {}

function requestError(code, type) {
  if (type === 'auth' || [99991663, 99991668, 99991669, 99991677].includes(code)) {
    return Object.assign(new SaveError('飞书授权已失效，请重新登录。'), { settings: true });
  }
  const reason = {
    1770039: '文件夹不存在，请更换文件夹链接。',
    1770040: '没有目标文件夹的编辑权限，请更换目录或检查共享权限。',
    1770037: '目标文件夹已满，请更换目录。',
    1770036: '该文件夹正忙，请稍后再试。',
    99991672: '飞书应用权限不足，请检查云文档权限后重新登录。',
  }[code];
  return new SaveError(reason || '未确认保存成功，请检查网络，重试前先查看文件夹。');
}

// Only retry explicit throttling or a locked folder. A timed-out create may already have succeeded.
async function execute(run, args, sleep, options) {
  for (let attempt = 0; ; attempt++) {
    const result = await run(args, options);
    const code = result?.code ?? result?.error?.code;
    // A media command spans multiple requests and may have already changed the document.
    if (args[0] === 'api' && attempt < 2 && [99991400, 429, 1770036].includes(code)) {
      await sleep(1200 * 2 ** attempt);
      continue;
    }
    if (!result || result.ok === false || result.error || (code !== undefined ? code !== 0 : result.ok !== true)) {
      throw requestError(code, result?.error?.type);
    }
    return result.data ?? result;
  }
}

async function insertImage(run, id, media, sleep) {
  if (!media || !['jpg', 'png', 'gif', 'webp', 'avif'].includes(media.ext) || typeof media.data !== 'string')
    return false;
  const bytes = Buffer.from(media.data, 'base64');
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) return false;
  const cwd = await mkdtemp(join(tmpdir(), 'zhiye-photo-'));
  try {
    const file = 'image.' + media.ext;
    await writeFile(join(cwd, file), bytes, { mode: 0o600 });
    // The CLI creates a tail image block, uploads the bytes and binds its file token.
    await execute(run, ['docs', '+media-insert', '--doc', id, '--file', file, '--as', 'user'], sleep, { cwd });
    return true;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function saveNote(request, run, readImage, report, sleep = wait) {
  const folder = feishuFolder(request.folder);
  if (!folder) throw new Error('请先设置飞书文件夹');
  const note = normalize({ ...request.note, timeLabel: request.note?.time || request.note?.timeLabel });
  if (!note?.id) throw new Error('请重新读取原帖');
  const { title, blocks, images } = feishuDocument(note);
  let url,
    missing = 0;
  try {
    const doc = await execute(run, api(docPath, { title, folder_token: folder }), sleep);
    const id = doc?.document?.document_id;
    if (!/^[a-zA-Z0-9]{5,128}$/.test(id || '')) throw new Error();
    url = 'https://www.feishu.cn/docx/' + id;
    report({ url, message: '正在写入正文…' });
    let batch = [],
      size = 0;
    async function flush() {
      if (!batch.length) return;
      const args = api(docPath + '/' + id + '/blocks/' + id + '/children', { index: -1, children: batch });
      args.push('--params', JSON.stringify({ client_token: randomUUID(), document_revision_id: -1 }));
      await execute(run, args, sleep);
      batch = [];
      size = 0;
      await sleep(370);
    }
    // +media-insert appends, so flush preceding text before each image.
    let imageIndex = 0;
    for (const [i, block] of blocks.entries()) {
      let item = block;
      if (images[imageIndex]?.index === i) {
        await flush();
        const index = imageIndex++;
        report({ url, message: '正在转存图片 ' + imageIndex + ' / ' + images.length + '…' });
        const media = await readImage(index);
        try {
          if (await insertImage(run, id, media, sleep)) {
            await sleep(720);
            continue;
          }
        } catch {
          // Never lose the rest of the article on a single image failure.
          await sleep(720);
        }
        missing++;
        item = feishuImageLink(images[index].src);
      }
      // Leave headroom for the CLI argument limit, besides Docx's 50-block limit.
      const bytes = Buffer.byteLength(JSON.stringify(item));
      if (batch.length === 50 || size + bytes > 80000) await flush();
      batch.push(item);
      size += bytes;
    }
    await flush();
    return { url, missing };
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
