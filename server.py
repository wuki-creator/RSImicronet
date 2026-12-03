"""Local REST API and static workbench."""

import argparse
import json
from contextlib import asynccontextmanager
from functools import lru_cache
from pathlib import Path
from typing import Literal

import numpy as np
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import cluster
from recovery import ARTIFACTS, benchmark_file
from simulation import (
    DECISION, DT, DURATION, RECIPES, SCENARIOS, START_PERTURBATION, START_STIM,
    START_WASHOUT, fractions, load_policy, paired_rollouts, phase_metrics,
)


ROOT = Path(__file__).resolve().parent
SOURCE_LINKS = [
    {"name": "Abe 等，2023", "detail": "影像反馈、Double DQN 与气动微阀",
     "url": "https://doi.org/10.1016/j.snb.2023.134636"},
    {"name": "Abe 学位论文，第 5.2.4 节", "detail": "外接 CMOS、OpenCV、Arduino 和电磁阀",
     "url": "https://yamanashi.repo.nii.ac.jp/record/2000035/files/Text_2023KD_115.pdf"},
    {"name": "Zhang 等，2010", "detail": "芯片葡萄糖波形与胰岛 Ca²⁺ 活动",
     "url": "https://pmc.ncbi.nlm.nih.gov/articles/PMC2921651/"},
    {"name": "Shigeto 等，2015", "detail": "GLP-1 放大葡萄糖刺激的胰岛素分泌",
     "url": "https://www.jci.org/articles/view/81975"},
    {"name": "Glieberman 等，2019", "detail": "人胰岛芯片与独立胰岛素测量",
     "url": "https://pmc.ncbi.nlm.nih.gov/articles/PMC6814249/"},
]

@asynccontextmanager
async def lifespan(app):
    cluster.initialize()
    yield


app = FastAPI(title="Islet Flow Lab", version="1.1", lifespan=lifespan)
app.include_router(cluster.router)


class RunRequest(BaseModel):
    scenario: Literal["combined", "nominal", "flow", "sensitivity", "delay"] = "combined"
    target: float = Field(default=0.66, ge=0.48, le=0.78)
    seed: int = Field(default=91023, ge=0, le=2_147_483_647)


@lru_cache
def weights():
    return load_policy()


def values(array, column):
    return np.round(array[:, column], 5).tolist()


def serialize_pair(result):
    series = {}
    for column, key in enumerate(("closed", "open")):
        series[key] = {name: values(getattr(result, name), column)
                       for name in ("glucose", "incretin", "calcium", "cmos", "insulin", "flow")}
        series[key]["action"] = result.action[:, column].astype(int).tolist()
    metrics = phase_metrics(result)
    return {
        "time_s": result.time_s.tolist(),
        "reference": values(result.reference, 0),
        "series": series,
        "metrics": {key: {method: round(float(value[i]), 5)
                          for i, method in enumerate(("closed", "open"))}
                    for key, value in metrics.items()},
    }


@app.get("/api/model")
def model():
    return {
        "scenarios": {key: {name: setting[name] for name in ("label", "description")}
                      for key, setting in SCENARIOS.items()},
        "recipes": [
            {"id": index, "glucose": float(g), "glp": bool(a),
             "fractions": np.round(fractions(index), 5).tolist()}
            for index, (g, a) in enumerate(RECIPES)
        ],
        "timing": {"sample": DT, "decision": DECISION, "duration": DURATION, "stim": START_STIM,
                   "perturbation": START_PERTURBATION, "washout": START_WASHOUT},
        "sources": SOURCE_LINKS,
        "policy": json.loads((ROOT / "policy.json").read_text(encoding="utf-8")),
        "band": 0.08,
    }


@app.post("/api/simulate")
def simulate(request: RunRequest):
    result = paired_rollouts(weights(), [request.scenario], [request.seed], request.target)
    return {"config": request.model_dump(), **serialize_pair(result)}


@app.get("/api/validate")
@lru_cache
def validate():
    """A prespecified set of parameter/noise seeds outside the training seed range."""
    scenario_keys = list(SCENARIOS)
    seeds_per_case = 12
    cases = np.repeat(np.array(scenario_keys), seeds_per_case)
    seeds = np.arange(96_001, 96_001 + len(cases))
    result = paired_rollouts(weights(), cases, seeds, 0.66)
    metrics = phase_metrics(result)
    mae = metrics["stress_mae"].reshape(-1, 2)
    thresholds = {"calcium_rise": 0.15, "calcium_washout": 0.12, "insulin_rise": 0.10}
    directions = np.all([metrics[name][::2] > threshold for name, threshold in thresholds.items()], axis=0)
    rows = []
    for key in scenario_keys:
        mask = cases == key
        closed = float(mae[mask, 0].mean())
        opened = float(mae[mask, 1].mean())
        rows.append({
            "scenario": key, "label": SCENARIOS[key]["label"], "n": int(mask.sum()),
            "closed_mae": round(closed, 5), "open_mae": round(opened, 5),
            "better": int((mae[mask, 0] < mae[mask, 1]).sum()),
            "direction_pass": int(directions[mask].sum()),
        })
    return {"rows": rows, "total": len(cases), "seed_range": [int(seeds[0]), int(seeds[-1])],
            "target": 0.66, "thresholds": thresholds,
            "direction_pass": int(directions.sum()),
            "mean_closed": round(float(mae[:, 0].mean()), 5),
            "mean_open": round(float(mae[:, 1].mean()), 5)}


class RecoveryRequest(BaseModel):
    scenario: Literal["reversible", "persistent", "loss"] = "reversible"
    seed: int = Field(default=91000, ge=0, le=2_147_483_647)


@app.get("/api/recovery")
def recovery_benchmark():
    if not (ARTIFACTS / "benchmark.json").exists():
        raise HTTPException(503, "Run python recovery_train.py to build the benchmark.")
    return benchmark_file()


@app.post("/api/recovery/replay")
def recovery_replay(request: RecoveryRequest):
    try:
        from recovery_train import replay
    except ModuleNotFoundError as error:
        if error.name != "torch":
            raise
        raise HTTPException(503, "PyTorch is required for virtual-cell replay.") from error
    if not (ARTIFACTS / "models.pt").exists():
        raise HTTPException(503, "Run python recovery_train.py to train the weights.")
    return replay(request.scenario, request.seed)


app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="workbench")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", default=8765, type=int)
    uvicorn.run(app, host="127.0.0.1", port=parser.parse_args().port)
