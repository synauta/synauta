// Render the existing four-tile vector mark as PNG without external assets.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
function crc32(bytes) { let c=0xffffffff; for(const byte of bytes){ c^=byte; for(let i=0;i<8;i++) c=(c>>>1)^((c&1)?0xedb88320:0); } return (c^0xffffffff)>>>0; }
function chunk(type, data) { const t=Buffer.from(type); const n=Buffer.alloc(4); n.writeUInt32BE(data.length); const crc=Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t,data]))); return Buffer.concat([n,t,data,crc]); }
mkdirSync('apps/web/public/icons',{recursive:true});
for (const size of [180,192,512]) {
  const raw=Buffer.alloc(size*(1+size*4));
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) {
    const u=x/size*40-4,v=y/size*40-4;
    const solid=(u>=5&&u<15&&v>=7&&v<17)||(u>=17&&u<27&&v>=15&&v<25);
    const dim=(u>=17&&u<27&&v>=7&&v<13)||(u>=5&&u<15&&v>=19&&v<25);
    const color=solid?[246,251,250]:dim?[145,194,184]:[27,81,74];
    const at=y*(1+size*4)+1+x*4;raw[at]=color[0];raw[at+1]=color[1];raw[at+2]=color[2];raw[at+3]=255;
  }
  const header=Buffer.alloc(13);header.writeUInt32BE(size);header.writeUInt32BE(size,4);header[8]=8;header[9]=6;
  writeFileSync(`apps/web/public/icons/icon-${size}.png`,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]));
}
