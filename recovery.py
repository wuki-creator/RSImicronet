"""R0 islet recovery benchmark. All biological measurements are synthetic."""

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np

from hardware.chip import CHANNELS, FLOW_ROWS, WELL


ROOT = Path(__file__).resolve().parent
ARTIFACTS = ROOT / "recovery_results"
SCENARIOS = ("reversible", "persistent", "loss")
ARMS = ("healthy", "vehicle", "amplifier", "fixed", "controller", "dual", "adaptive", "matched")
DAYS = 6
SIDE = 20
PULSE_SECONDS = 8 * 60
FLOW_DT = 1.0
END_SECONDS = 30 * 60
WIDTH, HEIGHT = 250e-6, 80e-6
VISCOSITY, DENSITY = 1e-3, 1000.0
# A and B are dimensionless synthetic actions. They are not named compounds.
ACTIONS = np.array([(a, b) for a in (0.0, 0.45, 0.90) for b in (0.0, 0.45, 0.90)])
T = np.arange(0, END_SECONDS + FLOW_DT, FLOW_DT)
R0_CHAMBER_UL = np.pi * WELL[2] ** 2 * 0.40
MESH_X, MESH_Y = np.meshgrid(np.linspace(-1, 1, SIDE), np.linspace(-1, 1, SIDE))
ROI = MESH_X**2 + MESH_Y**2 < 0.87**2
BACKGROUND = MESH_X**2 + MESH_Y**2 > 0.92**2


def line_length(points):
    return np.linalg.norm(np.diff(np.asarray(points), axis=0), axis=1).sum()


L_MM = np.array([line_length(CHANNELS[i]) + abs(row - 13) + line_length(CHANNELS[5])
                 for i, row in enumerate(FLOW_ROWS)])
OUTLET_MM = line_length(CHANNELS[7])
WASTE_MM = line_length(CHANNELS[6])


def resistance_per_m(width=WIDTH, height=HEIGHT):
    odd = np.arange(1.0, 100, 2)
    correction = 1 - 192 * height / (np.pi**5 * width) * np.sum(
        np.tanh(odd * np.pi * width / (2 * height)) / odd**5
    )
    return 12 * VISCOSITY / (width * height**3 * correction)


def velocity_field(flow_ul_min, size=61):
    """Fully developed rectangular-duct Poisson solution with no slip."""
    x = np.linspace(-WIDTH / 2, WIDTH / 2, size)
    z = np.linspace(0, HEIGHT, size)
    gradient = resistance_per_m() * flow_ul_min * 1e-9 / 60
    velocity = np.zeros((size, size))
    for n in range(1, 100, 2):
        k = n * np.pi / HEIGHT
        ratio = (np.exp(k * (np.abs(x) - WIDTH / 2))
                 + np.exp(-k * (np.abs(x) + WIDTH / 2))) / (1 + np.exp(-k * WIDTH))
        velocity += (1 - ratio)[None, :] * np.sin(k * z)[:, None] / n**3
    velocity *= 4 * gradient * HEIGHT**2 / (VISCOSITY * np.pi**3)
    return x * 1e6, z * 1e6, velocity * 1000


def tracer(flow_ul_min, pulse_s=PULSE_SECONDS, recovery=1.0, external_ul=0.50):
    """Centerline plug delay plus a well-mixed chamber mass balance, vectorized in flow."""
    q = np.atleast_1d(np.asarray(flow_ul_min, dtype=float))
    paths = np.array([1, 2])  # L2 and L3 carry the two virtual action components.
    delay = 60 * (external_ul + L_MM[paths] * WIDTH * HEIGHT * 1e9 / 1000) / q[:, None]
    tau = 60 * R0_CHAMBER_UL / q[:, None]
    effective_t = T[:, None, None] - delay[None, :, :]
    rise = -np.expm1(-np.maximum(effective_t, 0) / tau)
    tail = -np.expm1(-np.maximum(effective_t - pulse_s, 0) / tau)
    return recovery * (rise - tail)


