import {session} from './session.mjs';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {app,page,out,start,errors,sha}=await session(process.argv[2]);
const snap=async id=>{await page.waitForTimeout(250);await page.screenshot({path:join(out,id+'.png')})};
try{
  await start('forge');
  const result=await page.evaluate(async()=>{
    const {store:s,draft,serialize,deserialize}=copperQA;
    const original=serialize(s.getState(),0);
    const state=()=>JSON.stringify(serialize(s.getState(),0));
    const tick=n=>{for(let i=0;i<n;i++)s.tickDay()};
    const route=()=>s.getTradeRoutes()[0];
    const check=(ok,label)=>{if(!ok)throw Error(label+' '+JSON.stringify(route()))};
    const reset=()=>{s.replaceState(deserialize(structuredClone(original)));check(s.createTradeRoute(draft),'create')};
    const receipts=[];let group='save';
    s.on('state:tradeRouteDelivered',e=>receipts.push({group,day:s.getCurrentDay(),cargo:e.cargo,to:e.to}));
    const before=state();s.previewTradeRoute(draft);check(before===state(),'preview consumed stock');
    reset();tick(2);
    const slot='copper-'+Date.now(),capture=s.captureSaveJson(Date.now());
    let t=performance.now();
    const saved=await colonyApi.saveGame(slot,capture);
    const saveMs=performance.now()-t;
    check(saved===true,'failed to save');
    t=performance.now();
    const raw=await colonyApi.loadGame(slot);check(raw===capture,'disk mismatch');
    s.replaceState(deserialize(JSON.parse(raw)));
    const loadMs=performance.now()-t;
    check(route().daysRemaining===2 && route().inTransit.tin===20,'load changed transit');
    tick(2);
    check(s.getResources().tin===20 && receipts.length===1,'load route');
    const day4=serialize(s.getState(),0);
    s.replaceState(deserialize(day4));tick(1);
    check(receipts.length===1 && s.getResources().tin===19,'duplicate receipt');
    group='pause';reset();tick(1);check(s.toggleTradeRoutePause(route().id),'pause');
    tick(3);check(route().daysRemaining===3 && s.getResources().tin===0,'moved while paused');
    check(s.toggleTradeRoutePause(route().id),'resume');tick(3);
    check(s.getResources().tin===20,'resume did not deliver');
    group='reroute';reset();tick(2);
    const next={...draft,name:'换车试验',outboundCargo:[{resource:'tin',amount:10}]};
    const sum=()=>s.getSettlements().find(t=>t.id==='mining_town').localStockpile.tin+route().inTransit.tin;
    const held=sum();
    check(s.rerouteTradeRoute(route().id,next),'reroute');
    check(sum()===held && route().daysRemaining===4 && route().inTransit.tin===10,'reroute lost cargo');
    tick(4);check(s.getResources().tin===10,'rerouted amount');
    group='full';reset();tick(3);
    s.addResource('tin',14994);tick(1);
    check(route().daysRemaining===0 && route().inTransit.tin===14 && s.getResources().tin===14999,'partial receipt');
    s.addResource('tin',-40);
    tick(1);check(route().phase==='return' && s.getResources().tin===14972,'release escrow');
    group='raid';
    const raided=deserialize(structuredClone(original));raided.rngSeed=17;
    s.replaceState(raided);s.createTradeRoute(draft);tick(8);
    check(route().raidedUntilDay===21 && route().inTransit.grain===15,'expected raid');
    tick(2);check(route().inTransit.grain===15,'raid moved before release');
    tick(1);check(receipts.at(-1).cargo.grain===15 && route().phase==='outbound','raid resumed');
    s.replaceState(deserialize(structuredClone(original)));
    s.setPaused(true);
    return {receipts,saveMs,loadMs};
  });
  console.log(result);
  writeFileSync(join(out,'edge.json'),JSON.stringify({sha,result,errors},null,2));
  await page.waitForTimeout(350);
  const sites=await page.evaluate(()=>{
    const {gs,store:s,BUILDINGS}=copperQA;
    const farm=BUILDINGS.find(d=>d.id==='bld_farm');
    // Construction deliberately auto-resumes time. Observe the payment before
    // another harvest can change the stock balance.
    window.placements=[];
    s.on('state:buildingPlaced',()=>window.placements.push(s.getResources()));
    gs.buildMode.select(farm);
    gs.mapRenderer.setMapZoom(.85);
    gs.mapRenderer.centerOnTile(40,40);
    return {overlap:gs.mapRenderer.gridToScreenPixel(39,39),valid:gs.mapRenderer.gridToScreenPixel(32,42),
      before:s.getResources(),cost:farm.cost,n:s.getBuildings().length};
  });
  console.log(sites);
  await page.waitForTimeout(300);
  for(const k of ['overlap','valid']){
    const {x,y}=sites[k];await page.mouse.move(x,y);await snap('site-'+k);
    await page.mouse.click(x,y,{delay:60});await page.waitForTimeout(220);
    const placement=await page.evaluate(()=>({r:copperQA.store.getResources(),n:copperQA.store.getBuildings().length,events:window.placements}));
    console.log(k,placement);
    assert.equal(placement.n,sites.n+Number(k==='valid'));
    assert.equal(placement.events.length,Number(k==='valid'));
    if(k==='overlap')assert.deepEqual(placement.r,sites.before);
    else for(const [resource,amount] of Object.entries(sites.cost)){
      if(resource!=='people')assert.equal(placement.events[0][resource],sites.before[resource]-amount);
    }
  }
  await snap('site-built');
  assert.deepEqual(errors,[]);
  writeFileSync(join(out,'placement.json'),JSON.stringify({sha,sites,atPlacement:await page.evaluate(()=>window.placements),errors},null,2));
}finally{await app.close()}
