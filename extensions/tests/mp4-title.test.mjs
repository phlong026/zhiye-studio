import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withTitle } from '../x-notes/mp4-title.js';

test('不支持或不完整的容器保持原字节', async () => {
  for (const bytes of ['', 'invalid', '\0\0\0\x08moof', '\0\0\0\x7fmoov']) {
    const blob = new Blob([bytes]);
    const result = await withTitle(blob, '原帖标题');
    assert.equal(result.state, 'unsupported');
    assert.equal(result.blob, blob);
  }
});

const available = ['ffmpeg', 'ffprobe'].every((bin) => spawnSync(bin, ['-version']).status === 0);
for (const fast of [true, false]) {
  test('真实有声 MP4 补写及保留已有标题，音视频流内容不变，索引位于' + (fast ? '文件头' : '文件尾'),
    { skip: !available && '需要 ffmpeg 和 ffprobe' }, async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'zy-title-'));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const original = join(dir, 'before.mp4');
      const saved = join(dir, 'after.mp4');
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=160x90:rate=8:duration=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'mpeg4', '-c:a', 'aac',
        ...(fast ? ['-movflags', '+faststart'] : []), '-metadata', 'artist=原作者', original]);
      const result = await withTitle(new Blob([readFileSync(original)]), '庭院初夏 · 01');
      assert.equal(result.state, 'added');
      writeFileSync(saved, new Uint8Array(await result.blob.arrayBuffer()));
      const check = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags=title,artist', '-of', 'json', saved]));
      assert.equal(check.format.tags.title, '庭院初夏 · 01');
      assert.equal(check.format.tags.artist, '原作者');
      const hash = (file) => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0', '-c', 'copy', '-f', 'streamhash', '-hash', 'sha256', '-']).toString();
      assert.equal(hash(saved), hash(original));
      const unchanged = await withTitle(result.blob, '不要覆盖');
      assert.equal(unchanged.state, 'existing');
      assert.equal(unchanged.blob, result.blob);
    });
}
