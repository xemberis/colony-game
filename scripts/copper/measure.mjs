import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {session,hash} from './session.mjs';
const [id,mode='new',n='5',sec='60',warmup='10',label=mode]=process.argv.slice(2);
const {page,app,out,start,errors,sha}=await session(id);
try{
  for(let run=1;run<=+n;run++){
    const launchMs=await start(mode,run>1);
    const meta=await page.evaluate(()=>{
      const {game:g,store:s,serialize}=copperQA,gl=g.renderer.gl;
      return {gpu:gl?gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL||gl.RENDERER):'Canvas',
        size:[g.canvas.width,g.canvas.height,devicePixelRatio],visibility:document.visibilityState,focused:document.hasFocus(),day:s.getCurrentDay(),towns:s.getSettlements().map(t=>[t.id,t.buildings.length]),
        save:JSON.stringify(serialize(s.getState(),0))};
    });
    meta.saveHash=hash(meta.save);delete meta.save;
    if(run===1){
      console.log('Start',new Date(),mode,meta);
      await page.screenshot({path:join(out,label+'.png')});
    }
    const result=await page.evaluate(async({mode,sec,warmup})=>{
      const {game:g,store:s,gs}=copperQA;
      if(mode==='large'||mode==='forge'){
        if(mode==='forge'&&!s.createTradeRoute(copperQA.draft))throw Error('route failed');
        s.setSpeed(mode==='large'?3:1); s.setPaused(false);
      }
      const arr=[];
      const decisions=[];
      let last,first,step=0,render=0,begin,renderStart,phase=-1,day=s.getCurrentDay();
      await new Promise(resolve=>{
        function pre(){
          const t=performance.now(); first??=t;
          if(mode==='large' && s.isPaused()){
            const ui=copperQA.ui;
            if(ui.factionDemandModal?.current){
              decisions.push([s.getCurrentDay(),'demand']);ui.factionDemandModal.resolve(false);
            }
            if(s.getPendingEventId()){
              decisions.push([s.getCurrentDay(),s.getPendingEventId()]);s.resolveEvent(0);
            }
          }
          const elapsed=t-first,active=elapsed>=warmup*1000;
          if(active && last!==undefined){
            const time=elapsed-warmup*1000, current=s.getCurrentDay();
            arr.push([+(t-last).toFixed(3),+step.toFixed(3),+render.toFixed(3),current,phase]);
            day=current;
            if(time>=sec*1000){
              for(const [name,fn] of hooks)g.events.off(name,fn);
              resolve();return;
            }
            if(gs){
              const ph=Math.floor(time/10000);
              if(ph!==phase){phase=ph;gs.mapRenderer.setMapZoom([mode==='large'?.58:1.27,.85,.32,1.27,1.27,1.27][ph%6]);gs.mapRenderer.centerOnTile(40,40)}
              if(ph===1||ph===4)gs.mapRenderer.panBy(Math.cos(time/1250)*.03*(t-last),0);
            }
          }
          begin=last=t;
        }
        const hooks=[['prestep',pre],['poststep',()=>step=performance.now()-begin],['prerender',()=>renderStart=performance.now()],['postrender',()=>render=performance.now()-renderStart]];
        for(const [name,fn] of hooks)g.events.on(name,fn);
      });
      return {arr,decisions,endDay:day,paused:s.isPaused(),objects:gs?.children.length,textures:Object.keys(g.textures.list).length,heap:performance.memory?.usedJSHeapSize};
    },{mode,sec:+sec,warmup:+warmup});
    const metrics=await app.evaluate(({app})=>app.getAppMetrics().map(m=>[m.type,m.memory.workingSetSize]));
    const d=result.arr.map(x=>x[0]).sort((a,b)=>a-b);
    const stat={run,launchMs,count:d.length,fps:Math.round(1000*d.length/d.reduce((a,b)=>a+b,0)*10)/10,ms:[0,.50,.95,.99,1].map(p=>d[Math.max(0,Math.ceil(d.length*p)-1)]),slow100:d.filter(t=>t>100).length,day:result.endDay,paused:result.paused};
    console.log(label,new Date(),stat);
    writeFileSync(join(out,label+'-'+run+'.json'),JSON.stringify({sha,mode,warmup,sec,stat,meta,metrics,errors,...result}));
    if(errors.length) throw Error(errors.join(';'));
    if(run<+n)await page.waitForTimeout(2100);
  }
}finally{await app.close()}
