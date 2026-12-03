import { drawCad } from "./cluster_plots.js";
import { labLayout, parkedPose, poseAt, rackSlot, transferPlan } from "./cluster_lab_motion.js?v=chassis";

const ports = ["载体", "GLP-1", "TUDCA", "备用"];
const colors = ["#61dfcf", "#ffad62", "#a8b8ff", "#8698aa"];
const views = { rack: "全机箱", lab: "实验室", top: "俯视", chip: "单片放大" };
const instrumentViews={dosing:"药物输入",monitor:"多芯片监控",effluent:"出液回收"};
const stations = {
  "lab-input":"上样台", "lab-output":"回收台", "lab-arm":"机械臂",
  "lab-rack":"灌流机箱", "lab-imaging":"CMOS × RSI 监控", "lab-fluid":"药物输入",
  "lab-effluent":"出液回收罐",
  "lab-port-1":"L1 载体", "lab-port-2":"L2 GLP-1", "lab-port-3":"L3 TUDCA", "lab-port-4":"L4 备用",
};
const armStages = {
  ready:"待装载", loading:"装载中", loaded:"已在位", running:"回放中",
  finished:"回放完成", unloading:"卸载中", complete:"已回收",
};
const initialArm = () => ({stage:"ready", chip:null, motion:null, pose:null, paused:false, auto:false});
const interval = 2100;
const units = (value, digits = 2) => value == null ? "—" : Number(value).toFixed(digits);

