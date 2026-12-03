"""Train and audit an image-conditioned virtual cell and recurrent valve policy."""

import argparse
import copy
import csv
import json
from functools import lru_cache

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

from recovery import (ACTIONS, ARMS, ARTIFACTS, DAYS, SCENARIOS, SIDE,
                      assay, cohort, fixed, image_features, recovery_pass, roll,
                      transport_summary)


TORCH_SEED = 261126
TRAIN_N, ADD_N, PROMOTION_N, TEST_PER_SCENE = 144, 45, 45, 64
UPDATES = 6
INIT_EPOCHS = 12
ROUNDS = 6
UPDATE_MODES = ("world", "controller", "dual")
N_ACTIONS = len(ACTIONS)


class ImageWorld(nn.Module):
    """Background posterior, response posterior, conditional prior and decoder."""

    def __init__(self):
        super().__init__()
        self.image = nn.Sequential(nn.Conv2d(1, 8, 3, 2, 1), nn.SiLU(),
                                   nn.Conv2d(8, 12, 3, 2, 1), nn.SiLU(), nn.Flatten(),
                                   nn.Linear(12 * 5 * 5, 32), nn.SiLU())
        self.background = nn.Linear(32, 12)
        self.posterior = nn.Sequential(nn.Linear(32+6+4, 32), nn.SiLU(), nn.Linear(32, 12))
        self.prior = nn.Sequential(nn.Linear(32+6+4, 32), nn.SiLU(), nn.Linear(32, 12))
        self.decode = nn.Sequential(nn.Linear(12+32, 72), nn.SiLU(), nn.Linear(72, SIDE * SIDE))

    @staticmethod
    def distribution(parameters):
        mean, logvar = parameters.chunk(2, dim=-1)
        return mean, logvar.clamp(-9, 3)

    @staticmethod
    def draw(distribution, stochastic, generator):
        mean, logvar = distribution
        if not stochastic:
            return mean
        noise = torch.randn(mean.shape, dtype=mean.dtype, device=mean.device, generator=generator)
        return mean + noise * torch.exp(0.5*logvar)

    def forward(self, baseline, current, condition, future=None, stochastic=False, generator=None):
        bg = self.distribution(self.background(self.image(baseline[:, None])))
        zi = self.draw(bg, stochastic, generator)
        cur = self.image(current[:, None])
        prior = self.distribution(self.prior(torch.cat((cur, zi, condition), dim=-1)))
        estimated = self.draw(prior, stochastic, generator)
        prior_frame = self.render(zi, estimated, cur, current)
        if future is None:
            return prior_frame
        observed = self.image((future-current)[:, None])
        post = self.distribution(self.posterior(torch.cat((observed, zi, condition), dim=-1)))
        return self.render(zi, self.draw(post, stochastic, generator), cur, current), prior_frame, bg, prior, post

    def render(self, zi, zr, cur, current):
        delta = self.decode(torch.cat((zi, zr, cur), dim=-1)).reshape(-1, SIDE, SIDE)
        return (current + 0.10 * delta).clamp(0, 1)


def kl(posterior, prior):
    q, qlog = posterior
    p, plog = prior
    return 0.5 * (plog-qlog + (qlog.exp()+(q-p).square())/plog.exp()-1).mean()


class ValvePolicy(nn.Module):
    """Mircronet-shaped GRU 64 and two 128-unit layers with nine legal action values."""

    def __init__(self):
        super().__init__()
        self.memory = nn.GRU(input_size=10, hidden_size=64, batch_first=True)
        self.head = nn.Sequential(nn.Linear(64, 128), nn.SiLU(), nn.Linear(128, 128),
                                  nn.SiLU(), nn.Linear(128, N_ACTIONS))

    def forward(self, history, day):
        states, _ = self.memory(history)
        row = torch.arange(len(history))
        return self.head(states[row, day])


def tensor(value):
    return torch.as_tensor(value, dtype=torch.float32)


