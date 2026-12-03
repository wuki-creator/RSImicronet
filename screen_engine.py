"""Paired virtual islet screens with explicit, uncalibrated mechanism hypotheses."""

import numpy as np

from cluster_engine import allocate_flow
from recovery import ACTIONS, DAYS, SCENARIOS, cohort, fixed, recovery_pass, roll

VERSION = "islet-screen-r1"
DESIGN = {
    "exposure": 0.90, "treatment_days": DAYS, "washout_days": 2,
    "sensitivity": {"conservative": 0.75, "nominal": 1.0, "optimistic": 1.25},
    "shortlist": {"min_pairs": 3, "min_phase1_delta": 0.05, "min_phase2_delta": 0.0, "max_viability_loss": 0.02},
    "joint": {"phase_vs_healthy": 0.85, "viability_vs_healthy": 0.90, "min_phase1_gain_baseline": 0.10},
}


def compound(id_, name, mechanism, evidence, source, *, repair=0, relief=0, survival=0,
             mass=0, acute=0, cost=0):
    return {"id": id_, "name": name, "mechanism": mechanism, "evidence": evidence, "source": source,
            "response": {"repair": repair, "relief": relief, "survival": survival,
                         "mass": mass, "acute": acute, "cost": cost}}


CATALOG = [
    {"id": "er", "name": "ER 稳态药厂", "focus": "化学伴侣与应激调节", "compounds": [
        compound("tudca", "TUDCA", "ER 应激缓解",
                 "大鼠 INS-1 细胞棕榈酸损伤模型，观察到 ER 应激与凋亡减少。",
                 "https://pubmed.ncbi.nlm.nih.gov/22972029/", repair=1.18, relief=.20, survival=.003, acute=.10, cost=.009),
        compound("pba", "4-苯基丁酸（4-PBA）", "蛋白稳态与淀粉样应激",
                 "人 IAPP 转基因小鼠胰岛，在糖脂毒性条件下观察到存活和分泌改善。",
                 "https://pubmed.ncbi.nlm.nih.gov/28821639/", repair=1.0, relief=.28, survival=.002, cost=.011),
    ]},
    {"id": "protection", "name": "细胞保护药厂", "focus": "氧化应激与存活", "compounds": [
        compound("nac", "N-乙酰半胱氨酸（NAC）", "氧化应激缓解",
                 "HIT-T15 细胞与 ZDF 大鼠葡萄糖毒性研究，观察到部分分泌功能得到保留。",
                 "https://pubmed.ncbi.nlm.nih.gov/10485916/", repair=.32, relief=.48, survival=.004, cost=.004),
        compound("verapamil", "维拉帕米", "钙通道 / TXNIP",
                 "人胰岛中观察到 TXNIP 表达下降，动物实验观察到 β 细胞凋亡减少。",
                 "https://pmc.ncbi.nlm.nih.gov/articles/PMC3314354/", repair=.15, relief=.15, survival=.007, acute=-.18, cost=.005),
    ]},
    {"id": "function", "name": "胰岛功能药厂", "focus": "扩增线索与急性促分泌对照", "compounds": [
        compound("harmine", "哈尔明（Harmine）", "DYRK1A / 增殖线索",
                 "人胰岛实验观察到 β 细胞增殖。仿真仅在细胞量减少场景加入有效细胞量假设。",
                 "https://www.nature.com/articles/nm.3820", repair=.12, relief=.08, mass=.13, cost=.012),
        compound("tolbutamide", "甲苯磺丁脲", "KATP / 急性促分泌对照",
                 "小鼠胰岛细胞实验观察到急性钙响应。作为急性对照，模型未设持久修复项。",
                 "https://pubmed.ncbi.nlm.nih.gov/11399675/", acute=.60, cost=.010),
    ]},
]
COMPOUNDS = {item["id"]: {**item, "supplier_id": group["id"], "supplier": group["name"]}
             for group in CATALOG for item in group["compounds"]}


