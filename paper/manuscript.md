# Testing adaptive microfluidic control against a washout endpoint in a virtual islet rack

Computational research article · RSImicronet · December 2026

## Abstract

An islet can brighten during stimulation and still secrete poorly after withdrawal. This distinction complicates the use of optical feedback to screen interventions for persistent effects. We built an 18-position virtual microfluidic rack in which a controller observes synthetic fluorescence, while a separate model readout assesses function after washout. Across 192 paired virtual preparations, adaptive control increased mean post-washout first-phase function relative to vehicle by 0.286, 0.045 and 0.108 healthy-reference units in three injury models. Reversing the order of the same delivered actions matched or exceeded those gains. Removing the modeled repair mechanism reversed the sign of every vehicle contrast. In a crossed experiment, 46 of 162 chip-specific updates passed release criteria. Audited composite scores rose in 34 of 54 chip–scenario settings, while mean functional changes in every setting were smaller than 0.002 in absolute units. These controls localize the apparent recovery mainly to the assumed response to exposure. They identify a practical experimental question: does feedback outperform an exposure-matched schedule when secretion is measured independently after washout?

## Introduction

A controller that optimizes fluorescence can reward an acute secretory response even when the preparation loses viable tissue. Conversely, a policy that predicts fluorescence more accurately may choose exactly the same actions as its predecessor. Distinguishing these cases requires three comparisons: treated versus vehicle, feedback versus a schedule with the same exposure, and the outcome of updating the controller versus keeping it fixed.

Microfluidic human-islet systems have already combined time-resolved stimulation with independent insulin sensing [1]. Hyperelastic valve networks have routed stimulation and collection around a single islet [2]. Image-conditioned reinforcement learning has also been used to manipulate microbeads in a pneumatic microfluidic apparatus [3]. Each establishes a component of the engineering premise. The unresolved issue for this study is how to evaluate an adaptive controller when transport, imaging and endocrine function can each change the apparent benefit.

RSImicronet makes these comparisons executable. Its virtual rack links flow allocation, image formation, perturbation prediction, valve selection and versioned chip-specific updates. We ask how much of a post-washout advantage survives two interventions on the model: reversing action order at matched exposure and reducing the coefficient that makes exposure reparative. All observations reported here are simulated.

<!-- page -->

## Results

### Flow sharing sets the delivery time scale

Three banks supply six virtual chips each. With all six positions active, a request for 6 µL/min per chip and a bank capacity of 24 µL/min yields 4 µL/min per chip. A delayed, well-mixed chamber attenuates a square inlet pulse. At 2, 4 and 6 µL/min, the nominal L2 chamber signal reached 90% of the inlet amplitude at 213, 107 and 71 seconds, respectively. Two minutes after inlet shutoff, it retained 42.5%, 6.47% and 0.98% of its peak. A fixed waiting time therefore corresponds to markedly different residual concentrations across flows.

![Channel coordinates and chamber response](figures/transport.png)

**Figure 1. Delivery at the culture chamber.** A, modeled channel centerlines and well location in chip coordinates. B, concentration relative to a unit inlet pulse on L2 at three specified flow rates. The dotted line marks inlet shutoff. Each curve is a deterministic transport calculation. Bend losses, adsorption and measured chamber velocities are outside this calculation.

### The simulator separates the optical and functional endpoints

A conditional image model predicts the next corrected 20 × 20 frame for each legal action. A recurrent policy scores the alternatives using the observed image history, flow and previous commands. The nominal offline adaptive checkpoint had a mean absolute next-frame error of 0.01130 on a separate synthetic image cohort, compared with 0.01265 for the original checkpoint and 0.01703 for repeating the current frame. These errors use normalized pixel intensity. The functional evaluation instead reads a latent-state secretion proxy after two action-free days. The image and assay are distinct outputs but share the same simulated tissue state.

The rack retains command histories, estimated exposure, raw 12-bit frames, endpoint quality flags and the versions used for each run. An exploratory catalogue maps compound names to hypothetical mechanisms. All quantitative comparisons below use the two dimensionless action axes; the compound labels carry no experimentally fitted potency.

<!-- page -->

### An exposure-matched schedule reproduces the apparent benefit

The nominal model produced adaptive-minus-vehicle differences of 0.2864 (95% paired Monte Carlo interval 0.2766 to 0.2963) in reversible dysfunction, 0.0446 (0.0408 to 0.0484) in persistent injury and 0.1082 (0.1024 to 0.1139) in viable-mass loss. Both phase and viability thresholds, baseline improvement and endpoint image quality were satisfied in only 2 of 64 reversible preparations and in 0 of 64 in each other scenario. A higher mean outcome and recovery of an individual preparation are different estimands.

