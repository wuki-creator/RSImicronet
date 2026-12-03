"""Digital twin models for an 18-position ISL6 rack."""

from functools import lru_cache
from hashlib import sha256

import numpy as np

from recovery import (ACTIONS, ARTIFACTS, DAYS, DENSITY, FLOW_DT, HEIGHT, L_MM, OUTLET_MM,
                      PULSE_SECONDS, R0_CHAMBER_UL, SCENARIOS, T, VISCOSITY, WIDTH,
                      cmos, cohort, fixed, recovery_pass, resistance_per_m,
                      roll, tracer, velocity_field)
from hardware.chip import CHANNELS, SIZE, WELL
from rsi_engine import frame_calibrator, permitted, prior_grid


CHIPS = tuple(f"{bank}{slot:02}" for bank in "ABC" for slot in range(1, 7))
BANK_CAPACITY = 24.0  # Shared supply assumption per bank, in µL/min.
SCENE_LABELS = {"reversible": "可逆功能障碍", "persistent": "持续损伤", "loss": "活细胞量减少"}
DRUGS = [
    {"id": "carrier", "name": "载体", "port": "L1", "role": "基线与清洗对照", "axis": None},
    {"id": "glp1", "name": "GLP-1", "port": "L2", "role": "急性促分泌示例", "axis": "A"},
    {"id": "tudca", "name": "TUDCA", "port": "L3", "role": "ER 应激路径候选", "axis": "B"},
]
RECIPES = {r["id"]: r for r in (
    {"id": "vehicle", "name": "载体对照", "drugs": ["carrier"], "channels": [0,0]},
    {"id": "acute", "name": "GLP-1 单药", "drugs": ["glp1"], "channels": [1,0]},
    {"id": "repair", "name": "TUDCA 单药", "drugs": ["tudca"], "channels": [0,1]},
    {"id": "combination", "name": "GLP-1 + TUDCA", "drugs": ["glp1", "tudca"], "channels": [1,1]},
)}
MODEL_FILE = ARTIFACTS / "models.pt"
ENGINE_VERSION = "cluster-r0.5"
LEGACY_ENGINE = "cluster-r0.1"


def checkpoint_sha():
    return sha256(MODEL_FILE.read_bytes()).hexdigest()


def allocate_flow(chip_ids, target):
    counts = {bank: sum(chip[0] == bank for chip in chip_ids) for bank in "ABC"}
    return {chip: min(target, BANK_CAPACITY/counts[chip[0]]) for chip in chip_ids}


def transport_metrics(q):
    v = q * 1e-9 / 60 / (WIDTH*HEIGHT)
    return {"re": float(DENSITY*v*(2*WIDTH*HEIGHT/(WIDTH+HEIGHT))/VISCOSITY),
            "pressure_kpa": float(resistance_per_m()*(L_MM[1]+OUTLET_MM)/1000*q*1e-9/60/1000),
            "wall_shear_pa": float(6*VISCOSITY*v/HEIGHT)}


@lru_cache(maxsize=32)
def flow_profile(q, pulse_s=PULSE_SECONDS):
    pulse = tracer(q, pulse_s=pulse_s)[:,0,:]
    line = pulse[:,0]
    _, _, section = velocity_field(q, size=35)
    index = np.flatnonzero(line >= 0.9)
    return {"flow": q, **transport_metrics(q), "t90_s": int(index[0]) if index.size else None,
            "residual_pct": float(100*line[int(pulse_s+120)]/line.max()),
            "chamber_ul": R0_CHAMBER_UL, "pulse_s": pulse_s,
            "time_s": T[::5].astype(int).tolist(), "chamber": pulse[::5].round(6).tolist(),
            "velocity": section.round(5).tolist(), "width_um": 250, "height_um": 80,
            "cad": {"size_mm": SIZE, "channels": CHANNELS, "well": WELL}}


@lru_cache(maxsize=2)
def models(model_sha):
    from recovery_train import restore_models

    if model_sha != checkpoint_sha():
        raise RuntimeError("任务指定的检查点已经变更，请重新提交。")
    return restore_models(MODEL_FILE)["adaptive"]


