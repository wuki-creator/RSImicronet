const percentage = value => value == null ? "—" : `${(value * 100).toFixed(1)}%`;
const difference = value => value == null ? "—" : `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)} pp`;

export function compoundPicker(catalog, selected, escape) {
  return `<fieldset class="chip-picker compound-picker"><legend>小分子目录 <span id="compound-count">${selected.size} 种已选</span></legend>
    <p class="small-note">药厂为虚拟厂牌。每种入选小分子分别与同批样本的载体对照比较。</p>
    <div class="supplier-grid">${catalog.map(group=>`<section><h2>${escape(group.name)}</h2><p>${escape(group.focus)}</p>
      ${group.compounds.map(item=>`<label class="compound-option"><input type="checkbox" data-select-compound="${item.id}" ${selected.has(item.id)?"checked":""}>
      <span><strong>${escape(item.name)}</strong><small>${escape(item.mechanism)}</small></span></label>`).join("")}</section>`).join("")}</div>
    <p class="small-note">固定归一化暴露档位 · 6 天干预、2 天载体洗脱</p></fieldset>`;
}

export function renderScreenResults(root, run, { escape, scenarioName }) {
  const { candidates, summary } = run.output;
  const { compounds, design, engine } = run.snapshot;
  const source = new Map(compounds.map(item=>[item.id,item]));
  const status = c => c.shortlisted ? "进入复核" : c.n < design.shortlist.min_pairs ? "有效配对不足" : "未过复核门槛";
  const conditions = {conservative:"偏低",nominal:"基准",optimistic:"偏高"};
  root.innerHTML = `<div class="screen-result-head">
    <div><h2>小分子筛选排名</h2><p>${summary.count} 种化合物 · 每种 ${summary.chip_count} 组虚拟样本配对</p></div>
    <div class="screen-count"><strong>${summary.shortlisted} / ${summary.count}</strong><span>进入复核</span></div></div>
    <p class="small-note screen-explanation">以第 ${design.treatment_days + design.washout_days} 天洗脱终点判定。数值来自虚拟胰岛与机制假设，用于安排后续验证。pp 为百分点。</p>
    <div class="table-scroll"><table class="screen-ranking"><thead><tr><th>排名 / 化合物</th><th>第一相改善<br><small>三档中最小值</small></th><th>第二相改善<br><small>三档中最小值</small></th><th>联合达标<br><small>化合物 / 载体</small></th><th>复核状态</th></tr></thead>
    <tbody>${candidates.map((c,i)=>`<tr data-candidate-row="${c.id}"><td><button type="button" class="table-button" data-candidate="${c.id}" aria-pressed="false">${i+1} · ${escape(source.get(c.id).name)}</button><br><small>${escape(source.get(c.id).supplier)}</small></td>
    <td class="mono">${difference(c.worst.phase1)}</td><td class="mono">${difference(c.worst.phase2)}</td><td>${c.n ? `${c.joint_count}/${c.n} · ${c.vehicle_joint_count}/${c.n}` : "—"}</td>
    <td class="${c.shortlisted ? "status-pass" : ""}">${status(c)}</td></tr>`).join("")}</tbody></table></div>
    <div data-candidate-detail></div>
    <details class="progressive"><summary>筛选规则与模型假设</summary>
      <p class="small-note">在同一虚拟样本和等效流量上做单药与载体配对。干预 ${design.treatment_days} 天后洗脱 ${design.washout_days} 天，去除急性促分泌输入。基线或终点 CMOS 帧质控异常的配对排除。</p>
      <p class="small-note">进入复核须至少有 ${design.shortlist.min_pairs} 个有效配对。在三档机制强度下，第一相均值较载体至少提高 ${difference(design.shortlist.min_phase1_delta)}，第二相均值改善且有效活细胞比例降幅不超过 ${difference(design.shortlist.max_viability_loss)}。</p>
      <p class="small-note">联合达标按原胰岛模型门槛评估。终点双相分别达到健康参照的 ${percentage(design.joint.phase_vs_healthy)}，有效活细胞比例达到参照的 ${percentage(design.joint.viability_vs_healthy)}，且第一相绝对值较自身基线提高超过 ${difference(design.joint.min_phase1_gain_baseline)}。</p>
      <p class="small-note">${escape(engine)} · 机制强度使用未按药物数据校准的假设。化合物共用输运模型和归一化档位，三档敏感性结果反映假设变化。</p></details>`;

  const detail = root.querySelector("[data-candidate-detail]");
  function select(id) {
    const candidate = candidates.find(c=>c.id===id);
    if (!candidate) return;
    const item = source.get(id);
    const byScenario = new Map();
    for (const row of candidate.rows) {
      if (!byScenario.has(row.scenario)) byScenario.set(row.scenario,{valid:0,joint:0});
      const group = byScenario.get(row.scenario);
      if (row.valid) group.valid++;
      if (row.joint) group.joint++;
    }
    const breakdown = [...byScenario].map(([scenario, counts])=>
      `${escape(scenarioName(scenario))} ${counts.valid ? `${counts.joint}/${counts.valid}` : "无有效配对"}`).join(" · ");
    root.querySelectorAll("[data-candidate]").forEach(button=>{
      const active=button.dataset.candidate===id;
      button.setAttribute("aria-pressed",String(active));
      button.closest("tr").classList.toggle("active-row",active);
    });
    detail.innerHTML=`<section class="screen-candidate">
      <div class="panel-head"><div><h3>${escape(item.name)}</h3><p>${escape(item.supplier)} · ${escape(item.mechanism)}</p></div><span>${candidate.n}/${candidate.rows.length} 有效配对</span></div>
      <p class="small-note">各场景联合达标 · ${breakdown}</p>
      <p class="small-note">${escape(item.evidence)} <a class="table-button" href="${escape(item.source)}" target="_blank" rel="noopener">原始研究</a></p>
      <div class="table-scroll"><table><thead><tr><th>机制假设强度</th><th>第一相差</th><th>第二相差</th><th>有效活细胞比例差</th></tr></thead>
        <tbody>${Object.entries(candidate.sensitivity).map(([key,data])=>`<tr><td>${conditions[key]} · ${design.sensitivity[key]}×</td><td>${difference(data.phase1)}</td><td>${difference(data.phase2)}</td><td>${difference(data.viability)}</td></tr>`).join("")}</tbody></table></div>
      <details class="progressive"><summary>逐芯片终点与对照</summary><div class="table-scroll"><table><thead><tr><th>芯片 / 场景</th><th>第一相<br><small>化合物 / 载体</small></th><th>第二相<br><small>化合物 / 载体</small></th><th>有效活细胞<br><small>化合物 / 载体</small></th><th>联合达标</th></tr></thead>
        <tbody>${candidate.rows.map(row=>`<tr><td>${escape(row.chip)} · ${escape(scenarioName(row.scenario))}</td>${row.valid?
          `<td>${percentage(row.phase1)} / ${percentage(row.vehicle_phase1)}</td><td>${percentage(row.phase2)} / ${percentage(row.vehicle_phase2)}</td><td>${percentage(row.viability)} / ${percentage(row.vehicle_viability)}</td><td>${row.joint?"达标":"未达标"}</td>`:'<td colspan="4">质控排除</td>'}</tr>`).join("")}</tbody></table></div></details></section>`;
  }
  root.querySelectorAll("[data-candidate]").forEach(button=>button.addEventListener("click",()=>select(button.dataset.candidate)));
  select(candidates[0].id);
}
