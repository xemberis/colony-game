/** Compare the complete persisted economy with and without new effects. */
import {session,hash,root} from './session.mjs';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const [before,after]=process.argv.slice(2);
const evidence=[];
for(const id of [before,after]){
  const {app,page,out,start,errors,sha}=await session(id);
  const frame=()=>page.evaluate(()=>new Promise(done=>copperQA.game.events.once('postrender',()=>done(true))));
  const still=async label=>{await frame();await page.screenshot({path:join(out,'scene-'+label+'.png')})};
  try{
    await start('forge');
    const data=[],day5=[];
    for(const [name,z] of [['near',1.27],['middle',.78],['far',.32]]){
      await page.evaluate(z=>{const r=copperQA.gs.mapRenderer;r.setMapZoom(z);r.centerOnTile(40,40)},z);
      await still(name);
    }
    await page.evaluate(()=>{const q=copperQA;q.initial=q.serialize(q.store.getState(),0)});
    for(const z of [1.27,.32]){
      await page.evaluate(z=>{
        const q=copperQA;
        q.store.replaceState(q.deserialize(structuredClone(q.initial)));
        q.store.setPaused(true);
        if(!q.store.createTradeRoute(q.draft))throw Error('route');
      },z);
      await frame();
      await page.evaluate(z=>{const r=copperQA.gs.mapRenderer;r.setMapZoom(z);r.centerOnTile(40,40)},z);
      const sequence=[];
      for(let day=0;day<=8;day++){
        if(day)await page.evaluate(()=>copperQA.store.tickDay());
        await frame();
        const {json,visible,diag}=await page.evaluate(()=>{
          const q=copperQA, f=q.gs.mapRenderer.copperForges?.forges[0];
          return {json:JSON.stringify(q.serialize(q.store.getState(),0)),visible:!!f?.glow?.visible,
            diag:[q.store.getCurrentDay(),q.store.getResources().bronze,q.gs.mapRenderer.getMapZoom(),f?.heat]};
        });
        if(id===after && day===5)assert.equal(visible,z>.5,JSON.stringify(diag));
        if(id===after && day===5){
          const flow=await page.evaluate(()=>{
            const s=copperQA.store,details=s.getLastTownProduction().buildingDetails;
            const shrine=s.getBuildings().findIndex(b=>b.defId==='bld_ancestor_shrine');
            return {smithy:details[0].actualOutput.bronze,shrine:details[shrine].actualConsumption.bronze,net:s.getLastCapitalBronzeDelta()};
          });
          assert.deepEqual(flow,{smithy:3,shrine:1,net:2});day5.push({z,visible,...flow});
        }
        sequence.push(hash(json));
        if(day===5)await still('lit-'+z);
      }
      data.push(sequence);
    }
    assert.deepEqual(data[0],data[1]);
    await page.evaluate(()=>{
      const q=copperQA,s=q.store, state=q.deserialize(structuredClone(q.initial));
      const town=state.settlements[0];
      for (let y=20;y<30;y++)for(let x=18;x<30;x++)town.worldMap.tiles[x+80*y]={terrain:'plain',buildable:true};
      for (const [defId,x,y] of [['bld_city_wall',20,24],['bld_house',20,25],['bld_house',24,22]]) {
        const def=q.BUILDINGS.find(d=>d.id===defId);
        town.buildings.push({defId,position:{x,y},tier:def.tier,status:'working',constructionProgress:100,modifiers:[]});
      }
      state.buildings=town.buildings;state.worldMap=town.worldMap;
      s.replaceState(state);s.setPaused(true);
    });
    await frame();
    await page.evaluate(()=>{const r=copperQA.gs.mapRenderer;r.setMapZoom(1.4);r.centerOnTile(22,24)});
    await frame();
    await still('wall');
    const anchor=await page.evaluate(()=>copperQA.gs.mapRenderer.gridToScreenPixel(24.5,22.5));
    await page.mouse.click(anchor.x,anchor.y,{delay:65});await still('wall-house');
    const selected=await page.evaluate(()=>copperQA.gs.buildingPopover.currentInstance?.position);
    if(id===after){
      assert.deepEqual(selected,{x:24,y:22});
      const margin=await page.evaluate(()=>{
        const p=copperQA.gs.buildingPopover;
        const row=p.container.list.find(o=>o.text?.startsWith('物流'));
        return row.y-p.descText.y-p.descText.height;
      });
      assert(margin>0,'overlapping description '+margin);
      console.log('Description to logistics clearance',margin);
    }
    assert.deepEqual(errors,[]);
    evidence.push({id,sha,data,selected,day5,errors});
    console.log(id,'wall',selected,'days',data[0].length);
  }finally{await app.close()}
}
writeFileSync(join(root,'.temp',after,'evidence','compare.json'),JSON.stringify(evidence,null,2));
assert.deepEqual(evidence[0].data,evidence[1].data);
console.log('Identical saves across two builds, two zoom levels and days 0-8.');
