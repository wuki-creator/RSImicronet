const $ = (selector) => document.querySelector(selector);
const chip = $("#chip");
const plot = $("#plot");
const tooltip = $("#chart-tooltip");
const state = { model: null, run: null, view: "calcium", index: 0, timer: null, plotBounds: null };
const font = '"Microsoft YaHei", "PingFang SC", system-ui, sans-serif';
const mono = '"Cascadia Mono", Consolas, monospace';
const signals = {
  calcium: { name: "归一化钙活动", max: 1, marks: [0, .25, .5, .75, 1] },
  insulin: { name: "归一化胰岛素分泌代理", max: 1, marks: [0, .25, .5, .75, 1] },
  glucose: { name: "培养腔葡萄糖（mM）", max: 14, marks: [0, 3.5, 7, 10.5, 14] },
  incretin: { name: "培养腔 GLP-1 输入（归一化）", max: 1, marks: [0, .25, .5, .75, 1] },
};

function set(id, text) { $(id).textContent = text; }
function formatTime(seconds) {
  return [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, "0")).join(":");
}
const fmt = (number, places = 2) => Number(number).toFixed(places);

async function request(path, init) {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error(response.status === 422 ? "请检查目标值和随机种子。" : "后端返回错误，请重试。");
  return response.json();
}

function surface(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  const scale = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  return { ctx, width, height };
}

function path(ctx, coordinates, color, width, dash = []) {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.setLineDash(dash);
  coordinates.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.stroke();
  ctx.setLineDash([]);
}

function box(ctx, x, y, w, h, radius, fill, stroke) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) { ctx.lineWidth = 1; ctx.strokeStyle = stroke; ctx.stroke(); }
}