def transport_summary():
    rows = []
    resistance = resistance_per_m()
    diameter = 2 * WIDTH * HEIGHT / (WIDTH + HEIGHT)
    for q in (2.0, 4.0, 6.0):
        v = q * 1e-9 / 60 / (WIDTH * HEIGHT)
        concentrations = tracer(q)[:, 0, :]
        line = concentrations[:, 0]
        indices = [int(np.flatnonzero(line >= threshold)[0]) for threshold in (0.1, 0.5, 0.9)]
        q_si = q * 1e-9 / 60
        length = max(L_MM[1:3]) + OUTLET_MM
        bypass_ratio = (line_length(CHANNELS[5][-2:]) + OUTLET_MM) / (
            WASTE_MM + line_length(CHANNELS[5][-2:]) + OUTLET_MM)
        rows.append({"flow": q, "reynolds": DENSITY * v * diameter / VISCOSITY,
                     "mean_velocity_mm_s": v * 1000, "drop_pa": resistance * length / 1000 * q_si,
                     "slot_wall_shear_pa": 6 * VISCOSITY * v / HEIGHT,
                     "chamber_scale_shear_pa": 6 * VISCOSITY * q_si / (2 * WELL[2] * 1e-3 * 0.0004**2),
                     "t10": indices[0], "t50": indices[1], "t90": indices[2],
                     "auc_error_pct": 100 * (np.trapezoid(line, dx=FLOW_DT) / PULSE_SECONDS - 1),
                     "residual_120_pct": 100 * float(line[PULSE_SECONDS+120] / line.max()),
                     "bypass_open_fraction_ideal": bypass_ratio, "qa_trace_a": line[::5].tolist(),
                     "qa_trace_b": concentrations[::5, 1].tolist()})
    x, z, u = velocity_field(4)
    integrated = np.trapezoid(np.trapezoid(u * 1e-3, x * 1e-6, axis=1), z * 1e-6)
    return {"rows": rows, "width_um": WIDTH * 1e6, "height_um": HEIGHT * 1e6,
            "path_mm": L_MM.tolist(), "chamber_ul": R0_CHAMBER_UL, "cad_path": CHANNELS,
            "trace_time_s": T[::5].tolist(), "pulse_s": PULSE_SECONDS,
            "velocity": {"x_um": x.tolist(), "z_um": z.tolist(), "mm_s": u.round(5).tolist(),
                         "integral_error_pct": 100 * (integrated / (4e-9 / 60) - 1)}}


@dataclass
class Cohort:
    seeds: np.ndarray
    scene: np.ndarray
    quality: np.ndarray
    viable: np.ndarray
    flow: np.ndarray
    repair: np.ndarray
    spontaneous: np.ndarray
    burden: np.ndarray
    delivery: np.ndarray
    texture: np.ndarray
    gain: np.ndarray
    noise: np.ndarray
    failures: np.ndarray


def cohort(seeds, scene=None, flow_override=None):
    seeds = np.asarray(seeds)
    n = len(seeds)
    random = [np.random.default_rng(int(seed)) for seed in seeds]
    scales = np.array([rng.uniform(-1, 1, 10) for rng in random])
    scene = np.broadcast_to(np.asarray(scene if scene is not None else np.arange(n) % 3), (n,))
    flow = (4 + 1.6 * scales[:, 0] if flow_override is None
            else np.broadcast_to(np.asarray(flow_override, dtype=float), (n,)))
    delivery = np.trapezoid(tracer(flow), dx=FLOW_DT, axis=0) / PULSE_SECONDS
    delivery *= (0.84 + 0.12 * scales[:, 1])[:, None]
    radius = (0.72 + 0.055 * scales[:, 2])[:, None, None]
    angle = scales[:, 3, None, None] * np.pi
    r2 = (MESH_X - 0.035 * scales[:, 4, None, None])**2 + MESH_Y**2
    texture = np.maximum(0, 1 - r2 / radius**2)**0.52
    texture *= 0.87 + 0.13 * np.sin(8 * MESH_X + angle) * np.cos(7 * MESH_Y - angle)
    noise = np.asarray([rng.normal(0, 1, (DAYS + 3, SIDE, SIDE)) for rng in random])
    failures = np.asarray([rng.random(DAYS + 3) < 0.018 for rng in random])
    # A biological counterfactual for each scene, not treatment efficacy estimates.
    return Cohort(seeds, scene, np.choose(scene, [0.50, 0.46, 0.62]) + scales[:, 5] * 0.12,
                  np.choose(scene, [0.94, 0.90, 0.55]) + scales[:, 6] * 0.05, flow,
                  np.choose(scene, [0.38, 0.05, 0.26]) * (1 + 0.25 * scales[:, 7]),
                  np.choose(scene, [0.055, 0.019, 0.038]) * (1 + 0.3 * scales[:, 8]),
                  np.choose(scene, [0.009, 0.027, 0.018]), delivery,
                  texture, 1 + 0.20 * scales[:, 9], noise, failures)


