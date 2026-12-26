/** Add the action times and a caption rail below the original canvas. */
import {join,resolve} from 'node:path';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const id=process.argv[2];
if(!/^[a-z0-9-]+$/.test(id || ''))throw Error('snapshot');
const dir=resolve('.temp',id,'evidence'),output=resolve('artifacts',id);
mkdirSync(output,{recursive:true});
const {marks}=JSON.parse(readFileSync(join(dir,'record.json'),'utf8'));
const at=label=>marks.find(m=>m.label===label).t;
const cues=[
  [0,'王都河岸','一车锡，复一炉铜','邦国录    /    两邑实机演示'],
  [at('lack'),'查看工坊','工人到齐，炉火却熄了。王都的锡已经用完。','矿邑可调    65 锡'],
  [at('plan'),'调配驿车','从山野矿邑运来锡和石，回程带粮。','单程    4 日'],
  [at('load'),'启运当日','驿车已经装货，王都还没有收到锡。','锡 20    石 15'],
  [at('moving'),'驿车在途','工坊仍在等锡。上方的商路栏逐日更新到货预估。','游戏速度    1×'],
  [at('day4')-.1,'第 4 日','锡已经入仓。今天的生产已结算，要等明天开炉。','王都收锡    20'],
  [at('day5')-.1,'第 5 日','炉火重燃。工坊产铜 3，扣除全城消耗后库存增加 2。','耗锡    1'],
  [at('closeup'),'河岸近景','放大看炉口的火星和轻烟，听近处的锻造声。','游戏速度    1×'],
  [at('day8')-.1,'第 8 日','矿邑收到返程粮，驿车装上了下一批锡。','矿邑收粮    30'],
  [at('mine')-.25,'山野矿邑','切到矿邑，看看这趟驿车的出发地。','两邑往返'],
  [at('back')-.25,'返回王都','镜头回到刚才的铜冶坊，炉火仍在。','邦国录    /    实机录制'],
];
const time=s=>{const f=Math.max(0,Math.round(s*100));return '0:'+String(Math.floor(f/6000)).padStart(2,'0')+':'+String(Math.floor(f/100)%60).padStart(2,'0')+'.'+String(f%100).padStart(2,'0')};
const lines=[
  '[Script Info]','ScriptType: v4.00+','PlayResX: 1440','PlayResY: 992','ScaledBorderAndShadow: yes','WrapStyle: 2','',
  '[V4+ Styles]','Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
  'Style: Info,Microsoft YaHei,31,&H00DEEEFB,&H0,&H00000000,&H0,0,0,0,0,100,100,0,0,1,0,0,4,0,0,0,1',
  'Style: Cue,Microsoft YaHei,27,&H008AC9F2,&H0,&H00000000,&H0,1,0,0,0,100,100,1,0,1,0,0,5,0,0,0,1',
  'Style: Side,Microsoft YaHei,22,&H009AC2D2,&H0,&H00000000,&H0,0,0,0,0,100,100,0,0,1,0,0,6,0,0,0,1',
  '','[Events]','Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text'
];
function event(a,b,style,t){lines.push(['Dialogue: 1',time(a),time(b),style,'',0,0,0,'',t].join(','))}
for(const [i,[a,label,body,right]] of cues.entries()){
  const b=cues[i+1]?.[0]??at('end')+1;
  event(a,b,'Cue','{\\pos(108,946)\\fad(85,70)}'+label);
  event(a,b,'Info','{\\pos(222,945)\\fad(85,70)}'+body);
  event(a,b,'Side','{\\pos(1400,946)\\fad(85,70)}'+right);
}
for(const {t,click} of marks.filter(m=>m.click)){
  const [x,y]=click.map(Math.round);
  const pos='{\\pos('+x+','+y+')\\an5\\p1\\bord2\\3c&H69DEFF&\\1a&HFF&\\fad(70,215)\\fscx60\\fscy60\\t(0,500,\\fscx135\\fscy135)}';
  event(t-.26,t+.29,'Cue',pos+'m 18 0 b 28 0 36 8 36 18 36 28 28 36 18 36 8 36 0 28 0 18 0 8 8 0 18 0');
}
writeFileSync(join(dir,'chapters.ass'),lines.join('\n')+'\n');
const filters=['fps=30','pad=1440:992:0:0:0x201914','drawbox=x=0:y=900:w=iw:h=2:color=0x9F7746:t=fill',
  'drawbox=x=191:y=927:w=2:h=38:color=0x7A5C39:t=fill','ass=chapters.ass'].join(',');
execFileSync(process.env.FFMPEG||'ffmpeg',['-y','-hide_banner','-nostats','-i','source.webm','-vf',filters,'-c:v','libx264','-threads','4','-preset','fast','-crf','17','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k','-movflags','+faststart',join(output,'一车锡，复一炉铜.mp4')],{cwd:dir,stdio:'inherit'});
