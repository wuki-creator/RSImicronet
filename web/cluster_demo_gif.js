import { GIFEncoder, applyPalette, quantize } from "./vendor/gifenc-1.0.3/gifenc.esm.js";

const width=960, height=540;
const delay=120, framesPerShot=26;
const shots=[
  {view:"lab",title:"18 片微流控芯片集群",tag:"总览",note:"半透明机箱 · A / B / C 三层 · 每层 6 片",days:[1,2]},
  {view:"dosing",title:"药物输入与集群供液",tag:"进液",note:"L1 载体 / L2 GLP-1 / L3 TUDCA / L4 备用 → 混液歧管 → 集群",days:[1,3]},
  {view:"monitor",title:"六片芯片的 CMOS × RSI 监控",tag:"监测",note:"影像为仿真素材 · RSI 曲线来自任务复核记录",days:[1,5,8]},
  {view:"effluent",title:"芯片流出液分组回收",tag:"出液",note:"W2 出液口 → A / B / C 三路回收罐 · 液位为相对示意",days:[7,8]},
];
const total=shots.length*framesPerShot;
const defer=()=>new Promise(resolve=>setTimeout(resolve,0));
const font='"Microsoft YaHei UI","Microsoft YaHei",sans-serif';

export async function encodeDemo(renderer,data,onProgress,signal) {
  const canvas=document.createElement("canvas");
  canvas.width=width;
  canvas.height=height;
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  const paletteCanvas=document.createElement("canvas");
  paletteCanvas.width=120;
  paletteCanvas.height=68;
  const sampleCtx=paletteCanvas.getContext("2d",{willReadFrequently:true});
  const background=ctx.createRadialGradient(width*.52,height*.45,30,width*.5,height*.48,width*.65);
  background.addColorStop(0,"#203e53");
  background.addColorStop(1,"#07131f");
  const capture=renderer.capture(width,height);

  function render(index) {
    const shot=shots[Math.floor(index/framesPerShot)];
    const step=Math.floor((index%framesPerShot)/framesPerShot*shot.days.length);
    const desired=shot.days[step];
    const day=data.days.includes(desired)?desired:data.days[0];
    ctx.fillStyle=background;
    ctx.fillRect(0,0,width,height);
    capture.render(ctx,shot.view,index*delay/1000,day);
    ctx.fillStyle="#091724e8";
    ctx.fillRect(0,0,width,67);
    ctx.fillRect(0,height-48,width,48);
    ctx.fillStyle="#61dfcf";
    ctx.font='700 12px Consolas, monospace';
    ctx.fillText("ISLET FLOW LAB  /  VIRTUAL MICROFLUIDICS",22,22);
    ctx.fillStyle="#e9f5fa";
    ctx.font=`700 22px ${font}`;
    ctx.fillText(shot.title,22,51);
    ctx.textAlign="right";
    ctx.font=`650 15px ${font}`;
    ctx.fillStyle="#9fdccf";
    ctx.fillText(shot.tag,938,25);
    ctx.fillStyle="#b1c8db";
    ctx.font='12px Consolas, monospace';
    ctx.fillText(`${data.job?.id ?? "PREVIEW"}  /  D${String(day).padStart(2,"0")}`,938,48);
    ctx.textAlign="left";
    ctx.fillStyle="#c1d8df";
    ctx.font=`13px ${font}`;
    ctx.fillText(shot.note,22,height-20);
    shots.forEach((_,i)=>{
      ctx.fillStyle=i===Math.floor(index/framesPerShot)?"#61dfcf":"#344d60";
      ctx.fillRect(818+i*30,height-25,25,4);
    });
  }

  try {
    const sample=new Uint8Array(4*120*68*shots.length);
    shots.forEach((_,i)=>{
      signal.throwIfAborted();
      render(i*framesPerShot+10);
      sampleCtx.drawImage(canvas,0,0,120,68);
      sample.set(sampleCtx.getImageData(0,0,120,68).data,i*120*68*4);
    });
    const palette=quantize(sample,240,{format:"rgb444"});
    const encoder=GIFEncoder();
    for(let i=0;i<total;i++){
      signal.throwIfAborted();
      render(i);
      const rgba=ctx.getImageData(0,0,width,height).data;
      const indexed=applyPalette(rgba,palette,"rgb444");
      encoder.writeFrame(indexed,width,height,{...(i===0?{palette,repeat:0}:{}),delay});
      if (i%4===0) {
        onProgress(Math.round((i+1)/total*100));
        await defer();
      }
    }
    encoder.finish();
    return new Blob([encoder.bytes()],{type:"image/gif"});
  } finally {
    capture.close();
  }
}