![Mechanism sensitivity and dose-matched ordering](figures/washout.png)

**Figure 2. Dependence of post-washout benefit on the repair term and on schedule order.** A, within-seed adaptive-minus-vehicle difference in first-phase function relative to the same healthy reference. Points and whiskers show means and 95% paired bootstrap intervals, with 64 seeds per scenario. Horizontal offsets separate the scenarios at the same multiplier. B, individual adaptive-minus-reversed-order differences at the nominal multiplier. Horizontal ticks mark means. Both panels include all endpoint observations, including camera failures. Camera quality also enters the separate binary recovery criterion.

Reversing executed commands across quality-eligible days preserved each seed's total delivered A and B exposure to floating-point precision. Adaptive-minus-reversal means were −0.00169, −0.00135 and 0.00000 across the three scenarios. Against the original frozen feedback policy, the corresponding means were −0.00033, +0.00023 and 0.00000. The reversed sequence is a retrospective counterfactual constructed from the adaptive sequence; it quantifies the contribution of the realized ordering, rather than the performance of a prospectively deployable policy.

Halving the repair coefficient reduced the three vehicle contrasts to +0.1730, +0.0110 and +0.0557. Setting it to zero yielded −0.0253, −0.0130 and −0.0142 as modeled exposure costs persisted. The sign change identifies the assumption that drives the nominal finding.

<!-- page -->

### Release criteria favor image calibration more often than controller updates

We crossed 18 chip-specific adaptation profiles with all three injury models. Each of the 54 contexts started from the same pretrained model and identity adapters and evaluated three update proposals. Of 162 proposals, 46 passed the release criteria: 32 of 65 image-only proposals, 14 of 54 joint proposals and 0 of 43 controller-only proposals. Operator selection was adaptive, and proposal difficulty varied across contexts. These counts describe the realized release process and do not establish a causal ranking of operators.

![Audit of all 18 profiles in each scenario](figures/rack.png)

**Figure 3. Performance after release on a common audit panel.** Each cell compares the retained adapter with the unadapted checkpoint for a single profile and injury scenario. A, change in that profile's composite objective. B, change in the mean of the two raw functional proxies after washout. Each scenario uses the same 32 independent virtual preparations for all 18 profiles. Scales are centered on zero separately by panel. Columns A01–C06 denote software configurations, and the three banks use different objective weights.

At least one update passed in 36 contexts. On seeds reserved for the common audit, the composite score increased in 34 contexts and decreased in two; 18 retained the identity adapter. Changes ranged from −0.00083 to +0.01903 in the corresponding profile's score units. Mean washout function increased in 18 contexts and decreased in ten. Its full range of change was −0.00191 to +0.00157. The remaining 26 changed by at most 1 × 10⁻⁹. Thus a successful release can improve a weighted engineering objective while leaving endocrine output effectively unchanged. Two adverse composite changes also illustrate the sampling uncertainty of the release gate.

<!-- page -->

## Materials and methods

### Coupled transport, tissue and observation models

The nominal rectangular channel is 250 µm wide and 80 µm high. A fully developed Newtonian duct solution supplies the velocity field and hydraulic resistance. Path volume and an assumed upstream volume of 0.50 µL determine the inlet delay. The well is approximated by a cylinder of radius 1.30 mm and depth 0.40 mm. Its mixing time constant is volume divided by flow. The integrated response to a 480-second pulse and a seed-specific delivery factor determine exposure for each action. Integrating to near-complete clearance largely removes timing differences from the daily exposure. The daily assay therefore cannot establish how flow transients alter minute-scale secretion.

A preparation has functional capacity q and viable fraction v. For delivered inputs a and b, the daily recovery increment is (1 − q) times the sum of spontaneous recovery and r b/(0.30 + b), where r is the seed-specific repair coefficient. Injury burden and costs 0.028 b² + 0.042 ab are subtracted; the result is clipped to [0, 1]. Viability loses 0.003 + 0.012 b² + 0.015 a² per day. Nominal mean repair coefficients are 0.38, 0.05 and 0.26 for the three scenarios. Acute amplification multiplies the assay by 1 + 0.72 a. At washout, the functional proxies reduce to v q^1.30 and v q^0.88. A healthy counterfactual holds q = 0.98 and v = 0.985 fixed. These relations encode hypotheses about response; none of the coefficients was fitted to donor data.