def cmos(batch, quality, viable, amplifier, day):
    """Frame from a fluorescence-only sensor with flat-field, shot/read noise and clipping."""
    y, x = MESH_Y[None], MESH_X[None]
    flat = 1 - 0.13 * (x*x + y*y) / 2
    amplitude = 0.22 + 0.64 * quality + 0.23 * amplifier
    photons = 320 + 5900 * flat * batch.gain[:, None, None] * (
        amplitude[:, None, None] * np.sqrt(viable[:, None, None]) * batch.texture
        + 0.045 * (x + 1) / 2)
    photons *= 1 - 0.012 * day
    electrons = photons + np.sqrt(np.maximum(photons, 1) + 9.0**2) * batch.noise[:, day]
    raw = np.clip(np.rint(21 + electrons * 0.32), 0, 4095).astype(np.uint16)
    corrected = np.maximum((raw.astype(float) - 21 - 320 * 0.32) / (5900 * 0.32 * flat), 0)
    corrected -= np.median(corrected[:, BACKGROUND], axis=1)[:, None, None]
    corrected = np.clip(corrected, 0, 1)
    bad = batch.failures[:, day] | ((raw == 4095).mean(axis=(1, 2)) > 0.01)
    return corrected.astype(np.float32), raw, bad


def apply_exposure(batch, action):
    return ACTIONS[action] * batch.delivery


def transition(batch, quality, viability, exposure, healthy=False):
    a, b = exposure.T
    if healthy:
        return quality.copy(), viability.copy()
    extra_recovery = batch.repair * b / (0.30 + b)
    quality = np.clip(quality + (1 - quality) * (batch.spontaneous + extra_recovery)
                      - batch.burden - 0.028 * b*b - 0.042*a*b, 0, 1)
    viability = np.clip(viability - 0.003 - 0.012*b*b - 0.015*a*a, 0, 1)
    return quality, viability


def assay(quality, viable, acute_a=0):
    """Same virtual low/high glucose challenge in every arm, in healthy-reference units."""
    acute = 1 + 0.72 * acute_a
    phase1 = viable * quality**1.30 * acute
    phase2 = viable * quality**0.88 * acute
    return np.stack([phase1, phase2], axis=-1)


def image_features(frames):
    pixels = frames[:, ROI]
    return np.column_stack((pixels.mean(axis=1), pixels.std(axis=1), (pixels > 0.14).mean(axis=1)))


def roll(batch, action_fn, healthy=False, *, response=None):
    """Policy sees current/past images, flow and actions. It never sees plant parameters."""
    n = len(batch.seeds)
    q = np.full(n, 0.98) if healthy else batch.quality.copy()
    v = np.full(n, 0.985) if healthy else batch.viable.copy()
    frame, raw, bad = cmos(batch, q, v, np.zeros(n), 0)
    first_frame = frame
    first_assay = assay(q, v)
    out = {"frames": [frame], "raw": [raw], "quality": [q], "viable": [v], "qc": [bad],
           "assay": [first_assay], "actions": [], "exposure": []}
    for day in range(DAYS + 2):
        if day < DAYS:
            chosen = np.asarray(action_fn(out, first_frame, batch.flow, day, bad), dtype=int)
            action = np.where(bad, 0, chosen)
        else:
            action = np.zeros(n, dtype=int)
        exposure = apply_exposure(batch, action)
        if response is None:
            q, v = transition(batch, q, v, exposure, healthy)
            acute = exposure[:, 0]
        else:
            q, v, acute = response(batch, q, v, exposure)
        frame, raw, bad = cmos(batch, q, v, acute, day+1)
        for key, value in (("frames", frame), ("raw", raw), ("quality", q), ("viable", v), ("qc", bad),
                           ("assay", assay(q, v, acute)), ("actions", action), ("exposure", exposure)):
            out[key].append(value)
    return {key: np.asarray(values) for key, values in out.items()}


def fixed(action):
    return lambda history, baseline, flow, day, bad: np.full(len(flow), action, dtype=int)


def recovery_pass(result, healthy, *, phase_vs_healthy=0.85, viability_vs_healthy=0.90,
                  min_phase1_gain_baseline=0.10):
    assay_gate = np.all(result["assay"][-1] >= phase_vs_healthy * healthy["assay"][-1], axis=-1)
    viability_gate = result["viable"][-1] >= viability_vs_healthy * healthy["viable"][-1]
    improvement = result["assay"][-1, :, 0] > result["assay"][0, :, 0] + min_phase1_gain_baseline
    return assay_gate & viability_gate & improvement & ~result["qc"][-1]


@lru_cache(maxsize=1)
def benchmark_file():
    import json

    return json.loads((ARTIFACTS / "benchmark.json").read_text(encoding="utf-8"))
