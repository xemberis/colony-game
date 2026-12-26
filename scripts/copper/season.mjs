/** A separate short profile of the first season change with a stationary camera. */
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {session} from './session.mjs';
const {page,app,start,out,sha,errors}=await session(process.argv[2]);
try {
  await start('large');
  const trace=await page.evaluate(async()=>{
    const {store:s,gs,game,ui}=copperQA;
    const rows=[],calls=[];
    const measure=(obj,key)=>{
      if(typeof obj?.[key]!=='function')return;
      const fn=obj[key];
      obj[key]=function(...args){
        const a=performance.now();
        try{return fn.apply(this,args)}
        finally{if(s.getCurrentDay()>=87)calls.push([s.getCurrentDay(),key,+(performance.now()-a).toFixed(2)])}
      };
    };
    const r=gs.mapRenderer;
    r.setMapZoom(1.27);r.centerOnTile(40,40);
    for(const k of ['setSeasonTint','rerenderBuildings','syncScatter','syncBuildingEmitters','updateScatterVisibility','refreshTerrainHints','setProductionDetails'])measure(r,k);
    measure(s,'tickDay');
    let start,step,day;
    const done=new Promise(resolve=>{
      game.events.on('prestep',()=>{
        if(s.isPaused()){
          if(ui.factionDemandModal?.current)ui.factionDemandModal.resolve(false);
          if(s.getPendingEventId())s.resolveEvent(0);
        }
        const t=performance.now(),d=s.getCurrentDay();
        if(d>=87&&(d!==day||t-start>25))rows.push({day:d,frame:+(t-start).toFixed(2),step});
        if(d>=93)resolve();
        start=t;day=d;
      });
      game.events.on('poststep',()=>step=+(performance.now()-start).toFixed(2));
    });
    s.setSpeed(3);s.setPaused(false);
    await done;return {rows,calls};
  });
  writeFileSync(join(out,'season.json'),JSON.stringify({sha,errors,trace},null,2));
  console.log(trace.rows,trace.calls.filter(c=>c[0]===90&&c[2]>.5));
}finally{await app.close()}
