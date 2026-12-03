import { drawCad, drawChart, drawHeat, traces } from "./cluster_plots.js";
import { mountScene } from "./cluster_scene.js?v=flow3";
import { compoundPicker, renderScreenResults } from "./cluster_screen.js?v=2";

const $ = (id) => document.getElementById(id);
const ACTIVE = ["queued", "perturb", "mircronet", "rsi", "screening"];
const statusNames = { ready: "就绪", queued: "等待执行", perturb: "虚拟细胞推演", mircronet: "阀控仿真", rsi: "逐片 RSI 复核", screening:"配对筛选中", rinse: "旧版液路复核", completed: "已完成", failed: "运行中断" };
const operators = {world:"更新 Perturb",controller:"更新 Mircronet",joint:"双模型联合更新"};
const publicationLabels = {published:"已写入逐片记忆",replay:"原快照重放 · 不发布",used_only:"仅使用冻结版本",failed:"评估异常 · 保留原版本",conflict:"版本冲突 · 保留现行版本"};
const pages = {
  scene: "3D 微流控实验室",
  tasks: "扰动任务",
  results: "实验结果",
  samples: "样本",
};
const reviewTabs = { outcome:"读数", fluid:"流体", rsi:"RSI", lineage:"血缘" };
const state = { data: null, view: "scene", params:new URLSearchParams(), task: null, review: null,
  flowRate: 4, flow: null, flowToken: 0, lineage: null, sampleFilter: "", sceneFilter: "", poll: null,
  scene: { job:null, chip:null, day:null, camera:"lab", coverOpen:false, layers:{liquid:true,gas:true}, rate:1 },
  draft: { name: "胰岛组合扰动", screenName:"胰岛小分子首轮筛选", recipe: "combination", flow: 4, amplitude: 0.9, seed: 261126, rounds:2, chips: new Set(), compounds:new Set() } };