def response_for(profile, scale):
    def apply(batch, quality, viable, exposure):
        b = exposure[:, 1]
        occupancy = b / (.30 + b)
        extra = scale * occupancy * batch.repair * profile["repair"]
        relief = scale * occupancy * profile["relief"]
        quality = np.clip(quality + (1 - quality) * (batch.spontaneous + extra)
                          - batch.burden * (1 - relief) - profile["cost"] * b*b, 0, 1)
        protection = profile["survival"] * (1 - viable)
        regain = profile["mass"] * (1 - viable) * (batch.scene == SCENARIOS.index("loss"))
        viable = np.clip(viable - .003 + scale * occupancy * (protection + regain)
                         - profile["cost"] * b*b * .25, 0, 1)
        return quality, viable, profile["acute"] * b
    return apply


def evaluate(snapshot, on_compound):
    design = snapshot["design"]
    chips = snapshot["chips"]
    flows = allocate_flow([chip["id"] for chip in chips], snapshot["flow"])
    batch = cohort([chip["seed"] for chip in chips], [SCENARIOS.index(chip["sample"]["scenario"]) for chip in chips],
                   [flows[chip["id"]] for chip in chips])
    healthy = roll(batch, fixed(0), healthy=True)
    vehicle = roll(batch, fixed(0))
    action = int(np.flatnonzero((ACTIONS[:, 0] == 0) & (ACTIONS[:, 1] == design["exposure"]))[0])
    endpoint = healthy["assay"][-1]
    vehicle_phase = vehicle["assay"][-1] / endpoint
    vehicle_pass = recovery_pass(vehicle, healthy, **design["joint"])
    candidates = []

    for index, item in enumerate(snapshot["compounds"], 1):
        variants = {name: roll(batch, fixed(action), response=response_for(item["response"], scale))
                    for name, scale in design["sensitivity"].items()}
        nominal = variants["nominal"]
        valid = ~(vehicle["qc"][0] | vehicle["qc"][-1])
        for result in variants.values():
            valid &= ~result["qc"][-1]
        final_phase = nominal["assay"][-1] / endpoint
        passed = recovery_pass(nominal, healthy, **design["joint"])
        n = int(valid.sum())
        conditions = {}
        for name, result in variants.items():
            delta = result["assay"][-1] / endpoint - vehicle_phase
            viability = result["viable"][-1] - vehicle["viable"][-1]
            means = [float(value[valid].mean()) if n else None for value in (*delta.T, viability)]
            conditions[name] = dict(zip(("phase1", "phase2", "viability"), means))
        minima = {metric: min(row[metric] for row in conditions.values()) if n else None
                  for metric in ("phase1", "phase2", "viability")}
        rule = design["shortlist"]
        shortlisted = (n >= rule["min_pairs"] and minima["phase1"] >= rule["min_phase1_delta"]
                       and minima["phase2"] > rule["min_phase2_delta"]
                       and minima["viability"] >= -rule["max_viability_loss"])
        rows = [{
            "chip": chip["id"], "sample": chip["sample"]["id"], "scenario": chip["sample"]["scenario"],
            "flow": flows[chip["id"]], "valid": bool(valid[i]),
            "phase1": float(final_phase[i, 0]), "phase2": float(final_phase[i, 1]),
            "vehicle_phase1": float(vehicle_phase[i, 0]), "vehicle_phase2": float(vehicle_phase[i, 1]),
            "viability": float(nominal["viable"][-1, i]), "vehicle_viability": float(vehicle["viable"][-1, i]),
            "joint": bool(passed[i]) if valid[i] else None,
            "vehicle_joint": bool(vehicle_pass[i]) if valid[i] else None,
        } for i, chip in enumerate(chips)]
        candidates.append({
            "id": item["id"], "n": n, "shortlisted": bool(shortlisted),
            "joint_count": int((valid & passed).sum()), "vehicle_joint_count": int((valid & vehicle_pass).sum()),
            "nominal": conditions["nominal"], "worst": minima, "sensitivity": conditions, "rows": rows,
        })
        on_compound(index)

    candidates.sort(key=lambda c: (not c["shortlisted"], -(c["worst"]["phase1"] if c["n"] else -1), c["id"]))
    return {"candidates": candidates, "summary": {"count": len(candidates), "chip_count": len(chips),
            "shortlisted": sum(item["shortlisted"] for item in candidates)}}