def prepare(snapshot):
    """Run Perturb inference and produce an action prior before calling Mircronet."""
    chips = snapshot["chips"]
    plans = allocate_flow([chip["id"] for chip in chips], snapshot["flow"])
    flows = [plans[chip["id"]] for chip in chips]
    batch = cohort([chip["seed"] for chip in chips],
                   [SCENARIOS.index(chip["sample"]["scenario"]) for chip in chips], flows)
    world, control = models(snapshot["model_sha"])
    initial, _, qc = cmos(batch, batch.quality, batch.viable, np.zeros(len(chips)), 0)
    available = permitted(snapshot["recipe"],snapshot["amplitude"])
    adapters = [chip["rsi"]["memory"]["adapter"] for chip in chips if "rsi" in chip]
    calibrator = frame_calibrator(adapters) if adapters else None
    frames,effects,prior = prior_grid(world,initial,batch.flow,available,calibrator)
    output = []
    for i, chip in enumerate(chips):
        output.append({"chip": chip["id"], "sample": chip["sample"]["id"], "flow": flows[i],
                       "planned": ACTIONS[available[-1]].tolist(), "allowed_actions": available.tolist(),
                       "preview_delta": float(effects[i,-1]), "baseline_qc_failed": bool(qc[i]),
                       "baseline_frame": initial[i].round(5).tolist(),
                       "predicted_frame": frames[i,-1].round(5).tolist()})
        if "rsi" in chip:
            output[-1]["rsi_version"] = chip["rsi"]["memory"]["version"]
    return batch, world, control, prior, output


def simulate(snapshot, prepared, on_day, capture=None):
    """Hand the previously computed prior to the frozen GRU valve policy."""
    from recovery_train import policies

    batch, world, control, prior, preflight = prepared
    adapters = [chip["rsi"]["memory"]["adapter"] for chip in snapshot["chips"] if "rsi" in chip]
    select = policies(world,control,action_prior=prior,
                      calibrate_frames=frame_calibrator(adapters) if adapters else None,
                      value_bias=np.array([adapter["value"] for adapter in adapters]) if adapters else None)
    probe = np.array([item["allowed_actions"][-1] for item in preflight])

    def control_step(history, baseline, flow, day, bad):
        chosen = (probe if day == 0 and snapshot["engine"] != LEGACY_ENGINE
                  else select(history, baseline, flow, day, bad))
        on_day(day+1)
        return chosen

    treatment = roll(batch, control_step)
    if capture is not None:
        capture(treatment)
    vehicle = roll(batch, fixed(0))
    healthy = roll(batch, fixed(0), healthy=True)
    passed = recovery_pass(treatment,healthy)
    output = []
    for i, chip in enumerate(snapshot["chips"]):
        ref = healthy["assay"][-1,i]
        readout = treatment["assay"][:,i] / ref
        control_readout = vehicle["assay"][:,i] / ref
        commands = ACTIONS[treatment["actions"][:,i]]
        # Carrier opens during washout and in each metering cycle's remaining fraction.
        actions = [{"day": day+1, "a": float(a), "b": float(b),
                    "fractions": [round(1-0.24*a-0.24*b,6), round(0.24*a,6), round(0.24*b,6), 0.0],
                    "outlet": "W2", "bypass": "closed",
                    "qc_fallback": bool(treatment["qc"][day,i]) if day < DAYS else False}
                   for day, (a,b) in enumerate(commands)]
        flow = float(batch.flow[i])
        output.append({"chip": chip["id"], "sample": chip["sample"]["id"], "scenario": chip["sample"]["scenario"],
                       "flow": flow, "hydraulics": {k: v for k, v in flow_profile(flow).items()
                                                    if k in ("re", "pressure_kpa", "t90_s", "residual_pct")},
                       "phase": readout.round(6).tolist(), "vehicle": control_readout.round(6).tolist(),
                       "viability": treatment["viable"][:,i].round(6).tolist(),
                       "delivered": treatment["exposure"][:,i].round(6).tolist(), "actions": actions,
                       "qc_failed": treatment["qc"][:,i].tolist(), "passed": bool(passed[i]),
                       "delta": round(float(readout[-1,0]-control_readout[-1,0]),6),
                       "frame": treatment["frames"][-1,i].round(5).tolist(),
                       "raw12": treatment["raw"][-1,i].tolist()})
    return {"days": list(range(DAYS+3)), "washout_start": DAYS,
            "chips": output, "summary": {"count": len(output), "passed": int(passed.sum()),
            "mean_phase1": round(float(np.mean([item["phase"][-1][0] for item in output])),6),
            "mean_vehicle": round(float(np.mean([item["vehicle"][-1][0] for item in output])),6),
            "qc_failed": sum(item["qc_failed"][-1] for item in output)}}
