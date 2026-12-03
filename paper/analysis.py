"""Paired, seed-level inference and manuscript figures. Run from the repository root."""
import csv
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from cluster_engine import CHIPS
from hardware.chip import CHANNELS, WELL
from recovery import SCENARIOS, tracer

PAPER = Path(__file__).resolve().parent
RESULTS, FIGURES = PAPER / "results", PAPER / "figures"
LABELS = ["Reversible", "Persistent", "Mass loss"]
COLORS = ["#147269", "#996632", "#495D8A"]
plt.rcParams.update({"font.size": 9, "axes.spines.right": False, "axes.spines.top": False,
                     "svg.fonttype": "none", "svg.hashsalt": "rsimicronet", "legend.frameon": False})


def read(path):
    with path.open(encoding="utf8", newline="") as stream:
        return list(csv.DictReader(stream))


def paired(values):
    rng = np.random.default_rng(81721)
    resamples = rng.choice(values, size=(10000, len(values)), replace=True).mean(axis=1)
    return [float(np.mean(values)), *np.quantile(resamples, [0.025, 0.975]).tolist()]


def save(fig, name):
    fig.savefig(FIGURES / f"{name}.svg", metadata={"Date": None})
    fig.savefig(FIGURES / f"{name}.png", dpi=360)
    plt.close(fig)


def design():
    fig, (layout, curve) = plt.subplots(1, 2, figsize=(7.0, 2.45), layout="constrained")
    for index, path in enumerate(CHANNELS):
        x, y = np.array(path).T
        layout.plot(x, y, color=("#597C8E" if index < 5 else "#147269"), lw=1.8)
    layout.add_patch(plt.Circle(WELL[:2], WELL[2], color="#BA7141"))
    layout.annotate("Chamber", WELL[:2], xytext=(49, 5), arrowprops={"arrowstyle":"-","color":"#555"})
    layout.set(aspect="equal", xlabel="Chip length (mm)", ylabel="Width (mm)", ylim=(0, 26))
    layout.set_title("A   Channel geometry", loc="left", weight="bold")
    for flow, color in zip([2, 4, 6], COLORS):
        response = tracer(flow)[:, 0, 0]
        curve.plot(np.arange(len(response))/60, response, color=color, label=f"{flow} µL/min")
    curve.axvline(8, ls=":", color="#555", lw=0.8)
    curve.set(xlim=(0,18), xlabel="Time (min)", ylabel="Chamber / inlet tracer")
    curve.set_title("B   Response to an 8-min pulse", loc="left", weight="bold")
    curve.legend(fontsize=8)
    save(fig, "transport")


def washout():
    rows = read(RESULTS/"washout.csv")
    if len(rows) != 3 * 192 * 8:
        raise ValueError("Unexpected number of arm observations")
    lookup = {(float(r["repair_scale"]), r["scenario"], int(r["seed"]), r["arm"]):r for r in rows}
    if len(lookup) != len(rows):
        raise ValueError("Duplicate arm or seed")
    original = read(PAPER.parent / "recovery_results" / "holdout.csv")
    for row in original:
        replay = lookup[1.0, row["scenario"], int(row["seed"]), row["arm"]]
        for key in ("pre_phase1","on_phase1","wash_phase1","wash_phase2","viability","a","b"):
            np.testing.assert_allclose(float(replay[key]),float(row[key]), rtol=1e-5, atol=1e-6)
        assert replay["passed"] == row["passed"]
    fig, axes = plt.subplots(1, 2, figsize=(7.15,3), layout="constrained")
    summary = []
    for i, scenario in enumerate(SCENARIOS):
        seeds = range(91000+i*64,91000+(i+1)*64)
        for x, scale in enumerate([0,0.5,1]):
            def column(arm, key):
                return np.array([float(lookup[scale,scenario,s,arm][key]) for s in seeds])
            endpoint = column("adaptive","wash_phase1")
            record = {"scenario":scenario,"scale":scale}
            for ref in ["vehicle","fixed","matched"]:
                record[ref] = paired(endpoint-column(ref,"wash_phase1"))
            record["matched_exposure_error"] = max(abs(column("adaptive",k)-column("matched",k)).max() for k in ["a","b"])
            record["passed"] = sum(lookup[scale,scenario,s,"adaptive"]["passed"]=="True" for s in seeds)
            summary.append(record)
            m,lo,hi = record["vehicle"]
            axes[0].errorbar(x+(i-1)*0.11,m,yerr=[[m-lo],[hi-m]],fmt="o",capsize=2,
                             color=COLORS[i],label=LABELS[i] if x==0 else None)
            if scale == 1:
                diff = endpoint-column("matched","wash_phase1")
                rng=np.random.default_rng(100+i)
                axes[1].scatter(i+rng.uniform(-.14,.14,64),diff, s=7, alpha=.45,color=COLORS[i])
                axes[1].plot(i, diff.mean(), marker="_", markersize=18,color="black")
    axes[0].set(xticks=[0,1,2],xticklabels=["0","0.5","1"],xlabel="Multiplier on repair coefficient",
                ylabel="Paired difference in phase 1")
    axes[0].set_title("A   Adaptive minus vehicle",loc="left",weight="bold")
    axes[0].legend(fontsize=8)
    axes[1].set(xticks=range(3),xticklabels=LABELS,ylabel="Paired difference in phase 1")
    axes[1].set_title("B   Effect of action order",loc="left",weight="bold")
    for ax in axes:
        ax.axhline(0, color="#585858", ls=":", lw=.9)
    save(fig,"washout")
    return summary


def rack():
    data = read(RESULTS/"rack_audit.csv")
    trials = read(RESULTS/"rack_rounds.csv")
    assert len(trials)==162 and len(data)==54
    mat = lambda key: np.array([[float(next(r[key] for r in data if r["slot"]==slot and r["scenario"]==scene))
                               for slot in CHIPS] for scene in SCENARIOS])
    gain = mat("retained_score")-mat("base_score")
    phase = mat("retained_phase")-mat("base_phase")
    fig, axes = plt.subplots(2,1,figsize=(7.15,3.6),layout="constrained")
    for ax,values,title in zip(axes,[gain,phase],["A   Change in profile-specific objective","B   Change in mean washout function"]):
        lim=max(1e-5,abs(values).max())
        im=ax.imshow(values,aspect="auto",cmap="PuOr",vmin=-lim,vmax=lim,interpolation="nearest")
        ax.set(yticks=range(3),yticklabels=LABELS,xticks=range(18),xticklabels=CHIPS)
        ax.tick_params(axis="x",labelsize=7, length=0)
        ax.set_title(title,loc="left",weight="bold")
        fig.colorbar(im,ax=ax,shrink=.8,format="%.3f")
    save(fig,"rack")
    return dict(attempts=len(trials),accepted=sum(r["accepted"]=="True" for r in trials),
                changed=int((mat("versions")>0).sum()),positive_score=int((gain>1e-9).sum()),
                negative_score=int((gain < -1e-9).sum()), positive_phase=int((phase>1e-9).sum()),
                negative_phase=int((phase < -1e-9).sum()),score_range=[gain.min(),gain.max()],
                phase_range=[phase.min(),phase.max()],units=[mat("audit_units").min(),mat("audit_units").max()])


if __name__=="__main__":
    FIGURES.mkdir(exist_ok=True)
    design()
    stats = {"washout":washout(),"rack":rack()}
    (RESULTS/"statistics.json").write_text(json.dumps(stats, indent=2)+"\n", encoding="utf8")
    print(json.dumps(stats,indent=2))