function write(ctx, value, x, y, color, size, family = font, align = "left") {
  ctx.font = `${size}px ${family}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillText(value, x, y);
}

function dot(ctx, x, y, radius, fill) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function drawChip() {
  const {ctx, width, height} = surface(chip);
  const scale = Math.min((width - 14) / 760, height / 226);
  ctx.translate((width - 760 * scale) / 2, (height - 226 * scale) / 2);
  ctx.scale(scale, scale);
  for (let x = 18; x < 749; x += 12) {
    for (let y = 9; y < 224; y += 12) dot(ctx, x, y, .56, "#2b3f5a");
  }
  const live = state.run?.series.closed;
  const sample = state.index;
  const circuit = state.model?.recipes[live?.action[sample] ?? 0];
  const observed = live?.cmos[sample] ?? .10;
  const shares = circuit?.fractions ?? [1, 0, 0];
  const time = state.run?.time_s[sample] ?? 0;
  box(ctx, 21, 17, 714, 191, 13, "#162a45", "#426086");
  box(ctx, 29, 25, 698, 174, 10, "#11233c", "#263e5b");
  for (const [x, y] of [[43, 40], [712, 40], [43, 185], [712, 185]]) {
    dot(ctx, x, y, 4.8, "#395777");
    dot(ctx, x, y, 2.7, "#172b44");
  }
  const channels = ["低糖载液", "高糖输入", "GLP-1"];
  const colors = ["#78bedc", "#74e2e5", "#c3a4ff"];
  const capYs = [59, 105, 151];
  channels.forEach((name, i) => {
    const y = capYs[i], on = shares[i] > 0.001;
    const ink = on ? colors[i] : "#526b8b";
    box(ctx, 56, y - 12, 104, 24, 6, "#1c3658", "#35557b");
    write(ctx, name, 67, y, on ? "#e6f9ff" : "#b3c5db", 11);
    write(ctx, `${Math.round(shares[i] * 100)}%`, 151, y, ink, 10, mono, "right");
    path(ctx, [[162,y],[266,y],[285,105]], "#08172a", 12);
    path(ctx, [[162,y],[266,y],[285,105]], ink, on ? 3.1 : 1.5);
    box(ctx, 196, y - 8, 32, 16, 5, "#162a43", ink);
    write(ctx, `V${i+1}`, 212, y, ink, 9, mono, "center");
    if (on) {
      const step = (time / 5 + i * 4) % 12;
      for (let p = 0; p < 4; p++) {
        const location = 171 + p * 22 + step;
        if (location < 195 || location > 228) dot(ctx, location, y, 2.25, ink);
      }
    }
  });

  box(ctx, 279, 64, 146, 80, 11, "#193352", "#3e658a");
  const mix = [[286,105],[303,105],[303,84],[325,84],[325,124],[348,124],[348,84],[371,84],[371,124],[394,124],[394,105],[452,105]];
  path(ctx, mix, "#07182a", 12);
  path(ctx, mix, "#6de3e4", 3.25);
  write(ctx, "混合器", 353, 151, "#aac3e1", 10, font, "center");
  dot(ctx, 433 + (time / 5 % 12), 105, 2.4, "#d5ffff");

  box(ctx, 447, 47, 156, 116, 12, "#20506a", "#5697af");
  box(ctx, 455, 55, 140, 100, 9, "#0b2a3e", "#74b5c1");
  path(ctx, [[447,105],[470,105]], "#8ef5ed", 3);
  const cells = Array.from({length: 23}, (_, i) => {
    const angle = i * 2.399963;
    const radius = 30 * Math.sqrt(i / 22);
    return [525 + Math.cos(angle) * radius * 1.29, 105 + Math.sin(angle) * radius * .85];
  });
  cells.forEach(([x, y], i) => {
    const intensity = Math.max(.10, Math.min(.95, observed ** .62 * (.82 + .18*Math.sin(i*1.3+time/30))));
    const halo = ctx.createRadialGradient(x,y,0,x,y,12);
    halo.addColorStop(0, `rgba(94, 255, 183, ${intensity * .55})`);
    halo.addColorStop(1, "rgba(94, 255, 183, 0)");
    dot(ctx, x, y, 12, halo);
    dot(ctx, x, y, 3.8 + (i%3)*.45, `rgba(105, 238, 178, ${intensity})`);
    dot(ctx, x, y, 1.4, `rgba(201, 255, 201, ${intensity})`);
  });
  write(ctx, "胰岛培养腔", 525, 174, "#c3dcf3", 11, font, "center");
  path(ctx, [[603,105],[634,105],[634,136],[693,136]], "#08172a", 10);
  path(ctx, [[603,105],[634,105],[634,136],[693,136]], "#6dc3d8", 2.35);
  write(ctx, "出液", 691, 151, "#a5bfd9", 10, font, "right");
  path(ctx, [[596,61],[627,61],[627,55]], "#74baab", 1.4, [3,3]);
  box(ctx, 628, 39, 74, 31, 6, "#16514f", "#548e84");
  write(ctx, "CMOS", 665, 50, "#c1ffee", 10, mono, "center");
  write(ctx, "模拟影像", 665, 61, "#a8ddd0", 9, font, "center");
  path(ctx, [[665,71],[665,89],[672,89],[672,106]], "#bda5fa", 1.35, [3,3]);
  write(ctx, "DDQN", 681, 108, "#d8c4fd", 10, mono, "center");
  write(ctx, "计量周期占比", 57, 180, "#9ab6d6", 9, font);
}

function drawPlot() {
  const {ctx, width, height} = surface(plot);
  const lineSet = signals[state.view];
  const left = 44, right = width - 13, top = 44, bottom = height - 27;
  const timing = state.model?.timing ?? {duration: 1080, stim: 180, perturbation: 420, washout: 780};
  const x = (time) => left + time / timing.duration * (right - left);
  const y = (value) => bottom - value / lineSet.max * (bottom - top);
  state.plotBounds = {left, right};
  write(ctx, lineSet.name, left, 16, "#556781", 11);
  ctx.fillStyle = "#f5f8fd";
  ctx.fillRect(x(timing.stim), top, x(timing.washout) - x(timing.stim), bottom - top);
  ctx.fillStyle = "#e9f3fa";
  ctx.fillRect(x(timing.washout), top, right - x(timing.washout), bottom - top);

  lineSet.marks.forEach((value) => {
    path(ctx, [[left, y(value)], [right, y(value)]], "#dce5ef", 1);
    write(ctx, String(value), left - 8, y(value), "#5b6b80", 10, mono, "right");
  });
  for (let seconds = 0; seconds <= timing.duration; seconds += 180) {
    write(ctx, `${seconds / 60}`, x(seconds), bottom + 16, "#5b6b80", 10, mono,
      seconds === timing.duration ? "right" : "center");
  }
  for (const [time, caption] of [[timing.stim,"刺激"],[timing.perturbation,"扰动"],[timing.washout,"洗脱"]]) {
    if (caption === "扰动" && state.run?.config.scenario === "nominal") continue;
    path(ctx, [[x(time), top], [x(time), bottom]], "#9bafc8", 1, [3,4]);
    write(ctx, caption, x(time) + 4, 34, "#657993", 10);
  }
  write(ctx, "时间（min）", right, 17, "#5b6b80", 10, font, "right");
  if (!state.run) return;
  const run = state.run, isCalcium = state.view === "calcium";
  const curve = (values) => values.map((value, i) => [x(run.time_s[i]), y(value)]);
  if (isCalcium) path(ctx, curve(run.reference), "#71839b", 1.5, [2,5]);
  path(ctx, curve(run.series.open[state.view]), "#a8612f", 1.85, [5,4]);
  path(ctx, curve(run.series.closed[state.view]), "#275ad4", 2.35);
  const labelX = x(run.time_s[state.index]);
  const labelY = y(run.series.closed[state.view][state.index]);
  path(ctx, [[labelX, top], [labelX, bottom]], "#6788bb", 1);
  dot(ctx, labelX, labelY, 5, "#fff");
  dot(ctx, labelX, labelY, 3.45, "#275ad4");
}

function setIndex(index) {
  if (!state.run) return;
  const run = state.run;
  state.index = Math.max(0, Math.min(run.time_s.length - 1, index));
  $("#timeline").value = state.index;
  const sample = state.index, time = run.time_s[sample], timing = state.model.timing;
  const {closed} = run.series;
  set("#current-time", formatTime(time));
  set("#current-glucose", `${fmt(closed.glucose[sample], 1)} mM`);
  set("#current-cmos", fmt(closed.cmos[sample], 3));
  set("#current-insulin", fmt(closed.insulin[sample], 3));
  set("#time-range", `${formatTime(time)} / ${formatTime(timing.duration)}`);
  const phaseLabel = time < timing.stim ? "基线" : time >= timing.washout ? "洗脱"
    : time >= timing.perturbation && run.config.scenario !== "nominal" ? "刺激 · 扰动中" : "刺激";
  set("#phase", phaseLabel);
  drawChip();
  drawPlot();
}

function stop() {
  window.clearInterval(state.timer);
  state.timer = null;
  set("#play", "▶");
  $("#play").setAttribute("aria-label", "播放仿真");
}

function play() {
  if (!state.run || state.timer) { stop(); return; }
  if (state.index >= state.run.time_s.length - 1) setIndex(0);
  set("#play", "Ⅱ");
  $("#play").setAttribute("aria-label", "暂停仿真");
  state.timer = window.setInterval(() => {
    setIndex(state.index + 1);
    if (state.index >= state.run.time_s.length - 1) stop();
  }, 73);
}

async function runExperiment() {
  stop();
  const runButton = $("#run");
  const status = $("#run-status");
  runButton.disabled = true;
  status.dataset.error = "false";
  status.textContent = "后端正在运行配对仿真…";
  try {
    const body = {
      scenario: $("#scenario").value,
      target: Number($("#target").value),
      seed: Number($("#seed").value),
    };
    state.run = await request("/api/simulate", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
    });
    const {metrics, time_s: timeline} = state.run;
    set("#single-mae", fmt(metrics.stress_mae.closed, 3));
    set("#single-baseline", `固定配方 ${fmt(metrics.stress_mae.open, 3)}`);
    set("#single-band", `${Math.round(metrics.in_band_pct.closed)}%`);
    set("#single-rise", fmt(metrics.calcium_rise.closed, 3));
    set("#single-wash", fmt(metrics.calcium_washout.closed, 3));
    $("#timeline").max = timeline.length - 1;
    for (const selector of ["#timeline", "#play", "#export"]) $(selector).disabled = false;
    setIndex(Math.round(600 / state.model.timing.sample));
    status.textContent = `当前结果 · ${state.model.scenarios[body.scenario].label} · 种子 ${body.seed}`;
  } catch (error) {
    status.dataset.error = "true";
    status.textContent = error instanceof TypeError ? "未连接本地后端。确认服务运行后重试。" : error.message;
  } finally {
    runButton.disabled = false;
  }
}

function download() {
  const run = state.run;
  if (!run) return;
  const columns = ["glucose","incretin","calcium","cmos","insulin","flow","action"];
  const header = ["time_s","target",...["closed","open"].flatMap((key) => columns.map((field) => `${key}_${field}`))];
  const rows = run.time_s.map((time, i) => [time,run.reference[i],
    ...["closed","open"].flatMap((key) => columns.map((field) => run.series[key][field][i]))].join(","));
  const url = URL.createObjectURL(new Blob([header.join(","),"\n",rows.join("\n"),"\n"], {type:"text/csv;charset=utf-8"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = `islet-${run.config.scenario}-${run.config.seed}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

async function showValidation() {
  try {
    const data = await request("/api/validate");
    set("#validation-score", `平均误差 ${fmt(data.mean_closed, 3)} / ${fmt(data.mean_open, 3)}`);
    const rows = data.rows.map((row) => {
      const tr = document.createElement("tr");
      [row.label, fmt(row.closed_mae,3), fmt(row.open_mae,3), `${row.better}/${row.n}`, `${row.direction_pass}/${row.n}`]
        .forEach((value, index) => {
          const td = document.createElement("td");
          td.textContent = value;
          if (index === 1) td.className = row.closed_mae < row.open_mae ? "metric-better" : "metric-worse";
          tr.append(td);
        });
      return tr;
    });
    $("#validation-rows").replaceChildren(...rows);
  } catch {
    set("#validation-score", "验证请求失败。刷新页面重试。");
  }
}

$("#experiment-form").addEventListener("submit", (event) => { event.preventDefault(); runExperiment(); });
$("#scenario").addEventListener("change", (event) => set("#scenario-description", state.model.scenarios[event.target.value].description));
$("#target").addEventListener("input", (event) => set("#target-value", fmt(event.target.value)));
$("#play").addEventListener("click", play);
$("#timeline").addEventListener("input", (event) => { stop(); setIndex(Number(event.target.value)); });
$("#export").addEventListener("click", download);
document.querySelectorAll("[data-signal]").forEach((button) => button.addEventListener("click", () => {
  state.view = button.dataset.signal;
  document.querySelectorAll("[data-signal]").forEach((node) => node.setAttribute("aria-pressed", node === button));
  $("#legend-target").hidden = state.view !== "calcium";
  drawPlot();
}));

function indexAt(event) {
  const {left, right} = state.plotBounds;
  const x = event.clientX - plot.getBoundingClientRect().left;
  return Math.max(0, Math.min(state.run.time_s.length - 1, Math.round(
    (x - left) / (right - left) * (state.run.time_s.length - 1)
  )));
}

plot.addEventListener("pointermove", (event) => {
  if (!state.run) return;
  const idx = indexAt(event), rect = plot.getBoundingClientRect();
  const run = state.run;
  tooltip.textContent = `${formatTime(run.time_s[idx])}\n闭环  ${fmt(run.series.closed[state.view][idx], 3)}\n固定  ${fmt(run.series.open[state.view][idx], 3)}`;
  tooltip.hidden = false;
  tooltip.style.left = `${Math.max(0, Math.min(rect.width - 126, event.clientX - rect.left + 12))}px`;
  tooltip.style.top = "42px";
});
plot.addEventListener("pointerleave", () => { tooltip.hidden = true; });
plot.addEventListener("click", (event) => { if (state.run) { stop(); setIndex(indexAt(event)); } });
plot.addEventListener("keydown", (event) => {
  if (!state.run || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  event.preventDefault();
  stop();
  setIndex(state.index + (event.key === "ArrowLeft" ? -1 : 1));
});
let resizeTimer;
window.addEventListener("resize", () => {
  window.clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { drawChip(); drawPlot(); }, 70);
});

async function init() {
  drawChip();
  drawPlot();
  try {
    state.model = await request("/api/model");
    $("#connection").dataset.state = "ready";
    $("#connection").replaceChildren(document.createElement("i"), "本地后端已连接");
    const options = Object.entries(state.model.scenarios).map(([id, row]) => new Option(row.label, id));
    $("#scenario").replaceChildren(...options);
    $("#scenario").disabled = false;
    set("#scenario-description", state.model.scenarios[$("#scenario").value].description);
    $("#sources").replaceChildren(...state.model.sources.map((source) => {
      const li = document.createElement("li"), a = document.createElement("a");
      a.href = source.url;
      a.textContent = source.name;
      a.target = "_blank";
      a.rel = "noreferrer";
      li.append(a, source.detail);
      return li;
    }));
    const policy = state.model.policy;
    set("#training-summary", `策略在 ${policy.training_episodes.toLocaleString()} 个合成训练回合中学习。部署后每 15 秒在 14 个配方中选择一次。`);
    await Promise.all([runExperiment(), showValidation()]);
  } catch {
    $("#connection").dataset.state = "error";
    $("#connection").replaceChildren(document.createElement("i"), "后端未连接");
    $("#run-status").dataset.error = "true";
    set("#run-status", "连接失败。启动本地服务后刷新页面。");
  }
}

init();
