// Count exact repeated six-line windows. Each surplus source line counts at most once.
// Kept separate from generated bundles, tests, docs and copied third-party assets.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const sources=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0')
  .filter(f=>/\.(m?js|cjs)$/.test(f) && !/(^|\/)(test|tests|fixtures|vendor|node_modules|dist|shared-copies)\//.test(f)
    && !f.startsWith('agent-integrations/dsh-workbench/shared/') && !f.endsWith('.min.js')
    && !/^scripts\/quality\/(bench-|measure-|history-|compare-zhiye)/.test(f));
function report(files){
  const seen=new Set(),byFile={};
  let total=0,extra=0;
  for(const file of files){
    const lines=readFileSync(file,'utf8').split(/\r?\n/).map(line=>line.trim()).filter(line=>line && !line.startsWith('//'));
    total+=lines.length;
    const repeated=new Set();
    for(let i=0;i<=lines.length-6;i++){
      const key=lines.slice(i,i+6).join('\n');
      if(seen.has(key)) for(let j=i;j<i+6;j++) repeated.add(j);
      seen.add(key);
    }
    if(repeated.size) byFile[file]=repeated.size;
    extra+=repeated.size;
  }
  return {files:files.length,lines:total,repeated:extra,top:Object.entries(byFile).sort((a,b)=>b[1]-a[1]).slice(0,12)};
}
console.log(JSON.stringify({all:report(sources),zhiye:report(sources.filter(f=>/^(creator|extensions)\//.test(f)))},null,2));
