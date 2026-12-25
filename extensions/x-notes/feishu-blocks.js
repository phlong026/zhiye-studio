import { two } from './layout.js';

// Feishu Docx v1, Create child blocks. The document title is supplied at creation.
const textTypes = {
  p: [2, 'text'],
  figcaption: [2, 'text'],
  h1: [3, 'heading1'],
  h2: [4, 'heading2'],
  h3: [5, 'heading3'],
  h4: [6, 'heading4'],
  h5: [7, 'heading5'],
  h6: [8, 'heading6'],
  ul: [12, 'bullet'],
  ol: [13, 'ordered'],
  pre: [14, 'code'],
  blockquote: [15, 'quote'],
};
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
// Conservative local budgets, including all the styled spans in the same block.
const blockLength = 2000,
  blockElements = 100;
const pad = (value) => String(value).padStart(2, '0');
const clean = (raw) =>
  String(raw || '')
    .toWellFormed()
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');

function clipTime(value) {
  const date = value instanceof Date && Number.isFinite(value.getTime()) ? value : new Date();
  const offset = -date.getTimezoneOffset();
  const minutes = Math.abs(offset);
  const zone = 'UTC' + (offset >= 0 ? '+' : '-') + Math.floor(minutes / 60) +
    (minutes % 60 ? ':' + pad(minutes % 60) : '');
  return (
    date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' +
    pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds()) + ' (' + zone + ')'
  );
}

function* parts(value, limit) {
  let start = 0;
  if (value.length > limit) {
    const segments = graphemes.segment(value);
    while (value.length - start > limit) {
      const end = segments.containing(start + limit).index;
      if (end === start) throw new Error('单个组合字符过长，无法完整保存到飞书');
      yield value.slice(start, end);
      start = end;
    }
  }
  if (start < value.length) yield value.slice(start);
}

function element(content, run) {
  const style = {};
  if (run.bold) style.bold = true;
  if (run.italic) style.italic = true;
  if (run.strike) style.strikethrough = true;
  if (run.code) style.inline_code = true;
  const href = Zhiye.link(run.href);
  if (href) style.link = { url: encodeURIComponent(href) };
  const text_run = { content };
  if (Object.keys(style).length) text_run.text_element_style = style;
  return { text_run };
}

function appendText(blocks, type, runs) {
  const [block_type, key] = textTypes[type];
  let data,
    length = 0;
  for (const run of runs) {
    for (const content of parts(clean(run.text), blockLength)) {
      if (!data || length + content.length > blockLength || data.elements.length === blockElements) {
        data = { elements: [] };
        if (type === 'pre') data.style = { language: 1, wrap: true };
        blocks.push({ block_type, [key]: data });
        length = 0;
      }
      data.elements.push(element(content, run));
      length += content.length;
    }
  }
}

// The worker inserts this only when uploading or attaching the photo failed.
export function feishuImageLink(src) {
  const href = Zhiye.image(src);
  const label = href ? '图片未能保存，查看原图' : '图片未能保存';
  return { block_type: 2, text: { elements: [element(label, { href })] } };
}

export function feishuVideoLink(url, index) {
  const href = Zhiye.link(url);
  const label = '视频 ' + two(index) + (Zhiye.xPage.test(href) ? ' · 在原帖观看' : ' 未能保存');
  return { block_type: 2, text: { elements: [element(label, { href: Zhiye.xPage.test(href) ? href : '' })] } };
}

export function feishuDocument(note, savedAt = new Date()) {
  const url = Zhiye.link(note.url);
  if (!Zhiye.xPage.test(url)) throw new Error('原帖链接无效，请重新读取');
  const name =
    clean(note.title || note.summary)
      .replace(/\s+/gu, ' ')
      .trim() || 'X 笔记';
  const title = name.length > 800 ? parts(name, 799).next().value + '…' : name;
  const blocks = [],
    images = [],
    videos = [],
    videoSlots = [];
  const person = [note.author, note.handle && note.handle !== note.author ? '(' + note.handle + ')' : '']
    .filter(Boolean)
    .join(' ');
  const source = clean(note.title).replace(/\s+/gu, ' ').trim() ||
    clean(person ? person + ' on X' : '').replace(/\s+/gu, ' ').trim() || '查看原帖';
  const linkText = source.length > 800 ? parts(source, 799).next().value + '…' : source;
  appendText(blocks, 'blockquote', [{ text: '🔗 原文链接： ' }, { text: linkText, href: url }]);
  appendText(blocks, 'blockquote', [{ text: '⏰ 剪存时间：' + clipTime(savedAt) }]);
  appendText(blocks, 'blockquote', [{ text: '✂️ 本文档由 知页 · X 笔记 一键生成' }]);
  const header = blocks.length;
  const byline = [note.author, note.handle !== note.author && note.handle].filter(Boolean).join(' · ');
  const bylineText = [byline, note.time].filter(Boolean).join(' · ');
  appendText(blocks, 'p', [{ text: bylineText ? bylineText + ' · ' : '' }, { text: '查看原帖', href: url }]);
  if (note.truncated) appendText(blocks, 'blockquote', [{ text: '原帖尚未完全展开，仅保留已显示的部分。' }]);
  for (const b of note.blocks) {
    if (b.type === 'image') {
      const src = Zhiye.image(b.src);
      if (!src) throw new Error('原图链接无效，请重新读取');
      images.push({ index: blocks.length, src });
      blocks.push({ block_type: 27, image: {} });
    } else if (b.type === 'video') {
      const name = Zhiye.fileKey(note.id, b.index, Zhiye.videoTitle(note, b), note.videos);
      const slot = { index: blocks.length, videoIndex: b.index, name };
      videoSlots.push(slot);
      const mp4 = Zhiye.mp4(b.options?.[0]?.url);
      if (!mp4) {
        blocks.push(feishuVideoLink(url, b.index));
      } else {
        videos.push(slot);
        blocks.push({ block_type: 23, file: { token: '' } });
      }
    } else if (b.type === 'hr') {
      blocks.push({ block_type: 22, divider: {} });
    } else {
      appendText(blocks, b.type, b.runs);
    }
  }
  return { title, url, blocks, images, videos, videoSlots, byline, header };
}
