import {session} from './session.mjs';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
const id=process.argv[2];
const {app,page,out,errors}=await session(id+'-play');
try{
  await page.waitForFunction(()=>window.copperQA?.game.scene.isActive('UIScene') && copperQA.store.getBuildings()[0]?.defId==='bld_smithy',{},{timeout:20000});
  await page.waitForTimeout(800);
  const info=await page.evaluate(()=>{
    const {store:s,game:g}=copperQA;
    return {day:s.getCurrentDay(),paused:s.isPaused(),zoom:g.scene.getScene('GameScene').mapRenderer.getMapZoom(),
      tin:s.getResources().tin,mining:s.getSettlements()[1].localStockpile.tin,lines:s.getTradeRoutes().length};
  });
  assert.deepEqual(info,{day:10,paused:true,zoom:1.27,tin:0,mining:65,lines:0});
  const profile=await app.evaluate(({app})=>app.getPath('userData'));
  assert(profile.replaceAll('\\','/').endsWith('/'+id+'-play/qa-profile'));
  await page.screenshot({path:join(out,'opened.png')});
  assert.deepEqual(errors,[]);
  console.log(info,profile);
  writeFileSync(join(out,'verified.json'),JSON.stringify({profile,info,errors}));
}finally{await app.close()}
