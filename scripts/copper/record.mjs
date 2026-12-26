/** Continuous capture of the running game, using only its canvas and post-volume bus. */
import {session} from './session.mjs';
import {join} from 'node:path';
import {appendFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {app,page,out,start,sha,errors}=await session(process.argv[2]);
const file=join(out,'source.webm');
const wait=ms=>page.waitForTimeout(ms);
const marks=[];
try{
  await start('forge');
  await wait(950);
  writeFileSync(file,'');
  await page.exposeFunction('receiveMovie',chunk=>appendFileSync(file, Buffer.from(chunk,'base64')));
  await page.evaluate(async()=>{
    const q=copperQA,g=q.game,sound=g.sound,ctx=sound.context;
    await ctx.resume();
    const dest=ctx.createMediaStreamDestination();
    sound.masterVolumeNode.connect(dest);
    const stream=g.canvas.captureStream(30);
    stream.addTrack(dest.stream.getAudioTracks()[0]);
    const mimeType=['video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus'].find(m=>MediaRecorder.isTypeSupported(m));
    const rec=q.rec=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:15000000,audioBitsPerSecond:160000});
    let chain=Promise.resolve();
    rec.ondataavailable=e=>{
      chain=chain.then(async()=>{
        const a=new Uint8Array(await e.data.arrayBuffer());
        let str='';
        for(let i=0;i<a.length;i+=16384)str+=String.fromCharCode(...a.subarray(i,i+16384));
        if(str)await window.receiveMovie(btoa(str));
      });
    };
    q.closed=new Promise((ok,err)=>{
      rec.onerror=err;
      rec.onstop=()=>chain.then(ok,err);
    });
    q.receipts=[];
    q.store.on('state:tradeRouteDelivered',e=>q.receipts.push([q.store.getCurrentDay(),e]));
    q.begin=performance.now();
    rec.start(500);
  });
  async function mark(label,click){
    const info=await page.evaluate(()=>{
      const q=copperQA,s=q.store, stock=s.getSettlements().find(t=>t.id==='capital').localStockpile;
      return {t:(performance.now()-q.begin)/1000,day:s.getCurrentDay()-10,tin:stock.tin,bronze:stock.bronze,
        gross:s.getLastTownProduction()?.buildingDetails[0]?.actualOutput.bronze??0,net:s.getLastCapitalBronzeDelta(),
        paused:s.isPaused(),town:s.getActiveSettlementId(),zoom:q.gs.mapRenderer.getMapZoom(),line:q.ui.hud.dispatchLabel?.text};
    });
    marks.push({...info,label,click});console.log(label,info.t,info.day,info.town,info.line);return info;
  }
  async function clickAt(x,y){await page.mouse.move(x,y);await mark('click',[x,y]);await page.mouse.click(x,y,{delay:105})}
  const furnace=()=>page.evaluate(()=>copperQA.gs.mapRenderer.gridToScreenPixel(39.5,39.5));
  const oven=await furnace();
  const stopOn=async d=>{
    await page.waitForFunction(n=>copperQA.store.getCurrentDay()>=10+n,d,{timeout:18000});
    await page.keyboard.press('Space');await wait(130);
    const state=await mark('day'+d);
    assert.equal(state.day,d);assert(state.paused);
    return state;
  };
  await mark('start');
  await wait(2050);
  await clickAt(oven.x,oven.y);
  await mark('lack');
  await wait(3600);
  const btn=await page.evaluate(()=>{
    const p=copperQA.gs.buildingPopover,t=p.container.list.find(o=>o.text==='查看粮锡商路');
    return [p.screenBounds.x+t.x,p.screenBounds.y+t.y];
  });
  await clickAt(...btn);
  await mark('plan');
  await wait(4100);
  const create=await page.evaluate(()=>{
    const panel=copperQA.ui.tradeRoutePanel;
    if(!panel.isVisible())throw Error('Missing route panel');
    const b=panel.content.list.find(o=>o.text==='创建商路').getBounds();
    return [b.centerX,b.centerY];
  });
  await clickAt(...create);await wait(100);
  await mark('load');
  await wait(2650);
  await page.keyboard.press('Escape');await wait(320);
  await clickAt(oven.x,oven.y);await wait(700);
  await page.keyboard.press('1');await mark('moving');
  await page.mouse.move(720,490);
  const stored=await stopOn(4);
  assert.equal(stored.tin,20);assert.equal(stored.gross,0);
  await wait(2850);await page.keyboard.press('1');
  const heated=await stopOn(5);
  assert.equal(heated.gross,3);assert.equal(heated.net,2);
  await wait(3200);
  await page.keyboard.press('Escape');await wait(350);
  await mark('closeup');
  await page.mouse.move(oven.x,oven.y);
  for(let i=0;i<4;i++){await page.mouse.wheel(0,-100);await wait(185)}
  await page.keyboard.press('1');
  const returned=await stopOn(8);assert(returned.line.includes('矿邑收粮 30'));
  await wait(2750);
  await clickAt(295,106);await wait(350);
  assert.equal((await mark('mine')).town,'mining_town');
  await wait(2150);await clickAt(106,106);await wait(360);
  const back=await mark('back');assert.equal(back.town,'capital');assert(Math.abs(back.zoom-returned.zoom)<.01);
  await page.keyboard.press('1');
  await wait(3250);
  await mark('end');
  const receipts=await page.evaluate(async()=>{const q=copperQA;q.rec.stop();await q.closed;return q.receipts});
  assert.deepEqual(errors,[]);
  assert.equal(receipts.find(([d,r])=>d===14&&r.to==='capital')?.[1].cargo.tin,20);
  assert.equal(receipts.find(([d,r])=>d===18&&r.to==='mining_town')?.[1].cargo.grain,30);
  writeFileSync(join(out,'record.json'),JSON.stringify({sha,marks,receipts,errors},null,2));
}finally{await app.close()}
