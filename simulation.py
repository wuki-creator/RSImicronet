"""Lumped islet-on-chip model and paired closed/open-loop evaluation."""

from dataclasses import dataclass
from pathlib import Path

import numpy as np


DT = 5
SUBSTEPS = 3
DECISION = DT * SUBSTEPS
DURATION = 18 * 60
START_STIM = 3 * 60
START_PERTURBATION = 7 * 60
START_WASHOUT = 13 * 60
BASE_TARGET = 0.20
WASH_TARGET = 0.24
GLUCOSE_MIXES = np.array([3.0, 5.0, 7.0, 8.5, 10.0, 11.5, 13.0])
RECIPES = np.array([(g, a) for g in GLUCOSE_MIXES for a in (0.0, 1.0)])
FEATURES = 9
POLICY_PATH = Path(__file__).with_name("policy.npz")
SCENARIOS = {
    "combined": {
        "label": "复合扰动",
        "description": "第 7 分钟起，灌流减慢且模型葡萄糖敏感性下降。",
        "flow": 0.60, "shift": 1.65, "hold_up": 0,
    },
    "nominal": {
        "label": "标准灌流",
        "description": "灌流维持标称设定，保留胰岛参数差异和成像噪声。",
        "flow": 1.00, "shift": 0.00, "hold_up": 0,
    },
    "flow": {
        "label": "灌流下降",
        "description": "第 7 分钟起，实际流量为标称值的约 60%，输运和混合变慢。",
        "flow": 0.60, "shift": 0.00, "hold_up": 0,
    },
    "sensitivity": {
        "label": "敏感性下降",
        "description": "第 7 分钟起，模型激活曲线向更高葡萄糖侧移动。",
        "flow": 1.00, "shift": 1.65, "hold_up": 0,
    },
    "delay": {
        "label": "流路滞后增加",
        "description": "第 7 分钟起，进入培养腔前额外经历约 25 秒输运延迟。",
        "flow": 1.00, "shift": 0.00, "hold_up": 5,
    },
}


def gate(glucose, midpoint):
    return 1 / (1 + np.exp(-(glucose - midpoint) / 1.60))


def calcium_equilibrium(glucose, incretin, midpoint, gain):
    activation = gate(glucose, midpoint)
    return np.clip(0.035 + gain * activation * (1 + 0.26 * incretin), 0, 1)


def reference_at(seconds, high):
    return np.where(seconds < START_STIM, BASE_TARGET,
                    np.where(seconds < START_WASHOUT, high, WASH_TARGET))


def deterministic_baseline(target):
    """Feed-forward lookup calibrated against the nominal steady-state model."""
    calibration = calcium_equilibrium(RECIPES[:, 0], RECIPES[:, 1], 8.15, 0.86)
    cost = np.abs(np.asarray(target)[..., None] - calibration) + 0.012 * RECIPES[:, 1]
    return np.argmin(cost, axis=-1)


def fractions(action):
    glucose, incretin = RECIPES[action]
    high = (glucose - 3.0) / 12.0
    glp = 0.16 * incretin
    return np.array([1 - high - glp, high, glp])


