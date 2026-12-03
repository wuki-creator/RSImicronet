"""Independent, bounded recursive adaptation of the simulator's two model outputs."""

import json
from hashlib import sha256

import numpy as np

from recovery import ACTIONS, DAYS, ROI, SCENARIOS, SIDE, assay, cohort, image_features, roll


VERSION = "rsi-r0.2"
OPERATORS = ("world", "controller", "joint")
SOURCES = {
    "metarsi":{"title":"Tan 等 2026 · MetaRSI","url":"https://arxiv.org/abs/2609.06396v2",
               "use":"把单模型和联合更新作为可比较的算子，外层按记录调整调度。"},
    "ucb":{"title":"Auer 等 2002 · UCB","url":"https://www2.compute.dtu.dk/pubdb/pubs/2088-full.html",
           "use":"结合已观察收益与探索项，给证据较少的更新以试验机会。"},
    "thompson":{"title":"Agrawal 和 Goyal 2012 · Thompson Sampling","url":"https://proceedings.mlr.press/v23/agrawal12.html",
                "use":"把采纳视为二元反馈，以 Beta 后验采样选择候选算子。"},
    "mopo":{"title":"Yu 等 2020 · MOPO","url":"https://proceedings.neurips.cc/paper/2020/hash/a322852ce0df73e204b7e67cbbef0d0a-Abstract.html",
            "use":"借鉴其对模型失配的关注。独立影像检查恶化时，优先校准预测端。"},
    "spibb":{"title":"Laroche 等 2019 · SPIBB","url":"https://proceedings.mlr.press/v97/laroche19a.html",
             "use":"动作样本不足时保留现行适配参数，并采用较小的更新步长。"},
    "confidence":{"title":"Thomas 等 2015 · 高置信策略改进","url":"https://proceedings.mlr.press/v37/thomas15.html",
                  "use":"借鉴以收益下界发布策略。此处在相同模拟种子上作配对自举，采用本地复核门槛。"},
    "image":{"title":"Jiang 等 2026 · PerturbedVAE","url":"https://proceedings.mlr.press/v306/jiang26ad.html",
             "use":"借鉴不变背景与扰动响应的分解，使用后续模拟 CMOS 影像误差评价预测。"},
    "islet":{"title":"Glieberman 等 2019 · 人胰岛芯片动态分泌","url":"https://pmc.ncbi.nlm.nih.gov/articles/PMC6814249/",
             "use":"将观测影像与独立的动态胰岛素分泌读出分开。"},
    "stress":{"title":"Marselli 等 2020 · 可逆与持续的 β 细胞功能障碍","url":"https://doi.org/10.1016/j.celrep.2020.108466",
              "use":"区分洗脱后部分恢复与持续损伤，并把存活、功能和累计暴露分别记录。"},
}
SCHEDULERS = (
    ("rotation","算子交替","按复核收益重排三类更新，并轮转保留探索。","metarsi"),
    ("ucb","置信上界探索","用平均收益和尝试次数优先复核证据较少的更新。","ucb"),
    ("thompson","Thompson 采样","根据各算子的采纳与退回次数更新后验并采样。","thompson"),
    ("deficit","模型失配诊断","根据最近一轮的独立影像误差和功能收益选择更新对象。","mopo"),
    ("trust","保守更新","动作样本不足时保留现行参数，支持充分时小步更新。","spibb"),
    ("joint","联合优先","先尝试双模型。联合更新退回后，重新比较单模型提案。","metarsi"),
)
# Independent constrained objectives for each rack bank.
GOALS = (
    ("图像预测优先", (1.0, 0.22, 0.018, 4.2),"image"),
    ("洗脱功能优先", (1.6, 0.34, 0.024, 1.5),"islet"),
    ("存活与低暴露优先", (1.0, 0.90, 0.052, 2.0),"stress"),
)
N_ACTIONS = len(ACTIONS)


