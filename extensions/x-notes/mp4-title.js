// Optional preview-only export for regular, non-fragmented MP4. Read just the
// movie box, preserve unknown children and reuse the media byte ranges as blobs.
const tag = '\xa9nam';
const type = (bytes, at) => String.fromCharCode(...bytes.subarray(at, at + 4));
const uint = (n) => {
  const data = new Uint8Array(4);
  new DataView(data.buffer).setUint32(0, n);
  return data;
};
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
function box(name, ...parts) {
  return concat([uint(8 + parts.reduce((n, p) => n + p.length, 0)),
    Uint8Array.from(name, (ch) => ch.charCodeAt(0)), ...parts]);
}
function check(condition) {
  if (!condition) throw new Error('不支持该 MP4 结构');
}
function children(data, from = 8) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const list = [];
  for (let pos = from; pos < data.length;) {
    const size = view.getUint32(pos);
    check(size >= 8 && pos + size <= data.length && list.length < 10000);
    list.push(data.subarray(pos, pos + size));
    pos += size;
  }
  return list;
}
function child(list, name) {
  const matches = list.filter((p) => type(p, 4) === name);
  check(matches.length <= 1);
  return matches[0];
}
function replace(list, prev, next) {
  return prev ? list.map((p) => p === prev ? next : p) : [...list, next];
}
function extendMovie(movie, title) {
  const top = children(movie);
  check(child(top, 'mvhd') && !child(top, 'mvex') && !child(top, 'cmov') && !child(top, 'meta'));
  const udta = child(top, 'udta');
  const user = udta ? children(udta) : [];
  if (child(user, tag) || child(user, 'titl')) return null;
  const meta = child(user, 'meta');
  const fields = meta ? children(meta, 12) : [];
  const handler = child(fields, 'hdlr');
  check(!meta || (handler && type(handler, 16) === 'mdir' && !child(fields, 'keys')));
  if (!handler) fields.push(box('hdlr', uint(0), uint(0), new TextEncoder().encode('mdirappl'), new Uint8Array(9)));
  const ilst = child(fields, 'ilst');
  const items = ilst ? children(ilst) : [];
  const name = child(items, tag);
  if (name) {
    const value = child(children(name), 'data');
    // Unknown encodings and already titled files must not be overwritten.
    if (!value || value.length < 16 || new DataView(value.buffer, value.byteOffset).getUint32(8) !== 1 ||
        new TextDecoder().decode(value.subarray(16)).replace(/\0/g, '').trim()) return null;
  }
  const entry = box(tag, box('data', uint(1), uint(0), new TextEncoder().encode(title)));
  const newList = box('ilst', ...replace(items, name, entry));
  const newMeta = box('meta', meta ? meta.subarray(8, 12) : uint(0), ...replace(fields, ilst, newList));
  const newUser = box('udta', ...replace(user, meta, newMeta));
  return box('moov', ...replace(top, udta, newUser));
}

// Chunk offsets in progressive/fast-start files are absolute. Only adjust
// chunks following the changed movie box, and reject offsets outside mdat.
function adjustChunks(movie, end, delta, media) {
  let entries = 0;
  function visit(data) {
    for (const part of children(data)) {
      const name = type(part, 4);
      if (['trak', 'mdia', 'minf', 'stbl'].includes(name)) { visit(part); continue; }
      check(!['saio', 'iloc', 'senc'].includes(name));
      if (name !== 'stco' && name !== 'co64') continue;
      const view = new DataView(part.buffer, part.byteOffset, part.byteLength);
      const width = name === 'stco' ? 4 : 8;
      check(view.getUint32(12) * width + 16 === part.length);
      for (let pos = 16; pos < part.length; pos += width) {
        const offset = width === 4 ? view.getUint32(pos) : Number(view.getBigUint64(pos));
        check(media.some(([start, stop]) => offset >= start && offset < stop));
        entries++;
        if (offset < end) continue;
        const next = offset + delta;
        if (width === 4) { check(next <= 0xffffffff); view.setUint32(pos, next); }
        else view.setBigUint64(pos, BigInt(next));
      }
    }
  }
  visit(movie);
  check(entries > 0);
}
export async function withTitle(blob, title) {
  try {
    check(typeof title === 'string' && title.trim() && title.length <= 1024);
    let movie, count = 0;
    const media = [];
    for (let pos = 0; pos < blob.size;) {
      const head = new Uint8Array(await blob.slice(pos, pos + 16).arrayBuffer());
      const view = new DataView(head.buffer);
      const name = type(head, 4);
      const size = view.getUint32(0);
      const length = size === 1 ? Number(view.getBigUint64(8)) : size || blob.size - pos;
      check(++count <= 128 && length >= (size === 1 ? 16 : 8) && pos + length <= blob.size);
      check(['ftyp', 'free', 'skip', 'wide', 'moov', 'mdat'].includes(name));
      if (name === 'moov') {
        check(!movie && size > 1 && length <= 16 * 1024 * 1024);
        movie = { start: pos, end: pos + length };
      }
      if (name === 'mdat') media.push([pos + (size === 1 ? 16 : 8), pos + length]);
      pos += length;
    }
    check(movie && media.length);
    const old = new Uint8Array(await blob.slice(movie.start, movie.end).arrayBuffer());
    const next = extendMovie(old, title);
    if (!next) return { blob, state: 'existing' };
    adjustChunks(next, movie.end, next.length - old.length, media);
    const output = new Blob([blob.slice(0, movie.start), next, blob.slice(movie.end)], { type: 'video/mp4' });
    return { blob: output, state: 'added' };
  } catch { return { blob, state: 'unsupported' }; }
}
