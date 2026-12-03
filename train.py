"""Train a Double DQN from scratch against the same simulator served by the API."""

import argparse
import json
from pathlib import Path

import numpy as np

from simulation import (
    DECISION, DURATION, FEATURES, POLICY_PATH, RECIPES, SCENARIOS,
    IsletBatch, predict,
)


class Replay:
    def __init__(self, size):
        self.capacity = size
        self.count = 0
        self.data = (
            np.empty((size, FEATURES), dtype=np.float32),
            np.empty(size, dtype=int),
            np.empty(size, dtype=np.float32),
            np.empty((size, FEATURES), dtype=np.float32),
            np.empty(size, dtype=np.float32),
        )

    def add(self, *values):
        size = len(values[0])
        slots = np.arange(self.count, self.count + size) % self.capacity
        for buffer, value in zip(self.data, values):
            buffer[slots] = value
        self.count += size

    def sample(self, rng, count):
        slots = rng.integers(0, min(self.count, self.capacity), count)
        return [field[slots] for field in self.data]


class Network:
    def __init__(self, rng):
        self.weights = []
        for inputs, outputs in [(FEATURES, 48), (48, 48), (48, len(RECIPES))]:
            matrix = rng.normal(0, np.sqrt(1.5 / inputs), (inputs, outputs)).astype(np.float32)
            self.weights.extend([matrix, np.zeros(outputs, dtype=np.float32)])
        self.m = [np.zeros_like(p) for p in self.weights]
        self.v = [np.zeros_like(p) for p in self.weights]
        self.iteration = 0

    def update(self, state, action, target):
        w1, b1, w2, b2, w3, b3 = self.weights
        h1 = np.maximum(0, state @ w1 + b1)
        h2 = np.maximum(0, h1 @ w2 + b2)
        q = h2 @ w3 + b3
        rows = np.arange(len(action))
        grad_q = np.zeros_like(q)
        grad_q[rows, action] = np.clip(q[rows, action] - target, -1, 1) / len(action)
        grad_h2 = (grad_q @ w3.T) * (h2 > 0)
        grad_h1 = (grad_h2 @ w2.T) * (h1 > 0)
        gradients = (
            state.T @ grad_h1, grad_h1.sum(axis=0),
            h1.T @ grad_h2, grad_h2.sum(axis=0),
            h2.T @ grad_q, grad_q.sum(axis=0),
        )
        self.iteration += 1
        correction = 0.00055 * np.sqrt(1 - 0.999 ** self.iteration) / (1 - 0.9 ** self.iteration)
        for weight, first, second, grad in zip(self.weights, self.m, self.v, gradients):
            first *= 0.9
            first += 0.1 * grad
            second *= 0.999
            second += 0.001 * grad ** 2
            weight -= correction * first / (np.sqrt(second) + 1e-8)


def train(rounds, seed, output):
    rng = np.random.default_rng(seed)
    network = Network(rng)
    target = [p.copy() for p in network.weights]
    replay = Replay(110_000)
    population, steps = 40, DURATION // DECISION
    gamma = 0.91
    for epoch in range(rounds):
        scenarios = rng.choice(tuple(SCENARIOS), population)
        seeds = rng.integers(0, 75_000, population)
        goals = rng.uniform(0.46, 0.82, population)
        board = IsletBatch(scenarios, seeds, goals, variation=rng.uniform(0.73, 1.40))
        eps = max(0.065, 0.94 * (0.946 ** epoch))
        returns = np.zeros(population)
        for index in range(steps):
            state = board.state()
            greedy = np.argmax(predict(network.weights, state), axis=1)
            random_action = rng.integers(0, len(RECIPES), population)
            action = np.where(rng.random(population) < eps, random_action, greedy)
            reward = board.step(action)
            returns += reward
            done = np.full(population, index == steps - 1, dtype=np.float32)
            replay.add(state, action, reward, board.state(), done)
            if replay.count < 2000:
                continue
            old, selected, sample_reward, new, terminal = replay.sample(rng, 112)
            best = np.argmax(predict(network.weights, new), axis=1)
            next_target = predict(target, new)[np.arange(len(best)), best]
            network.update(old, selected, sample_reward + gamma * next_target * (1 - terminal))
            if network.iteration % 140 == 0:
                target = [p.copy() for p in network.weights]
        if epoch == 0 or (epoch + 1) % 20 == 0 or epoch + 1 == rounds:
            print(f"round {epoch + 1:3d}/{rounds} · mean return {returns.mean():.2f}", flush=True)

    np.savez_compressed(output, **{f"p{i}": p for i, p in enumerate(network.weights)})
    summary = {
        "algorithm": "Double DQN", "seed": seed, "rounds": rounds,
        "training_episodes": rounds * population, "gradient_updates": network.iteration,
        "architecture": [FEATURES, 48, 48, len(RECIPES)],
        "training_seed_range": [0, 74999], "discount": gamma,
    }
    Path(output).with_name("policy.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--rounds", type=int, default=146)
    parser.add_argument("--seed", type=int, default=73)
    parser.add_argument("--output", type=Path, default=POLICY_PATH)
    args = parser.parse_args()
    train(args.rounds, args.seed, args.output)
