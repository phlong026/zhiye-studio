import './shared.js';

const { xPage, link, image, variants } = Zhiye;
const kinds = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'figcaption', 'ul', 'ol', 'hr']);
const escaped = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => escaped[c]);
export const two = (i) => String(i).padStart(2, '0');
const md = (value) => String(value ?? '').replace(/([\\*\x60_~#\[\]<>|])/g, '\\$1');
const dest = (url) => url.replace(/[()]/g, (c) => c === '(' ? '%28' : '%29');
const plain = (b) => b.runs?.map((r) => r.text).join('') || '';

export function normalize(note) {
  const url = link(note?.url);
  if (!xPage.test(url) || !Array.isArray(note.blocks)) return null;
  const blocks = [];
  let videos = 0, images = 0;
  for (const b of note.blocks) {
    if (b?.type === 'video') {
      blocks.push({ type: 'video', index: ++videos, title: Zhiye.mediaTitle(b.title), poster: image(b.poster), options: variants(b.options) });
    } else if (b?.type === 'image' && image(b.src)) {
      blocks.push({ type: 'image', index: ++images, alt: String(b.alt || ''), src: image(b.src) });
    } else if (kinds.has(b?.type)) {
      const runs = (Array.isArray(b.runs) ? b.runs : []).map((r) => ({
        text: String(r?.text || ''), href: link(r?.href), bold: !!r?.bold, italic: !!r?.italic,
        strike: !!r?.strike, code: !!r?.code,
      }));
      if (runs.length || b.type === 'hr') blocks.push({ type: b.type, runs });
    }
  }
  if (!blocks.length) return null;
  const date = new Date(note.time);
  const time = Number.isFinite(date.valueOf()) ? date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }) : String(note.timeLabel || '');
  const id = url.match(/\/(?:status|article)\/(\d+)/)?.[1] || '';
  const handle = String(note.handle || '');
  const author = String(note.author || '') || handle || 'X';
  const title = String(note.title || '');
  const content = blocks.map(plain).filter(Boolean).join('\n');
  return { url, id, title, author, handle, time, article: !!note.article, truncated: !!note.truncated,
    blocks, videos, images, length: [...content.replace(/\s/g, '')].length,
    summary: title || [...content].slice(0, 40).join('').replace(/\s+/g, ' ') || (videos ? '视频帖' : '图片帖') };
}

function inline(run, html) {
  let s = html ? esc(run.text).replace(/\n/g, '<br>') : md(run.text).replace(/\n/g, '  \n');
  for (const [on, tag, marker] of [[run.code, 'code', '\x60'], [run.bold, 'strong', '**'], [run.italic, 'em', '*'], [run.strike, 's', '~~']]) {
    if (on) s = html ? '<' + tag + '>' + s + '</' + tag + '>' : marker + s + marker;
  }
  if (run.href) s = html ? '<a href="' + esc(run.href) + '" target="_blank" rel="noreferrer noopener">' + s + '</a>' :
    '[' + s + '](' + dest(run.href) + ')';
  return s;
}
function metadata(note) {
  return [note.author, note.handle !== note.author && note.handle, note.time].filter(Boolean).join('  ·  ');
}
function media(b, note, files, html) {
  const photo = b.type === 'image';
  const entry = files ? files.get(b) : { src: photo ? b.src : b.options[0]?.url, poster: b.poster };
  const label = (photo ? '图片 ' : '视频 ') + two(b.index);
  const alt = photo && b.alt ? b.alt : label;
  const src = files && entry?.src ? entry.src.split('/').map(encodeURIComponent).join('/') : entry?.src;
  const poster = entry?.poster;
  if (!src) {
    const info = label + (files ? ' 未保存，查看原帖' : ' 暂无 MP4，查看原帖');
    if (!html) {
      const preview = poster ? '![' + label + ' 封面](' + dest(poster) + ')\n\n' : '';
      return preview + '[' + info + '](' + dest(note.url) + ')';
    }
    return '<figure class="missing">' + (poster ? '<img src="' + esc(poster) + '" alt="">' : '') +
      '<a href="' + esc(note.url) + '" rel="noreferrer noopener" target="_blank">' + info + '</a></figure>';
  }
  if (!html) {
    if (photo) return '![' + md(alt) + '](' + dest(src) + ')';
    const player = '<video controls preload="none"' + (poster ? ' poster="' + esc(poster) + '"' : '') +
      ' src="' + esc(src) + '"></video>';
    return player + '\n\n[' + label + ' · MP4](' + dest(src) + ')';
  }
  if (photo) return '<figure><img src="' + esc(src) + '" alt="' + esc(alt) + '" loading="lazy"></figure>';
  return '<figure id="video-' + b.index + '"><video controls playsinline preload="metadata" aria-label="' + label + '"' +
    (poster ? ' poster="' + esc(poster) + '"' : '') + ' src="' + esc(src) + '"></video></figure>';
}

// Both live and offline views are rendered from the same ordered, allowlisted blocks.
// When a file map is present, never substitute a remote asset for a failed local file.
export function format(note, files = null, html = true) {
  const result = [];
  if (html) {
    if (note.title) result.push('<h1 class="title">' + esc(note.title) + '</h1>');
    result.push('<div class="byline">' + esc(metadata(note)) + ' <a href="' + esc(note.url) + '" target="_blank" rel="noreferrer noopener">查看原帖 ↗</a></div>');
  } else {
    if (note.title) result.push('# ' + md(note.title));
    result.push(md(metadata(note)) + ' · [查看原帖](' + dest(note.url) + ')');
  }
  if (note.truncated) result.push(html ? '<p class="notice">原帖尚未完全展开，仅保留已显示的部分。</p>' : '> 原帖尚未完全展开，仅保留已显示的部分。');
  for (let i = 0; i < note.blocks.length; i++) {
    const b = note.blocks[i];
    const t = b.type;
    if (t === 'video' || t === 'image') {
      const group = [media(b, note, files, html)];
      while (html && !note.article && group.length < 4 && ['image', 'video'].includes(note.blocks[i + 1]?.type)) {
        group.push(media(note.blocks[++i], note, files, html));
      }
      result.push(group.length > 1 ? '<div class="gallery count-' + group.length + '">' + group.join('') + '</div>' : group[0]);
    } else if (t === 'ul' || t === 'ol') {
      const lines = [];
      do {
        const line = note.blocks[i].runs.map((r) => inline(r, html)).join('');
        lines.push(html ? '<li>' + line + '</li>' : (t === 'ol' ? (lines.length + 1) + '. ' : '- ') + line);
        if (note.blocks[i + 1]?.type !== t) break;
        i++;
      } while (true);
      result.push(html ? '<' + t + '>' + lines.join('') + '</' + t + '>' : lines.join('\n'));
    } else if (t === 'hr') result.push(html ? '<hr>' : '---');
    else if (t === 'pre') {
      const raw = plain(b);
      const fence = '\x60'.repeat(Math.max(3, (raw.match(/\x60+/g) || []).reduce((n, s) => Math.max(n, s.length + 1), 0)));
      result.push(html ? '<pre><code>' + esc(raw) + '</code></pre>' : fence + '\n' + raw + '\n' + fence);
    } else if (kinds.has(t)) {
      const s = b.runs.map((r) => inline(r, html)).join('');
      const prefix = /^h\d$/.test(t) ? '#'.repeat(Number(t[1])) + ' ' : t === 'blockquote' ? '> ' : '';
      result.push(html ? '<' + t + '>' + s + '</' + t + '>' : prefix + s);
    }
  }
  return result.join(html ? '\n' : '\n\n') + '\n';
}

export function offlinePage(note, files, css) {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\' file:; media-src \'self\' file:; style-src \'unsafe-inline\'; base-uri \'none\'">' +
    '<title>' + esc(note.summary) + '</title><style>' + css + '</style><body><article class="note">' +
    format(note, files) + '</article></body></html>';
}

export function standaloneMarkdown(note, selections = new Map()) {
  const blocks = note.blocks.map((b) => {
    if (b.type === 'image') return { ...b, src: Zhiye.original(b.src) || b.src };
    if (b.type !== 'video') return b;
    const option = b.options[selections.get(b.index) || 0] || b.options[0];
    return { ...b, options: option ? [option] : [] };
  });
  const cleanTitle = [...(note.title || note.handle || note.author)]
    .slice(0, 55).join('').replace(/[\x00-\x1f\\/:*?"<>|\u202a-\u202e\u2066-\u2069]/g, '_').replace(/\s+/g, '-');
  const filename = ['X', cleanTitle, note.id].filter(Boolean).join('-') + '.md';
  const blob = new Blob([format({ ...note, blocks }, null, false)], { type: 'text/markdown;charset=utf-8' });
  return { filename, blob };
}
