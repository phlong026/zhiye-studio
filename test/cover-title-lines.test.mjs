import assert from 'node:assert/strict';
import test from 'node:test';

import { COVER_LIMITS, coverSpecFromTheme, splitTitleLines, validateCoverSpec } from '../server/shared/themes/cover-components.mjs';

test('标题断行把标点处的断点限制在每行字数上限内', () => {
  const title = '追热点总慢半拍？问题不在手速，在流程';
  const lines = splitTitleLines(title);

  assert.deepEqual(lines, ['追热点总慢半拍？', '问题不在手速，在流程']);
  assert.ok(lines.every((line) => [...line].length <= COVER_LIMITS.lineChars));
  assert.equal(lines.join(''), title);
});

test('15 字断行边界不会让封面方案在填充标题后失效', () => {
  const title = '追热点总慢半拍？问题不在手速，在流程';
  const themeSpec = {
    layout: 'side-panel',
    components: [
      { type: 'canvas', colorRole: 'page' },
      { type: 'title', align: 'left' },
      { type: 'subtitle', withBar: true },
      { type: 'meta' },
    ],
  };
  const spec = coverSpecFromTheme(themeSpec, {
    title,
    subtitle: '群里已经刷屏了，你才刚打开搜索框。',
    brand: '橙序员 · 2026.12',
  });

  assert.ok(spec);
  assert.deepEqual(validateCoverSpec(spec, title).issues, []);
});

test('标点断行会为剩余各行预留容量，能排下的原题不省略', () => {
  const title = '开会总是加班？为什么每次开会之前不用这三个方法先把讨论的重点和时间定下来';
  for (const text of [title, '甲'.repeat(14) + '乙'.repeat(7) + '，' + '丙'.repeat(20)]) {
    const lines = splitTitleLines(text);
    assert.equal(lines.join(''), text);
    assert.ok(lines.length <= COVER_LIMITS.titleLines);
    assert.ok(lines.every((line) => [...line].length <= COVER_LIMITS.lineChars));
  }
  const overflow = splitTitleLines('文'.repeat(COVER_LIMITS.titleLines * COVER_LIMITS.lineChars + 1));
  assert.equal(overflow.join(''), '文'.repeat(41) + '…');
});

test('封面硬断行按完整字符切分，保留行尾的 emoji', () => {
  const title = '这篇文章讲的是农村自建别墅🏡落地全过程';
  assert.deepEqual(splitTitleLines(title), ['这篇文章讲的是农村自建别墅🏡', '落地全过程']);
});
