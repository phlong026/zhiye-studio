function clean(value) {
  return String(value ?? '')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .trim();
}

function article(draft) {
  const title = clean(draft.title);
  const body = clean(draft.body);
  const heading = '# ' + title;
  return {
    title,
    body: body === heading || body.startsWith(heading + '\n') ? body.slice(heading.length).trimStart() : body,
  };
}

const number = (n) => String(n).padStart(2, '0');

export function markdown(draft) {
  const { title, body } = article(draft);
  const blocks = [title && '# ' + title, body];
  if (draft.cards?.length) {
    blocks.push('## 图文卡片');
    draft.cards.forEach((card, i) => blocks.push('### ' + number(i + 1) + ' ' + clean(card.title), clean(card.text)));
  }
  return blocks.filter(Boolean).join('\n\n') + '\n';
}

// 仅解析自己生成的标签。原稿里的 HTML、链接和图片语法一律作为文本。
function inline(text) {
  const escaped = text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
  const parts = escaped.split('**');
  return parts
    .map((part, i) => {
      if (i % 2 === 0) return part;
      if (i === parts.length - 1) return '**' + part;
      return '<strong style="color:#12685b;font-weight:700">' + part + '</strong>';
    })
    .join('');
}

export function wechatHtml(draft) {
  const { title, body } = article(draft);
  const html = [
    '<section style="font-size:16px;line-height:1.85;letter-spacing:0.03em;color:#263c37;overflow-wrap:anywhere">',
  ];
  if (title)
    html.push('<h1 style="margin:0 0 24px;font-size:24px;line-height:1.45;color:#103f39">' + inline(title) + '</h1>');
  let list = '';
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    const marker = line.match(/^([-*+]|\d{1,9}[.)、])\s+/);
    const kind = marker ? (marker[1].length === 1 ? 'ul' : 'ol') : '';
    if (list !== kind) {
      if (list) html.push('</' + list + '>');
      list = kind;
      if (list) html.push('<' + list + ' style="margin:12px 0 20px;padding-left:1.6em">');
    }
    if (!line) continue;
    const heading = line.match(/^(#{1,6})\s+/);
    if (list) {
      const value = list === 'ol' ? ' value="' + parseInt(marker[1], 10) + '"' : '';
      html.push('<li style="margin:6px 0"' + value + '>' + inline(line.slice(marker[0].length)) + '</li>');
    } else if (heading) {
      const big = heading[1].length <= 2;
      const tag = big ? 'h2' : 'h3';
      const style = big ? 'font-size:20px;border-left:4px solid #26806d;padding-left:12px' : 'font-size:18px';
      html.push(
        '<' +
          tag +
          ' style="margin:28px 0 14px;color:#10594e;line-height:1.5;' +
          style +
          '">' +
          inline(line.slice(heading[0].length)) +
          '</' +
          tag +
          '>'
      );
    } else if (line.startsWith('>')) {
      html.push(
        '<blockquote style="margin:20px 0;padding:14px 18px;background:#eef6f1;color:#345b51">' +
          inline(line.slice(1).trimStart()) +
          '</blockquote>'
      );
    } else {
      html.push('<p style="margin:0 0 16px">' + inline(line) + '</p>');
    }
  }
  if (list) html.push('</' + list + '>');
  return html.join('') + '</section>';
}

const words = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const glyphs = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
const width = 908;
const font = (size, weight) => weight + ' ' + size + 'px "PingFang SC", "Microsoft YaHei", sans-serif';