export function mountScene(root, preferences, initialJobs, { api, escape, scenarioName, statusNames, reviewHref }) {
  let jobs = initialJobs, data, renderer, animation, lastAdvance, lastPaint, loadSequence = 0;
  let isPlaying = false, motionTime = 0, controller;
  let arm = initialArm(), armAnimation;
  let gifController, gifUrl;
  const firstJob = jobs.find(job => job.status === "completed") ?? jobs[0];
  preferences.job ??= firstJob?.id ?? "";
  if (!jobs.some(job => job.id === preferences.job)) preferences.job = "";
  root.innerHTML = `
    <section class="panel scene-controls">
      <label class="field scene-job-field">回放任务<select data-scene-job></select></label>
      <div class="scene-views" role="group" aria-label="场景视角">
        ${Object.entries(views).map(([key, label]) => `<button type="button" class="twin-btn" data-scene-action="camera" data-mode="${key}" aria-pressed="false">${label}</button>`).join("")}
      </div>
      <details class="scene-layer-menu">
        <summary class="twin-btn">设备</summary>
        <div class="scene-layers scene-instrument-menu" role="group" aria-label="实验室设备">
          ${Object.entries(instrumentViews).map(([key,label])=>`<button type="button" class="twin-btn" data-scene-action="camera" data-mode="${key}" aria-pressed="false">${label}</button>`).join("")}
        </div>
      </details>
      <button type="button" class="twin-btn scene-cover" data-scene-action="cover" aria-label="检修视图" aria-pressed="false" title="移除顶盖和一侧检修板" disabled>检修</button>
      <details class="scene-layer-menu">
        <summary class="twin-btn">图层</summary>
        <div class="scene-layers" role="group" aria-label="场景图层">
          <label><input type="checkbox" data-scene-layer="liquid" ${preferences.layers.liquid ? "checked" : ""}>液路</label>
          <label><input type="checkbox" data-scene-layer="gas" ${preferences.layers.gas ? "checked" : ""}>气动阀</label>
        </div>
      </details>
    </section>
    <div class="scene-grid">
      <section class="scene-console" aria-label="微流控实验室三维场景">
        <div class="scene-stage">
          <div class="scene-stage-heading"><span>ISL6 R0</span><small data-scene-stage-status>正在读取场景</small></div>
          <div class="scene-marks"></div>
          <div class="scene-stage-footer"><span data-scene-help>拖拽旋转 · 滚轮或双指缩放 · 点击选择</span><span>液路与垂直尺寸放大</span></div>
        </div>
        <div class="scene-transport">
          <div class="scene-playbar">
            <button type="button" class="scene-play" data-scene-action="play" disabled><span aria-hidden="true">▶</span> 播放</button>
            <span class="scene-day" data-scene-day-label aria-live="polite">等待场景数据</span>
            <label class="scene-speed"><span>倍速</span><select data-scene-speed aria-label="播放倍速">
              ${[0.5, 1, 2].map(x => `<option value="${x}" ${x === preferences.rate ? "selected" : ""}>${x}×</option>`).join("")}
            </select></label>
          </div>
          <div class="scene-days" role="group" aria-label="模拟天数" data-scene-days></div>
          <div class="scene-legend" aria-label="液路图例">
            ${ports.map((port, i) => `<span><i style="--port:${colors[i]}"></i>L${i + 1} ${port}${i === 1 ? "（A）" : i === 2 ? "（B）" : ""}</span>`).join("")}
            <span><i style="--port:#ac8cd4"></i>气动阀位</span>
          </div>
          <div class="scene-export">
            <button type="button" class="twin-btn" data-scene-action="export-gif" disabled>生成演示 GIF</button>
            <a class="twin-btn" data-scene-gif download="islet-cluster-lab-demo.gif" hidden>下载 GIF</a>
            <small data-scene-export-status role="status"></small>
          </div>
        </div>
      </section>
      <aside class="panel scene-inspector" aria-label="芯片详情">
        <div class="scene-inspector-head">
          <label class="field">选中芯片<select data-scene-chip aria-label="选中芯片" disabled></select></label>
          <div data-scene-sample class="scene-sample"></div>
        </div>
        <section class="arm-console" aria-label="机械臂控制">
          <div class="arm-heading"><h2>机械臂控制</h2><span data-arm-status aria-live="polite">等待场景</span></div>
          <div class="arm-stations" aria-label="载片工位">
            <span data-arm-station="input">上样台</span><span data-arm-station="rack">灌流机箱</span><span data-arm-station="output">回收台</span>
          </div>
          <p data-arm-step class="small-note">等待选择芯片</p>
          <div class="arm-buttons">
            <button type="button" class="twin-btn primary" data-scene-action="arm-main" disabled>装载卡匣</button>
            <button type="button" class="twin-btn" data-scene-action="arm-extra" disabled>自动演示</button>
          </div>
        </section>
        <div data-scene-details class="scene-inspector-body"><p class="small-note">正在读取芯片记录…</p></div>
        <div data-scene-links class="scene-links"></div>
      </aside>
    </div>
    <details class="progressive scene-capacity-panel"><summary>各组供液分配</summary><div class="scene-capacity" data-scene-banks></div></details>
    <p class="scene-note">供液与回收管中的粒子表示流向和相对流量。回收罐液位为示意。监控屏的影像为仿真素材，RSI 曲线来自所选任务的复核记录。</p>`;

  const find = name => root.querySelector(`[data-scene-${name}]`);
  const stage = root.querySelector(".scene-stage");
  const marks = root.querySelector(".scene-marks");
  const selectJob = find("job"), selectChip = find("chip"), timeline = find("days");
  const playButton = root.querySelector('[data-scene-action="play"]');
  const cameraButtons = [...root.querySelectorAll('[data-scene-action="camera"]')];
  const coverButton = root.querySelector('[data-scene-action="cover"]');
  const exportButton = root.querySelector('[data-scene-action="export-gif"]');
  const downloadGif = find("gif"), exportStatus=find("export-status");
  const layerInputs = [...root.querySelectorAll("[data-scene-layer]")];
  const live = find("stage-status"), help = find("help"), dayLabel = find("day-label");
  const sample = find("sample"), details = find("details"), banks = find("banks"), links = find("links");
  const speed = find("speed");
  const armMain = root.querySelector('[data-scene-action="arm-main"]');
  const armExtra = root.querySelector('[data-scene-action="arm-extra"]');
  const armStatus = root.querySelector("[data-arm-status]");
  const armStep = root.querySelector("[data-arm-step]");
  const armStations = [...root.querySelectorAll("[data-arm-station]")];

  function jobOptions() {
    selectJob.innerHTML = '<option value="">机箱预览 · 当前样本</option>' + jobs.map(job =>
      `<option value="${escape(job.id)}">${escape(job.name)} · ${escape(statusNames[job.status])} · ${escape(job.id)}</option>`).join("");
    selectJob.value = preferences.job;
  }

  function cameraControls() {
    cameraButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.mode === preferences.camera)));
    coverButton.disabled=!renderer || preferences.camera==="chip";
    coverButton.setAttribute("aria-pressed",String(Boolean(preferences.coverOpen)));
  }

  function stop() {
    isPlaying = false;
    cancelAnimationFrame(animation);
    playButton.innerHTML = '<span aria-hidden="true">▶</span> 播放';
  }

  const hasPlayback = () => Boolean(data?.days.length);
  const armLocked = () => !["ready","complete"].includes(arm.stage);
  const armBusy = () => ["loading","running","unloading"].includes(arm.stage);
  const connected = () => ["loaded","running","finished"].includes(arm.stage);
  const canReplay = () => hasPlayback() && Boolean(data.chips.find(chip=>chip.id===arm.chip)?.included);

  function syncArm() {
    const ready=Boolean(data && arm.chip);
    selectJob.disabled=armLocked();
    selectChip.disabled=!ready || armLocked();
    playButton.disabled=!hasPlayback() || armBusy();
    speed.disabled=!hasPlayback();
    exportButton.disabled=!renderer || !hasPlayback() || armLocked() || Boolean(gifController);
    timeline.querySelectorAll("button").forEach(button=>{button.disabled=armBusy();});
    armStatus.textContent=ready ? (arm.paused ? "已暂停" : armStages[arm.stage]) : "等待场景";
    armStatus.dataset.stage=arm.paused?"paused":arm.stage;
    const current = arm.stage==="complete" ? "output" : connected() ? "rack" : arm.stage==="ready" ? "input" : "";
    armStations.forEach(station=>{
      if (station.dataset.armStation===current && ready) station.setAttribute("aria-current","step");
      else station.removeAttribute("aria-current");
    });
    const descriptions = {
      ready: ready ? `${arm.chip} 待装入对应槽位` : "等待选择芯片", loaded:`${arm.chip} 已插入机箱`,
      running:`${arm.chip} · ${dayLabel.textContent}`, finished:`${arm.chip} 在槽位等待抽出`,
      complete:`${arm.chip} 已放回回收台`,
    };
    armStep.textContent=arm.motion ? arm.pose.step : descriptions[arm.stage];
    armMain.disabled=!ready;
    armExtra.hidden=false;
    armExtra.disabled=!ready;
    if (armBusy()) {
      armMain.textContent=arm.paused?"继续流程":"暂停流程";
      armExtra.hidden=true;
    } else if (arm.stage==="ready") {
      armMain.textContent="装载卡匣";
      armExtra.textContent=canReplay()?"自动演示":"自动搬运";
    } else if (arm.stage==="loaded" && canReplay()) {
      armMain.textContent="启动回放";
      armExtra.textContent="卸载卡匣";
    } else {
      armMain.textContent=arm.stage==="complete"?"重置流程":"卸载卡匣";
      armExtra.hidden=true;
    }
  }

  function syncPose() {
    if (arm.chip && arm.pose) renderer?.setLabState(arm.chip,arm.pose,connected());
  }

  function focusLab() {
    if (preferences.camera==="lab") return;
    preferences.camera="lab";
    cameraControls();
    renderer?.setView("lab");
  }

  function resetArm(id) {
    cancelAnimationFrame(armAnimation);
    arm=initialArm();
    if (id) {
      arm.chip=id;
      arm.pose=parkedPose(labLayout.input);
      syncPose();
    }
    syncArm();
  }

  function runArmReplay() {
    if (!canReplay() || arm.stage!=="loaded") return;
    stop();
    arm.stage="running";
    updateDay(data.days[0]);
    syncArm();
    play();
  }

  function finishTransfer(kind) {
    const go=arm.auto;
    arm.motion=null;
    arm.stage=kind==="load"?"loaded":"complete";
    if (kind==="unload") arm.auto=false;
    syncPose();
    syncArm();
    if (go && kind==="load") {
      if (canReplay()) runArmReplay();
      else startTransfer("unload");
    }
  }

  function tickArm(time) {
    if (!arm.motion || arm.paused) return;
    const motion=arm.motion;
    motion.last ??= time;
    const delta=time-motion.last;
    if (delta>=31) {
      motion.elapsed+=Math.min(delta,120);
      motion.last=time;
      const lastStep=arm.pose.step;
      arm.pose=poseAt(motion.plan,motion.elapsed);
      if (arm.pose.done) {
        finishTransfer(motion.kind);
        return;
      }
      syncPose();
      if (arm.pose.step!==lastStep) syncArm();
    }
    armAnimation=requestAnimationFrame(tickArm);
  }

  function startTransfer(kind) {
    const permitted=kind==="load" ? arm.stage==="ready" : ["loaded","finished"].includes(arm.stage);
    if (!permitted) return;
    const chip=data.chips.find(item=>item.id===arm.chip);
    stop();
    focusLab();
    if (kind==="load" && hasPlayback()) updateDay(data.days[0]);
    arm.stage=kind==="load"?"loading":"unloading";
    const plan=transferPlan(kind,rackSlot(chip));
    arm.motion={kind,plan,elapsed:0,last:null};
    arm.pose=poseAt(plan,0);
    syncPose();
    syncArm();
    armAnimation=requestAnimationFrame(tickArm);
  }

  function pauseArm() {
    if (!armBusy() || arm.paused) return;
    arm.paused=true;
    cancelAnimationFrame(armAnimation);
    stop();
    syncArm();
  }

  function resumeArm() {
    arm.paused=false;
    syncArm();
    if (arm.motion) {
      arm.motion.last=null;
      armAnimation=requestAnimationFrame(tickArm);
    } else {
      play();
    }
  }

  function dayName(day) {
    if (day === 0) return "基线";
    if (day > data.washout_start) return "载体洗脱";
    if (day === 1 && data.probe_first_day) return "配方探测";
    return "Mircronet 阀控";
  }

  function updateDetails(selectionChanged = false) {
    const chip = data.chips.find(item => item.id === preferences.chip);
    const day = chip.daily[preferences.day];
    const job = data.job;
    const allocated = chip.allocated_flow;
    const pair = (values, digits) => values ? values.map(value => units(value, digits)).join(" / ") : "—";
    const row = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
    details.innerHTML = `
      <section><dl>${row("机箱槽位",`${escape(chip.bank)} 层 · ${chip.slot} 号`)}
        ${allocated == null ? "" : row(job ? "分配流量" : "预览流量", `${units(allocated, 1)} µL/min`)}
        ${chip.included ? row("扰动配方", escape(data.recipe.name)) : ""}
        ${day?.command ? row("阀控指令 A / B", pair(day.command, 2)) : ""}
        ${day?.exposure ? row("到腔暴露 A / B", pair(day.exposure, 3)) : ""}
        ${day?.outlet ? row("出口", `${escape(day.outlet)}${day.fallback ? " · 质控回退" : ""}`) : ""}</dl>
        ${day?.qc_failed ? '<p class="scene-alert">CMOS 帧质控异常</p>' : ""}
        ${day?.fractions ? `<div class="scene-dose" aria-label="入口占比 ${day.fractions.map((value, i) => `L${i + 1} ${units(value * 100, 1)}%`).join("，")}">
          ${day.fractions.map((value, i) => value > 0 ? `<span style="--share:${value};--port:${colors[i]}"></span>` : "").join("")}
        </div><div class="scene-dose-values">${day.fractions.map((value, i) => `<span>L${i + 1} <b>${units(value * 100, 1)}%</b></span>`).join("")}</div>` : ""}
      </section>`;
    details.hidden = false;

    if (!selectionChanged) return;
    const participation = job ? chip.included ? "任务快照" : "未参与此任务 · 当前样本" : "当前样本";
    sample.innerHTML = `<strong>${escape(chip.sample.name)}</strong><span class="mono">${escape(chip.sample.id)} · ${escape(chip.sample.batch)}</span>
      <span>${escape(scenarioName(chip.sample.scenario))} · ${participation}</span>`;
    const replay = chip.included && job.status === "completed";
    const label = replay ? "查看芯片结果" : chip.included ? "运行证据" : "芯片详情";
    const review = reviewHref(chip.included ? job.id : null, chip.id, replay ? "outcome" : chip.included ? "lineage" : "fluid");
    const create = `#tasks?${new URLSearchParams({new:"1",chip:chip.id})}`;
    links.innerHTML = replay
      ? `<a class="twin-btn primary" href="${review}">${label}</a><a class="twin-btn" href="${create}">用此片新建</a>`
      : `<a class="twin-btn primary" href="${create}">用此片新建</a><a class="twin-btn" href="${review}">${label}</a>`;
  }

  function select(id) {
    if (armLocked() || !data?.chips.some(chip => chip.id === id)) return;
    preferences.chip = id;
    selectChip.value = id;
    marks.querySelectorAll("button[data-mark]").forEach(mark => mark.setAttribute("aria-pressed", String(mark.dataset.mark === id)));
    stage.querySelectorAll("[data-fallback-chip]").forEach(mark => mark.setAttribute("aria-pressed", String(mark.dataset.fallbackChip === id)));
    renderer?.setSelected(id);
    if (arm.chip!==id) resetArm(id);
    if (preferences.camera === "chip") renderer?.setView("chip");
    updateDetails(true);
  }

  function updateDay(value) {
    preferences.day = data.days.includes(value) ? value : null;
    const day = preferences.day;
    dayLabel.textContent = day == null ? (data.job ? "任务暂无逐日输出" : "机箱预览") : `第 ${day} 天 · ${dayName(day)}`;
    timeline.querySelectorAll("[data-day]").forEach(button => button.setAttribute("aria-pressed", String(Number(button.dataset.day) === day)));
    renderer?.setDay(day);
    updateDetails();
    if (arm.stage==="running") syncArm();
  }

  function tick(time) {
    if (!isPlaying) return;
    if (time - lastPaint >= 33) {
      motionTime += (time - lastPaint) / 1000 * preferences.rate;
      lastPaint = time;
      if (time - lastAdvance >= interval / preferences.rate) {
        const next = data.days[data.days.indexOf(preferences.day) + 1];
        if (next == null) {
          stop();
          if (arm.stage==="running") {
            arm.stage="finished";
            syncArm();
            if (arm.auto) startTransfer("unload");
          }
          return;
        }
        updateDay(next);
        lastAdvance = time;
      }
      renderer?.frame(motionTime);
    }
    animation = requestAnimationFrame(tick);
  }

  function play() {
    lastAdvance = lastPaint = performance.now();
    isPlaying = true;
    playButton.innerHTML = '<span aria-hidden="true">Ⅱ</span> 暂停';
    animation = requestAnimationFrame(tick);
  }

  function clearGif() {
    gifController?.abort();
    if (gifUrl) URL.revokeObjectURL(gifUrl);
    gifUrl=undefined;
    downloadGif.hidden=true;
    downloadGif.removeAttribute("href");
  }

  async function exportGif() {
    if (gifController || !renderer || !data?.days.length || armLocked()) return;
    stop();
    clearGif();
    const controller=new AbortController();
    gifController=controller;
    const disabled=[...root.querySelectorAll("button,select,input")].filter(node=>!node.disabled);
    disabled.forEach(node=>{node.disabled=true;});
    exportStatus.textContent="正在准备四个镜头…";
    try {
      const {encodeDemo}=await import("./cluster_demo_gif.js?v=2");
      controller.signal.throwIfAborted();
      const gif=await encodeDemo(renderer,data,progress=>{
        exportStatus.textContent=`正在生成 GIF · ${progress}%`;
      },controller.signal);
      controller.signal.throwIfAborted();
      gifUrl=URL.createObjectURL(gif);
      downloadGif.href=gifUrl;
      downloadGif.hidden=false;
      exportStatus.textContent="已生成 · 960 × 540 · 12.5 秒";
    } catch(error) {
      if (!controller.signal.aborted) exportStatus.textContent=`生成失败：${error.message}`;
    } finally {
      gifController=undefined;
      if (!controller.signal.aborted) {
        disabled.forEach(node=>{node.disabled=false;});
        cameraControls();
        syncArm();
      }
    }
  }

  function fallback() {
    const section = document.createElement("div");
    section.className = "scene-fallback";
    section.innerHTML = [..."ABC"].map(bank => `<div><strong>${bank}</strong>${data.chips.filter(chip => chip.bank === bank).map(chip =>
      `<button type="button" data-fallback-chip="${chip.id}">${chip.id}<canvas width="100" height="36" aria-hidden="true"></canvas></button>`).join("")}</div>`).join("");
    stage.prepend(section);
    section.querySelectorAll("canvas").forEach(canvas => drawCad(canvas, data.geometry, { mini: true, status: "ready" }));
    marks.hidden = true;
    cameraButtons.forEach(button => { button.disabled = true; });
    coverButton.disabled=true;
    layerInputs.forEach(input => { input.disabled = true; });
    help.textContent = "二维备用视图 · 机械臂步骤见右侧";
  }

  async function load() {
    const token = ++loadSequence;
    stop();
    clearGif();
    exportStatus.textContent="";
    controller?.abort();
    controller = new AbortController();
    live.textContent = "正在读取场景";
    playButton.disabled = true;
    speed.disabled = true;
    selectChip.disabled = true;
    cameraButtons.forEach(button => { button.disabled = true; });
    layerInputs.forEach(input => { input.disabled = true; });
    timeline.replaceChildren();
    sample.replaceChildren();
    banks.replaceChildren();
    links.replaceChildren();
    details.innerHTML = '<p class="small-note">正在读取芯片记录…</p>';
    details.hidden = false;
    renderer?.dispose();
    renderer = null;
    data = null;
    resetArm();
    stage.querySelector(".scene-fallback")?.remove();
    marks.replaceChildren();
    marks.hidden = false;
    try {
      const suffix = preferences.job ? `?${new URLSearchParams({ job: preferences.job })}` : "";
      const reply = await api(`/scene${suffix}`, { signal: controller.signal });
      const module = await import("./cluster_scene_renderer.js?v=flow3").catch(() => null);
      if (token !== loadSequence || !root.isConnected) return;
      data = reply;
      if (!data.chips.some(chip => chip.id === preferences.chip))
        preferences.chip = data.chips.find(chip => chip.included)?.id ?? data.chips[0].id;
      selectChip.innerHTML = data.chips.map(chip => `<option value="${chip.id}">${chip.id}${data.job && !chip.included ? " · 未参与" : ""}</option>`).join("");
      selectChip.disabled = false;
      marks.innerHTML = [..."ABC"].map(bank => `<span class="scene-bank-mark" data-mark="${bank}">${bank}</span>`).join("") +
        data.chips.map(chip => `<button type="button" class="scene-chip-mark ${data.job && !chip.included ? "inactive" : ""}" data-mark="${chip.id}" aria-label="选择芯片 ${chip.id}">${chip.id}</button>`).join("") +
        '<span class="scene-callout" data-mark="imaging" hidden>培养腔 · CMOS 观察窗</span><span class="scene-callout" data-mark="valves" hidden>入口气动阀</span>' +
        Object.entries(stations).map(([id,name])=>`<span class="scene-callout lab-station-mark" data-mark="${id}" hidden>${name}</span>`).join("");
      live.textContent = data.job ? `${statusNames[data.job.status]} · ${data.job.chip_ids.length} / 18 片` : "布局预览 · 18 片";
      try {
        if (module) renderer = module.createRackRenderer(stage, marks, data, select, colors);
      } catch {
        stage.querySelector(":scope > canvas")?.remove();
      }
      if (!renderer) fallback();
      else {
        cameraButtons.forEach(button => { button.disabled = false; });
        layerInputs.forEach(input => { input.disabled = false; });
        help.textContent = "拖拽旋转 · 滚轮或双指缩放 · 点击选择";
        renderer.setLayers(preferences.layers);
        renderer.setCover(Boolean(preferences.coverOpen));
      }
      timeline.innerHTML = data.days.map(day => `<button type="button" data-scene-action="day" data-day="${day}" ${day > data.washout_start ? 'class="washout"' : ""} aria-label="第 ${day} 天 ${dayName(day)}">${day}</button>`).join("");
      playButton.disabled = speed.disabled = !data.days.length;
      const bankTitle = data.job ? "任务分配" : "预览分配";
      banks.innerHTML = Object.entries(data.banks).map(([bank, fields]) => `<div class="panel scene-bank-summary">
        <span class="scene-bank-name">${bank}</span><div><strong>${bankTitle} · ${fields.count}/6 片</strong>
        <meter min="0" max="${fields.capacity}" value="${fields.allocated_flow}" aria-label="${bank} 组供液利用量"></meter></div>
        <span class="mono">${units(fields.allocated_flow, 1)} / ${units(fields.capacity, 0)}<small> µL/min</small></span></div>`).join("");
      select(preferences.chip);
      renderer?.setView(preferences.camera);
      cameraControls();
      updateDay(preferences.day ?? data.days[1] ?? data.days[0]);
      syncArm();
      const latest = jobs.find(job => job.id === data.job?.id);
      if (latest && latest.status !== data.job.status && latest.updated > data.job.updated) load();
    } catch (error) {
      if (token !== loadSequence || !root.isConnected) return;
      live.textContent = "场景读取失败";
      details.innerHTML = `<p class="small-note">${escape(error.message)}</p><button class="twin-btn" data-scene-action="reload">重新读取</button>`;
    }
  }

  function handleClick(event) {
    if (gifController) return;
    const mark = event.target.closest("button[data-mark], [data-fallback-chip]");
    if (mark) { select(mark.dataset.mark ?? mark.dataset.fallbackChip); return; }
    const button = event.target.closest("[data-scene-action]");
    if (!button) return;
    switch (button.dataset.sceneAction) {
      case "day":
        if (armBusy()) break;
        stop();
        updateDay(Number(button.dataset.day));
        break;
      case "play":
        if (armBusy()) break;
        if (isPlaying) { stop(); break; }
        if (preferences.day === data.days.at(-1)) updateDay(data.days[0]);
        play();
        break;
      case "arm-main":
        if (armBusy()) {
          if (arm.paused) resumeArm();
          else pauseArm();
        } else if (arm.stage==="ready") startTransfer("load");
        else if (arm.stage==="loaded" && canReplay()) runArmReplay();
        else if (arm.stage==="complete") resetArm(preferences.chip);
        else startTransfer("unload");
        break;
      case "arm-extra":
        if (arm.stage==="ready") {
          arm.auto=true;
          startTransfer("load");
        } else if (arm.stage==="loaded") startTransfer("unload");
        break;
      case "camera":
        preferences.camera = button.dataset.mode;
        button.closest("details")?.removeAttribute("open");
        cameraControls();
        renderer?.setView(preferences.camera);
        break;
      case "export-gif":
        exportGif();
        break;
      case "cover":
        preferences.coverOpen=!preferences.coverOpen;
        cameraControls();
        renderer?.setCover(preferences.coverOpen);
        break;
      case "reload":
        load();
        break;
    }
  }

  function handleChange(event) {
    if (event.target === selectJob) {
      preferences.job = selectJob.value;
      preferences.day = null;
      const selected = jobs.find(job => job.id === preferences.job);
      if (selected && !selected.chip_ids.includes(preferences.chip)) preferences.chip = selected.chip_ids[0];
      load();
    }
    if (event.target === selectChip) select(selectChip.value);
    if (event.target === speed) {
      preferences.rate = Number(speed.value);
      lastAdvance = performance.now();
    }
    const layer = event.target.dataset.sceneLayer;
    if (layer) {
      preferences.layers[layer] = event.target.checked;
      renderer?.setLayers(preferences.layers);
    }
  }

  const visibility = () => {
    if (!document.hidden) return;
    if (armBusy()) pauseArm();
    else stop();
  };
  root.addEventListener("click", handleClick);
  root.addEventListener("change", handleChange);
  document.addEventListener("visibilitychange", visibility);
  jobOptions();
  load();
  return {
    refresh(nextJobs) {
      const optionsChanged = JSON.stringify(jobs.map(job => [job.id, job.status])) !==
        JSON.stringify(nextJobs.map(job => [job.id, job.status]));
      jobs = nextJobs;
      const updated = jobs.find(job => job.id === preferences.job)?.status;
      if (optionsChanged) jobOptions();
      if (updated && data?.job?.status && data.job.status !== updated && !armLocked() && !gifController) load();
    },
    dispose() {
      loadSequence++;
      controller?.abort();
      clearGif();
      stop();
      cancelAnimationFrame(armAnimation);
      renderer?.dispose();
      document.removeEventListener("visibilitychange", visibility);
      root.removeEventListener("click", handleClick);
      root.removeEventListener("change", handleChange);
    },
  };
}
