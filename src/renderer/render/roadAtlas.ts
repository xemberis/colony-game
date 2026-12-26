import type Phaser from 'phaser';

// 16 possible joins × two road grades. One shared atlas, independent of map size.
export const ROAD_ATLAS = '__street_stones';
const W = 144, H = 96;
export const ROAD_DIRS = [[1,0],[-1,0],[0,1],[0,-1]] as const;

export function paintRoad(ctx: CanvasRenderingContext2D, mask: number, stone: boolean): void {
  const width = stone ? 15 : 11;
  const arms = ROAD_DIRS.flatMap(([x,y],i) => mask & (1 << i) ? [[24 * (x-y),12 * (x+y)] as const] : []);
  ctx.lineCap = 'butt';
  // Extend half a texel through the join so opposing pieces leave no light seam.
  const fill = (w: number, color: string): void => {
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (const [dx,dy] of arms) {
      ctx.moveTo(0,0);
      ctx.lineTo(dx * 1.02,dy * 1.02);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0,0,w/2,0,2*Math.PI);
    ctx.fill();
  };
  fill(width+3,'rgba(62,43,24,0.26)');
  fill(width,stone?'#8c826d':'#ab8e63');
  fill(width-2,stone?'#b0a78e':'#bea074');
  for (const [dx,dy] of arms) {
    ctx.save();
    ctx.rotate(Math.atan2(dy,dx));
    if (stone) {
      for (let i=0;i<3;i++) {
        ctx.fillStyle = i===1?'rgba(236,216,177,.16)':'rgba(81,69,56,.09)';
        ctx.fillRect(7+i*6.5,-6,6,12);
        ctx.fillStyle='rgba(84,69,52,.45)';
        ctx.fillRect(7+i*6.5,-6,.7,12);
        ctx.fillStyle='rgba(255,239,201,.38)';
        ctx.fillRect(7.7+i*6.5,-6,.6,12);
      }
    } else {
      ctx.fillStyle='rgba(88,55,28,.24)';
      for (const y of [-3,2]) ctx.fillRect(5,y,22,.8);
    }
    ctx.restore();
  }
}

export function ensureRoadAtlas(textures: Phaser.Textures.TextureManager): boolean {
  if (textures?.exists?.(ROAD_ATLAS)) return true;
  const sheet = textures?.createCanvas?.(ROAD_ATLAS,W*8,H*4);
  if (!sheet) return false;
  const ctx = sheet.getContext();
  for (let i=0;i<32;i++){
    const x=i%8*W, y=Math.floor(i/8)*H;
    ctx.save();
    ctx.translate(x+W/2,y+H/2);
    ctx.scale(2,2);
    paintRoad(ctx,i%16,i>=16);
    ctx.restore();
    sheet.add('road-'+i,0,x,y,W,H);
  }
  sheet.refresh();
  return true;
}
