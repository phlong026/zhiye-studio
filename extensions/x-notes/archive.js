import { format, offlinePage, two } from './layout.js';

const encoder = new TextEncoder();
const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n >>> 0;
});
const MAX_SIZE = 0xff000000; // reserve space for ZIP32 headers
const tooBig = () => new RangeError('整篇文件超过 ZIP 容量，请单独下载视频。');
function bytes(fields) {
  const buf = new DataView(new ArrayBuffer(fields.reduce((n, [width]) => n + width, 0)));
  let next = 0;
  for (const [width, value] of fields) {
    if (width === 2) buf.setUint16(next, value, true);
    else buf.setUint32(next, value, true);
    next += width;
  }
  return buf.buffer;
}

// Media are already compressed. Store the original blobs without constructing a
// second multi-gigabyte Uint8Array. Compute CRC incrementally while reading.
export async function zip(files, signal) {
  if (files.length > 65534) throw tooBig();
  const local = [], central = [];
  const date = new Date();
  const stamp = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >>> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  let offset = 0;
  for (const file of files) {
    signal?.throwIfAborted();
    const name = encoder.encode(file.name);
    const data = file.data;
    if (offset + data.size + 30 + name.length > MAX_SIZE) throw tooBig();
    let crc = 0xffffffff;
    const reader = data.stream().getReader();
    try {
      while (true) {
        signal?.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        for (let i = 0; i < value.length; i++) crc = table[(crc ^ value[i]) & 255] ^ (crc >>> 8);
      }
    } finally { reader.releaseLock(); }
    const common = [[2, 20], [2, 0x800], [2, 0], [2, stamp], [2, day], [4, crc ^ 0xffffffff],
      [4, data.size], [4, data.size], [2, name.length], [2, 0]];
    local.push(bytes([[4, 0x04034b50], ...common]), name, data);
    central.push(bytes([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name);
    offset += 30 + name.length + data.size;
  }
  const directory = new Blob(central);
  if (offset + directory.size + 22 > 0xffffffff) throw tooBig();
  const end = bytes([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length],
    [4, directory.size], [4, offset], [2, 0]]);
  return new Blob([...local, directory, end], { type: 'application/zip' });
}

async function extension(data, video) {
  const h = new Uint8Array(await data.slice(0, 32).arrayBuffer());
  const text = String.fromCharCode(...h);
  if (video) {
    if (text.slice(4, 8) === 'ftyp' && !/avif|avis|heic/.test(text.slice(8, 12))) return 'mp4';
  } else {
    if (h[0] === 255 && h[1] === 216 && h[2] === 255) return 'jpg';
    if (h[0] === 137 && text.slice(1, 4) === 'PNG') return 'png';
    if (text.startsWith('GIF8')) return 'gif';
    if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'webp';
    if (text.slice(4, 12) === 'ftypavif') return 'avif';
  }
  throw new Error('素材格式不正确');
}
export async function fetchAsset(url, video, signal, remaining, tick) {
  if (!(video ? Zhiye.mp4(url) : Zhiye.image(url))) throw new Error('无效的素材链接');
  const ctrl = new AbortController();
  const cancel = () => ctrl.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  let timer = setTimeout(cancel, 45000);
  try {
    const response = await fetch(url, {
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: ctrl.signal,
    });
    if (response.status !== 200 || !response.body) throw new Error('素材没有返回完整文件');
    const size = Number(response.headers.get('content-length'));
    if (size > remaining) throw tooBig();
    let loaded = 0, updated = 0;
    const monitor = new TransformStream({
      transform(chunk, stream) {
        loaded += chunk.byteLength;
        if (loaded > remaining) throw tooBig();
        if (Date.now() - updated > 250) {
          updated = Date.now();
          clearTimeout(timer);
          timer = setTimeout(cancel, 45000);
          tick(loaded, size);
        }
        stream.enqueue(chunk);
      },
    });
    const data = await new Response(response.body.pipeThrough(monitor)).blob();
    if (size && !response.headers.get('content-encoding') && size !== data.size) throw new Error('文件不完整');
    return { data, ext: await extension(data, video) };
  } finally {
    clearTimeout(timer);
    cancel();
    signal?.removeEventListener('abort', cancel);
  }
}

export async function buildArchive(note, css, { signal, report = () => {}, selections = new Map() } = {}) {
  const media = note.blocks.filter((b) => ['image', 'video'].includes(b.type));
  const files = [], references = new Map(), failed = [];
  let total = 0;
  for (const [i, block] of media.entries()) {
    signal?.throwIfAborted();
    const video = block.type === 'video';
    const prefix = 'media/' + two(i + 1);
    const label = (video ? '视频 ' : '图片 ') + two(block.index);
    const progress = (loaded = 0, size = 0) => report({ label, current: i + 1, count: media.length, loaded, size });
    progress();
    async function store(urls, asVideo, path) {
      for (const url of new Set(urls.filter(Boolean))) {
        try {
          const { data, ext } = await fetchAsset(url, asVideo, signal, MAX_SIZE - total, progress);
          const name = asVideo
            ? 'media/' + Zhiye.fileKey(note.id, block.index, Zhiye.videoTitle(note, block), note.videos)
            : path + '.' + ext;
          total += data.size;
          files.push({ name, data });
          return name;
        } catch (err) {
          signal?.throwIfAborted();
          if (err instanceof RangeError) throw err;
        }
      }
      return '';
    }
    const quality = selections.get(block.index) || 0;
    const urls = video ? block.options.slice(quality).map((v) => v.url) : [Zhiye.original(block.src), block.src];
    const src = await store(urls, video, prefix);
    const poster = video && !src && block.poster ? await store([block.poster], false, prefix + '-cover') : '';
    if (!src) failed.push(label);
    references.set(block, { src, poster });
  }
  signal?.throwIfAborted();
  report({ label: '正在打包' });
  files.unshift({ name: 'index.html', data: new Blob([offlinePage(note, references, css)]) },
    { name: 'note.md', data: new Blob([format(note, references, false)]) });
  return { blob: await zip(files, signal), failed };
}
