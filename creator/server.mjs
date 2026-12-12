import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStudio } from './studio.mjs';
import { createZip } from '../server/platform/artifacts/zip-bundle.mjs';

const files = new Set(['index.html', 'style.css', 'app.mjs', 'icons.mjs', 'exports.mjs', 'editor.mjs']);
const mime = { html: 'text/html', css: 'text/css', mjs: 'text/javascript' };

async function readInput(req, limit = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw new Error('内容超过 ' + limit / 1_000_000 + ' MB 限制');
    chunks.push(part);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new Error('请求格式有误');
}

function bundle({ images, title, body }) {
  if (!Array.isArray(images) || images.length < 3 || images.length > 9) throw new Error('请提供 3 至 9 张图卡');
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 1000 ||
    typeof body !== 'string' ||
    !body.trim() ||
    body.length > 150000
  )
    throw new Error('请检查笔记的标题和正文');
  const header = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const files = images.map((encoded, index) => {
    const data = typeof encoded === 'string' ? Buffer.from(encoded, 'base64') : Buffer.alloc(0);
    if (
      data.length < 24 ||
      !data.subarray(0, 16).equals(header) ||
      data.readUInt32BE(16) !== 1080 ||
      data.readUInt32BE(20) !== 1440
    )
      throw new Error('第 ' + (index + 1) + ' 张图卡的 PNG 文件头或尺寸不正确');
    return { name: String(index + 1).padStart(2, '0') + '.png', data };
  });
  files.push({ name: 'note.txt', data: Buffer.from(title.trim() + '\n\n' + body.trim() + '\n') });
  return createZip(files);
}

export function studioServer(studio) {
  let generating = false;
  async function withModel(action, input, signal) {
    if (generating) throw new Error('还有一项创作任务在进行，请稍后重试');
    generating = true;
    try {
      return await action(input, signal);
    } finally {
      generating = false;
    }
  }
  const actions = new Map(
    Object.entries({
      source: studio.addSource,
      subscription: studio.changeSource,
      configure: studio.configure,
      item: (input) => studio.addItem(input),
      mark: studio.mark,
      topic: studio.saveTopic,
      skill: studio.saveSkill,
      save: studio.editDraft,
      refresh: (input) => studio.refresh(input.id),
      prompt: (input) => ({ prompt: studio.prompt(input) }),
      ideas: (input, signal) => withModel(studio.ideas, input, signal),
      compose: (input, signal) =>
        input.mode === 'ai' ? withModel(studio.compose, input, signal) : studio.compose(input, signal),
    })
  );
  return createServer(async (req, res) => {
    const json = (status, result) => {
      if (!res.destroyed)
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(result));
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://img.ithome.com https://s3.ifanr.com; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'"
    );
    try {
      const host = req.headers.host;
      const port = req.socket.localPort;
      if (
        !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
        (req.headers.origin && req.headers.origin !== 'http://' + host) ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])
      )
        return json(403, { error: '仅允许在本机工作台中访问' });
      const url = new URL(req.url, 'http://' + host);
      const path = url.pathname;
      if (req.method === 'GET') {
        if (path === '/api/health') return json(200, { app: 'zhiyestudio' });
        if (path === '/api/state') return json(200, studio.state());
        if (path === '/api/feed') return json(200, studio.feed(Object.fromEntries(url.searchParams)));
        if (path === '/api/draft') return json(200, studio.draft(url.searchParams.get('id')));
        const file = path === '/' ? 'index.html' : path.slice(1);
        if (files.has(file)) {
          const data = await readFile(new URL('./ui/' + file, import.meta.url));
          return res.writeHead(200, { 'Content-Type': mime[file.split('.').at(-1)] + '; charset=utf-8' }).end(data);
        }
      }
      if (req.method === 'POST' && path.startsWith('/api/')) {
        if (req.headers['x-zhiyestudio'] !== '1' || req.headers['content-type']?.split(';')[0] !== 'application/json')
          return json(403, { error: '请从工作台操作' });
        if (path === '/api/bundle') {
          const zip = bundle(await readInput(req, 12_000_000));
          return res
            .writeHead(200, {
              'Content-Type': 'application/zip',
              'Content-Disposition': 'attachment; filename="zhiyestudio.zip"',
            })
            .end(zip);
        }
        const action = actions.get(path.slice(5));
        if (action) {
          const controller = new AbortController();
          res.on('close', () => {
            if (!res.writableEnded) controller.abort();
          });
          const body = await readInput(req);
          return json(200, await action(body, controller.signal));
        }
      }
      json(404, { error: '找不到页面' });
    } catch (err) {
      if (err.code || err instanceof TypeError) {
        console.error('工作台请求失败', err.code || err.name);
        return json(400, { error: '无法完成请求，请检查输入与本地服务' });
      }
      json(400, { error: err.message });
    }
  });
}

if (import.meta.main) {
  const filename = resolve(
    process.env.STUDIO_DB || fileURLToPath(new URL('../data/creator/studio.sqlite', import.meta.url))
  );
  process.umask(0o077);
  await mkdir(dirname(filename), { recursive: true });
  const studio = createStudio({ filename, defaults: process.env.STUDIO_DEFAULTS !== '0' });
  const port = Number(process.env.STUDIO_PORT || 4367);
  const server = studioServer(studio);
  server.listen(port, '127.0.0.1', () => {
    console.log('知页已启动 http://127.0.0.1:' + server.address().port);
    const sync = () =>
      studio.refresh(null, true).catch((error) => console.error('定时刷新失败', error.code || error.name));
    sync();
    setInterval(sync, 60_000).unref();
  });
}