def features(frames, flow, actions, bad):
    n = len(flow)
    rows, width = len(frames), 10
    history = np.zeros((n, DAYS, width), dtype=np.float32)
    for day in range(rows):
        image = image_features(frames[day])
        previous = ACTIONS[actions[day-1]] if day else np.zeros((n, 2))
        history[:, day] = np.column_stack((image, image-image_features(frames[0]),
                                          flow/6, previous, bad[day]))
    return history


def conditions(actions, flow, day):
    return np.column_stack((ACTIONS[actions], flow/6, np.full(len(flow), day/DAYS)))


def development_data(start, size):
    batch = cohort(np.arange(start, start+size))
    rng = np.random.default_rng(start)
    sampled = rng.integers(0, N_ACTIONS, (DAYS, size))
    result = roll(batch, lambda history, baseline, flow, day, bad: sampled[day])
    frames, bad, selected = result["frames"], result["qc"], result["actions"]
    history = features(frames[:DAYS], batch.flow, selected, bad)
    records = {key: [] for key in ("base", "now", "then", "conditions", "history", "day", "action", "value")}
    for day in range(DAYS):
        # A synthetic standardized drug-free measurement labels the offline critic.
        # At inference only the camera, flow and past executed actions are available.
        current_value = assay(result["quality"][day], result["viable"][day]).mean(axis=1)
        next_value = assay(result["quality"][day+1], result["viable"][day+1]).mean(axis=1)
        value = (next_value-current_value)*3 - 0.08*result["exposure"][day].sum(axis=1)
        good = ~bad[day] & ~bad[day+1]
        candidates = (frames[0], frames[day], frames[day+1], conditions(selected[day], batch.flow, day),
                      history, np.full(size, day), selected[day], value)
        for key, column in zip(records, candidates):
            records[key].append(column[good])
    return {name: np.concatenate(chunks) for name, chunks in records.items()}


def merge(data, addition):
    return {name: np.concatenate((data[name], addition[name])) for name in data}


