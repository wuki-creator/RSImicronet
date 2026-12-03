export const traces = {
  teal: "#087a6c", blue: "#4866b1", gray: "#70838c", orange: "#a16035", purple: "#7161a8",
};

export function drawCad(canvas, design, { mini = false, status = "ready" } = {}) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0,0,w,h);
  const pad = mini ? 5 : 15;
  const scale = Math.min((w-2*pad)/design.size_mm[0], (h-2*pad)/design.size_mm[1]);
  const x = (mm) => (w-design.size_mm[0]*scale)/2 + mm*scale;
  const y = (mm) => (h+design.size_mm[1]*scale)/2 - mm*scale;
  ctx.strokeStyle = mini ? "#43636e" : "#547682";
  ctx.lineWidth = mini ? 1 : 1.5;
  ctx.strokeRect(x(0),y(design.size_mm[1]),design.size_mm[0]*scale,design.size_mm[1]*scale);
  const accent = { ready: "#83c6c3", completed: "#7be2b9", perturb: "#c4b0ff", mircronet: "#ffd092", failed: "#f0aa9a" }[status] || "#9dc6c2";
  ctx.lineWidth = mini ? 1.6 : 2.9;
  ctx.lineJoin = "round";
  for (const [index, line] of design.channels.entries()) {
    ctx.strokeStyle = index === 6 ? "#6a8292" : accent;
    ctx.beginPath();
    line.forEach(([a,b], i) => i ? ctx.lineTo(x(a),y(b)) : ctx.moveTo(x(a),y(b)));
    ctx.stroke();
  }
  const [a,b,r] = design.well;
  ctx.beginPath(); ctx.arc(x(a),y(b),Math.max(mini ? 3.1 : 5,r*scale),0,Math.PI*2);
  ctx.fillStyle = accent; ctx.fill();
  if (!mini) {
    ctx.font = "12px sans-serif";
    ctx.fillStyle = "#daeeeb";
    ctx.fillText("观察腔",x(a)-13,y(b)-13);
    ctx.fillText("出口",x(67),y(b)+22);
    ctx.fillText("旁路",x(54),y(21.5)-8);
  }
}

export function drawHeat(canvas, matrix, max, gray = false) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width, h = canvas.height;
  matrix.forEach((row,y) => row.forEach((value,x) => {
    const f = Math.max(0,Math.min(1,value/max));
    const v = Math.round(f*255);
    ctx.fillStyle = gray ? `rgb(${v},${v},${v})` :
      `rgb(${Math.round(14+202*f*f)},${Math.round(32+200*f)},${Math.round(44+143*f)})`;
    const x0 = Math.floor(x*w/row.length), x1 = Math.floor((x+1)*w/row.length);
    const y0 = Math.floor(y*h/matrix.length), y1 = Math.floor((y+1)*h/matrix.length);
    ctx.fillRect(x0,y0,x1-x0,y1-y0);
  }));
}

export function drawChart(canvas, xs, lines, options) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width < 100) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width*dpr); canvas.height = Math.round(height*dpr);
  const ctx = canvas.getContext("2d"); ctx.scale(dpr,dpr);
  const l = 39, r = width-10, t = 12, b = height-35;
  const x = (v) => l+(r-l)*v/xs.at(-1);
  const y = (v) => b-(b-t)*v/options.yMax;
  ctx.font = '10px "Microsoft YaHei", system-ui';
  if (options.washout != null) {
    ctx.fillStyle = "#edf4f2"; ctx.fillRect(x(options.washout),t,r-x(options.washout),b-t);
    ctx.fillStyle = "#486a64"; ctx.fillText("洗脱",x(options.washout)+3,t+11);
  }
  ctx.textAlign = "right";
  for (let i=0;i<=options.yMax+1e-9;i+=(options.yStep ?? 0.25)) {
    ctx.strokeStyle = "#dce8e6";
    ctx.beginPath(); ctx.moveTo(l,y(i)); ctx.lineTo(r,y(i)); ctx.stroke();
    ctx.fillStyle = "#536b72"; ctx.fillText(String(Number(i.toFixed(2))),l-6,y(i)+3);
  }
  ctx.textAlign = "center";
  for (const tick of options.ticks) ctx.fillText(String(tick),x(tick),b+15);
  ctx.fillText(options.xLabel,(l+r)/2,height-3);
  ctx.save(); ctx.beginPath(); ctx.rect(l-1,t-3,r-l+3,b-t+5); ctx.clip();
  for (const line of lines) {
    ctx.strokeStyle = line.color; ctx.lineWidth = line.thick ?? 1.8; ctx.setLineDash(line.dash ?? []);
    ctx.beginPath();
    line.values.forEach((v,i) => {
      if (i === 0) ctx.moveTo(x(xs[i]),y(v));
      else {
        if (line.step) ctx.lineTo(x(xs[i]),y(line.values[i-1]));
        ctx.lineTo(x(xs[i]),y(v));
      }
    });
    ctx.stroke();
  }
  ctx.restore();
}
