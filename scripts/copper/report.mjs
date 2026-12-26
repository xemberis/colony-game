/** Export raw timing vectors and human-readable tables without hiding failed rounds. */
import {join,resolve} from 'node:path';
import {readFileSync,readdirSync,writeFileSync,mkdirSync,copyFileSync,existsSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
const [before,after,release=after]=process.argv.slice(2);
for(const name of [before,after,release])if(!/^[a-z0-9-]+$/.test(name||''))throw Error('snapshot required');
const target=resolve('artifacts',after),evidence=join(target,'evidence');
mkdirSync(evidence,{recursive:true});
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex');
const num=n=>Math.round(n*100)/100;
const quantile=(arr,p)=>arr.length?arr.slice().sort((a,b)=>a-b)[Math.ceil(arr.length*p)-1]:null;
const median=arr=>quantile(arr,.5);
const csv=(name,rows)=>writeFileSync(join(target,name),'\ufeff'+rows.map(row=>row.map(c=>'"'+String(c??'').replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n');
const rows=[['版本','场景','文件','样本数','回调FPS','P50毫秒','P95','P99','最慢','超100毫秒','连续超33.3毫秒最多帧','更新P95','提交P95','步长加提交P50','日变化帧P95','其他帧P95','入场脚本总耗时毫秒','结束日','末尾暂停','对象数','纹理数','进程工作集之和MiB','JS堆估算MiB','异常','起始存档SHA256','构建清单SHA256']];
const phases=[['版本','场景','文件','镜头','样本数','帧时P50','帧时P95','更新P95','渲染提交P95','最大帧时']];
const raw={},groups={},seeds={};
const stalls=[['版本','场景','文件','帧号','帧间隔','步进毫秒','渲染提交毫秒','当前日','前帧日','镜头段0至5']];
for(const id of [before,after]){
  const dir=resolve('.temp',id),folder=join(dir,'evidence'),version=id===before?'基线':'样板';
  for(const m of ['inputs.sha256','dist.sha256'])copyFileSync(join(dir,m),join(evidence,id+'-'+m));
  for(const file of readdirSync(folder).sort()){
    if(!/^(new|large|forge)(-[a-z]+)?-\d+\.json$/.test(file))continue;
    const record=JSON.parse(readFileSync(join(folder,file),'utf8'));
    const {arr,stat,meta,mode,errors,metrics}=record;
    raw[id+'/'+file]=record;
    assert.equal(sha(join(dir,'dist.sha256')),record.sha);
    assert.equal(errors.length,0);
    const key=mode+'-'+meta.size.join('x');
    seeds[key]??=meta.saveHash;
    assert.equal(meta.saveHash,seeds[key],key+' fixture mismatch');
    const f=arr.map(r=>r[0]);
    let consecutive=0,worst=0;
    const tick=[],rest=[];
    for(const [i,[ms,,,d]] of arr.entries()){
      consecutive=ms>33.3?consecutive+1:0;worst=Math.max(worst,consecutive);
      (i>0&&arr[i-1][3]!==d?tick:rest).push(ms);
      if(ms>50)stalls.push([version,mode,file,i,...arr[i].slice(0,4),arr[i-1]?.[3],arr[i][4]]);
    }
    const flags=[];
    if(f.filter(t=>t>=950&&t<1050).length>4)flags.push('约1Hz限帧');
    if(+record.sec<60||+record.warmup<10)flags.push('短测');
    if(mode==='large' && stat.day<140 && !flags.length)flags.push('日历异常');
    const data=[version,mode,file];
    const jsP50=num(median(arr.map(r=>r[1]+r[2])));
    const processMB=num(metrics.reduce((s,m)=>s+m[1],0)/1024);
    rows.push([...data,stat.count,stat.fps,...stat.ms.slice(1),stat.slow100,worst,
      quantile(arr.map(r=>r[1]),.95),quantile(arr.map(r=>r[2]),.95),jsP50,
      quantile(tick,.95),quantile(rest,.95),stat.launchMs,stat.day,stat.paused,record.objects,record.textures,
      processMB,num(record.heap/1048576),flags.join(' '),meta.saveHash,record.sha]);
    const byPhase=[];
    for(let i=0;i<6;i++){
      const subset=arr.filter(r=>r[4]===i);
      if(!subset.length)continue;
      const frame=subset.map(r=>r[0]),tag=[mode==='large'?'0.58x':'1.27x','0.85x平移','0.32x','1.27x','1.27x平移','1.27x'][i];
      const p95=quantile(frame,.95);byPhase.push(p95);
      phases.push([...data,(i+1)+' '+tag,subset.length,median(frame),p95,quantile(subset.map(r=>r[1]),.95),quantile(subset.map(r=>r[2]),.95),Math.max(...frame)]);
    }
    const name=version+' '+key;
    if(!flags.length)(groups[name]??=[]).push({file,fps:stat.fps,p50:stat.ms[1],p95:stat.ms[2],p99:stat.ms[3],max:stat.ms[4],long:stat.slow100,jsP50,processMB,
      advancing95:mode==='forge'?quantile(arr.filter(r=>r[3]<32).map(r=>r[0]),.95):null,
      submit95:quantile(arr.map(r=>r[2]),.95),update95:quantile(arr.map(r=>r[1]),.95),byPhase});
  }
}
const summary={};
for(const [key,g] of Object.entries(groups)){
  const med=k=>median(g.map(r=>r[k]));
  summary[key]={count:g.length,fps:med('fps'),p50:med('p50'),p95:med('p95'),p99:med('p99'),max:Math.max(...g.map(r=>r.max)),slow:g.reduce((n,r)=>n+r.long,0),js:med('jsP50'),update:med('update95'),render:med('submit95'),mb:med('processMB'),worst95:Math.max(...g.map(r=>r.p95)),phase95:g[0].byPhase.map((_,i)=>median(g.map(r=>r.byPhase[i])))};
}
console.table(Object.entries(summary).map(([tag,{phase95,...line}])=>({tag,...line})));
writeFileSync(join(evidence,'results.json'),JSON.stringify({summary,groups,seeds},null,2));
writeFileSync(join(evidence,'frames.json.gz'),gzipSync(JSON.stringify(raw)));
csv('逐轮帧时.csv',rows);csv('分镜头帧时.csv',phases);csv('长帧明细.csv',stalls);
const b=resolve('.temp',after,'evidence');
for(const file of readdirSync(b)){
  if(/^(raid-1440|edge|compare|record|placement|season)\.json$/.test(file))copyFileSync(join(b,file),join(evidence,file));
}
const final=resolve('.temp',release,'evidence');
for(const m of ['inputs.sha256','dist.sha256'])copyFileSync(resolve('.temp',release,m),join(evidence,release+'-'+m));
for(const width of [1280,1440,1920]){
  const file='check-'+width+'.json';
  if(!existsSync(join(final,file)))continue;
  const proof=JSON.parse(readFileSync(join(final,file),'utf8'));
  assert(proof.steps[4].heat===0&&proof.steps[5].heat>0&&proof.steps[8].title.includes('矿邑收粮 30'));
  copyFileSync(join(final,file),join(evidence,file));
}
if(existsSync(join(final,'compare.json')))copyFileSync(join(final,'compare.json'),join(evidence,'compare-final.json'));
if(existsSync(join(final,'street.json'))){
  assert.equal(sha(join(final,'street.json')),sha(join(b,'street.json')));
  copyFileSync(join(final,'street.json'),join(target,'一车锡-起点.json'));
}
const proof=resolve('.temp',release+'-play','evidence','verified.json');
if(existsSync(proof))copyFileSync(proof,join(evidence,'demo.json'));
const table=[['游戏内相对路径','字节数','SHA256','来源记录或线索','发行授权']];
const log=readFileSync('.temp/copper-art-source-check.log','utf8').split(/\r?\n/);
const source=new Map(log.filter(l=>l.includes(' → ')).map(l=>{const [src,,runtime]=l.split(' → ');return [runtime,src]}));
const publicDir=resolve('.temp',after,'public');
for(const path of readdirSync(publicDir,{recursive:true}).sort()){
  if(!/\.(webp|wav|mp3)$/.test(path))continue;
  const f=join(publicDir,path),p=path.replaceAll('\\','/');
  const origin=source.has(p)?'母稿匹配 '+source.get(p):path.endsWith('.wav')?'合成脚本 scripts/gen_sfx.py，未重建比对':path.endsWith('.mp3')?'参见 scripts/gen_all_bgm.sh 与 gen_music.py，生成凭据待追溯':'已有运行时资源，来源需补证';
  table.push([p,statSync(f).size,sha(f),origin,'待核验']);
}
csv('素材来源表.csv',table);
console.log('Assets',table.length-1,'sources',source.size);
