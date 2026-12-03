const el = (id) => document.getElementById(id);
const state = { benchmark: null, trajectory: null };
const labels = {
  healthy: "健康参照", vehicle: "损伤＋载体", amplifier: "急性放大 A", fixed: "冻结策略",
  controller: "仅更新控制器", dual: "固定双模型更新", adaptive: "自适应更新", matched: "等暴露调序",
};
const scenes = { reversible: "可逆功能障碍", persistent: "持续损伤", loss: "活细胞量减少" };
const colors = { healthy: "#66778d", vehicle: "#bb5238", amplifier: "#9b7306", adaptive: "#145bd2", matched: "#317364" };
const pct = (value) => `${(value * 100).toFixed(1)}%`;
const number = (value, digits = 2) => Number(value).toFixed(digits);

async function request(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error(`后端 HTTP ${response.status}`);
  return response.json();
}

function surface(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  return { ctx, width, height };
}

function chart(id, xs, traces, { yMax, xLabel, xTicks, washout }) {
  const { ctx, width, height } = surface(el(id));
  const l = 40, r = width - 13, t = 12, b = height - 38;
  if (r <= l) return;
  const end = xs.at(-1);
  const x = (xValue) => l + xValue / end * (r - l);
  const y = (yValue) => b - yValue / yMax * (b - t);
  ctx.font = '11px "Microsoft YaHei", system-ui';
  if (washout != null) {
    ctx.fillStyle = "#edf3fc";
    ctx.fillRect(x(washout), t, r-x(washout), b-t);
    ctx.fillStyle = "#425771";
    ctx.fillText("洗脱", x(washout)+5, t+13);
  }
  ctx.textAlign = "right";
  for (let tick = 0; tick <= yMax + 1e-9; tick += 0.25) {
    ctx.strokeStyle = "#e0e8f2";
    ctx.beginPath(); ctx.moveTo(l, y(tick)); ctx.lineTo(r, y(tick)); ctx.stroke();
    ctx.fillStyle = "#50617a"; ctx.fillText(String(Number(tick.toFixed(2))), l-6, y(tick)+3);
  }
  ctx.textAlign = "center";
  for (const tick of xTicks) ctx.fillText(String(tick), x(tick), b+17);
  ctx.fillText(xLabel, (l+r)/2, height-4);
  ctx.save();
  ctx.beginPath(); ctx.rect(l-1,t,r-l+2,b-t+1); ctx.clip();
  for (const trace of traces) {
    ctx.strokeStyle = trace.color; ctx.lineWidth = trace.width ?? 2;
    ctx.setLineDash(trace.dash ?? []);
    ctx.beginPath();
    trace.values.forEach((value, i) => i ? ctx.lineTo(x(xs[i]),y(value)) : ctx.moveTo(x(xs[i]),y(value)));
    ctx.stroke();
  }
  ctx.restore();
}

function heat(id, data, max, gray = false) {
  const canvas = el(id);
  const ctx = canvas.getContext("2d");
  const rows = data.length, columns = data[0].length;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const a = Math.max(0, Math.min(1, data[row][column] / max));
      const grayValue = Math.round(a*255);
      ctx.fillStyle = gray ? `rgb(${grayValue} ${grayValue} ${grayValue})`
        : `rgb(${Math.round(9+153*a*a)} ${Math.round(23+207*a)} ${Math.round(47+172*a)})`;
      const x0 = Math.floor(column * canvas.width / columns), x1 = Math.floor((column+1) * canvas.width / columns);
      const y0 = Math.floor(row * canvas.height / rows), y1 = Math.floor((row+1) * canvas.height / rows);
      ctx.fillRect(x0, y0, x1-x0, y1-y0);
    }
  }
}

function camera() {
  if (!state.trajectory) return;
  const output = state.trajectory.arms[el("camera-arm").value];
  const day = Number(el("camera-day").value);
  const raw = el("camera-mode").value === "raw12";
  const images = raw ? output.raw12 : output.frames;
  heat("camera-before", images[0], raw ? 4095 : 0.85, raw);
  heat("camera-after", images[day], raw ? 4095 : 0.85, raw);
  el("camera-day-label").textContent = `第 ${day} 天`;
  el("camera-qc").textContent = output.qc_failed[day] ? "该帧未通过质控" : raw ? "灰度范围 0–4095 DN" : "归一化荧光显示范围 0–0.85";
}