def learn(model, data, epochs, world, seed):
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.002, weight_decay=0.001)
    rng = np.random.default_rng(seed)
    torch.manual_seed(seed)
    items = {k: torch.as_tensor(v, dtype=torch.long if k in ("day", "action") else torch.float32)
             for k, v in data.items()}
    model.train()
    for _ in range(epochs):
        for index in np.array_split(rng.permutation(len(data["day"])), max(1, len(data["day"]) // 92)):
            sample = {name: value[index] for name, value in items.items()}
            if world:
                post_frame, prior_frame, bg, prior, post = model(sample["base"], sample["now"],
                                                                sample["conditions"], sample["then"], True)
                truth = sample["then"]
                zero = tuple(torch.zeros_like(t) for t in bg)
                loss = ((post_frame-truth).square().mean() + 1.8*(prior_frame-truth).square().mean()
                        + 0.00008*kl(bg, zero) + 0.00013*kl(post, prior))
            else:
                values = model(sample["history"], sample["day"])
                action_value = values.gather(1, sample["action"][:, None]).squeeze(1)
                loss = F.smooth_l1_loss(action_value, sample["value"], beta=0.03)
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
    model.eval()


def policies(world, control, action_prior=None, calibrate_frames=None, value_bias=None):
    @torch.inference_mode()
    def decide(history, baseline, flow, day, bad):
        n = len(flow)
        vectors = features(history["frames"], flow, history["actions"], history["qc"])
        values = control(tensor(vectors), torch.full((n,), day, dtype=torch.long)).numpy()
        if value_bias is not None:
            values = values + value_bias[:,int(day >= DAYS//2)]
        candidate = np.tile(np.arange(N_ACTIONS), n)
        cond = conditions(candidate, np.repeat(flow, N_ACTIONS), day)
        latest = history["frames"][-1]
        frame = world(tensor(np.repeat(baseline, N_ACTIONS, axis=0)),
                      tensor(np.repeat(latest, N_ACTIONS, axis=0)), tensor(cond)).numpy()
        if calibrate_frames is not None:
            frame = calibrate_frames(frame.reshape(n,N_ACTIONS,SIDE,SIDE),np.arange(N_ACTIONS)).reshape(-1,SIDE,SIDE)
        brightness = image_features(frame)[:, 0].reshape(n, N_ACTIONS)
        current = image_features(latest)[:, :1]
        exposure = ACTIONS.sum(axis=1)
        # The visual term is clipped so an acute brightening cannot dominate policy value.
        score = values + 0.30*np.clip(brightness-current, -0.09, 0.09) - 0.012*exposure
        if action_prior is not None:
            score = score + action_prior
        return np.argmax(score, axis=1)
    return decide


@torch.inference_mode()
def prediction_metrics(world, data):
    baseline, current, cond, truth = map(tensor, [data[k] for k in ("base", "now", "conditions", "then")])
    predicted = world(baseline, current, cond)
    errors = (predicted-truth).abs().mean(dim=(1, 2))
    return {"mae": float(errors.mean()), "persistence_mae": float((current-truth).abs().mean())}


def objective(world, policy, test_batch, eval_images):
    trajectory = roll(test_batch, policies(world, policy))
    end = trajectory["assay"][-1].mean(axis=1)
    burden = trajectory["exposure"][:, :, 0].sum(axis=0)
    result = float(np.mean(end - 0.019*burden - 0.35*(1-trajectory["viable"][-1])))
    image_mae = prediction_metrics(world, eval_images)["mae"]
    return result - 1.8*image_mae, result, image_mae


def update_package(models, datasets, release_batch, release_images, method):
    world, controller = copy.deepcopy(models)
    budget = {mode: [0, UPDATES] for mode in ("controller",)}
    budget.update({"world": [UPDATES, 0], "dual": [UPDATES//2, UPDATES//2]})
    history = []
    counts = np.zeros(3)
    total = np.zeros(3)
    for r, data in enumerate(datasets):
        if method == "adaptive":
            selected = r if r < len(UPDATE_MODES) else int(np.argmax(
                total/counts + 0.005*np.sqrt(np.log(r+1)/counts)))
            mode = UPDATE_MODES[selected]
        else:
            mode = method
        old = objective(world, controller, release_batch, release_images)
        candidate = copy.deepcopy((world, controller))
        nw, nc = budget[mode]
        if nw:
            learn(candidate[0], data, nw, True, TORCH_SEED+10+r)
        if nc:
            learn(candidate[1], data, nc, False, TORCH_SEED+20+r)
        proposed = objective(*candidate, release_batch, release_images)
        delta = proposed[0] - old[0]
        accepted = delta > 0.00015 and proposed[1] >= old[1] - 0.001
        if accepted:
            world, controller = candidate
        if method == "adaptive":
            counts[selected] += 1
            total[selected] += delta
        history.append({"round": r+1, "operator": mode, "accepted": accepted, "before": old[0],
                        "candidate": proposed[0], "delta": delta, "world_epochs": nw,
                        "controller_epochs": nc, "training_transitions": len(data["day"]),
                        "image_mae": proposed[2], "biological_objective": proposed[1]})
    return (world, controller), history


def matched_policy(adaptive_result):
    # Keep commands for valid frames only and move later accepted commands earlier.
    original = adaptive_result["actions"][:DAYS].copy()
    for i, q in enumerate(adaptive_result["qc"][:DAYS].T):
        original[~q, i] = original[~q, i][::-1]
    return lambda history, baseline, flow, day, bad: original[day]


def all_arms(batch, frozen, controller, dual, adaptive):
    outcomes = {"healthy": roll(batch, fixed(0), healthy=True), "vehicle": roll(batch, fixed(0)),
                "amplifier": roll(batch, fixed(6)),
                "fixed": roll(batch, policies(*frozen)), "controller": roll(batch, policies(*controller)),
                "dual": roll(batch, policies(*dual)), "adaptive": roll(batch, policies(*adaptive))}
    outcomes["matched"] = roll(batch, matched_policy(outcomes["adaptive"]))
    return outcomes


def percentile(values):
    return [float(x) for x in np.quantile(values, (0.1, 0.9))]


def sample_rows(batch, result, scenarios):
    reference = result["healthy"]["assay"][-1]
    for arm in ARMS:
        series = result[arm]
        normalized = series["assay"] / reference[None, :, :]
        clinical = recovery_pass(series, result["healthy"])
        for i, seed in enumerate(batch.seeds):
            yield {"scenario": scenarios[batch.scene[i]], "arm": arm, "seed": int(seed),
                   "flow_ul_min": float(batch.flow[i]), "pre_phase1": float(normalized[0,i,0]),
                   "on_phase1": float(normalized[DAYS,i,0]), "wash_phase1": float(normalized[-1,i,0]),
                   "wash_phase2": float(normalized[-1,i,1]), "viability": float(series["viable"][-1,i]),
                   "a": float(series["exposure"][:,i,0].sum()), "b": float(series["exposure"][:,i,1].sum()),
                   "camera_qc_failed": bool(series["qc"][-1,i]), "passed": bool(clinical[i])}


def summaries(rows):
    output = []
    for scene in SCENARIOS:
        subset = {arm: [row for row in rows if row["arm"] == arm and row["scenario"] == scene] for arm in ARMS}
        vehicle = np.array([r["wash_phase1"] for r in subset["vehicle"]])
        for arm, arm_rows in subset.items():
            washed = np.array([r["wash_phase1"] for r in arm_rows])
            difference = washed-vehicle
            rng = np.random.default_rng(7601)
            bootstrap = difference[rng.integers(0, len(difference), (2000, len(difference)))].mean(axis=1)
            avg = {key: float(np.mean([r[key] for r in arm_rows]))
                   for key in ("pre_phase1", "on_phase1", "wash_phase1", "wash_phase2", "viability", "a", "b")}
            output.append({"scenario": scene, "arm": arm, "n": len(arm_rows), **avg,
                           "p10_p90": percentile(washed), "vs_vehicle": float(difference.mean()),
                           "mc_bootstrap_95": np.quantile(bootstrap, (0.025,0.975)).tolist(),
                           "passed": sum(r["passed"] for r in arm_rows),
                           "qc_failed": sum(r["camera_qc_failed"] for r in arm_rows)})
    return output


@torch.inference_mode()
def serialize_trajectory(batch, result, models, index=0):
    healthy = result["healthy"]["assay"][-1,index]
    data = {"seed": int(batch.seeds[index]), "scenario": SCENARIOS[batch.scene[index]],
            "flow": float(batch.flow[index]), "days": list(range(DAYS+3)), "arms": {}}
    observation = result["adaptive"]
    world = models[0]
    a, b = observation["actions"][0,index], batch.flow[index]
    cond = tensor(conditions(np.array([a]), np.array([b]), 0))
    baseline = tensor(observation["frames"][0,index:index+1])
    generator = torch.Generator().manual_seed(int(batch.seeds[index]))
    samples = torch.cat([world(baseline, baseline, cond, stochastic=True, generator=generator)
                         for _ in range(20)]).numpy()
    data["predictor"] = {"mean": samples.mean(axis=0).round(4).tolist(),
                         "sd": samples.std(axis=0).round(4).tolist(),
                         "observed": observation["frames"][1,index].round(4).tolist(),
                         "action": ACTIONS[a].tolist()}
    for arm, series in result.items():
        data["arms"][arm] = {"assay": (series["assay"][:,index]/healthy).round(6).tolist(),
                             "viability": series["viable"][:,index].round(6).tolist(),
                             "actions": series["actions"][:,index].tolist(),
                             "exposure": series["exposure"][:,index].round(6).tolist(),
                             "frames": series["frames"][:,index].round(4).tolist(),
                             "raw12": series["raw"][:,index].tolist(),
                             "qc_failed": series["qc"][:,index].tolist(),
                             "pass": bool(recovery_pass(series, result["healthy"])[index])}
    return data


@lru_cache(maxsize=1)
def load_models():
    return restore_models(ARTIFACTS / "models.pt")


def restore_models(path):
    torch.set_num_threads(1)
    package = torch.load(path, map_location="cpu", weights_only=True)
    models = {}
    for key, weights in package.items():
        world, policy = ImageWorld(), ValvePolicy()
        world.load_state_dict(weights[0])
        policy.load_state_dict(weights[1])
        models[key] = (world.eval(), policy.eval())
    return models


def replay(scene, seed):
    models = load_models()
    batch = cohort([seed], SCENARIOS.index(scene))
    result = all_arms(batch, *(models[k] for k in ("fixed", "controller", "dual", "adaptive")))
    return serialize_trajectory(batch, result, models["adaptive"])


def train():
    torch.set_num_threads(1)
    torch.manual_seed(TORCH_SEED)
    ARTIFACTS.mkdir(exist_ok=True)
    world, policy = ImageWorld(), ValvePolicy()
    initial = development_data(11000, TRAIN_N)
    learn(world, initial, INIT_EPOCHS, True, TORCH_SEED)
    learn(policy, initial, INIT_EPOCHS, False, TORCH_SEED+1)
    frozen = (world, policy)
    release_images = development_data(61000, PROMOTION_N)
    release_batch = cohort(np.arange(62000, 62000+PROMOTION_N))
    datasets = []
    data = initial
    for i in range(ROUNDS):
        data = merge(data, development_data(21000+i*100, ADD_N))
        datasets.append(data)
    packages = {"fixed": frozen}
    histories = {}
    for method in ("controller", "dual", "adaptive"):
        packages[method], histories[method] = update_package(frozen, datasets, release_batch, release_images, method)
        print(method, [(h["operator"], round(h["delta"],5), h["accepted"]) for h in histories[method]], flush=True)
    torch.save({key: tuple(m.state_dict() for m in pack) for key, pack in packages.items()}, ARTIFACTS / "models.pt")
    count = TEST_PER_SCENE*len(SCENARIOS)
    test = cohort(np.arange(91000, 91000+count), np.repeat(np.arange(3),TEST_PER_SCENE))
    holdout_images = development_data(97000, 96)
    imaging = {key: prediction_metrics(pack[0], holdout_images) for key, pack in packages.items()}
    result = all_arms(test, *(packages[k] for k in ("fixed", "controller", "dual", "adaptive")))
    rows = list(sample_rows(test, result, SCENARIOS))
    with (ARTIFACTS / "holdout.csv").open("w", newline="", encoding="utf-8") as out:
        writer = csv.DictWriter(out, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    report = {"version": "R0-recovery-1", "synthetic": True, "test_per_scene": TEST_PER_SCENE,
              "seeds": {"train_initial": [11000,11000+TRAIN_N-1], "train_new_start": 21000,
                        "train_new_stride": 100, "train_new_n": ADD_N,
                        "promotion_image_start": 61000, "promotion_rollout_start": 62000,
                        "promotion_n": PROMOTION_N, "test_rollout_start": 91000, "test_image_start": 97000,
                        "test_image_n": 96, "torch": TORCH_SEED},
              "training": {"initial_epochs": INIT_EPOCHS, "per_round_epochs": UPDATES, "rounds": ROUNDS},
              "groups": summaries(rows), "imaging": imaging, "updates": histories,
              "replay_match_max_delta": float(np.max(np.abs(result["adaptive"]["exposure"].sum(axis=0)
                                                            - result["matched"]["exposure"].sum(axis=0)))),
              "physics": transport_summary()}
    (ARTIFACTS / "benchmark.json").write_text(json.dumps(report, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"imaging": imaging, "n": len(rows), "match_max_delta": report["replay_match_max_delta"]}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    train()
