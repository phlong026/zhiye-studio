import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from '../x-notes/layout.js';
import { feishuDocument, feishuImageLink } from '../x-notes/feishu-blocks.js';

const url = 'https://x.com/author/status/12345';
const src = 'https://pbs.twimg.com/media/photo?format=jpg&name=small';
const paragraph = (type, text) => ({ type, runs: [{ text }] });
const note = (blocks, extra = {}) => normalize({ url, author: '作者', handle: '@author', blocks, ...extra });
const textOf = ({ elements }) => elements.map(({ text_run }) => text_run.content).join('');
const hrefOf = ({ text_run }) => decodeURIComponent(text_run.text_element_style.link.url);

test('文档标题独立，按原顺序写入署名、日期、原帖、截断提示和飞书原生段落', () => {
  const input = note(
    [
      ...[1, 2, 3, 4, 5, 6].map((n) => paragraph('h' + n, '第' + n + '级')),
      paragraph('p', '正文'),
      paragraph('ul', '无序'),
      paragraph('ol', '有序'),
      paragraph('blockquote', '引用'),
      paragraph('pre', 'a()\n\tb()'),
      { type: 'hr' },
      paragraph('figcaption', '图注'),
    ],
    { title: '我的长文', timeLabel: '昨晚 9 点', truncated: true }
  );
  const before = structuredClone(input);
  const savedAt = new Date(2026, 11, 25, 20, 12, 34);
  const { title, blocks, images, header } = feishuDocument(input, savedAt);
  assert.deepEqual(input, before);
  assert.equal(title, '我的长文');
  assert.equal(header, 3);
  assert(!JSON.stringify([blocks[3], ...blocks.slice(4)]).includes(title));
  assert.deepEqual(images, []);
  assert.deepEqual(
    blocks.map((b) => b.block_type),
    [15, 15, 15, 2, 15, 3, 4, 5, 6, 7, 8, 2, 12, 13, 15, 14, 22, 2]
  );
  assert.equal(textOf(blocks[0].quote), '🔗 原文链接： 我的长文');
  assert.equal(hrefOf(blocks[0].quote.elements[1]), url);
  assert.match(
    textOf(blocks[1].quote),
    /^⏰ 剪存时间：2026-12-25 20:12:34 \(UTC[+-]\d{1,2}(?::\d{2})?\)$/
  );
  assert.equal(textOf(blocks[2].quote), '✂️ 本文档由 知页 · X 笔记 一键生成');
  assert.match(textOf(blocks[3].text), /作者.*@author.*昨晚 9 点.*原帖/);
  assert.equal(hrefOf(blocks[3].text.elements.at(-1)), url);
  assert.match(textOf(blocks[4].quote), /未完全展开/);
  for (let i = 1; i <= 6; i++) assert.equal(textOf(blocks[4 + i]['heading' + i]), '第' + i + '级');
  assert.equal(textOf(blocks[11].text), '正文');
  assert.equal(textOf(blocks[12].bullet), '无序');
  assert.equal(textOf(blocks[13].ordered), '有序');
  assert.equal(textOf(blocks[14].quote), '引用');
  assert.equal(textOf(blocks[15].code), 'a()\n\tb()');
  assert.equal(blocks[15].code.style.language, 1);
  assert.deepEqual(blocks[16].divider, {});
  assert.equal(textOf(blocks[17].text), '图注');
});

test('行内样式按片段保留，链接只做一次飞书编码，不带入无效网址', () => {
  const href = 'https://example.org/文档?name=A%20B&lang=中文#片段';
  const input = note([
    {
      type: 'p',
      runs: [
        { text: '参见 ', bold: true },
        { text: '文档', href, italic: true, code: true, strike: true },
        { text: '（失效）', href: 'javascript:alert(1)' },
        { text: '', href },
        { text: '尾' },
      ],
    },
  ]);
  const { title, blocks } = feishuDocument(input);
  assert.equal(title, input.summary);
  const { elements } = blocks[4].text;
  assert.equal(textOf(blocks[4].text), '参见 文档（失效）尾');
  assert.deepEqual(elements[0].text_run.text_element_style, { bold: true });
  assert.deepEqual(elements[1].text_run.text_element_style, {
    italic: true,
    strikethrough: true,
    inline_code: true,
    link: { url: encodeURIComponent(new URL(href).href) },
  });
  assert(!elements.slice(2).some((e) => e.text_run.text_element_style?.link));
  assert(elements.every((e) => e.text_run.content.length));
});

test('图片索引包含元数据和已拆分的段落，成功不重复原图链接，视频使用文件块占位', () => {
  const input = note([
    paragraph('p', '长'.repeat(5010)),
    { type: 'image', src },
    { type: 'video', options: [{ url: 'https://video.twimg.com/amplify_video/7/vid/avc1/1280x720/v.mp4' }] },
    { type: 'image', src },
    paragraph('p', '结尾'),
  ]);
  const { blocks, images, videos } = feishuDocument(input);
  const start = blocks.length - 4;
  assert(start > 2);
  assert.deepEqual(images, [
    { index: start, src },
    { index: start + 2, src },
  ]);
  for (const { index } of images) assert.deepEqual(blocks[index], { block_type: 27, image: {} });
  assert.doesNotMatch(JSON.stringify(blocks), /twimg\.com|\.mp4/);
  assert.deepEqual(blocks[start + 1], { block_type: 23, file: { token: '' } });
  assert.equal(videos.length, 1);
  assert.equal(videos[0].index, start + 1);
  assert.equal(textOf(blocks.at(-1).text), '结尾');
  const fallback = feishuImageLink(src);
  assert.equal(fallback.block_type, 2);
  assert.match(textOf(fallback.text), /原图/);
  assert.equal(hrefOf(fallback.text.elements[0]), src);
  assert.doesNotMatch(JSON.stringify(feishuImageLink('https://pbs.twimg.com.evil.invalid/a')), /link|evil/);
});

