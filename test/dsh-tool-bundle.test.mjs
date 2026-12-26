import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { JIANZI_TOOLS } from '../scripts/agent-integration/tools.mjs';

test('DSH checked-in bundle and built MCP catalog match the source',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jianzi-bundle-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  execFileSync(process.execPath,['agent-integrations/dsh-workbench/build.mjs',path.join(dir,'shared')]);
  for (const file of fs.readdirSync(path.join(dir,'shared'))) {
    assert.equal(fs.readFileSync(path.join(dir,'shared',file),'utf8'),
      fs.readFileSync('agent-integrations/dsh-workbench/shared/'+file,'utf8'),file);
  }
  fs.copyFileSync('agent-integrations/dsh-workbench/mcp-server.mjs',path.join(dir,'mcp-server.mjs'));
  fs.copyFileSync('agent-integrations/dsh-workbench/package.json',path.join(dir,'package.json'));
  const run=spawnSync(process.execPath,[path.join(dir,'mcp-server.mjs')],{
    input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n',encoding:'utf8',
  });
  assert.equal(run.status,0,run.stderr);
  const names=JSON.parse(run.stdout.trim()).result.tools.map(t=>t.name);
  assert.deepEqual(names,JIANZI_TOOLS.map(t=>t.name));
  assert.ok(names.includes('jianzi_article_review_issues'));
  assert.ok(names.includes('jianzi_article_review_confirm'));
});

test('MCP 输入断开时写完大响应和后续消息，不被在途工具的长任务阻塞', () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { startJianziMcpServer } from './scripts/agent-integration/mcp-server-core.mjs';
    startJianziMcpServer({
      tools: [{ name: 'large', description: '图'.repeat(256 * 1024) }],
      executeTool: () => new Promise(() => setInterval(() => {}, 60_000)),
    });
  `], {
    input: ['tools/call', 'tools/list', 'ping'].map((method, id) =>
      JSON.stringify({ jsonrpc: '2.0', id, method }) + '\n').join(''),
    encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const messages = run.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(messages.map((message) => message.id), [1, 2]);
  assert.equal(messages[0].result.tools[0].description, '图'.repeat(256 * 1024));
  assert.deepEqual(messages[1].result, {});
});

test('MCP 空会话的输入和输出同时断开时正常退出', async () => {
  const child = spawn(process.execPath, ['scripts/agent-integration/mcp-server.mjs'], { timeout: 5000 });
  const closed = once(child, 'close');
  child.stdout.destroy();
  child.stdin.end();
  assert.deepEqual(await closed, [0, null]);
});
