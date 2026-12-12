import test from 'node:test';
import assert from 'node:assert/strict';
import { markdown, renderCard, wechatHtml } from '../ui/exports.mjs';

test('Markdown 保留原稿和独立卡片，已有同名一级标题不会重复', () => {
  const draft = { title: '春笋', body: '# 春笋\r\n\r\n## 吃法\r\n**清炒**' };
  assert.equal(markdown(draft), '# 春笋\n\n## 吃法\n**清炒**\n');
  assert.equal(markdown({ body: '只有正文' }), '只有正文\n');
  const note = markdown({
    title: '一日一菜',
    body: '今天吃笋',
    cards: [
      { title: '春日菜单', text: '刚挖的笋' },
      { title: '火候', text: '大火快炒' },
    ],
  });
  assert.ok(note.startsWith('# 一日一菜\n\n今天吃笋'));
  assert.ok(note.includes('春日菜单\n\n刚挖的笋'));
  assert.ok(note.includes('火候\n\n大火快炒'));
});

test('微信排版保留小节、引用、有序和无序列表、加粗及未闭合标记', () => {
  const html = wechatHtml({
    title: '写作笔记',
    body: '# 写作笔记\n\n## 开头\n第一句就写**结论**。\n> 为什么？\n- 例子\n- 数据\n\n1. 核实\n2. 改稿\n**未闭合',
  });
  assert.equal(html.split('写作笔记').length, 2);
  for (const tag of ['section', 'h1', 'h2', 'p', 'strong', 'blockquote', 'ul', 'ol', 'li']) {
    assert.ok(html.includes('<' + tag + ' style='), tag);
    assert.ok(html.includes('</' + tag + '>'), tag);
  }
  assert.match(html, />结论<\/strong>/);
  assert.equal(html.split('<li ').length - 1, 4);
  assert.ok(html.includes('**未闭合'));
});

test('微信正文中的标签、实体和链接始终是文本，不触发外部加载', () => {
  const html = wechatHtml({
    title: 'A & B <svg onload="alert(0)">',
    body: '## </h2><script>alert(1)</script>\n> **<img src="https://bad.example/">**\n- &lt;input&gt;\n![图](https://bad.example/) [链接](javascript:alert(1))',
  });
  assert.ok(html.includes('A &amp; B &lt;svg onload=&quot;alert(0)&quot;&gt;'));
  assert.ok(html.includes('&lt;/h2&gt;&lt;script&gt;'));
  assert.ok(html.includes('&lt;img src=&quot;'));
  assert.ok(html.includes('&amp;lt;input&amp;gt;'));
  assert.doesNotMatch(html, /<(?:img|a|script|svg|div|style|iframe)\b|url\(/i);
});

// 记录画到画布的字符和范围，浏览器截图另验实际字形。
function fakeCanvas(t) {
  const glyphs = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
  const context = {
    text: [],
    backgrounds: [],
    measureText(value) {
      const size = Number.parseFloat(this.font.split(' ')[1]);
      return { width: Array.from(glyphs.segment(value)).length * size };
    },
    fillText(value, x, y) {
      const width = this.measureText(value).width;
      this.text.push({ value, x: this.textAlign === 'right' ? x - width : x, y, width, font: this.font });
    },
    fillRect() {
      this.backgrounds.push(this.fillStyle);
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    closePath() {},
    fill() {},
  };
  const canvas = { getContext: (kind) => kind === '2d' && context };
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return canvas;
    },
  };
  t.after(() => {
    delete globalThis.document;
  });
  return context;
}

test('封面与内容页采用不同版式，常见长度完整输出且四边留白', (t) => {
  const ctx = fakeCanvas(t);
  const title = '如何把每天看到的资讯变成值得写的选题';
  const text = '读一遍原文，再保留三个值得追问的问题。'.repeat(7);
  const cover = renderCard({ title, text }, 0, 3);
  assert.deepEqual([cover.width, cover.height], [1080, 1440]);
  const coverColor = ctx.backgrounds[0];
  const coverFont = ctx.text.find((row) => row.value.startsWith('如何')).font;
  assert.ok(
    ctx.text
      .map((row) => row.value)
      .join('')
      .includes(title + text)
  );
  ctx.text.length = ctx.backgrounds.length = 0;
  renderCard({ title: '先核实', text: '全文👩🏻‍💻'.repeat(35) + '\n换行后' }, 1, 3);
  assert.notEqual(ctx.backgrounds[0], coverColor);
  assert.notEqual(ctx.text.find((row) => row.value === '先核实').font, coverFont);
  assert.ok(ctx.text.some((row) => row.value === '换行后'));
  assert.ok(ctx.text.every((row) => row.x >= 45 && row.x + row.width <= 1035 && row.y > 40 && row.y < 1400));
  for (const row of ctx.text) {
    assert.doesNotMatch(row.value, /^(?:🏻|‍|💻|[，。！])/u);
  }
  ctx.backgrounds.length = 0;
  renderCard({ title: '换用暖色' }, 0, 1, 'paper');
  assert.notEqual(ctx.backgrounds[0], coverColor);
});

test('单页装不下时说明页码并要求拆页，不用省略号代替正文', (t) => {
  const ctx = fakeCanvas(t);
  for (const card of [{ title: '超长'.repeat(200) }, { title: '要点', text: '一行\n'.repeat(60) }]) {
    assert.throws(() => renderCard(card, 1, 3), { name: 'RangeError', message: /第 2 张.*拆/ });
  }
  assert.equal(ctx.text.length, 0);
});

test('连续英文可以换行，单个字形宽于安全区时停止导出', (t) => {
  const ctx = fakeCanvas(t);
  const title = 'CreativeWorkbench'.repeat(2);
  renderCard({ title }, 0, 1);
  assert.ok(
    ctx.text
      .map((row) => row.value)
      .join('')
      .includes(title)
  );
  assert.ok(ctx.text.every((row) => row.width <= 908));
  const measure = ctx.measureText.bind(ctx);
  ctx.measureText = (value) => (value.includes('→') ? { width: 1100 } : measure(value));
  assert.throws(() => renderCard({ title: '→' }, 0, 1), RangeError);
});

test('图卡可用作者自己的署名，留空时不添加产品名', (t) => {
  const ctx = fakeCanvas(t);
  renderCard({ title: '春日' }, 0, 3, 'paper', '晴天编辑部');
  assert.ok(ctx.text.some((line) => line.value === '晴天编辑部'));
  ctx.text.length = 0;
  renderCard({ title: '第二页' }, 1, 3, 'ink', '');
  assert.deepEqual(
    ctx.text.map((line) => line.value),
    ['02 / 03', '第二页']
  );
});
