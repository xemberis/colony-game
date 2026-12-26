/** Deterministic, synthetic sandbox. Used only by the local acceptance build. */
export function fixture(mode) {
  const q=window.copperQA, {store:s,BUILDINGS,generateMap}=q;
  const large=mode==='large', grade=large?4:2;
  const data=structuredClone(s.getState());
  Object.assign(data,{grade,gradeReached:grade,rngSeed:mode==='raid'||large?17:1,currentDay:10,lastEventDay:10,lastPlayerActionDay:10,
    founding:{countryName:'临川',identity:'lord_minor'},tutorialStepId:null,paused:true,worldWariness:0,
    panelCollapsed:{left:true,right:true},relicSites:[],policies:[{id:'pol_metallurgy',adopted:true}],
    seenJitHints:large?[]:['game_start','first_build','first_complete','first_grade','first_policy','first_gold_income','first_rite_income','first_cloth_income','first_bronze_income'],
    populationClasses:{farmer:large?1300:59,worker:large?350:26,soldier:large?10:0,scholar:5}});
  Object.assign(data.resources,{grain:large?9800:1200,wood:530,stone:262,gold:450,cloth:136,tin:0,bronze:0,
    rite:24,hemp:30,people:large?1665:90});
  s.replaceState(data);
  const state=structuredClone(s.getState());
  const size=80;
  for(const [ti,town] of state.settlements.entries()){
    const map=generateMap({width:size,height:size,seed:50165+ti,biome:town.biome});
    const sites=town.buildings=[];
    town.worldMap=map;
    if(!ti){state.worldMap=map;state.buildings=sites}
    else Object.assign(town.localStockpile,{stone:125,grain:320,wood:110,tin:ti===1?65:0,cloth:60,hemp:60});
    const roads=map.roads=Array(size*size).fill(0);
    const occupied=new Set();
    const plot=(x,y,terrain='plain')=>{map.tiles[y*size+x]={terrain,buildable:terrain!=='river'&&terrain!=='mountain'}};
    const build=(what,x,y)=>{
      const def=BUILDINGS.find(d=>d.id==='bld_'+what);
      if(!def)throw Error(what);
      const {width:w,height:h}=def.size;
      for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++){
        const key=i+j*size;
        if(roads[key]||occupied.has(key))throw Error('Overlap '+what+' '+i+' '+j);
        occupied.add(key);plot(i,j,what==='tin_mine'?'hills':'plain');
      }
      sites.push({defId:def.id,position:{x,y},status:'working',tier:def.tier,constructionProgress:100,modifiers:[]});
    };
    const road=(x,y,v=2)=>{plot(x,y);roads[y*size+x]=v};
    // A hand laid river bend. Remove conflicting generated nodes only in the edited area.
    map.resourceNodes=map.resourceNodes.filter(({position:p})=>p.x<18||p.x>61||p.y<18||p.y>62);
    if(large){
      for(let j=0;j<12;j++)for(let i=0;i<12;i++){
        const x=22+i*3,y=22+j*3;
        for(let k=0;k<3;k++){road(x+k,y+2);road(x+2,y+k,1)}
        const bag=['farm','tile_house','mulberry_grove','house','farm','hemp_field','well',ti===1?'tin_mine':'farm','farm','woodcutter','tile_house','bamboo_garden'];
        build(bag[(i+j*5)%bag.length],x,y);
      }
      for(let i=0;i<6;i++)build(i%2?'market':'granary',22+6*i,58);
      continue;
    }
    for(let y=24;y<=55;y++)for(let x=24;x<=56;x++) {
      if(map.tiles[y*size+x].terrain==='river'||(x>=32&&x<=48&&y>=32&&y<=47))plot(x,y);
    }
    for(let y=24;y<=55;y++)for(let x=24;x<=56;x++){
      const middle=45+Math.floor(1.5*Math.sin((x-34)*.27));
      if(y>=middle&&y<=middle+1)plot(x,y,'river');
      if(y===middle+2&&(x%3||x%5===0))plot(x,y,'forest');
      if((x<33||x>47||y<32)&&y<43&&((x*13+y*7)%11)<6)plot(x,y,ti?'hills':'forest');
    }
    for(const y of [34,38,41]) for(let x=31;x<=48;x++)road(x,y,y===41?2:1);
    for(const x of [34,38,41,45]) for(let y=31;y<=43;y++)road(x,y,x===38?2:1);
    if(!ti){
      for(const b of [['smithy',39,39],['granary',35,35],['market',42,35],
        ['manor',39,35],['tile_house',36,39],['ward_arch',39,37],['stone_plaza',40,37],
        ['bamboo_garden',42,39],['house',42,42],['willow_pavilion',39,42],
        ['well',36,42],['house',32,35],['tile_house',32,39],['house',46,36],
        ['bamboo_garden',39,32],['ancestor_shrine',42,31],['farm',46,39],['farm',46,42],
        ['farm',36,32],['farm',32,32],['farm',46,32],['farm',42,28],
        ['manor',36,29],['tile_house',39,29],['woodcutter',31,29]])build(...b);
    }else{
      for(const b of [['tin_mine',39,39],['quarry',39,36],['granary',42,35],['tin_mine',36,39],
        ['market',35,35],['house',42,39],['house',42,42],['house',39,42],['farm',36,42]])build(...b);
    }
  }
  q.draft={name:'矿邑粮锡线',mode:'caravan',fromId:'mining_town',toId:'capital',
    outboundCargo:[{resource:'tin',amount:20},{resource:'stone',amount:15}],returnCargo:[{resource:'grain',amount:30}]};
  s.replaceState(q.deserialize(q.serialize(state,0)));
  if(large)for(let i=0;i<6;i++){
    if(!s.createTradeRoute({...q.draft,name:'山野驿路'+(i+1)}))throw Error('Failed to create pressure route');
  }
  s.setPaused(true);
}
