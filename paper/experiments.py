"""Regenerate the washout contrasts and crossed rack audit on CPU."""
import csv
from dataclasses import replace
from pathlib import Path

import numpy as np

from cluster_engine import CHIPS, ENGINE_VERSION, RECIPES, allocate_flow, checkpoint_sha, prepare, simulate
from recovery import ACTIONS, SCENARIOS, cohort
from recovery_train import all_arms, load_models, sample_rows
from rsi_engine import (context_id, dataset, evolve, initial_memory, observed_data, permitted,
                        profile_for, raw_predictions, score)

RESULTS = Path(__file__).resolve().parent / "results"


def save(name, rows):
    with (RESULTS / name).open("w", newline="", encoding="utf-8") as output:
        writer = csv.DictWriter(output, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def washout():
    models = load_models()
    packs = [models[key] for key in ("fixed", "controller", "dual", "adaptive")]
    batch = cohort(np.arange(91000, 91192), np.repeat(np.arange(3), 64))
    rows = []
    for multiplier in (0.0, 0.5, 1.0):
        plant = replace(batch, repair=batch.repair * multiplier)
        trajectories = all_arms(plant, *packs)
        for row in sample_rows(plant, trajectories, SCENARIOS):
            rows.append(dict(repair_scale=multiplier, **row))
    save("washout.csv", rows)


def rack():
    model_sha = checkpoint_sha()
    models = load_models()["adaptive"]
    recipe = RECIPES["combination"]
    available = permitted(recipe, 0.9)
    rounds, audits = [], []
    flows = allocate_flow(CHIPS, 6)
    assert set(flows.values()) == {4.0}
    for scenario_index, scenario in enumerate(SCENARIOS):
        chips = []
        for i, slot in enumerate(CHIPS):
            sample = {"id": f"BENCH-{scenario}-{slot}", "scenario": scenario}
            config = {"context": context_id(slot, sample["id"], model_sha, recipe["id"], 0.9, flows[slot]),
                      "profile": profile_for(slot), "memory": initial_memory()}
            chips.append({"id": slot, "seed": 710000 + scenario_index * 100 + i,
                          "sample": sample, "rsi": config})
        snapshot = {"chips": chips, "model_sha": model_sha, "flow": 6, "recipe": recipe,
                    "amplitude": 0.9, "engine": ENGINE_VERSION}
        prepared = prepare(snapshot)
        capture = []
        simulate(snapshot, prepared, lambda day: None, capture.append)
        seeds = np.arange(720000 + scenario_index * 100, 720032 + scenario_index * 100)
        audit_batch = cohort(seeds, scenario_index, 4.0)
        data = dataset(audit_batch, available, int(seeds[0]))
        raw, _ = raw_predictions(models, data)
        for i, chip in enumerate(chips):
            feedback = observed_data(capture[0], prepared[0].flow, i)
            record = evolve(models, chip, snapshot, 4.0, 3, feedback)
            profile = chip["rsi"]["profile"]
            common = {"scenario": scenario, "slot": chip["id"], "scheduler": profile["scheduler"]}
            for proposal in record["rounds"]:
                rounds.append(dict(**common, round=proposal["round"], operator=proposal["operator"],
                                   accepted=proposal["accepted"], gain=proposal["delta"],
                                   lower_bound=proposal["lower_gain"], reasons=" | ".join(proposal["reasons"])))
            before, _ = score(models, audit_batch, data, raw, available, initial_memory()["adapter"], profile)
            after, _ = score(models, audit_batch, data, raw, available, record["memory"]["adapter"], profile)
            row = dict(**common, versions=record["retained_version"], audit_units=after["units"])
            for metric in ("score", "image_mae", "phase", "viability", "mean_exposure"):
                row["base_" + metric] = before[metric]
                row["retained_" + metric] = after[metric]
            audits.append(row)
        print(f"Finished crossed rack for {scenario}", flush=True)
    save("rack_rounds.csv", rounds)
    save("rack_audit.csv", audits)


if __name__ == "__main__":
    RESULTS.mkdir(exist_ok=True)
    washout()
    rack()