The camera combines a textured spatial field, illumination nonuniformity, gain variation, bleaching, noise and 12-bit clipping. The predictor learns a residual image from background and response latents. Its controller uses a 64-unit gated recurrent unit and two 128-unit hidden layers to score nine actions on a 3 × 3 grid. It learns from one-step changes in model function penalized for exposure. The deployed selector combines action value with a bounded predicted brightness change and an exposure penalty. An image-quality failure forces the carrier action.

### Paired counterfactual design

Offline development used 144 initial synthetic preparations and six increments of 45. Model selection reused a separate 45-preparation rollout panel and a distinct 45-preparation image panel. We evaluated the frozen checkpoints on seeds 91000–91191, 64 per injury scenario, and assessed image prediction on 96 separate preparations. Eight arms include a healthy reference, vehicle, acute amplifier, initial checkpoint, controller-only update, joint update, adaptively scheduled update and reversed exposure schedule. Intervention lasted six simulated days followed by two washout days. Identical seeds share noise, flow and initial state across arms. At each repair multiplier the policies ran anew. A composite pass requires both phase proxies at least 85% of their healthy references, viability at least 90% of its reference, a raw first-phase gain above 0.10 from baseline and a valid final frame.

<!-- page -->

### Chip-specific updates and uncertainty

A second experiment held network weights fixed and fitted bounded action-specific image gains and offsets, controller value biases, or both. The first rack command probed the combination and subsequent commands used the predictor and recurrent policy. Each profile contributed an observed synthetic trajectory, plus new same-scenario training simulations. Six update schedulers cross three sets of weights for function, viability, exposure and image error. The training and release cohort sizes also vary by profile. For each proposal, the gate compares candidate and incumbent on the same release seeds. It checks minimum composite gain, viability, function, image error, endpoint quality and a one-sided bootstrap bound. Resampling uses 1,200 replicates and a 90% bound, or 95% for the conservative scheduler. This empirical rule is inspired by policy improvement under uncertainty [4]; repeated selection on small cohorts limits its coverage.

For the reported common audit we scored retained and original adapters on 32 new seeds per scenario (starts 720000, 720100, 720200). These seeds are separate from fitting, release and the engine's internal audit. Audit image errors are averaged within virtual preparation. The headline functional intervals use 10,000 percentile bootstrap resamples of paired seed differences. They describe Monte Carlo variation conditional on the simulator and checkpoint. There were no biological replicates. The sensitivity contrasts are exploratory, with no multiplicity adjustment. The 18 rack profiles share audit preparations and are reported descriptively.

## Discussion

An apparently large treatment effect survived schedule reversal and collapsed when we weakened a single term in the tissue dynamics. Under these conditions, a vehicle comparison answers whether the modeled exposure changes the modeled tissue. It supplies little evidence that timing decisions, recursive updates or a named drug account for that change. Forecast error offers a useful engineering target of its own. The separate functional endpoint makes visible how rarely improvements in that target translate into larger post-washout gains.

A decisive physical test would pair islets from the same donor across a feedback schedule, a carrier control and a replay matched for measured chamber exposure. Independent outlet insulin measurements during a standardized post-washout challenge would complement the optical trace. A tracer calibration would establish delivery and clearance for each position before interpreting order effects. The donor would be the biological unit for a paired analysis. Such measurements could refute the assumed persistence term, identify a missing timing dependence, or demonstrate an advantage too small to resolve in this simulator.

## References and availability

[1] A. L. Glieberman et al. Synchronized stimulation and continuous insulin sensing in a microfluidic human islet on a chip designed for scalable manufacturing. Lab on a Chip 19, 2993–3010 (2019). [Article](https://doi.org/10.1039/C9LC00253G)

[2] C. Quintard et al. Microfluidic device integrating a network of hyper-elastic valves for automated glucose stimulation and insulin secretion collection from a single pancreatic islet. Biosensors and Bioelectronics 202, 113967 (2022). [Article](https://doi.org/10.1016/j.bios.2022.113967)

[3] T. Abe, S. Oh-hara, Y. Ukita. Integration of deep reinforcement learning to simple microfluidic system toward intelligent control: demonstration of simultaneous microbeads manipulation. Sensors and Actuators B: Chemical 397, 134636 (2023). [Article](https://doi.org/10.1016/j.snb.2023.134636)

[4] P. Thomas, G. Theocharous, M. Ghavamzadeh. High confidence policy improvement. Proceedings of Machine Learning Research 37, 2380–2388 (2015). [Article](https://proceedings.mlr.press/v37/thomas15.html)

The checkpoints, simulator, analysis scripts, per-seed outcomes and per-proposal decisions accompany this manuscript. [Code and data](https://github.com/wuki-creator/RSImicronet)