def profile_for(chip):
    bank = "ABC".index(chip[0])
    slot = int(chip[1:])-1
    scheduler, label, description, method_source = SCHEDULERS[slot]
    goal, weights, outcome_source = GOALS[bank]
    priorities = np.zeros(3)
    priorities[(bank+slot)%3] = 0.0013
    priorities[(bank+slot+1)%3] = 0.0006
    return {"id":f"RSI-{chip}","version":VERSION,"scheduler":scheduler,"label":label,"description":description,
            "goal":goal,"weights":list(weights),"priorities":priorities.tolist(),"train_n":12+2*bank+slot,
            "release_n":8+bank+(slot%3),"audit_n":10+bank,"update_rate":round((0.72,0.65,0.53)[bank]*(0.68 if slot==4 else 1),3),
            "exploration":round(0.0016+0.00023*slot+0.00012*bank,6),"min_gain":0.00025+0.00008*bank,
            "confidence":0.95 if scheduler=="trust" else 0.90,"minimum_support":6 if scheduler=="trust" else 3,
            "sources":[method_source,outcome_source,"confidence"]}


def context_id(chip, sample, model_sha, recipe, amplitude, flow):
    data = [chip,sample,model_sha,recipe,amplitude,round(flow,6),VERSION]
    return sha256(json.dumps(data,sort_keys=True,separators=(",", ":")).encode()).hexdigest()[:20]


def initial_memory():
    return {"strategy_version":VERSION,"revision":0,"version":0,"source_job":None,"last":None,
            "adapter":{"gain":[1.0]*N_ACTIONS,"offset":[0.0]*N_ACTIONS,"value":[[0.0]*N_ACTIONS for _ in range(2)]},
            "operators":{op:{"attempts":0,"accepted":0,"mean_gain":0.0,"recent_gain":0.0} for op in OPERATORS}}


def frame_calibrator(adapters):
    gains = np.array([a["gain"] for a in adapters],dtype=np.float32)
    offsets = np.array([a["offset"] for a in adapters],dtype=np.float32)

    def calibrate(grid, actions):
        inside = grid*gains[:,actions,None,None] + offsets[:,actions,None,None]
        return np.where(ROI,np.clip(inside,0.0,1.0),grid)
    return calibrate


def permitted(recipe, amplitude):
    cap = np.asarray(recipe["channels"])*amplitude
    return np.flatnonzero(np.all(ACTIONS<=cap+1e-8,axis=1))


def prior_grid(world, initial, flows, available, calibrator=None):
    import torch
    from recovery_train import conditions, tensor

    n,k = len(flows),len(available)
    repeated = tensor(np.repeat(initial,k,axis=0))
    controls = tensor(conditions(np.tile(available,n),np.repeat(flows,k),0))
    with torch.inference_mode():
        frames = world(repeated,repeated,controls).numpy().reshape(n,k,SIDE,SIDE)
    if calibrator is not None:
        frames = calibrator(frames,available)
    effects = image_features(frames.reshape(-1,SIDE,SIDE))[:,0].reshape(n,k)-image_features(initial)[:,0,None]
    prior = np.full((n,N_ACTIONS),-np.inf)
    prior[:,available] = 0.12*np.clip(effects,-0.08,0.08)
    return frames,effects,prior


