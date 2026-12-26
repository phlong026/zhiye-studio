import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createZip } from '../server/platform/artifacts/zip-bundle.mjs';
import { validateWorkbenchBackup } from '../server/platform/artifacts/backup-archive.mjs';
import { APP_VERSION } from '../server/platform/version.mjs';

test('工作台备份包校验清单、大小与 SHA-256', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'backup-archive-'));
  try{
    const db=path.join(dir,'workbench.db');fs.writeFileSync(db,'sqlite snapshot');
    const data=fs.readFileSync(db);
    const manifest={schemaVersion:1,createdAt:new Date().toISOString(),appVersion:APP_VERSION,files:[{
      name:'data/workbench.db',size:data.length,sha256:crypto.createHash('sha256').update(data).digest('hex')
    }]};
    const manifestPath=path.join(dir,'manifest.json');fs.writeFileSync(manifestPath,JSON.stringify(manifest));
    const zip=createZip([{name:'manifest.json',path:manifestPath},{name:'data/workbench.db',path:db}]);
    const result=validateWorkbenchBackup(zip);
    assert.equal(result.manifest.appVersion,APP_VERSION);
    assert.equal(result.entries.get('data/workbench.db').toString(),'sqlite snapshot');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('工作台备份包拒绝校验值不一致的内容', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'backup-invalid-'));
  try{
    const db=path.join(dir,'workbench.db');fs.writeFileSync(db,'changed');
    const manifestPath=path.join(dir,'manifest.json');
    fs.writeFileSync(manifestPath,JSON.stringify({schemaVersion:1,appVersion:APP_VERSION,files:[{name:'data/workbench.db',size:7,sha256:'0'.repeat(64)}]}));
    const zip=createZip([{name:'manifest.json',path:manifestPath},{name:'data/workbench.db',path:db}]);
    assert.throws(()=>validateWorkbenchBackup(zip),/校验失败/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('本地文件与内存导出保留原字节，目录与文件头均写入标准 CRC-32',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zip-crc-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const data=Buffer.from('123456789');
  const filename=path.join(dir,'原件.bin');
  fs.writeFileSync(filename,data);
  const zip=createZip([{name:'原件.bin',path:filename},{name:'副本.bin',data}]);
  let central=zip.readUInt32LE(zip.length-6);
  for(const name of ['原件.bin','副本.bin']){
    assert.equal(zip.readUInt32LE(central),0x02014b50);
    assert.equal(zip.readUInt32LE(central+16),0xcbf43926);
    const header=zip.readUInt32LE(central+42);
    assert.equal(zip.readUInt32LE(header),0x04034b50);
    assert.equal(zip.readUInt32LE(header+14),0xcbf43926);
    assert.equal(zip.readUInt16LE(header+8),0);
    const start=header+30+zip.readUInt16LE(header+26);
    assert.equal(zip.subarray(header+30,start).toString(),name);
    assert.deepEqual(zip.subarray(start,start+zip.readUInt32LE(header+22)),data);
    central+=46+zip.readUInt16LE(central+28);
  }
  assert.equal(central,zip.length-22);
});