class IsletBatch:
    """Parallel identical-equation environments used by training and the API."""

    def __init__(self, scenario_keys, seeds, targets, variation=1.0):
        self.n = len(seeds)
        self.index = np.arange(self.n)
        self.high = np.broadcast_to(np.asarray(targets, dtype=float), (self.n,))
        settings = [SCENARIOS[key] for key in scenario_keys]
        self.flow_after = np.array([s["flow"] for s in settings])
        self.shift = np.array([s["shift"] for s in settings]) * variation
        self.hold_up = np.array([s["hold_up"] for s in settings])
        random = [np.random.default_rng(int(seed)) for seed in seeds]
        params = np.stack([rng.uniform(-1, 1, size=7) for rng in random])
        self.mid = 8.15 + 0.64 * params[:, 0] * variation
        self.gain = 0.86 + 0.09 * params[:, 1] * variation
        self.delay = np.rint(3 + 1.05 * params[:, 2] * variation).astype(int)
        self.tau_mix = 19 + 5.0 * params[:, 3] * variation
        self.tau_ca = 26 + 7.0 * params[:, 4] * variation
        self.phase = np.pi * params[:, 5]
        self.bleach = (0.034 + 0.013 * params[:, 6]) * variation
        self.noise = np.stack([
            rng.normal(0, 0.012 * variation, DURATION // DT + 1) for rng in random
        ], axis=1)
        self.command_history = np.broadcast_to(
            RECIPES[0], (DURATION // DT + 1, self.n, 2)
        ).copy()
        self.glucose = np.full(self.n, 3.0)
        self.incretin = np.zeros(self.n)
        self.calcium = calcium_equilibrium(self.glucose, self.incretin, self.mid, self.gain)
        self.slow = self.calcium.copy()
        self.insulin = self.calcium * 0.38
        self.action = np.zeros(self.n, dtype=int)
        self.tick = 0
        self.flow = np.ones(self.n)
        self.obs = np.clip(self.calcium + self.noise[0], 0, 1)
        self.last_obs = self.obs.copy()

    @property
    def time(self):
        return self.tick * DT

    @property
    def target(self):
        return reference_at(self.time, self.high)

    def state(self):
        recipe = RECIPES[self.action]
        change = self.obs - self.last_obs
        target = self.target
        return np.column_stack([
            self.obs, self.last_obs, 2 * change, target, target - self.obs,
            (recipe[:, 0] - 3) / 12, recipe[:, 1], self.flow, np.full(self.n, self.time / DURATION),
        ]).astype(np.float32)

    def step(self, action, observe=None):
        self.last_obs = self.obs.copy()
        previous = self.action.copy()
        self.action = np.broadcast_to(np.asarray(action, dtype=int), (self.n,))
        loss = np.zeros(self.n)
        for _ in range(SUBSTEPS):
            target_during_step = self.target
            self.advance()
            loss += np.abs(self.calcium - target_during_step)
            if observe is not None:
                observe(self)
        reward = (
            -3.8 * loss / SUBSTEPS
            -0.014 * RECIPES[self.action, 1]
            -0.010 * (self.action != previous)
        )
        return reward.astype(np.float32)

    def advance(self):
        self.tick += 1
        perturbed = self.time >= START_PERTURBATION
        self.flow = np.where(perturbed, self.flow_after, 1.0)
        self.command_history[self.tick] = RECIPES[self.action]
        delay = np.maximum(
            1, np.rint(self.delay / self.flow).astype(int)
            + np.where(perturbed, self.hold_up, 0)
        )
        delayed = self.command_history[np.maximum(0, self.tick - delay), self.index]
        mixing = 1 - np.exp(-DT * self.flow / self.tau_mix)
        self.glucose += mixing * (delayed[:, 0] - self.glucose)
        self.incretin += mixing * (delayed[:, 1] - self.incretin)

        midpoint = self.mid + (self.shift if perturbed else 0)
        eq = calcium_equilibrium(self.glucose, self.incretin, midpoint, self.gain)
        activation = gate(self.glucose, midpoint)
        oscillation = 0.026 * activation * np.sin(2 * np.pi * self.time / 150 + self.phase)
        self.calcium += (1 - np.exp(-DT / self.tau_ca)) * (eq + oscillation - self.calcium)
        self.calcium = np.clip(self.calcium, 0, 1)
        self.slow += (1 - np.exp(-DT / 125)) * (self.calcium - self.slow)
        secretion = np.clip(
            0.018 + 0.79 * self.calcium * activation * (1 + 0.33 * self.incretin)
            + 0.46 * np.maximum(0, self.calcium - self.slow), 0, 1
        )
        self.insulin += (1 - np.exp(-DT / 28)) * (secretion - self.insulin)
        self.obs = np.clip(
            self.calcium * (1 - self.bleach * self.time / DURATION) + self.noise[self.tick], 0, 1
        )


def predict(weights, state):
    w1, b1, w2, b2, w3, b3 = weights
    hidden = np.maximum(0, state @ w1 + b1)
    hidden = np.maximum(0, hidden @ w2 + b2)
    return hidden @ w3 + b3


def load_policy(path=POLICY_PATH):
    with np.load(path, allow_pickle=False) as file:
        return tuple(file[f"p{i}"] for i in range(6))


@dataclass
class PairedResult:
    time_s: np.ndarray
    reference: np.ndarray
    action: np.ndarray
    glucose: np.ndarray
    incretin: np.ndarray
    calcium: np.ndarray
    cmos: np.ndarray
    insulin: np.ndarray
    flow: np.ndarray


def paired_rollouts(weights, scenarios, seeds, target=0.66):
    """Each adjacent column pair has the same plant, seed and noise realization."""
    env = IsletBatch(np.repeat(scenarios, 2), np.repeat(seeds, 2), target)
    shape = (DURATION // DT + 1, env.n)
    arrays = [np.empty(shape, dtype=float) for _ in range(8)]
    result = PairedResult(np.arange(0, DURATION + DT, DT), *arrays)

    def record(batch):
        for array, signal in zip(arrays, [
            batch.target, batch.action, batch.glucose, batch.incretin, batch.calcium,
            batch.obs, batch.insulin, batch.flow,
        ]):
            array[batch.tick] = signal

    record(env)
    for _ in range(DURATION // DECISION):
        actions = deterministic_baseline(env.target)
        actions[::2] = np.argmax(predict(weights, env.state()[::2]), axis=1)
        env.step(actions, record)
    return result


def phase_metrics(result):
    t = result.time_s
    errors = np.abs(result.reference - result.calcium)
    steady = ((t >= START_STIM + 90) & (t < START_WASHOUT)) | (t >= START_WASHOUT + 90)
    stress = (t >= START_PERTURBATION + 100) & (t < START_WASHOUT)
    pre = (t >= 60) & (t < START_STIM)
    stim = (t >= START_PERTURBATION + 120) & (t < START_WASHOUT)
    post = t >= DURATION - 90
    return {
        "mae": errors[steady].mean(axis=0),
        "stress_mae": errors[stress].mean(axis=0),
        "in_band_pct": (errors[steady] <= 0.08).mean(axis=0) * 100,
        "calcium_rise": result.calcium[stim].mean(axis=0) - result.calcium[pre].mean(axis=0),
        "calcium_washout": result.calcium[stim].mean(axis=0) - result.calcium[post].mean(axis=0),
        "insulin_rise": result.insulin[stim].mean(axis=0) - result.insulin[pre].mean(axis=0),
    }