const detailCache = new Map();
let sceneView;
const escape = (value = "") => String(value ?? "").replace(/[&<>"']/g,(char) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
const num = (value, places=2) => Number(value).toFixed(places);
const pct = (value) => `${num(value*100,1)}%`;
const scene = (id) => state.data.scenarios[id] || id;
const readTime = (value) => new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(new Date(value));
const getJob = (id) => state.data.jobs.find((job) => job.id === id);
const screeningForm = () => state.params.get("kind")==="screen" && Boolean(state.data.screen_catalog?.length);
const replayableJobs = () => state.data.jobs.filter(job=>job.kind!=="screen");
const option = (value, text, current) => `<option value="${escape(value)}" ${String(value)===String(current)?"selected":""}>${escape(text)}</option>`;
const badge = (status) => `<span class="status status-${status}"><i class="status-dot"></i>${statusNames[status]}</span>`;
const empty = (text) => `<div class="empty">${escape(text)}</div>`;
const loading = (text) => `<div class="loading">${escape(text)}</div>`;
const chartKey = (entries) => `<div class="chart-key">${entries.map(([name,color])=>`<span style="--series:${color}">${escape(name)}</span>`).join("")}</div>`;
const statPanels = (items) => `<div class="panel metrics">${items.map(([label,value,detail])=>`<div><span>${escape(label)}</span><strong>${escape(value)}</strong><small>${escape(detail)}</small></div>`).join("")}</div>`;

async function api(url="", options={}) {
  const response = await fetch(`/api/cluster${url}`, options.body ? {
    ...options, headers: {"Content-Type":"application/json"}, body: JSON.stringify(options.body),
  } : options);
  const json = await response.json();
  if (!response.ok) {
    let j = json.detail;
    if (Array.isArray(j)) j = j.map((error) => error.msg).join("，");
    throw new Error(typeof j === "string" ? j : `HTTP ${response.status}`);
  }
  return json;
}

async function taskDetail(id) {
  if (detailCache.has(id)) return detailCache.get(id);
  const detail = await api(`/jobs/${id}`);
  if (!ACTIVE.includes(detail.status)) detailCache.set(id,detail);
  return detail;
}

function notice(text, error=false) {
  $("notice").textContent=text; $("notice").hidden=!text; $("notice").dataset.kind=error?"error":"normal";
}

function route(view) {
  if (location.hash===`#${view}`) render();
  else location.hash=view;
}

function selectField(name, id, options) { return `<label class="field">${escape(name)}<select id="${id}">${options}</select></label>`; }

function reviewHref(job, chip, tab = "outcome") {
  return `#results?${new URLSearchParams({job:job || "preview", ...(chip ? {chip} : {}), tab})}`;
}

function sceneHref(job, chip) {
  return `#scene?${new URLSearchParams({job:job || "preview", ...(chip ? {chip} : {})})}`;
}

function sampleRows() {
  const search=state.sampleFilter.trim().toLowerCase();
  const rows=state.data.samples.filter(s=>(!state.sceneFilter || s.scenario===state.sceneFilter) &&
    (!search || [s.id,s.name,s.batch,s.chip].join(" ").toLowerCase().includes(search)));
  $("sample-rows").innerHTML=rows.length?`<div class="table-scroll"><table><thead><tr><th>样本</th><th>来源批次</th><th>损伤场景</th><th>当前芯片</th><th>备注</th></tr></thead><tbody>${rows.map(s=>`<tr><td><strong>${escape(s.name)}</strong><br><small>${escape(s.id)} · ${s.origin==="demo"?"内置模拟":"用户登记"}</small></td><td class="mono">${escape(s.batch)}</td><td>${escape(scene(s.scenario))}</td><td>${s.chip?`<a class="table-button mono" href="${sceneHref(null,s.chip)}" aria-label="在机架查看 ${s.chip}">${s.chip}</a>`:"未分配"}</td><td>${escape(s.note || "—")}</td></tr>`).join("")}</tbody></table></div>`:empty("没有符合条件的样本。");
  $("sample-count").textContent=`显示 ${rows.length} / ${state.data.samples.length} 个样本`;
}

function samples() {
  if (state.params.has("new")) { register(); return; }
  $("page").innerHTML=`<section class="panel panel-pad"><div class="toolbar"><label class="field">搜索样本<input id="sample-search" type="search" placeholder="名称、批次或芯片" value="${escape(state.sampleFilter)}"></label>
  ${selectField("损伤场景","sample-scene",option("","全部",state.sceneFilter)+Object.entries(state.data.scenarios).map(([id,name])=>option(id,name,state.sceneFilter)).join(""))}</div>
  <p id="sample-count" class="small-note"></p><div id="sample-rows"></div></section>`;
  sampleRows();
}

function register() {
  const data=state.data;
  const chips=data.rack.map(chip=>`<option value="${chip.id}" data-sample="${escape(chip.sample.id)}">${chip.id} · 当前 ${escape(chip.sample.name)}</option>`).join("");
  $("page").innerHTML=`<section class="panel panel-pad focused-form">
  <form id="register-form" class="form-stack"><label class="field">样本名称<input name="name" required maxlength="80" placeholder="例如 批次 07 · 胰岛 03"></label><div class="form-pair"><label class="field">来源批次<input name="batch" required maxlength="80" placeholder="例如 SIM-07"></label>${selectField("损伤场景","register-scene",Object.entries(data.scenarios).map(([id,name])=>option(id,name,"reversible")).join(""))}</div>
  ${selectField("分配芯片（可选）","register-chip",option("","暂不分配","")+chips)}<p id="register-binding" class="small-note" aria-live="polite" hidden></p>
  <label class="field">备注（可选）<textarea rows="2" name="note" maxlength="500" placeholder="来源说明或模型假设"></textarea></label><div class="form-actions"><a href="#samples" class="twin-btn">取消</a><button type="submit" class="twin-btn primary">保存样本</button></div></form></section>`;
}

function taskForm(screen) {
  const d=state.draft;
  const chipParam=state.params.get("chip");
  const draftHref=kind=>`#tasks?${new URLSearchParams({new:"1",...(kind ? {kind} : {}),...(chipParam ? {chip:chipParam} : {})})}`;
  const modes=state.data.screen_catalog?.length?`<nav class="task-modes" aria-label="任务类型">
    <a href="${draftHref()}" ${screen?"":'aria-current="page"'}>配方扰动</a>
    <a href="${draftHref("screen")}" ${screen?'aria-current="page"':""}>小分子筛选</a></nav>`:"";
  return `<section class="panel panel-pad focused-form ${screen?"screen-form":""}">${modes}<form id="task-form" class="form-stack">
    <div class="${screen?"":"form-pair"}"><label class="field">任务名称<input id="task-name" required maxlength="80" value="${escape(screen?d.screenName:d.name)}"></label>
    ${screen?"":selectField("扰动配方","task-recipe",state.data.recipes.map(r=>option(r.id,r.name,d.recipe)).join(""))}</div>
    ${screen?compoundPicker(state.data.screen_catalog,d.compounds,escape):""}
    <fieldset class="chip-picker"><legend>选择芯片 <span id="chip-selection-count">${d.chips.size}/18</span></legend>
    <div class="bank-controls"><button type="button" class="twin-btn" data-action="select-bank" data-bank="all">${d.chips.size===18?"清空":"全选"}</button>${[..."ABC"].map(b=>`<button type="button" class="twin-btn" data-action="select-bank" data-bank="${b}">${b} 组</button>`).join("")}</div>
    <div class="select-rack">${[..."ABC"].map(bank=>`<div>${state.data.rack.filter(chip=>chip.bank===bank).map(chip=>`<label title="${escape(chip.sample.name)}"><input type="checkbox" data-select-chip="${chip.id}" ${d.chips.has(chip.id)?"checked":""}>${chip.id}</label>`).join("")}</div>`).join("")}</div></fieldset>
    <details class="progressive task-options" id="task-options"><summary>高级参数 <span id="task-parameters-summary"></span></summary>
      <div class="form-stack"><div class="form-pair"><label class="field">单片目标流量（µL/min）<input type="number" id="task-flow" min="2" max="6" step="0.1" required value="${escape(d.flow)}"></label>${screen?"":selectField("配方档位上限（归一化）","task-amplitude",option(0.45,"0.45 · 中档",d.amplitude)+option(0.9,"0.90 · 高档",d.amplitude))}</div>
      <div class="form-pair"><label class="field">随机种子<input type="number" id="task-seed" min="0" max="2147483647" step="1" required value="${escape(d.seed)}"></label>${!screen&&state.data.rsi_version?selectField("每片 RSI 复核轮数","task-rsi",[0,1,2,3].map(x=>option(x,x?`${x} 轮候选复核`:"0 · 沿用冻结版本",d.rounds)).join("")):""}</div>
      <div><p class="small-note">供液预估（µL/min） · 每组上限 ${state.data.capacity}</p><div class="bank-plan" id="task-bank-plan" aria-label="逐组供液预估"></div></div></div></details>
    <p class="small-note task-limit" id="task-limit" role="status" hidden></p>
    <div class="form-footer"><span class="small-note">${screen?"完成后自动保存到结果":"6 天干预 · 2 天载体洗脱"}</span><div class="form-actions"><a class="twin-btn" href="#tasks">取消</a><button type="submit" class="twin-btn primary" ${screen||state.data.models_available?"":"disabled"}>${screen?"运行筛选":"运行扰动"}</button></div></div></form></section>`;
}

function updateBankPlan() {
  const target = Number(state.draft.flow);
  const capacity = state.data.capacity;
  const valid = Number.isFinite(target) && target >= 2 && target <= 6;
  const limited = [];
  $("task-bank-plan").innerHTML = [..."ABC"].map(bank => {
    const count = [...state.draft.chips].filter(id => id.startsWith(bank)).length;
    const demand = count * target;
    const total = Math.min(capacity, demand);
    if (valid && demand > capacity) limited.push(bank);
    return `<div data-limited="${valid && demand > capacity}"><strong>${bank} 组 · ${count} 片</strong>${(valid && count) ? `每片 ${num(total / count, 1)} · 合计 ${num(total, 1)}` : "—"}${valid && demand > capacity ? " · 限流" : ""}</div>`;
  }).join("");
  const warning = $("task-limit");
  warning.hidden = !limited.length;
  warning.textContent = limited.length ? `${limited.join("、")} 组超过供液上限，将在组内均分。` : "";
  const rsi = !screeningForm() && state.data.rsi_version ? ` · RSI ${state.draft.rounds} 轮` : "";
  $("task-parameters-summary").textContent = `${valid ? num(target,1) + " µL/min/片" : "检查目标流量"}${rsi}`;
}

function taskList() {
  const jobs=state.data.jobs;
  const progress=j=>({mircronet:` · 干预 ${j.step}/6`,rsi:` · 已复核 ${j.step}/${j.chip_ids.length} 片`,screening:` · 已筛 ${j.step}/${j.compound_count} 种`})[j.status] ?? "";
  $("task-list").innerHTML=jobs.length?`<div class="task-cards">${jobs.map(j=>`<button class="job-card" data-action="select-task" data-job="${j.id}" aria-pressed="${state.task===j.id}"><span><strong>${escape(j.name)}</strong>${badge(j.status)}</span><small>${j.id} · ${escape(j.recipe_name)} · ${j.chip_ids.length} 片${progress(j)}</small></button>`).join("")}</div>`:empty("暂无任务");
}

function timeline(events) {
  return `<ol class="timeline">${events.map(event=>`<li><strong>${statusNames[event.stage]}</strong><p>${escape(event.detail)}</p><time datetime="${escape(event.time)}">${readTime(event.time)} CST</time></li>`).join("")}</ol>`;
}

async function showTask() {
  const id=state.task;
  if (!id) { $("task-detail").innerHTML=empty("选择任务查看扰动和阀控阶段。"); return; }
  try {
    const j=await taskDetail(id);
    if (state.view!=="tasks" || state.task!==id || !$("task-detail")) return;
    const finished=j.status==="completed";
    const canRerun=!ACTIVE.includes(j.status)&&!j.snapshot.chips.some(c=>c.rinse);
    $("task-detail").innerHTML=`<section class="panel panel-pad task-summary"><div class="panel-head"><div><h2>${escape(j.name)}</h2><p class="mono">${j.id} · ${escape(j.recipe_name)} · ${j.chip_ids.length} 片</p></div>${badge(j.status)}</div>
      <div class="actions-buttons">
      <a class="twin-btn ${finished?"primary":""}" href="${reviewHref(j.id,null,finished?"outcome":"lineage")}">${finished?"查看结果":"查看运行证据"}</a>
      ${finished&&j.kind!=="screen"?`<a class="twin-btn" href="${sceneHref(j.id,j.chip_ids[0])}">3D 回放</a>`:""}
      </div>
      <details class="progressive" ${finished?"":"open"}><summary>运行记录</summary>${timeline(j.events)}
      ${canRerun?`<button class="twin-btn" data-action="rerun" data-job="${j.id}">按原快照重跑</button>`:""}</details></section>`;
  } catch(error) { if (state.view==="tasks" && state.task===id && $("task-detail")) $("task-detail").innerHTML=empty(error.message); }
}

function tasks() {
  if (state.params.has("new")) {
    const chip=state.params.get("chip");
    if (state.data.rack.some(item=>item.id===chip)) state.draft.chips=new Set([chip]);
    $("page").innerHTML=taskForm(screeningForm());
    updateBankPlan();
    return;
  }
  state.task=getJob(state.task)?.id ?? state.data.jobs[0]?.id ?? null;
  $("page").innerHTML=`<div class="task-split task-board"><section class="panel panel-pad"><div class="panel-head"><h2>任务队列</h2></div><div id="task-list"></div></section><div id="task-detail" aria-live="polite">${loading("正在读取运行记录…")}</div></div>`;
  taskList(); showTask();
}

function scenePage() {
  const job=state.params.get("job");
  const chip=state.params.get("chip");
  const chosenJob=job==="preview"?"":job;
  if (job && state.scene.job!==chosenJob) {
    state.scene.job=chosenJob;
    state.scene.day=null;
  }
  if (chip && state.data.rack.some(item=>item.id===chip)) state.scene.chip=chip;
  if (chip || job) state.scene.camera="lab";
  $("page").innerHTML = '<div id="rack-scene"></div>';
  sceneView = mountScene($("rack-scene"), state.scene, replayableJobs(), { api, escape, scenarioName:scene, statusNames, reviewHref });
}

function fluid(context) {
  const preview = context.job ? "" : `<form id="flow-preview" class="toolbar">
    <label class="field">目标流量（µL/min）<input id="flow-rate" type="number" min="2" max="6" step="0.1" required value="${state.flowRate}"></label>
    <button type="submit" class="twin-btn">更新输运</button></form>`;
  $("review-content").innerHTML=`${preview}<div id="flow-content">${loading("正在读取芯片输运模型…")}</div>`;
  readFlow(context);
}

async function readFlow(context) {
  const target=$("flow-rate");
  if (target && !target.reportValidity()) return;
  if (target) state.flowRate=Number(target.value);
  const token=++state.flowToken;
  const q=new URLSearchParams({chip:context.chip, ...(context.job ? {job:context.job} : {requested:state.flowRate})});
  try {
    const f=await api(`/flow?${q}`);
    if (!reviewIsCurrent(context) || token!==state.flowToken) return;
    state.flow=f;
    $("flow-content").innerHTML=statPanels([["实际模拟流量",num(f.flow,1),`目标 ${f.requested} µL/min · ${f.bank} 组 ${f.bank_count} 片`],["到腔 T90",f.t90_s ?? "—","秒，浓度到达入口的 90%"],["路径压降",num(f.pressure_kpa,3),"kPa · 名义层流"],["退出脉冲 120 秒后",`${num(f.residual_pct,1)}%`,"培养腔示踪剂残留"]])+
      `<div class="flow-grid"><div class="stack"><figure><canvas id="fluid-cad" class="flow-map" width="510" height="184" aria-label="R0 芯片液路中心线"></canvas><figcaption>${f.chip} 液路中心线 · 旁路关闭 · W2 出口</figcaption></figure>
      <figure><canvas id="fluid-heat" class="flow-heat" width="420" height="134" aria-label="矩形主通道速度截面"></canvas><figcaption>主通道 ${f.width_um} × ${f.height_um} µm · 共用颜色范围 0–9.25 mm/s · Re ${num(f.re)}</figcaption></figure></div>
      <figure><div class="panel-head"><div><h2>示踪剂到腔</h2><p>${f.pulse_s/60} 分钟入口脉冲 · L2/L3 等长</p></div></div><canvas id="tracer-chart" class="line-chart" aria-label="入口与培养腔示踪浓度"></canvas>${chartKey([["入口",traces.gray],["培养腔浓度 C/C₀",traces.teal]])}
      <figcaption>供液组限额 ${f.capacity} µL/min。模型使用矩形通道解析流动与混合腔输运。</figcaption></figure></div>`;
    drawCad($("fluid-cad"),f.cad);
    drawHeat($("fluid-heat"),[...f.velocity].reverse(),9.25);
    plotFlow();
  } catch(error) { if (reviewIsCurrent(context)&&token===state.flowToken) $("flow-content").innerHTML=empty(error.message); }
}

function plotFlow() {
  const f=state.flow;
  if (!$("tracer-chart") || !f) return;
  const time=f.time_s.map(t=>t/60);
  drawChart($("tracer-chart"),time,[{values:time.map(t=>t < f.pulse_s/60?1:0),color:traces.gray,dash:[5,4],step:true},
    {values:f.chamber.map(value=>value[0]),color:traces.teal,thick:2.5}],{yMax:1.0,ticks:[0,5,10,15,20,25,30],xLabel:"时间 / min"});
}

async function readRsi(context) {
  if (!state.data.rsi_version) {
    $("review-content").innerHTML=empty("当前服务尚未加载芯片 RSI。");
    return;
  }
  try {
    const data=await api(`/rsi?${new URLSearchParams({chip:context.chip,...(context.job?{job:context.job}:{})})}`);
    if (!reviewIsCurrent(context)) return;
    const p=data.profile;
    const references=(p.sources ?? []).map(key=>state.data.rsi_sources?.[key]).filter(Boolean);
    const profile=`<div class="panel-head"><div><h2>${escape(data.chip)} · ${escape(p.label)}</h2><p>${escape(p.goal)} · ${escape(p.description)}</p></div></div>`;
    const methodology=`<details class="progressive"><summary>复核参数与文献</summary>
      <p class="small-note">更新步长 ${num(p.update_rate,3)} · 复核权重（功能 / 存活 / 暴露 / 影像误差）${p.weights.join(" / ")} · 采纳门限 ${num(p.min_gain,5)}。${p.confidence?`配对收益的单侧 ${pct(p.confidence)} 自举下界须高于零。`:""}</p>
      ${references.length?`<ul class="source-list">${references.map(ref=>`<li><a href="${escape(ref.url)}" target="_blank" rel="noopener">${escape(ref.title)}</a><p>${escape(ref.use)}</p></li>`).join("")}</ul>`:""}</details>`;
    let evidence;
    if (data.status==="registry") {
      evidence=data.contexts.length?`<div class="table-scroll"><table><thead><tr><th>配置编号</th><th>模型版本</th><th>累计候选</th><th>已采纳版本来源</th></tr></thead><tbody>${data.contexts.map(c=>`<tr><td class="mono">${escape(c.context)}</td><td>v${c.version}</td><td>${c.revision}</td><td>${escape(c.source_job ?? "初始权重")}</td></tr>`).join("")}</tbody></table></div>`:empty("这块芯片尚未保存候选复核记录。可在任务页启用 RSI 轮数。");
    } else if (data.status==="legacy") {
      evidence=empty("此任务早于逐片 RSI。可在任务选择器切换到「当前芯片策略」。");
    } else if (data.status!=="completed") {
      evidence=empty(`${statusNames[data.status]}。当前任务冻结版本 v${data.used_version ?? 0}。`);
    } else {
      const accepted=data.rounds.filter(r=>r.accepted).length;
      const audit=data.audit;
      const gain=audit?audit.retained.phase-audit.before.phase:null;
      evidence=statPanels([["本次执行版本",`v${data.used_version}`,data.source_job ?? "初始模型"],
        ["复核后版本",`v${data.retained_version}`,publicationLabels[data.publication]],["采纳候选",`${accepted}/${data.rounds.length}`,`配方 ${data.recipe} · ${num(data.flow,1)} µL/min`],
        ["留出功能差",gain==null?"—":`${gain>=0?"+":""}${num(gain*100,2)} pp`,audit?`留出虚拟样本 ${audit.seeds.length} 个`:`${data.error ?? "沿用冻结版"}`]])+
        (data.rounds.length?`<div class="table-scroll"><table><thead><tr><th>轮次</th><th>提案</th><th>综合分差</th><th>收益下界</th><th>图像 MAE 前 → 后</th><th>洗脱功能 前 → 后</th><th>复核结论</th></tr></thead><tbody>${data.rounds.map(r=>`<tr><td class="mono">${r.round}</td><td>${operators[r.operator]}</td><td class="mono">${r.delta>=0?"+":""}${num(r.delta,5)}</td><td class="mono">${r.lower_gain==null?"—":num(r.lower_gain,5)}</td><td class="mono">${num(r.before.image_mae,4)} → ${num(r.candidate.image_mae,4)}</td><td class="mono">${pct(r.before.phase)} → ${pct(r.candidate.phase)}</td><td><strong class="${r.accepted?"status-pass":""}">${r.accepted?"采纳":"保留原版本"}</strong>${r.reasons.length?`<br><small>${escape(r.reasons.join("、"))}</small>`:""}</td></tr>`).join("")}</tbody></table></div><p class="small-note">训练、发布复核和留出使用不同模拟种子。留出结果不参与候选采纳。</p>`:empty(data.error ?? "本任务沿用已有适配参数。"));
    }
    $("review-content").innerHTML=profile+evidence+methodology;
  } catch(error) { if (reviewIsCurrent(context)) $("review-content").innerHTML=empty(error.message); }
}

function results() {
  const {params, data}=state;
  const requestedTab=params.get("tab");
  const compatibleJobs=["fluid","rsi"].includes(requestedTab)?replayableJobs():data.jobs;
  const previous=compatibleJobs.find(item=>item.id===state.review?.job);
  const job=params.get("job")==="preview" ? null : getJob(params.get("job")) ??
    (previous?.status==="completed"?previous:null) ?? compatibleJobs.find(j=>j.status==="completed") ?? compatibleJobs[0] ?? null;
  const isScreen=job?.kind==="screen";
  const tabs=isScreen?{outcome:"筛选排名",lineage:"血缘"}:reviewTabs;
  const tab=Object.hasOwn(tabs,requestedTab)?requestedTab:"outcome";
  const chips=job?.chip_ids ?? data.rack.map(c=>c.id);
  const desiredChip=params.get("chip") ?? state.review?.chip;
  const chip=chips.includes(desiredChip) ? desiredChip : chips[0];
  const context={job:job?.id ?? null, chip, tab};
  state.review=context;
  state.lineage=null;
  if (!data.jobs.length && tab==="outcome" && !params.has("job")) {
    $("page").innerHTML=`<section class="panel panel-pad"><p>任务完成后，可在这里查看各芯片的读数。</p><div class="actions-buttons"><a class="twin-btn primary" href="#tasks?new=1">新建任务</a></div></section>`;
    return;
  }
  const previewOptions=!job || ["fluid","rsi"].includes(tab) ?
    option("preview",tab==="rsi"?"当前芯片策略":"机架预览",job?.id ?? "preview") : "";
  const jobOptions=data.jobs.map(j=>option(j.id,`${j.name} · ${j.id}${j.status==="completed"?"":` · ${statusNames[j.status]}`}`,job?.id)).join("");
  $("page").innerHTML=`<section class="panel review-panel">
    <div class="review-header"><div class="toolbar ${isScreen&&tab==="outcome"?"screen-toolbar":""}">
      ${selectField("任务","review-job",jobOptions+previewOptions)}
      ${!isScreen||tab==="lineage"?selectField("芯片","review-chip",chips.map(id=>option(id,id,chip)).join("")):""}</div>
      <div class="review-actions">${job?.status==="completed"?
        `${isScreen?"":`<a class="twin-btn" href="${sceneHref(job.id,chip)}">3D 回放</a>`}<a class="twin-btn" href="/api/cluster/jobs/${job.id}/results.csv">下载 CSV</a>`:""}</div>
    </div>
    <nav class="review-tabs" aria-label="结果详情">${Object.entries(tabs).filter(([id])=> job || ["fluid","rsi"].includes(id)).map(([id,label])=>
      `<a href="${reviewHref(context.job,chip,id)}" ${id===tab?'aria-current="page"':""}>${label}</a>`).join("")}</nav>
    <div id="review-content" class="panel-pad">${loading("正在读取任务结果…")}</div></section>`;
  if (tab==="outcome") showResults(context,job);
  if (tab==="fluid") fluid(context);
  if (tab==="rsi") readRsi(context);
  if (tab==="lineage") readLineage(context);
}

function reviewIsCurrent(context) {
  return state.view==="results" && state.review===context;
}

async function showResults(context, job) {
  if (job?.status!=="completed") {
    $("review-content").innerHTML=empty(job?`${statusNames[job.status]}。任务完成后显示${job.kind==="screen"?"筛选排名":"逐片读数"}。`:"选择已完成的任务查看读数。");
    return;
  }
  try {
    const j=await taskDetail(context.job);
    if (!reviewIsCurrent(context)) return;
    if (!j.output) { $("review-content").innerHTML=empty("任务暂无结果。"); return; }
    if (j.kind==="screen") {
      renderScreenResults($("review-content"),j,{escape,scenarioName:scene});
      return;
    }
    const s=j.output.summary;
    $("review-content").innerHTML=`<div class="result-summary">${statPanels([["第一相组均值",pct(s.mean_phase1),`载体对照 ${pct(s.mean_vehicle)}`],["联合判据",`${s.passed}/${s.count}`,"洗脱后双相、存活和质控"],["终点帧异常",s.qc_failed,"模拟 CMOS 质量检查"]])}</div>
      <div id="result-chip-detail"></div><details class="progressive"><summary>比较全部芯片 <span>${s.count} 片</span></summary>
      <div class="table-scroll"><table><thead><tr><th>芯片</th><th>样本编号</th><th>场景</th><th>第一相</th><th>第二相</th><th>较载体差</th><th>联合判据</th></tr></thead><tbody>${j.output.chips.map(c=>
      `<tr class="${context.chip===c.chip?"active-row":""}"><td><a class="table-button mono" href="${reviewHref(j.id,c.chip)}">${c.chip}</a></td><td class="mono">${escape(c.sample)}</td><td>${escape(scene(c.scenario))}</td><td>${pct(c.phase.at(-1)[0])}</td><td>${pct(c.phase.at(-1)[1])}</td><td>${c.delta>=0?"+":""}${num(c.delta*100,1)} 个百分点</td><td class="${c.passed?"status-pass":""}">${c.passed?"通过":"未通过"}</td></tr>`).join("")}</tbody></table></div></details>`;
    showChipResult(j,context.chip);
  } catch(error) { if (reviewIsCurrent(context)) $("review-content").innerHTML=empty(error.message); }
}

function showChipResult(job, chip) {
  const row=job.output.chips.find(c=>c.chip===chip);
  const pre=job.preflight.find(p=>p.chip===row.chip);
  const planned=pre.planned.map(x=>num(x)).join(" / ");
  const start=job.output.washout_start;
  $("result-chip-detail").innerHTML=`<div class="results-grid"><figure><div class="panel-head"><div><h2>${row.chip} 分泌轨迹</h2><p>相对健康参照 · ${escape(scene(row.scenario))}</p></div></div><canvas id="chip-chart" class="line-chart" aria-label="洗脱和载体两相分泌轨迹"></canvas>
    ${chartKey([["阀控第一相",traces.teal],["阀控第二相",traces.blue],["载体第一相",traces.gray]])}</figure>
    <div><div class="panel-head"><div><h2>扰动预测与终点帧</h2><p>归一化荧光 · 统一色标</p></div></div><div class="frames"><figure><canvas class="frame" width="100" height="100" id="chip-baseline" aria-label="扰动前帧"></canvas><figcaption>基线</figcaption></figure>
    <figure><canvas class="frame" width="100" height="100" id="chip-prediction" aria-label="扰动预览帧"></canvas><figcaption>首日扰动预测</figcaption></figure><figure><canvas class="frame" width="100" height="100" id="chip-end" aria-label="洗脱终点帧"></canvas><figcaption>第 8 天洗脱</figcaption></figure></div>
    <p class="small-note">首日预案 A/B ${planned} · 执行指令 ${num(row.actions[0].a)} / ${num(row.actions[0].b)} · 终点 CMOS 质控${row.qc_failed.at(-1)?"异常":"通过"}</p></div></div>
    <details class="progressive"><summary>逐日阀档位与到腔暴露</summary><div class="table-scroll"><table><thead><tr><th>日</th><th>阀控指令 A / B</th><th>L1 / L2 / L3 / L4 占比</th><th>到腔暴露 A / B（归一化 AUC）</th><th>出口与处置</th></tr></thead><tbody>${row.actions.map((a,i)=>`<tr><td>${a.day}</td><td>${num(a.a)} / ${num(a.b)}</td><td>${a.fractions.map(pct).join(" / ")}</td><td>${row.delivered[i].map(v=>num(v,3)).join(" / ")}</td><td>${escape(a.outlet)}${a.bypass==="closed"?" · W1 关闭":""}${a.day>start?" · 载体洗脱":a.qc_fallback?" · 质控回退":""}</td></tr>`).join("")}</tbody></table></div></details>`;
  for (const [id,img] of [["chip-baseline",pre.baseline_frame],["chip-prediction",pre.predicted_frame],["chip-end",row.frame]]) drawHeat($(id),img,0.85);
  plotResult(job);
}

function plotResult(job=detailCache.get(state.review?.job)) {
  const canvas=$("chip-chart"), row=job?.output?.chips.find(c=>c.chip===state.review?.chip);
  if (!canvas||!row) return;
  drawChart(canvas,job.output.days,[{values:row.vehicle.map(v=>v[0]),color:traces.gray,dash:[5,4]},
    {values:row.phase.map(v=>v[1]),color:traces.blue},{values:row.phase.map(v=>v[0]),color:traces.teal,thick:2.5}],
    {yMax:1.25,ticks:[0,2,4,6,8],xLabel:"模拟天数",washout:job.output.washout_start});
}

async function readLineage(context) {
  const {job:id,chip}=context;
  if (!id) {
    $("review-content").innerHTML=empty("选择任务和芯片查看血缘。");
    return;
  }
  try {
    const path=`/jobs/${id}/lineage?${new URLSearchParams({chip})}`;
    const data=await api(path);
    if (!reviewIsCurrent(context)) return;
    const nodes=data.nodes;
    const index=new Map(nodes.map(n=>[n.id,n]));
    state.lineage=index;
    const card=(n)=>`<button class="chain-node" data-action="node" data-node="${n.id}" aria-pressed="false"><strong>${escape(n.title)}</strong><small>${escape(n.parents.length?n.parents.map(p=>index.get(p).title).join(" · "):n.value.id ?? n.value.chip ?? n.value.name ?? n.value.sha256?.slice(0,12))}</small></button>`;
    $("review-content").innerHTML=`<div class="task-split"><div><div class="panel-head"><div><h2>来源与处理链</h2><p>选择节点查看输入或输出。</p></div></div><div class="lineage-roots">${nodes.slice(0,4).map(card).join("")}</div><div class="chain-progress">${nodes.slice(4).map(card).join("")}</div></div>
      <div><div class="panel-head"><h2 id="node-title"></h2><a class="table-button" href="/api/cluster${escape(path)}" target="_blank" rel="noopener">完整 JSON</a></div><pre id="node-data" class="node-data"></pre></div></div>`;
    showNode("task");
  } catch(error) { if (reviewIsCurrent(context)) $("review-content").innerHTML=empty(error.message); }
}

function showNode(id) {
  const node=state.lineage?.get(id);
  if (!node) return;
  $("node-title").textContent=node.title;
  $("node-data").textContent=JSON.stringify(node.value,null,2);
  document.querySelectorAll("[data-node]").forEach(x=>x.setAttribute("aria-pressed",String(x.dataset.node===id)));
}

function render() {
  if (!state.data) return;
  sceneView?.dispose();
  sceneView = null;
  const aliases={overview:"scene",register:"samples?new=1",lineage:"results?tab=lineage",fluid:"results?tab=fluid&job=preview",rsi:"results?tab=rsi"};
  const hash=location.hash.slice(1);
  const target=Object.hasOwn(aliases,hash) ? aliases[hash] : hash;
  if (target!==hash) history.replaceState(null,"",`#${target}`);
  const [view,query]=target.split("?",2);
  const nextView=Object.hasOwn(pages,view)?view:"scene";
  if (nextView!==state.view) notice("");
  state.view=nextView;
  state.params=new URLSearchParams(query);
  document.querySelectorAll("[data-view]").forEach(link=>{
    if (link.dataset.view===state.view) link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  });
  const creating=state.params.has("new");
  const title=creating && view==="tasks" ? (screeningForm()?"新建小分子筛选":"新建扰动任务") : creating && view==="samples" ? "登记虚拟样本" : pages[state.view];
  const actions={
    tasks:'<a class="twin-btn primary" href="#tasks?new=1">新建任务</a>',
    samples:'<a class="twin-btn primary" href="#samples?new=1">登记样本</a>',
  };
  $("page-heading").innerHTML=`<div class="page-head"><div><h1>${title}</h1>${state.view==="scene"?'<p>半透明服务器式机箱 · A / B / C 三层 · 每层 6 片</p>':""}</div>${creating?"":actions[state.view] ?? ""}</div>`;
  ({scene:scenePage,samples,tasks,results}[state.view])();
}

function updateSelection() {
  $("chip-selection-count").textContent=`${state.draft.chips.size}/18`;
  document.querySelectorAll("[data-select-chip]").forEach(input=>{ input.checked=state.draft.chips.has(input.dataset.selectChip); });
  document.querySelector('[data-bank="all"]').textContent=state.draft.chips.size===18?"清空":"全选";
  updateBankPlan();
}

function poll() {
  clearTimeout(state.poll);
  if (!state.data.jobs.some(j=>ACTIVE.includes(j.status))) return;
  state.poll=setTimeout(async()=>{
    try {
      const reviewed=getJob(state.review?.job);
      state.data=await api();
      if (state.view==="tasks" && !state.params.has("new")) { taskList(); showTask(); }
      else if (state.view==="scene") sceneView?.refresh(replayableJobs());
      else if (state.view==="results" && reviewed && getJob(reviewed.id)?.status!==reviewed.status) results();
    } catch(error) { notice(`任务状态更新失败。${error.message}`,true); }
    poll();
  },800);
}

async function startJob(data, path="/jobs") {
  const job=await api(path,{method:"POST",body:data});
  state.task=job.id;
  state.data=await api();
  notice(`已提交 ${job.id} · ${job.chip_ids.length} 块芯片。`);
  route("tasks");
  poll();
}

document.addEventListener("click",async (event)=>{
  const button=event.target.closest("[data-action]");
  if (!button) return;
  const {action,job,bank,node}=button.dataset;
  if (action==="select-task") {
    state.task=job;
    document.querySelectorAll("[data-action=select-task]").forEach(card=>card.setAttribute("aria-pressed",String(card.dataset.job===job)));
    showTask();
    $("task-detail").scrollIntoView({block:"nearest"});
  }
  if (action==="node") showNode(node);
  if (action==="select-bank") {
    const ids=state.data.rack.filter(c=>bank==="all"||c.bank===bank).map(c=>c.id);
    const clear=ids.every(id=>state.draft.chips.has(id));
    ids.forEach(id=>clear?state.draft.chips.delete(id):state.draft.chips.add(id)); updateSelection();
  }
  if (action==="rerun") {
    button.disabled=true;
    try { await startJob(undefined,`/jobs/${job}/rerun`); }
    catch(error) { notice(error.message,true); button.disabled=false; }
  }
});

document.addEventListener("input",(event)=>{
  const target=event.target;
  if (target.id==="sample-search") { state.sampleFilter=target.value; sampleRows(); }
  const field={"task-name":screeningForm()?"screenName":"name","task-flow":"flow","task-seed":"seed","task-recipe":"recipe","task-amplitude":"amplitude","task-rsi":"rounds"}[target.id];
  if (field) state.draft[field]=target.value;
  if (["task-flow","task-rsi"].includes(target.id)) updateBankPlan();
});

document.addEventListener("change",(event)=>{
  const t=event.target;
  if (t.dataset.selectChip) { if (t.checked) state.draft.chips.add(t.dataset.selectChip); else state.draft.chips.delete(t.dataset.selectChip); updateSelection(); }
  if (t.dataset.selectCompound) {
    const id=t.dataset.selectCompound;
    if (t.checked) state.draft.compounds.add(id);
    else state.draft.compounds.delete(id);
    $("compound-count").textContent=`${state.draft.compounds.size} 种已选`;
  }
  if (t.id==="sample-scene") { state.sceneFilter=t.value; sampleRows(); }
  if (t.id==="review-job" || t.id==="review-chip") {
    const job=t.id==="review-job" ? t.value : state.review.job;
    const chip=t.id==="review-chip" ? t.value : state.review.chip;
    route(reviewHref(job,chip,state.review.tab).slice(1));
  }
  if (t.id==="register-chip") {
    const binding=$("register-binding");
    binding.hidden=!t.value;
    binding.textContent=t.value?`登记时会将 ${t.value} 分配给这个样本，历史任务继续使用各自的快照。`:"";
  }
});

document.addEventListener("submit",async (event)=>{
  const form=event.target;
  if (form.id==="flow-preview") { event.preventDefault(); readFlow(state.review); return; }
  if (!["task-form","register-form"].includes(form.id)) return;
  event.preventDefault();
  const submit=form.querySelector("[type=submit]"); submit.disabled=true;
  try {
    if (form.id==="task-form") {
      const d=state.draft;
      if (!d.chips.size) throw new Error("请至少选择一块芯片。");
      const payload={name:$("task-name").value,flow:Number($("task-flow").value),seed:Number($("task-seed").value),
        chips:[...d.chips],request_key:crypto.randomUUID()};
      if (screeningForm()) {
        if (!d.compounds.size) throw new Error("请至少选择一种小分子。");
        await startJob({...payload,compounds:[...d.compounds]},"/screens");
      } else {
        await startJob({...payload,recipe:$("task-recipe").value,amplitude:Number($("task-amplitude").value),
          rsi_rounds:Number($("task-rsi")?.value ?? 0)});
      }
    } else {
      const fields=Object.fromEntries(new FormData(form));
      const binding=$("register-chip");
      const chip=binding.value || null;
      const sample=await api("/samples",{method:"POST",body:{...fields,scenario:$("register-scene").value,chip,
        replaces:binding.selectedOptions[0]?.dataset.sample ?? null}});
      state.data=await api(); state.sampleFilter=sample.id; state.sceneFilter="";
      notice(`样本 ${sample.id} 已登记${chip?`并分配到 ${chip}`:""}。`);
      route("samples");
    }
  } catch(error) { notice(error.message,true); }
  finally { submit.disabled=false; }
});

document.addEventListener("invalid",event=>{
  if (event.target.closest("#task-options")) $("task-options").open=true;
},true);

window.addEventListener("hashchange",()=>{ render(); window.scrollTo(0,0); });
window.addEventListener("resize",()=>{
  if (state.view!=="results") return;
  if (state.review.tab==="fluid") plotFlow();
  if (state.review.tab==="outcome") plotResult();
});

try {
  state.data=await api();
  state.draft.chips=new Set(state.data.rack.map(c=>c.id));
  state.draft.compounds=new Set((state.data.screen_catalog ?? []).flatMap(group=>group.compounds.map(c=>c.id)));
  $("service").dataset.state="ready"; $("service").textContent="本地仿真已连接";
  render(); poll();
} catch(error) {
  $("service").dataset.state="offline"; $("service").textContent="服务不可用";
  $("page").innerHTML=`<section class="panel">${empty(`未能载入集群。${error.message}。请从本地 FastAPI 服务打开工作台。`)}</section>`;
}