function response() {
  const data = state.trajectory;
  if (!data) return;
  const phase = Number(el("recovery-phase").value);
  const traces = Object.entries(colors).map(([arm, color]) => ({
    color, width: arm === "adaptive" ? 3 : 1.8,
    dash: arm === "healthy" ? [5,4] : arm === "matched" ? [4,3] : [],
    values: data.arms[arm].assay.map((item) => item[phase]),
  }));
  chart("recovery-response", data.days, traces, { yMax: 1.25, xLabel: "实验天数", xTicks: [0,2,4,6,8], washout: 6 });
  const adaptive = data.arms.adaptive;
  el("recovery-endpoint").textContent = `第 8 天自适应组第一相 ${pct(adaptive.assay.at(-1)[0])}，第二相 ${pct(adaptive.assay.at(-1)[1])}，恢复判据${adaptive.pass ? "通过" : "未通过"}。`;
}

function flow() {
  const physics = state.benchmark?.physics;
  if (!physics) return;
  const q = Number(el("recovery-flow").value);
  const item = physics.rows.find((row) => row.flow === q);
  const cross = physics.velocity.mm_s.map((row) => row.map((value) => value*q/4));
  const commonMax = 1.5*Math.max(...physics.velocity.mm_s.flat());
  heat("flow-section", cross, commonMax);
  el("flow-scale").textContent = `${physics.width_um} × ${physics.height_um} µm 截面 · 全部流量统一色标 0–${number(commonMax)} mm/s`;
  const time = physics.trace_time_s.map((value) => value/60);
  chart("flow-tracer", time, [
    { color: "#66778d", values: time.map((minute) => minute < physics.pulse_s/60 ? 1 : 0), dash: [5,4] },
    { color: "#2d8167", values: item.qa_trace_b }, { color: "#145bd2", values: item.qa_trace_a },
  ], { yMax: 1.0, xLabel: "秒级输运 / min", xTicks: [0,5,10,15,20,25,30] });
  el("flow-summary").textContent = `Re ${number(item.reynolds)} · 路径估计压降 ${number(item.drop_pa/1000,3)} kPa · 到腔 T90 ${item.t90} s · 停止入口脉冲 120 s 后残留 ${number(item.residual_120_pct,1)}%。`;
}

function holdout() {
  if (!state.benchmark) return;
  const scenario = state.trajectory?.scenario ?? el("recovery-scene").value;
  const data = state.benchmark;
  el("recovery-holdout-label").textContent = `${scenes[scenario]} · ${data.test_per_scene} 个配对虚拟个体`;
  const rows = data.groups.filter((row) => row.scenario === scenario);
  el("recovery-holdout").replaceChildren(...rows.map((row) => {
    const tr = document.createElement("tr");
    const cells = [labels[row.arm], pct(row.on_phase1), pct(row.wash_phase1), pct(row.wash_phase2), pct(row.viability),
      row.arm === "healthy" ? "参照" : `${row.passed}/${row.n}`];
    cells.forEach((value) => { const cell = tr.insertCell(); cell.textContent = value; });
    return tr;
  }));
  const image = data.imaging.adaptive;
  const adopted = data.updates.adaptive.filter((event) => event.accepted).length;
  el("recovery-model-summary").textContent = `图像预测 MAE ${number(image.mae,4)}，上一帧基线 ${number(image.persistence_mae,4)}。自适应调度采纳 ${adopted}/${data.updates.adaptive.length} 次候选更新。`;
}

async function run() {
  const button = el("recovery-run"), status = el("recovery-status");
  button.disabled = true;
  status.textContent = "正在计算配对轨迹…";
  try {
    const config = { scenario: el("recovery-scene").value, seed: Number(el("recovery-seed").value) };
    state.trajectory = await request("/api/recovery/replay", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(config),
    });
    response(); camera(); holdout();
    heat("prediction-frame", state.trajectory.predictor.mean, 0.85);
    heat("prediction-target", state.trajectory.predictor.observed, 0.85);
    status.textContent = `运行完成 · ${scenes[config.scenario]} · 种子 ${config.seed} · ${number(state.trajectory.flow)} µL/min`;
  } catch (error) {
    status.textContent = `重放失败。${error.message}`;
  } finally {
    button.disabled = false;
  }
}

el("recovery-form").addEventListener("submit", (event) => { event.preventDefault(); run(); });
el("recovery-phase").addEventListener("change", response);
el("recovery-flow").addEventListener("change", flow);
for (const id of ["camera-arm", "camera-mode", "camera-day"]) el(id).addEventListener("input", camera);
window.addEventListener("resize", () => { response(); flow(); });
for (const [arm, color] of Object.entries(colors)) {
  const item = document.createElement("span"), swatch = document.createElement("i");
  swatch.style.setProperty("--trace", color);
  item.append(swatch, labels[arm]);
  el("recovery-legend").append(item);
}

try {
  state.benchmark = await request("/api/recovery");
  flow(); holdout(); await run();
} catch (error) {
  el("recovery-status").textContent = `无法载入基准。${error.message}`;
}