def choose_operator(profile, memory, seed):
    stats = [memory["operators"][op] for op in OPERATORS]
    counts = np.array([stat["attempts"] for stat in stats])
    prior = np.array(profile["priorities"])
    gains = np.array([stat["recent_gain"] for stat in stats])
    mode = profile["scheduler"]
    last = memory["last"]
    exploration = profile["exploration"]
    if mode == "rotation":
        rank = np.argsort(-(gains+prior),kind="stable")
        position = rank[memory["revision"] % 3]
    elif mode == "ucb":
        mean = np.array([stat["mean_gain"] for stat in stats])
        scores = mean+prior+exploration*np.sqrt(np.log(2+counts.sum())/(counts+0.20))
        position = np.argmax(scores)
    elif mode == "thompson":
        accepted = np.array([stat["accepted"] for stat in stats])
        sampled = np.random.default_rng(seed).beta(1+accepted,1+counts-accepted)
        position = np.argmax(sampled)
    elif mode == "deficit":
        if last is None:
            position = np.argmax(prior)
        elif last["operator"]!="world" and last["image_gain"] <= 0:
            position = 0
        elif last["operator"]!="controller" and last["function_gain"] <= 0:
            position = 1
        else:
            position = 2
    elif mode == "trust":
        accept = np.array([stat["accepted"] for stat in stats])
        reliability = (accept+1)/(counts+2)
        position = np.argmax(gains+prior+exploration*(reliability+0.5/(counts+1)))
    elif last is None:
        position = 2
    elif last["accepted"]:
        position = OPERATORS.index(last["operator"])
    else:
        position = 1 if last["operator"]=="world" else 0
    return OPERATORS[position]


def seeds(context, sample_seed, revision, partition, count):
    offset = {"train":100_000_000,"release":300_000_000,"audit":500_000_000}[partition]
    material = f"{context}/{sample_seed}/{revision}/{partition}".encode()
    start = int.from_bytes(sha256(material).digest()[:4],"big")%90_000_000
    return [value for value in range(offset+start,offset+start+count+1) if value!=sample_seed][:count]


def dataset(batch, available, seed):
    n = len(batch.seeds)
    choices = np.resize(available,n*DAYS).copy()
    np.random.default_rng(seed).shuffle(choices)
    choices = choices.reshape(DAYS,n)
    trajectory = roll(batch,lambda h,b,f,d,q: choices[d])
    return trajectory_data(trajectory,batch.flow)


def observed_data(trajectory, flows, index):
    local = {name:values[:,index:index+1] for name,values in trajectory.items()}
    return trajectory_data(local,flows[index:index+1])


def trajectory_data(trajectory, flows):
    from recovery_train import conditions, features

    n = len(flows)
    frames = trajectory["frames"]
    recorded = trajectory["actions"]
    history = features(frames[:DAYS],flows,recorded,trajectory["qc"])
    labels = assay(trajectory["quality"],trajectory["viable"]).mean(axis=-1)
    values = 3*(labels[1:DAYS+1]-labels[:DAYS])-0.08*trajectory["exposure"][:DAYS].sum(axis=2)
    good = (~trajectory["qc"][:DAYS] & ~trajectory["qc"][1:DAYS+1]).reshape(-1)
    return {"base":np.tile(frames[0],(DAYS,1,1))[good],"now":frames[:DAYS].reshape(-1,SIDE,SIDE)[good],
            "then":frames[1:DAYS+1].reshape(-1,SIDE,SIDE)[good],"history":np.tile(history,(DAYS,1,1))[good],
            "day":np.repeat(np.arange(DAYS),n)[good],"action":recorded[:DAYS].reshape(-1)[good],
            "conditions":np.concatenate([conditions(recorded[d],flows,d) for d in range(DAYS)])[good],
            "value":values.reshape(-1)[good],"unit":np.tile(np.arange(n),DAYS)[good]}


def raw_predictions(models, data, *, need_values=False):
    import torch
    from recovery_train import tensor

    world,control = models
    with torch.inference_mode():
        image = world(tensor(data["base"]),tensor(data["now"]),tensor(data["conditions"])).numpy()
        if not need_values:
            return image,None
        q = control(tensor(data["history"]),torch.as_tensor(data["day"],dtype=torch.long)).numpy()
    return image,q[np.arange(len(q)),data["action"]]


