import assert from 'node:assert/strict';
import test from 'node:test';
import { saveNote } from '../extensions/feishu-mac/save.mjs';

test('飞书混排长帖逐项回退，跨批次保留原帖引用、视频序号、原图和尾文', async () => {
  const url = 'https://x.com/author/status/12345';
  const src = 'https://pbs.twimg.com/media/example.jpg';
  const text = (value) => ({ type: 'p', runs: [{ text: value }] });
  // Four metadata blocks and 44 paragraphs put the second video in the next batch.
  const prefix = Array.from({ length: 44 }, (_, i) => '段落 ' + i);
  const blocks = [
    ...prefix.map(text),
    { type: 'video', options: [] },
    { type: 'image', src },
    { type: 'video', options: [{ url: 'https://video.twimg.com/ext_tw_video/88/pu/vid/1280x720/clip.mp4' }] },
    text('不能丢失的尾文'),
  ];

  // Apply the requested edits in memory so an off-by-one deletion is observable.
  const doc = [];
  const batches = [];
  let serial = 0;
  async function run(args) {
    const [, method, path] = args;
    const body = JSON.parse(args[args.indexOf('--data') + 1]);
    if (method === 'POST' && path === '/open-apis/docx/v1/documents') {
      return { code: 0, data: { document: { document_id: 'Doc12345' } } };
    }
    if (method === 'POST' && path.endsWith('/children')) {
      const children = body.children.map((block) => {
        const block_id = 'block' + serial++;
        return block.block_type === 23
          ? { block_id, block_type: 33, children: ['inner' + serial], view: { view_type: 1 } }
          : { ...block, block_id };
      });
      if (body.index === -1) batches.push(children.length);
      doc.splice(body.index === -1 ? doc.length : body.index, 0, ...children);
      return { code: 0, data: { children } };
    }
    if (method === 'DELETE' && path.endsWith('/children/batch_delete')) {
      doc.splice(body.start_index, body.end_index - body.start_index);
      return { code: 0, data: {} };
    }
    assert.fail('unexpected media operation ' + method + ' ' + path);
  }
  const reads = [];
  let now = 0;
  const result = await saveNote(
    { folder: 'folder12345', note: { title: '混排', url, blocks } },
    run,
    async (index, kind = 'image') => {
      reads.push([index, kind]);
      return null;
    },
    () => {},
    async (ms) => { now += ms; },
    undefined,
    () => now
  );

  assert.deepEqual(batches, [50, 2]);
  assert.deepEqual(reads, [[0, 'image'], [0, 'video']]);
  assert.equal(result.missing, 3);
  assert.ok(result.warning);
  const link = (element) => decodeURIComponent(element.text_run.text_element_style.link.url);
  assert.equal(link(doc[0].quote.elements[1]), url);
  assert.deepEqual(doc.slice(4, 48).map((block) => block.text.elements[0].text_run.content), prefix);
  const tail = doc.slice(48).map((block) => block.text.elements[0]);
  assert.deepEqual(tail.map((element) => element.text_run.content), [
    '视频 01 · 在原帖观看', '图片未能保存，查看原图', '视频 02 · 在原帖观看', '不能丢失的尾文',
  ]);
  assert.deepEqual(tail.slice(0, 3).map(link), [url, src, url]);
});
