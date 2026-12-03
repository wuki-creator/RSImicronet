const cyan="#56e4cb", ink="#dbeef5", muted="#87a9bb";
const colorRamp=[[8,17,45],[24,53,112],[25,115,154],[36,186,171],[175,234,133],[252,242,175]];
const font='"Microsoft YaHei UI", "Microsoft YaHei", sans-serif';

function samplesFor(data,selected) {
  return [..."ABC"].flatMap(bank=>{
    const candidates=data.chips.filter(c=>c.bank===bank);
    const priority=c=>4*(c.id===selected)+2*(c.rsi?.rounds?.some(r=>r.accepted) ?? false)+Number(c.included);
    return candidates.sort((a,b)=>priority(b)-priority(a)).slice(0,2);
  });
}

function sourceFrame(chip,day) {
  const {baseline,predicted,endpoint}=chip.imaging ?? {};
  if (day>=8 && endpoint) return [endpoint,endpoint,0,"终点"];
  if (day===0 && baseline) return [baseline,baseline,0,"基线"];
  if (day===1 && predicted) return [predicted,predicted,0,"首日预测"];
  if (predicted && endpoint) return [predicted,endpoint,Math.min(1,Math.max(0,(day-1)/7)),"插值示意"];
  return [baseline,baseline,0,baseline?"基线快照":"预览示意"];
}

export function makeLabMonitor(data) {
  const canvas=document.createElement("canvas");
  canvas.width=960;
  canvas.height=530;
  const ctx=canvas.getContext("2d");
  const tile=document.createElement("canvas");
  tile.width=tile.height=20;
  const tileCtx=tile.getContext("2d");
  const image=tileCtx.createImageData(20,20);
  let key;

  function preview(chip,x,y) {
    const k=chip.slot+.6*chip.bank.charCodeAt(0);
    const dx=(x-9.5-.9*Math.sin(k))/9.5, dy=(y-10-.8*Math.cos(2*k))/9.5;
    return Math.max(0,1-1.45*(dx*dx+dy*dy))*(.45+.15*Math.sin(x*.76+y*.62+k));
  }

  function drawFrame(chip,day,x,y) {
    const [from,to,blend,label]=sourceFrame(chip,day);
    for(let j=0;j<20;j++) for(let i=0;i<20;i++) {
      const a=from?.[j]?.[i] ?? preview(chip,i,j);
      const b=to?.[j]?.[i] ?? a;
      const weight=Math.min(4.999,Math.max(0,(a+(b-a)*blend)*8));
      const index=Math.floor(weight), mix=weight-index, pixel=(j*20+i)*4;
      for(let c=0;c<3;c++) image.data[pixel+c]=colorRamp[index][c]+(colorRamp[index+1][c]-colorRamp[index][c])*mix;
      image.data[pixel+3]=255;
    }
    tileCtx.putImageData(image,0,0);
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(tile,x,y,118,118);
    ctx.imageSmoothingEnabled=true;
    ctx.strokeStyle="#2c5469";
    ctx.strokeRect(x+.5,y+.5,117,117);
    return label;
  }

  function plot(values,x,y,w,h,marker,seriesColor,includeZero=false) {
    ctx.strokeStyle="#264356";
    ctx.lineWidth=1;
    for (let i=0;i<3;i++) {
      ctx.beginPath(); ctx.moveTo(x,y+i*h/2); ctx.lineTo(x+w,y+i*h/2); ctx.stroke();
    }
    if (!values.length) {
      ctx.fillStyle=muted;
      ctx.font=`15px ${font}`;
      ctx.fillText("暂无记录",x+4,y+22);
      return;
    }
    const lo=includeZero?Math.min(0,...values):0;
    const hi=includeZero?Math.max(0,...values):Math.max(1,...values);
    const span=Math.max(hi-lo,.001);
    const point=(v,i)=>[x+i*w/Math.max(values.length-1,1), y+h-(v-lo)*h/span];
    ctx.strokeStyle=seriesColor;
    ctx.lineWidth=2.5;
    ctx.beginPath();
    values.forEach((v,i)=>i?ctx.lineTo(...point(v,i)):ctx.moveTo(...point(v,i)));
    ctx.stroke();
    values.forEach((v,i)=>{
      ctx.fillStyle=i===marker?"#f4e0a0":seriesColor;
      ctx.beginPath(); ctx.arc(...point(v,i),i===marker?4:2.4,0,2*Math.PI); ctx.fill();
    });
  }

  function draw(day,selected) {
    const next=`${day}:${selected}`;
    if (next===key) return false;
    key=next;
    const panels=samplesFor(data,selected);
    ctx.fillStyle="#071623"; ctx.fillRect(0,0,960,530);
    ctx.fillStyle=cyan; ctx.font=`700 20px ${font}`; ctx.fillText("ISLET FLOW LAB  /  CMOS × RSI",24,35);
    ctx.fillStyle=ink; ctx.font=`700 28px ${font}`; ctx.fillText("多芯片影像与自进化监测",24,73);
    ctx.textAlign="right"; ctx.fillStyle=muted; ctx.font=`18px ${font}`;
    ctx.fillText(day==null?"布局预览":`虚拟灌流  D${String(day).padStart(2,"0")}`,936,69);
    ctx.textAlign="left";
    panels.forEach((chip,index)=>{
      const x=24+(index%3)*309, y=94+Math.floor(index/3)*198;
      const rounds=chip.rsi?.rounds ?? [];
      ctx.fillStyle="#0d2333"; ctx.fillRect(x,y,294,185);
      ctx.strokeStyle=chip.id===selected?cyan:"#274959"; ctx.lineWidth=1.2; ctx.strokeRect(x+.5,y+.5,293,184);
      ctx.fillStyle=ink; ctx.font='700 21px Consolas, monospace'; ctx.fillText(chip.id,x+12,y+28);
      const label=drawFrame(chip,day,x+12,y+41);
      ctx.fillStyle=muted; ctx.font=`14px ${font}`; ctx.fillText(label,x+12,y+177);
      const phase=(data.days ?? []).map(d=>chip.daily[d]?.phase?.[0]).filter(Number.isFinite);
      ctx.fillText("第一相 · D0–D8",x+145,y+29);
      plot(phase,x+146,y+41,129,40,data.days.indexOf(day),cyan);
      ctx.fillStyle=muted; ctx.fillText("RSI · 每轮收益 ΔJ",x+145,y+103);
      plot(rounds.length?[0,...rounds.map(r=>r.delta)]:[],x+146,y+113,129,38,rounds.length,"#e5b680",true);
      const v=chip.rsi?.used_version, retained=chip.rsi?.retained_version;
      ctx.fillStyle=ink;
      ctx.fillText(v!=null?`v${v}${retained!=null?` → v${retained}`:""} · ${rounds.filter(r=>r.accepted).length}/${rounds.length} 通过`:"无版本记录",x+145,y+175);
    });
    ctx.font=`15px ${font}`;ctx.fillStyle=muted;
    ctx.fillText("影像为仿真素材 · RSI 曲线来自所选任务的复核记录",24,507);
    return true;
  }
  return {canvas,draw};
}
