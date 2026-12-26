import {session} from './session.mjs';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const [id,action='check',width='1440',height='900']=process.argv.slice(2);
const {app,page,start,out,errors,sha}=await session(id);
const still=async label=>{await page.waitForTimeout(240);await page.screenshot({path:join(out,(action==='raid'?'raid-':'')+label+'.png')})};
try {
  if(width!=='1440'||height!=='900'){
    await page.waitForFunction(()=>window.copperQA?.game.scene.isActive('ModeSelectScene') && innerWidth===1440 && innerHeight===900);
    await app.evaluate(({BrowserWindow},[w,h])=>BrowserWindow.getAllWindows()[0].setContentSize(w,h),[+width,+height]);
    await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h && copperQA.game.canvas.width===w && copperQA.game.canvas.height===h,[+width,+height],{timeout:7000});
  }
  await start(action==='raid'?'raid':'forge');
  await page.waitForTimeout(650);
  const snapshot=await page.evaluate(()=>{
    const q=copperQA,s=q.store;
    const [b]=s.getBuildings();
    return {point:q.gs.mapRenderer.gridToScreenPixel(b.position.x+.5,b.position.y+.5),number:s.getBuildings().length,
      save:JSON.stringify(q.serialize({...s.getState(),lastSeenTimestamp:0},0)),size:[innerWidth,innerHeight],context:q.game.sound.context?.state};
  });
  const {save,...details}=snapshot;
  console.log(details);
  if(action==='check') writeFileSync(join(out,'street.json'),save);
  assert.deepEqual(details.size,[+width,+height]);
  await still('street-'+width);
  if(action!=='still'){
    await page.mouse.move(details.point.x,details.point.y,{steps:8});
    await page.waitForTimeout(180);
    await page.mouse.click(details.point.x,details.point.y,{delay:100});
    await page.waitForFunction(()=>window.copperQA.gs.buildingPopover.isVisible(),null,{timeout:3500});
    await still('first-'+width);
    const op=await page.evaluate(()=>{
      const p=copperQA.gs.buildingPopover;
      const t=p.container?.list.find(o=>o.text==='查看粮锡商路');
      return {pos:p.screenBounds,x:t?.x+p.screenBounds?.x,y:t?.y+p.screenBounds?.y,lines:p.copperRows.map(o=>o.text)};
    });
    console.log(op);
    assert(op.lines[0].includes('缺锡'));
    await page.mouse.click(op.x,op.y,{delay:90});
    await still('manifest-'+width);
    const pos=await page.evaluate(()=>{
      const panel=copperQA.ui.tradeRoutePanel;
      if(!panel.isVisible())throw Error('Route panel hidden');
      const t=panel.content.list.find(o=>o.text==='创建商路');
      const b=t.getBounds();return [b.centerX,b.centerY];
    });
    await page.mouse.click(pos[0],pos[1],{delay:90});
    await still('created-'+width);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(180);
    await page.mouse.click(details.point.x,details.point.y,{delay:80});
    const steps=[];
    for(let i=0;i<=8;i++){
      await page.evaluate(tick=>new Promise(done=>{
        if(tick)copperQA.store.tickDay();
        // A suspended compositor can take longer than a fixed timeout to
        // render. Read the first completed Phaser frame after the tick.
        copperQA.game.events.once('postrender',()=>done(true));
      }),i>0);
      const r=await page.evaluate(()=>{
        const q=copperQA,s=q.store,items=s.getResources();
        return {day:s.getCurrentDay(),actual:s.getLastTownProduction()?.buildingDetails[0].actualOutput.bronze,
          heat:q.gs.mapRenderer.copperForges.forges[0].heat,tin:items.tin,bronze:items.bronze,route:s.getTradeRoutes()[0],
          text:q.gs.buildingPopover.copperRows.map(o=>o.text),title:q.ui.hud.dispatchLabel?.text};
      });
      steps.push(r);
      console.log(i,r.tin,r.bronze,r.heat,r.text[0],r.title);
      if([0,4,5,8].includes(i))await still('day-'+width+'-'+i);
    }
    writeFileSync(join(out,action+'-'+width+'.json'),JSON.stringify({sha,steps,errors},null,2));
    assert.equal(steps[0].route.inTransit.tin,20);
    assert.equal(steps[4].tin,20);assert.equal(steps[4].heat,0);
    assert(steps[5].actual>0 && steps[5].heat>0);
    if(action==='raid')assert(steps[8].route.raidedUntilDay);
    else assert(steps[8].title.includes('矿邑收粮 30'));
  }
  assert.deepEqual(errors,[]);
} finally {await app.close()}
