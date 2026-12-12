import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { createStudio } from '../studio.mjs';

const draft = { kind: 'draft', platform: 'wechat', title: '编辑部手记', itemIds: [], skillIds: ['wechat'] };
const result = { title: '周六来信', body: '从这封信说起。', cards: [] };

async function until(done) {
  for (let tick = 0; tick < 100; tick++) {
    if (done()) return;
    await setImmediate();
  }
  assert.fail('未达到预期的任务状态');
}

test('重复提交同一请求仅生成一次，完成后重放也不会新增稿件', async (t) => {
  let calls = 0;
  const s = createStudio({
    filename: ':memory:',
    defaults: false,
    generate: async () => {
      calls++;
      return result;
    },
  });
  t.after(() => s.close());
  const req = { ...draft, requestId: randomUUID() };
  const first = s.enqueue(req);
  assert.equal(s.enqueue(req).id, first.id);
  await until(() => s.state().drafts.length === 1);
  assert.equal(s.enqueue(req).id, first.id);
  await setImmediate();
  assert.equal(calls, 1);
  assert.equal(s.state().drafts[0].id, first.id);
  assert.equal(s.state().jobs.length, 0);
});

test('服务重启后保留被中断稿件供手动重试，只启动未执行的任务并使用提交时快照', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zhiye-restart-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = { filename: join(dir, 'local.sqlite'), defaults: false };
  const gate = Promise.withResolvers();
  const firstCalls = [];
  const s = createStudio({
    ...options,
    generate: async (b) => {
      firstCalls.push(b.topic);
      return gate.promise;
    },
  });
  t.after(() => s.close());
  const first = s.enqueue(draft);
  const skill = s.saveSkill({ name: '叙事', instructions: '原始版本', platforms: ['wechat'] });
  const second = s.enqueue({ ...draft, title: '周日的来信', skillIds: [skill.id] });
  s.saveSkill({ ...skill, instructions: '后来的版本' });
  await until(() => firstCalls.length === 1);
  assert.deepEqual(firstCalls, ['编辑部手记']);
  s.close();
  const calls = [];
  const next = createStudio({
    ...options,
    generate: async (b) => {
      calls.push(b);
      return result;
    },
  });
  t.after(() => next.close());
  gate.resolve(result);
  await until(() => next.state().drafts.length === 1);
  const state = next.state();
  assert.equal(state.drafts[0].id, second.id);
  assert.equal(state.jobs.length, 1);
  assert.equal(state.jobs[0].id, first.id);
  assert.equal(state.jobs[0].status, 'failed');
  assert.match(state.jobs[0].error, /中断|服务/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].skills[0].instructions, '原始版本');
  next.retryJob({ id: first.id });
  await until(() => next.state().drafts.length === 2);
  assert.equal(calls.length, 2);
  assert.equal(next.state().jobs.length, 0);
});

test('重复启动同一工作区不会把仍在执行的任务误判为中断', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'zhiye-single-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = { filename: join(dir, 'library.sqlite'), defaults: false };
  const gate = Promise.withResolvers();
  const s = createStudio({ ...options, generate: () => gate.promise });
  t.after(() => s.close());
  const first = s.enqueue(draft);
  await until(() => s.state().jobs[0].status === 'running');
  assert.throws(() => {
    const other = createStudio(options);
    other.close();
  }, /已在运行/);
  assert.equal(s.state().jobs[0].status, 'running');
  gate.resolve(result);
  await until(() => s.state().drafts.length === 1);
  assert.equal(s.state().drafts[0].id, first.id);
});