def fit(models, data, adapter, operator, eta, support):
    frames,values = raw_predictions(models,data,need_values=operator!="world")
    prior_gain = np.asarray(adapter["gain"])
    prior_offset = np.asarray(adapter["offset"])
    gain,offset = prior_gain.copy(),prior_offset.copy()
    bias = np.asarray(adapter["value"]).copy()
    for action in np.unique(data["action"]):
        matches = data["action"]==action
        if operator != "controller" and matches.sum()>=max(4,support):
            x = frames[matches][:,ROI].ravel().astype(float)
            y = data["then"][matches][:,ROI].ravel().astype(float)-x
            design = np.column_stack([x,np.ones(len(x))])
            penalized = design.T@design/len(x)+np.diag([0.003,0.018])
            correction = np.linalg.solve(penalized,design.T@y/len(x))
            target_g = np.clip(1+correction[0],0.82,1.18)
            target_o = np.clip(correction[1],-0.034,0.034)
            gain[action] += eta*(target_g-gain[action])
            offset[action] += eta*(target_o-offset[action])
        if operator != "world":
            for phase in (0,1):
                subset = matches & ((data["day"] >= DAYS//2)==bool(phase))
                if subset.sum()>=support:
                    target = ((data["value"][subset]-values[subset]).sum() + 3*bias[phase,action])/(subset.sum()+3)
                    bias[phase,action] += eta*(np.clip(target,-0.095,0.095)-bias[phase,action])
    return {"gain":gain.round(8).tolist(),"offset":offset.round(8).tolist(),"value":bias.round(8).tolist()}


def score(models, batch, data, raw_image, available, adapter, profile):
    from recovery import cmos
    from recovery_train import policies

    n = len(batch.seeds)
    world,control = models
    calibration = frame_calibrator([adapter]*n)
    initial,_,_ = cmos(batch,batch.quality,batch.viable,np.zeros(n),0)
    _,_,prior = prior_grid(world,initial,batch.flow,available,calibration)
    bias = np.broadcast_to(adapter["value"],(n,2,N_ACTIONS))
    decide = policies(world,control,action_prior=prior,calibrate_frames=calibration,value_bias=bias)
    result = roll(batch,lambda h,b,f,d,q: np.full(n,available[-1]) if d==0 else decide(h,b,f,d,q))
    function = result["assay"][-1].mean(axis=1)
    viable = result["viable"][-1]
    dose = result["exposure"].sum(axis=(0,2))/DAYS
    actions = data["action"]
    image = np.clip(raw_image*np.asarray(adapter["gain"])[actions,None,None]
                    +np.asarray(adapter["offset"])[actions,None,None],0,1)
    errors = np.abs(image[:,ROI]-data["then"][:,ROI]).mean(axis=1)
    count = np.bincount(data["unit"],minlength=n)
    valid = count>0
    if valid.sum()<max(4,n-2):
        raise ValueError("Not enough independent virtual samples passed image QC")
    errors_by_unit = np.bincount(data["unit"],weights=errors,minlength=n)[valid]/count[valid]
    wf,wv,wd,wi = profile["weights"]
    paired = wf*function[valid]+wv*viable[valid]-wd*dose[valid]-wi*errors_by_unit
    metrics = {"score":float(paired.mean()),"phase":float(function[valid].mean()),"viability":float(viable[valid].mean()),
               "mean_exposure":float(dose[valid].mean()),"image_mae":float(errors_by_unit.mean()),"units":int(valid.sum()),
               "endpoint_qc_failures":int(result["qc"][-1].sum())}
    return metrics,paired


def improvement_bound(paired, confidence, seed):
    rng = np.random.default_rng(seed)
    simulated = paired[rng.integers(0,len(paired),(1200,len(paired)))].mean(axis=1)
    return float(np.quantile(simulated,1-confidence))


def gates(before, candidate, profile, lower):
    failures = []
    if candidate["endpoint_qc_failures"]>before["endpoint_qc_failures"]:
        failures.append("终点影像质控失败增加")
    if candidate["viability"]<before["viability"]-0.001:
        failures.append("存活代理下降")
    if candidate["phase"]<before["phase"]-0.0015:
        failures.append("洗脱功能下降")
    if candidate["image_mae"]>before["image_mae"]+0.0005:
        failures.append("图像误差增加")
    if candidate["score"]-before["score"]<profile["min_gain"]:
        failures.append("综合收益未达到预设门限")
    if lower<=0:
        failures.append("配对收益下界未高于零")
    return failures


def evolve(models, chip, snapshot, flow, rounds, observed=None):
    from copy import deepcopy

    config = chip["rsi"]
    profile,context = config["profile"],config["context"]
    original = config["memory"]
    memory = deepcopy(original)
    output = {"profile":profile,"context":context,"used_version":original["version"],"used_revision":original["revision"],
              "source_job":original["source_job"],"retained_version":original["version"],"rounds":[],"audit":None,"memory":memory}
    if not rounds:
        return output
    available = permitted(snapshot["recipe"],snapshot["amplitude"])
    scene = SCENARIOS.index(chip["sample"]["scenario"])

    def make_set(partition, revision, count):
        chosen = seeds(context,chip["seed"],revision,partition,count)
        batch = cohort(chosen,scene,flow)
        return chosen,batch,dataset(batch,available,chosen[0])

    records = []
    observed_count = len(observed["day"]) if observed is not None else 0
    for _ in range(rounds):
        revision = memory["revision"]+1
        train_seeds,_,train = make_set("train",revision,profile["train_n"])
        val_seeds,heldout,validation = make_set("release",revision,profile["release_n"])
        if observed_count:
            train = {key:np.concatenate((value,observed[key])) for key,value in train.items()}
        operator = choose_operator(profile,memory,train_seeds[0])
        active = memory["adapter"]
        proposed = fit(models,train,active,operator,profile["update_rate"],profile["minimum_support"])
        raw,_ = raw_predictions(models,validation)
        before,pairs_before = score(models,heldout,validation,raw,available,active,profile)
        candidate,pairs_after = score(models,heldout,validation,raw,available,proposed,profile)
        lower = improvement_bound(pairs_after-pairs_before,profile["confidence"],val_seeds[0])
        reasons = gates(before,candidate,profile,lower)
        delta = candidate["score"]-before["score"]
        accepted = not reasons
        current_version = memory["version"]
        if accepted:
            memory["version"] += 1
            memory["adapter"] = proposed
        stat = memory["operators"][operator]
        stat["attempts"] += 1
        stat["accepted"] += int(accepted)
        stat["mean_gain"] += (delta-stat["mean_gain"])/stat["attempts"]
        stat["recent_gain"] = 0.67*stat["recent_gain"]+0.33*delta
        memory["revision"] = revision
        memory["last"] = {"operator":operator,"accepted":accepted,"image_gain":before["image_mae"]-candidate["image_mae"],
                          "function_gain":candidate["phase"]-before["phase"]}
        record = {"round":revision,"operator":operator,"accepted":accepted,"before":before,"candidate":candidate,"delta":delta,
                  "reasons":reasons,"from_version":current_version,"retained_version":memory["version"],"train_seeds":train_seeds,
                  "release_seeds":val_seeds,"train_transitions":len(train["day"]),"release_transitions":len(validation["day"]),
                  "observed_transitions":observed_count,"lower_gain":lower,"confidence":profile["confidence"],
                  "candidate_adapter":proposed}
        records.append(record)
    final_seeds,batch,data = make_set("audit",memory["revision"],profile["audit_n"])
    raw,_ = raw_predictions(models,data)
    audit_before,_ = score(models,batch,data,raw,available,original["adapter"],profile)
    audit_after,_ = score(models,batch,data,raw,available,memory["adapter"],profile)
    audit = {"seeds":final_seeds,"before":audit_before,"retained":audit_after}
    return {**output,"retained_version":memory["version"],"rounds":records,"audit":audit}