function wrap(ctx, text, limit) {
  if (!text) return [];
  const lines = [];
  for (const paragraph of text.split('\n')) {
    const tokens = [];
    for (const { segment } of words.segment(paragraph)) {
      // 在断行前将标点和相邻词合并，长英文单词则按完整字形拆开。
      if (
        tokens.length &&
        ('，。！？：；、）》】”’…,.:;!?%)'.includes(segment) || '（《【“‘('.includes(tokens.at(-1)))
      ) {
        tokens[tokens.length - 1] += segment;
      } else {
        tokens.push(segment);
      }
    }
    let line = '';
    for (const token of tokens) {
      if (ctx.measureText(line + token).width <= limit) {
        line += token;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = '';
      if (!token.trim()) continue;
      if (ctx.measureText(token).width <= limit) {
        line = token;
      } else {
        for (const { segment } of glyphs.segment(token)) {
          if (ctx.measureText(segment).width > limit) return null;
          if (ctx.measureText(line + segment).width > limit) {
            lines.push(line);
            line = '';
          }
          line += segment;
        }
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

function layout(ctx, card, cover, page) {
  const title = clean(card.title);
  const text = clean(card.text);
  const overflow = () => new RangeError('第 ' + page + ' 张卡片文字过多，请拆成两张或缩短内容。');
  if (title.length + text.length > 4096) throw overflow();
  for (let size = cover ? 58 : 54; size >= 40; size -= 2) {
    const titleSize = Math.round(size * (cover ? 1.97 : 1.52));
    ctx.font = font(titleSize, 700);
    let headings = wrap(ctx, title, width);
    if (!headings) continue;
    if (headings.length > 1 && !title.includes('\n')) {
      const target = Math.ceil(ctx.measureText(title).width / headings.length + titleSize * 0.8);
      const balanced = wrap(ctx, title, Math.min(width, target));
      if (balanced?.length === headings.length) headings = balanced;
    }
    ctx.font = font(size, 400);
    const lines = wrap(ctx, text, width);
    if (!lines) continue;
    const titleStep = Math.round(titleSize * 1.25);
    const bodyStep = Math.round(size * 1.56);
    const gap = lines.length && headings.length ? 80 : 0;
    const height = titleStep * headings.length + gap + bodyStep * lines.length;
    if (height <= 1030) return { headings, lines, height, titleSize, size, titleStep, bodyStep, gap };
  }
  throw overflow();
}

// 翻页图形只出现在页眉和页脚，中间始终为不带纹理的阅读区。
function leaf(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.bezierCurveTo(x, y - h * 0.7, x + w * 0.3, y - h, x + w, y - h);
  ctx.bezierCurveTo(x + w, y - h * 0.3, x + w * 0.7, y, x, y);
  ctx.fill();
}

export function renderCard(card, index, total, theme = 'ink', signature = '') {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1440;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建图文画布，请换用支持 Canvas 的浏览器。');
  const cover = index === 0;
  const { headings, lines, height, titleSize, size, titleStep, bodyStep, gap } = layout(ctx, card, cover, index + 1);
  const paper = theme === 'paper';
  const [background, ink, accent, tint, body] = paper
    ? [cover ? '#f5e5c6' : '#fffaef', '#432c22', '#b3481e', '#e7b47d', '#503a2b']
    : cover
      ? ['#103e39', '#fffbe9', '#b5f2c8', '#38917a', '#ddf1e7']
      : ['#f5f8ee', '#103e39', '#167161', '#a7d8bd', '#253f39'];
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, 1080, 1440);
  leaf(ctx, 86, 116, 41, 48, accent);
  leaf(ctx, 105, 120, 36, 22, tint);
  ctx.fillStyle = ink;
  ctx.textBaseline = 'middle';
  ctx.font = font(38, 700);
  if (signature.trim()) ctx.fillText(signature.trim(), 158, 96, 620);
  ctx.textAlign = 'right';
  ctx.font = font(33, 500);
  ctx.fillText(number(index + 1) + ' / ' + number(total), 994, 96);
  ctx.textAlign = 'left';
  ctx.fillStyle = tint;
  ctx.fillRect(86, 161, width, 2);

  let top = 196 + (1030 - height) / 2;
  ctx.fillStyle = ink;
  ctx.font = font(titleSize, 700);
  for (const line of headings) {
    ctx.fillText(line, 86, top + titleStep / 2);
    top += titleStep;
  }
  if (gap) {
    ctx.fillStyle = accent;
    ctx.fillRect(86, top + 32, 90, 9);
    top += gap;
  }
  ctx.fillStyle = body;
  ctx.font = font(size, 400);
  for (const line of lines) {
    ctx.fillText(line, 86, top + bodyStep / 2);
    top += bodyStep;
  }

  ctx.fillStyle = tint;
  ctx.fillRect(86, 1342, 518, 4);
  ctx.fillStyle = accent;
  ctx.fillRect(86, 1342, (518 * (index + 1)) / total, 4);
  leaf(ctx, 826, 1450, -164, 140, tint);
  leaf(ctx, 835, 1450, 152, 202, accent);
  leaf(ctx, 877, 1450, 248, 114, tint);
  return canvas;
}
