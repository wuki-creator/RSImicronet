# RSImicronet

An executable, 18-position microfluidic islet simulator with optical feedback, a virtual-cell image predictor, recurrent valve control and separately versioned chip policies. The rack, sensor frames, perturbations and functional readouts are synthetic. The software runs locally on CPU.

**Research article** · [Read online](paper/manuscript.md) · [Download PDF](paper/RSImicronet.pdf) · [Per-seed and per-update data](paper/results)

**Hardware and project plan** · [Six-channel valve driver, KiCad board and wiring](hardware/fabrication/01_PCB/) · [项目研发计划书](docs/project-plan.md) · [计划书 PDF](docs/project-plan.pdf) · [广东侧研究论证技术节选](docs/proposal-excerpts.md)

The study asks whether feedback contributes to post-washout function beyond delivering a modeled intervention. Across 192 virtual preparations, the nominal adaptive policy improved the phase-1 proxy relative to vehicle. Reversing its delivered sequence gave the same or slightly higher mean response. Removing the repair mechanism made all three vehicle contrasts negative. Across 54 rack configurations, 46/162 local updates passed the release gate. The largest absolute change in mean washout function on a common audit panel was below 0.002. These results characterize the simulator and its evaluation design. Empirical validation requires calibrated exposure and independently measured secretion.

![Animation of the virtual laboratory rack and simulated control traces](media/rack-demo.gif)

## Start the workbench

Use Python 3.11 or later and a CPU build of PyTorch supported on your platform. In an activated virtual environment, run these commands from the repository root.

```shell
python -m pip install -r requirements.txt
python server.py --port 8765
```

Open [the rack](http://127.0.0.1:8765/cluster.html), [single-preparation recovery](http://127.0.0.1:8765/recovery.html), or [interactive API documentation](http://127.0.0.1:8765/docs). The rack interface is in Chinese. It supports sample registration, six-compound screening under assumed response mechanisms, transport calculations, 3D animation, job replay and lineage. The first launch creates 18 synthetic samples and an empty SQLite job history. Run a combination job with one or more RSI rounds to populate the live trajectories. Use a single server worker for the local workbench. Set `ISLET_CLUSTER_DB` to choose another database path.

## Reproduce the paper

```shell
python -m paper.experiments
python -m paper.analysis
```

The first command runs inference from the distributed CPU checkpoints. It writes three result tables. The second checks nominal rollouts against the archived holdout, computes paired contrasts and renders all three figures as PNG and SVG. To regenerate the typeset article, install ReportLab and run `python -m paper.render`. To retrain the four offline checkpoint variants, run `python recovery_train.py` in a separate checkout; that command rewrites the recovery artifacts. Retraining and regenerating the published-checkpoint analysis answer different reproducibility questions.

| Result | Unit of observation |
| --- | --- |
| [Washout experiment](paper/results/washout.csv) | Seed × injury scenario × repair multiplier × arm. The same seed is reused across arms and mechanism settings. |
| [Release trials](paper/results/rack_rounds.csv) | One candidate proposal. The rejection field records all failed gates. |
| [Common audit](paper/results/rack_audit.csv) | Paired means for a retained and initial adapter on 32 reserved seeds per context. |
| [Summary statistics](paper/results/statistics.json) | Effect and interval for each paired contrast, plus descriptive rack counts. |

The checked CPU environment used Python 3.14.6, NumPy 2.5.3, PyTorch 2.14.0+cpu, Matplotlib 3.11.2, FastAPI 0.162.0, Pydantic 2.13.4 and Uvicorn 0.54.0. Run from the project root. Numerical tolerances in the analysis allow small floating-point differences.

## Implementation

- `recovery.py`, `recovery_train.py` implement transport, synthetic tissue and camera dynamics, checkpoint training and matched counterfactuals.
- `cluster_engine.py`, `rsi_engine.py` implement shared supply, Perturb prediction, recurrent action selection, bounded adapters and holdout-based release.
- `screen_engine.py` implements exploratory paired screens. Catalogue coefficients are uncalibrated mechanism hypotheses.
- `cluster.py`, `server.py`, `web/` provide the local API, persistence, interactive workbench and GIF export. Frontend dependency licenses are included under `web/vendor/`.
- `hardware/chip.py` defines chip geometry and exports channel drawings. `hardware/pcb.py` and `hardware/check_pcb.py` generate and check the preliminary six-channel driver-board layout. Material and device tolerances require physical calibration.
- `simulation.py`, `train.py` and `policy.npz` support a separate short-horizon fluorescence-tracking demonstration. The paper evaluates the six-day plus washout model.