test('视频生成飞书文件块占位并保留顺序，没有可用 MP4 时回退原帖', () => {
  const input = note(
    [
      paragraph('p', '前文'),
      {
        type: 'video',
        index: 1,
        poster: 'https://pbs.twimg.com/ext_tw_video_thumb/77/pu/img/poster.jpg',
        options: [
          {
            url: 'https://video.twimg.com/ext_tw_video/77/pu/vid/avc1/1280x720/高清片段.mp4',
            width: 1280,
            height: 720,
          },
        ],
      },
      { type: 'video', index: 2, poster: '', options: [] },
      paragraph('p', '后文'),
    ],
    { title: '视频样例', videos: 2 }
  );
  const { blocks, videos, videoSlots } = feishuDocument(input);
  const videoIndex = blocks.findIndex((block) => block.block_type === 23);
  assert(videoIndex > 2);
  assert.deepEqual(blocks[videoIndex], { block_type: 23, file: { token: '' } });
  assert.equal(videos.length, 1);
  assert.equal(videoSlots.length, 2);
  assert.deepEqual(
    { index: videos[0].index, videoIndex: videos[0].videoIndex },
    { index: videoIndex, videoIndex: 1 }
  );
  assert.match(videos[0].name, /\.mp4$/);
  assert.doesNotMatch(videos[0].name, /[\\/:*?"<>|\u0000-\u001f]/);
  assert.deepEqual(blocks[videoIndex + 1].block_type, 2);
  assert.deepEqual(
    videoSlots.map(({ index, videoIndex: ordinal }) => ({ index, ordinal })),
    [
      { index: videoIndex, ordinal: 1 },
      { index: videoIndex + 1, ordinal: 2 },
    ]
  );
  assert.match(videoSlots[1].name, /\.mp4$/);
  assert.match(textOf(blocks[videoIndex + 1].text), /视频 02.*原帖/);
  assert.equal(hrefOf(blocks[videoIndex + 1].text.elements[0]), url);
  assert.equal(textOf(blocks[videoIndex + 2].text), '后文');
  assert.doesNotMatch(JSON.stringify(blocks), /video\.twimg\.com|\.mp4/);
});

test('超长文字与多段样式均有界，分块保留组合表情、换行与链接，不丢正文', () => {
  const emoji = '👩🏽‍💻';
  const body = '文'.repeat(1999) + emoji.repeat(901) + '\n结尾';
  const runs = Array.from({ length: 350 }, (_, n) => ({ text: String(n), bold: n % 2 === 1 }));
  const input = note(
    [
      { type: 'p', runs: [{ text: body, href: url }] },
      { type: 'p', runs },
    ],
    { title: '题'.repeat(798) + emoji.repeat(10) }
  );
  const { blocks, title } = feishuDocument(input);
  assert(title.length <= 800 && title.length > 0);
  assert(!title.replaceAll(emoji, '').includes('👩'));
  const pieces = blocks.slice(4).map((b) => b.text);
  assert.equal(pieces.map(textOf).join(''), body + runs.map((r) => r.text).join(''));
  for (const piece of pieces) {
    assert(piece.elements.length <= 100 && textOf(piece).length <= 2000);
    assert(textOf(piece).isWellFormed());
    assert(!textOf(piece).replaceAll(emoji, '').includes('👩'));
    if (textOf(piece).includes('文') || textOf(piece).includes(emoji)) assert.equal(hrefOf(piece.elements[0]), url);
  }
});

test('过滤空片段与控制字符，拒绝异常来源，非法链接不能变成可点击内容', () => {
  const input = note([paragraph('p', ''), paragraph('p', '甲\0乙\uD800\r\n丙')], { author: '@author' });
  input.blocks[1].runs[0].href = 'https://user:password@example.org/';
  const { blocks } = feishuDocument(input);
  assert.equal(blocks.length, 5);
  assert.equal(textOf(blocks[3].text).match(/@author/g).length, 1);
  assert.equal(textOf(blocks[4].text), '甲乙�\n丙');
  assert.doesNotMatch(JSON.stringify(blocks), /password/);
  assert.throws(() => feishuDocument({ ...input, url: 'https://x.com.evil.invalid/' }), /原帖/);
});

test('引用块默认使用保存时刻，普通帖链接标题回退为作者与账号', () => {
  const input = normalize({
    url,
    author: '作者',
    handle: '@author',
    blocks: [{ type: 'p', runs: [{ text: '正文' }] }],
  });
  const { blocks } = feishuDocument(input);
  assert.equal(textOf(blocks[0].quote), '🔗 原文链接： 作者 (@author) on X');
  assert.equal(hrefOf(blocks[0].quote.elements[1]), url);
  assert.match(
    textOf(blocks[1].quote),
    /^⏰ 剪存时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \(UTC[+-]\d{1,2}(?::\d{2})?\)$/
  );
});
