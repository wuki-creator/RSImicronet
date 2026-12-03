"""Local API and persistent experiment registry for the chip fleet."""

import csv
import io
import json
import logging
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query, Response
from pydantic import BaseModel, Field, StringConstraints, field_validator

from cluster_engine import (BANK_CAPACITY, CHIPS, DRUGS, ENGINE_VERSION, LEGACY_ENGINE, MODEL_FILE, RECIPES,
                            SCENE_LABELS, allocate_flow, checkpoint_sha, flow_profile, prepare, simulate)
from hardware.chip import CORES, GAS_PORTS, WINDOW
from rsi_engine import SOURCES as RSI_SOURCES, VERSION as RSI_VERSION, context_id, evolve, initial_memory, observed_data, profile_for as rsi_profile
from screen_engine import CATALOG, COMPOUNDS, DESIGN as SCREEN_DESIGN, VERSION as SCREEN_VERSION, evaluate as evaluate_screen


ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get("ISLET_CLUSTER_DB", ROOT / "cluster_data" / "cluster.sqlite3"))
ACTIVE = ("queued", "perturb", "mircronet", "screening")
ACTIVE_MARKS = ",".join("?" for _ in ACTIVE)
JOB_LIST_COLUMNS = "id,status,step,created,updated,snapshot,summary,error,rsi_progress"
router = APIRouter(prefix="/api/cluster", tags=["chip cluster"])
logger = logging.getLogger(__name__)
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


@contextmanager
def connect(write=False):
    db = sqlite3.connect(DB, timeout=15)
    try:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        with db:
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
    finally:
        db.close()


def initialize():
    DB.parent.mkdir(parents=True, exist_ok=True)
    with connect() as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript("""
        CREATE TABLE IF NOT EXISTS samples(
            id TEXT PRIMARY KEY, name TEXT NOT NULL, batch TEXT NOT NULL,
            scenario TEXT NOT NULL, note TEXT NOT NULL, origin TEXT NOT NULL, registered TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS slots(
            id TEXT PRIMARY KEY, sample_id TEXT NOT NULL REFERENCES samples(id));
        CREATE TABLE IF NOT EXISTS jobs(
            id TEXT PRIMARY KEY, request_key TEXT UNIQUE, status TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 0,
            created TEXT NOT NULL, updated TEXT NOT NULL, snapshot TEXT NOT NULL, preflight TEXT,
            output TEXT, summary TEXT, error TEXT, rsi_progress INTEGER);
        CREATE TABLE IF NOT EXISTS events(
            seq INTEGER PRIMARY KEY, job TEXT NOT NULL REFERENCES jobs(id), stage TEXT NOT NULL,
            time TEXT NOT NULL, detail TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS rsi_memory(
            context TEXT PRIMARY KEY, chip TEXT NOT NULL, sample_id TEXT NOT NULL REFERENCES samples(id),
            payload TEXT NOT NULL, updated TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS rsi_memory_chip ON rsi_memory(chip,sample_id,updated);
        """)
        if "rsi_progress" not in {column["name"] for column in db.execute("PRAGMA table_info(jobs)")}:
            db.execute("ALTER TABLE jobs ADD COLUMN rsi_progress INTEGER")
        for index, chip in enumerate(CHIPS):
            scenario = list(SCENE_LABELS)[index//6]
            sample_id = f"SMP-{chip}"
            db.execute("INSERT OR IGNORE INTO samples VALUES (?,?,?,?,?,?,?)",
                       (sample_id, f"虚拟胰岛 {chip}", f"SIM-{chip[0]}", scenario,
                        "集群内置模拟样本", "demo", now()))
            db.execute("INSERT OR IGNORE INTO slots VALUES (?,?)", (chip, sample_id))
        interrupted = db.execute(f"SELECT id FROM jobs WHERE status IN ({ACTIVE_MARKS})", ACTIVE).fetchall()
        for row in interrupted:
            stamp(db, row["id"], "failed", "服务重启，回合中断。可用原快照重跑。")
            db.execute("UPDATE jobs SET error=? WHERE id=?", ("服务重启，回合中断。", row["id"]))


def stamp(db, job_id, status, detail):
    stamp_time = now()
    db.execute("UPDATE jobs SET status=?,updated=? WHERE id=?", (status, stamp_time, job_id))
    db.execute("INSERT INTO events(job,stage,time,detail) VALUES (?,?,?,?)", (job_id,status,stamp_time,detail))


def basic(row):
    snapshot = json.loads(row["snapshot"])
    evolving = row["status"]=="mircronet" and row["rsi_progress"] is not None
    return {"id": row["id"], "status": "rsi" if evolving else row["status"],
            "step": row["rsi_progress"] if evolving else row["step"],
            "created": row["created"], "updated": row["updated"], "name": snapshot["name"],
            "recipe": snapshot["recipe"]["id"], "recipe_name": snapshot["recipe"]["name"],
            "chip_ids": [chip["id"] for chip in snapshot["chips"]], "flow": snapshot["flow"],
            "kind": snapshot.get("kind", "perturb"), "compound_count": len(snapshot.get("compounds", [])),
            "rsi_rounds":snapshot.get("rsi_rounds",0),
            "summary": json.loads(row["summary"]) if row["summary"] else None, "error": row["error"]}


def job_row(db, job_id):
    row = db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "任务不存在")
    return row


def slots(db):
    return {r["chip"]: {k: r[k] for k in r.keys() if k != "chip"} for r in db.execute(
        "SELECT slots.id AS chip, samples.* FROM slots JOIN samples ON samples.id=slots.sample_id ORDER BY slots.id")}


def memory_for(db, context):
    row = db.execute("SELECT payload FROM rsi_memory WHERE context=?",(context,)).fetchone()
    return json.loads(row["payload"]) if row else initial_memory()


def run_rsi(db_job, snapshot, prepared, output, trajectory):
    rounds = snapshot.get("rsi_rounds",0)
    if rounds:
        with connect(write=True) as db:
            stamp_time = now()
            db.execute("UPDATE jobs SET rsi_progress=0,updated=? WHERE id=?",(stamp_time,db_job))
            db.execute("INSERT INTO events(job,stage,time,detail) VALUES(?,?,?,?)",
                       (db_job,"rsi",stamp_time,f"逐片提出候选，每片最多 {rounds} 轮。采用分开的训练、发布复核和留出种子。"))
    models = (prepared[1],prepared[2])
    for index,(chip,row) in enumerate(zip(snapshot["chips"],output["chips"]),1):
        try:
            feedback = observed_data(trajectory,prepared[0].flow,index-1) if rounds else None
            record = evolve(models,chip,snapshot,row["flow"],rounds,feedback)
        except Exception:
            logger.exception("RSI candidate failed for %s/%s",db_job,chip["id"])
            record = evolve(models,chip,snapshot,row["flow"],0)
            record["error"] = "候选评估异常，保留该片原版本。"
        row["rsi"] = record
        if rounds:
            with connect(write=True) as db:
                db.execute("UPDATE jobs SET rsi_progress=?,updated=? WHERE id=?",(index,now(),db_job))


def publish_rsi(db, job_id, snapshot, output):
    counts = {"attempts":0,"accepted":0,"upgraded":0,"conflicts":0,"failed":0}
    for row in output["chips"]:
        entry = row["rsi"]
        counts["attempts"] += len(entry["rounds"])
        counts["accepted"] += sum(r["accepted"] for r in entry["rounds"])
        entry["publication"] = "used_only"
        if entry.get("error"):
            entry["publication"] = "failed"
            counts["failed"] += 1
        if entry["rounds"] and snapshot.get("parent"):
            entry["publication"] = "replay"
        elif entry["rounds"]:
            current = memory_for(db,entry["context"])
            if current["revision"] != entry["used_revision"]:
                entry["publication"] = "conflict"
                counts["conflicts"] += 1
                continue
            memory = entry["memory"]
            if entry["retained_version"]>entry["used_version"]:
                memory["source_job"] = job_id
                counts["upgraded"] += 1
            db.execute("INSERT INTO rsi_memory VALUES(?,?,?,?,?) ON CONFLICT(context) DO UPDATE SET payload=excluded.payload,updated=excluded.updated",
                       (entry["context"],row["chip"],row["sample"],encode(memory),now()))
            entry["publication"] = "published"
    output["summary"]["rsi"] = counts


def run_screen(job_id, snapshot):
    with connect(write=True) as db:
        stamp(db, job_id, "screening", f"使用同一批冻结样本，比较 {len(snapshot['compounds'])} 种小分子与配对载体。")

    def on_compound(count):
        with connect(write=True) as db:
            db.execute("UPDATE jobs SET step=?,updated=? WHERE id=?", (count, now(), job_id))

    output = evaluate_screen(snapshot, on_compound)
    with connect(write=True) as db:
        db.execute("UPDATE jobs SET output=?,summary=? WHERE id=?",
                   (encode(output), encode(output["summary"]), job_id))
        stamp(db, job_id, "completed", f"已保存排名和洗脱终点，{output['summary']['shortlisted']} 种达到仿真复核门槛。")


def run_job(job_id, snapshot):
    try:
        if snapshot.get("kind") == "screen":
            run_screen(job_id, snapshot)
            return
        with connect(write=True) as db:
            stamp(db,job_id,"perturb","读取基线 CMOS 帧，逐芯片预测候选扰动。")
        prepared = prepare(snapshot)
        with connect(write=True) as db:
            db.execute("UPDATE jobs SET preflight=? WHERE id=?", (encode(prepared[-1]),job_id))
            stamp(db,job_id,"mircronet","扰动预测已保存。控制器读取预测先验并执行允许的阀档位。")

        def on_day(day):
            with connect(write=True) as db:
                db.execute("UPDATE jobs SET step=?,updated=? WHERE id=?", (day,now(),job_id))

        has_rsi = all("rsi" in chip for chip in snapshot["chips"])
        observed = []
        output = simulate(snapshot,prepared,on_day,observed.append if snapshot.get("rsi_rounds") else None)
        if has_rsi:
            run_rsi(job_id,snapshot,prepared,output,observed[0] if observed else None)
        with connect(write=True) as db:
            if has_rsi:
                publish_rsi(db,job_id,snapshot,output)
            db.execute("UPDATE jobs SET output=?,summary=? WHERE id=?",
                       (encode(output),encode(output["summary"]),job_id))
            stamp(db,job_id,"completed","已保存示踪、阀动作、两相分泌代理及洗脱终点。")
    except Exception as error:
        logger.exception("Cluster job %s failed",job_id)
        detail = "模拟引擎运行失败，请检查后端日志。"
        if isinstance(error, ModuleNotFoundError) and error.name == "torch":
            detail = "当前 Python 缺少 PyTorch，无法运行虚拟细胞和 Mircronet。"
        elif isinstance(error, RuntimeError) and "检查点" in str(error):
            detail = str(error)
        with connect(write=True) as db:
            db.execute("UPDATE jobs SET error=? WHERE id=?",(detail,job_id))
            stamp(db,job_id,"failed",detail)


class SampleInput(BaseModel):
    name: Text
    batch: Text
    scenario: Literal["reversible","persistent","loss"]
    note: str = Field(default="", max_length=500)
    chip: str | None = None
    replaces: str | None = None


class ChipRunInput(BaseModel):
    name: Text
    flow: float = Field(default=4, ge=2, le=6)
    seed: int = Field(default=261126, ge=0, le=2_147_483_647)
    chips: list[str] = Field(min_length=1,max_length=18)
    request_key: Annotated[str, StringConstraints(min_length=8, max_length=64)]

    @field_validator("chips")
    @classmethod
    def valid_chips(cls, chips):
        if len(set(chips)) != len(chips) or not set(chips).issubset(CHIPS):
            raise ValueError("芯片编号必须有效且不能重复")
        return sorted(chips)


class JobInput(ChipRunInput):
    recipe: Literal["vehicle","acute","repair","combination"]
    amplitude: Literal[0.45,0.9] = 0.9
    rsi_rounds: int = Field(default=0,ge=0,le=3)


class ScreenInput(ChipRunInput):
    compounds: list[str] = Field(min_length=1, max_length=len(COMPOUNDS))

    @field_validator("compounds")
    @classmethod
    def valid_compounds(cls, items):
        if len(set(items)) != len(items) or not set(items).issubset(COMPOUNDS):
            raise ValueError("小分子编号必须有效且不能重复")
        return sorted(items)


@router.get("")
def state():
    with connect() as db:
        jobs = [basic(row) for row in db.execute(f"SELECT {JOB_LIST_COLUMNS} FROM jobs ORDER BY created DESC,id DESC LIMIT 60")]
        assigned = slots(db)
        slot_ids = {sample["id"]: chip for chip,sample in assigned.items()}
        samples = [{**dict(r),"chip":slot_ids.get(r["id"])} for r in db.execute("SELECT * FROM samples ORDER BY registered DESC,id ASC")]
        counts = {r["status"]: r["count"] for r in db.execute("SELECT status,count(*) AS count FROM jobs GROUP BY status")}
        active_memories = {}
        for row in db.execute("SELECT chip,sample_id,context,payload FROM rsi_memory ORDER BY updated DESC"):
            key = (row["chip"],row["sample_id"])
            if key not in active_memories:
                info = json.loads(row["payload"])
                if info.get("strategy_version")==RSI_VERSION:
                    active_memories[key] = {"version":info["version"],"revision":info["revision"],"context":row["context"]}
    rack = []
    for chip,sample in assigned.items():
        latest = next((job for job in jobs if chip in job["chip_ids"]),None)
        rack.append({"id":chip,"bank":chip[0],"slot":int(chip[1:]),"sample":sample,"last_job":latest["id"] if latest else None,
                     "rsi":{**rsi_profile(chip),"latest":active_memories.get((chip,sample["id"]))},
                     "status":latest["status"] if latest else "ready"})
    return {"rack":rack,"samples":samples,"jobs":jobs,"counts":counts,"drugs":DRUGS,
            "recipes":list(RECIPES.values()),"scenarios":SCENE_LABELS,"capacity":BANK_CAPACITY,
            "cad":flow_profile(4)["cad"],"version":ENGINE_VERSION,"rsi_version":RSI_VERSION,
            "rsi_sources":RSI_SOURCES,"models_available":MODEL_FILE.is_file(),
            "screen_catalog":CATALOG}


@router.post("/samples",status_code=201)
def register(data: SampleInput):
    if data.chip is not None and data.chip not in CHIPS:
        raise HTTPException(400,"芯片编号无效")
    sample_id = "SMP-"+uuid4().hex[:8].upper()
    record = {"id":sample_id,"name":data.name,"batch":data.batch,"scenario":data.scenario,
              "note":data.note.strip(),"origin":"registered","registered":now()}
    with connect(write=True) as db:
        if data.chip and slots(db)[data.chip]["id"] != data.replaces:
            raise HTTPException(409,"芯片已有新的样本，请刷新后重新选择。")
        db.execute("INSERT INTO samples VALUES (?,?,?,?,?,?,?)",tuple(record.values()))
        if data.chip:
            db.execute("UPDATE slots SET sample_id=? WHERE id=?",(sample_id,data.chip))
    return {**record,"chip":data.chip}


def enqueue(db, snapshot, key, tasks):
    desired = [chip["id"] for chip in snapshot["chips"]]
    banks = {chip[0] for chip in desired}
    active = db.execute(f"SELECT {JOB_LIST_COLUMNS} FROM jobs WHERE status IN ({ACTIVE_MARKS})",ACTIVE).fetchall()
    overlap = sorted({chip[0] for row in active for chip in basic(row)["chip_ids"] if chip[0] in banks})
    if overlap:
        raise HTTPException(409,f"供液组正在运行：{', '.join(overlap)}")
    job_id, created = "RUN-"+uuid4().hex[:8].upper(), now()
    db.execute("INSERT INTO jobs(id,request_key,status,created,updated,snapshot) VALUES (?,?,?,?,?,?)",
               (job_id,key,"queued",created,created,encode(snapshot)))
    inputs = "样本、化合物和筛选参数" if snapshot.get("kind") == "screen" else "样本、配方和权重版本"
    stamp(db,job_id,"queued",f"已冻结 {len(desired)} 块芯片及其{inputs}。")
    tasks.add_task(run_job,job_id,snapshot)
    return basic(job_row(db,job_id))


@router.post("/jobs",status_code=202)
def submit(data: JobInput,tasks: BackgroundTasks):
    if not MODEL_FILE.is_file():
        raise HTTPException(503,"模型权重尚未生成")
    with connect(write=True) as db:
        previous = db.execute("SELECT * FROM jobs WHERE request_key=?",(data.request_key,)).fetchone()
        if previous:
            snap = json.loads(previous["snapshot"])
            if (snap.get("kind") == "screen" or (snap["name"],snap["recipe"]["id"],snap["flow"],snap["amplitude"],snap["seed"],
                 [chip["id"] for chip in snap["chips"]],snap.get("rsi_rounds",0)) !=
                    (data.name,data.recipe,data.flow,data.amplitude,data.seed,data.chips,data.rsi_rounds)):
                raise HTTPException(409,"同一提交编号不能用于不同的任务设置。")
            return basic(previous)
        chips = freeze_chips(db, data)
        digest = checkpoint_sha()
        flows = allocate_flow(data.chips,data.flow)
        for chip in chips:
            key = context_id(chip["id"],chip["sample"]["id"],digest,data.recipe,data.amplitude,flows[chip["id"]])
            chip["rsi"] = {"profile":rsi_profile(chip["id"]),"context":key,"memory":memory_for(db,key)}
        snapshot = {"name":data.name,"recipe":RECIPES[data.recipe],"flow":data.flow,"amplitude":data.amplitude,
                    "seed":data.seed,"chips":chips,"model_sha":digest,"engine":ENGINE_VERSION,"rsi_rounds":data.rsi_rounds}
        return enqueue(db,snapshot,data.request_key,tasks)


def freeze_chips(db, data):
    assigned = slots(db)
    return [{"id":chip,"sample":assigned[chip],"seed":int.from_bytes(
        sha256(f"{data.seed}:{assigned[chip]['id']}".encode()).digest()[:4],"big") & 0x7FFF_FFFF}
            for chip in data.chips]


@router.post("/screens", status_code=202)
def submit_screen(data: ScreenInput, tasks: BackgroundTasks):
    with connect(write=True) as db:
        previous = db.execute("SELECT * FROM jobs WHERE request_key=?", (data.request_key,)).fetchone()
        if previous:
            snap = json.loads(previous["snapshot"])
            if (snap.get("kind") != "screen" or
                    (snap["name"], snap["flow"], snap["seed"], [c["id"] for c in snap["chips"]],
                     [c["id"] for c in snap["compounds"]]) !=
                    (data.name, data.flow, data.seed, data.chips, data.compounds)):
                raise HTTPException(409,"同一提交编号不能用于不同的任务设置。")
            return basic(previous)
        snapshot = {
            "kind": "screen", "name": data.name, "recipe": {"id": "screen", "name": "小分子筛选"},
            "flow": data.flow, "seed": data.seed, "chips": freeze_chips(db, data),
            "engine": SCREEN_VERSION, "design": SCREEN_DESIGN,
            "compounds": [COMPOUNDS[c] for c in data.compounds],
        }
        return enqueue(db, snapshot, data.request_key, tasks)


@router.get("/jobs/{job_id}")
def detail(job_id: str):
    with connect() as db:
        row = job_row(db,job_id)
        events = [dict(e) for e in db.execute("SELECT seq,stage,time,detail FROM events WHERE job=? ORDER BY seq",(job_id,))]
        return {**basic(row),"snapshot":json.loads(row["snapshot"]),"events":events,
                "preflight":json.loads(row["preflight"]) if row["preflight"] else None,
                "output":json.loads(row["output"]) if row["output"] else None}


@router.post("/jobs/{job_id}/rerun",status_code=202)
def rerun(job_id: str,tasks: BackgroundTasks):
    with connect(write=True) as db:
        parent = job_row(db,job_id)
        if parent["status"] in ACTIVE:
            raise HTTPException(409,"任务仍在运行")
        snapshot = json.loads(parent["snapshot"])
        if any("rinse" in chip for chip in snapshot["chips"]):
            raise HTTPException(409,"该任务使用已退休的液路流程。可按当前协议新建任务。")
        if snapshot.get("kind") == "screen":
            if snapshot["engine"] != SCREEN_VERSION:
                raise HTTPException(409,"原筛选引擎已变更，请新建筛选任务。")
        elif not MODEL_FILE.is_file() or checkpoint_sha() != snapshot["model_sha"]:
            raise HTTPException(409,"原任务模型权重已变更，请新建任务。")
        snapshot["parent"] = job_id
        return enqueue(db,snapshot,None,tasks)


@router.get("/flow")
def flow(chip: str = "A01", requested: float = Query(4,ge=2,le=6), job: str | None = None):
    if chip not in CHIPS:
        raise HTTPException(404,"芯片不存在")
    selected = list(CHIPS)
    if job:
        with connect() as db:
            snap = json.loads(job_row(db,job)["snapshot"])
        selected = [item["id"] for item in snap["chips"]]
        requested = snap["flow"]
        if chip not in selected:
            raise HTTPException(400,"该芯片不在当前任务中")
    effective = allocate_flow(selected,requested)[chip]
    return {"chip":chip,"bank":chip[0],"bank_count":sum(item[0]==chip[0] for item in selected),
            "capacity":BANK_CAPACITY,"requested":requested,"job":job,**flow_profile(effective)}


@router.get("/scene")
def rack_scene(job: str | None = None):
    """Expose only the frozen inputs and daily outputs needed for rack playback."""
    with connect() as db:
        current = slots(db)
        row = job_row(db, job) if job else None
        summary = basic(row) if row is not None else None
        snapshot = json.loads(row["snapshot"]) if row is not None else {}
        output = json.loads(row["output"]) if row is not None and row["output"] else {}
        preflight = json.loads(row["preflight"]) if row is not None and row["preflight"] else []

    inputs = {chip["id"]: chip for chip in snapshot.get("chips", [])}
    results = {chip["chip"]: chip for chip in output.get("chips", [])}
    previews = {item["chip"]: item for item in preflight}
    target = snapshot.get("flow", 4)
    planned_flow = allocate_flow(inputs if job else CHIPS, target)
    days = output.get("days", [])
    chips = []
    for chip in CHIPS:
        frozen = inputs.get(chip)
        result = results.get(chip, {})
        profile = frozen.get("rsi", {}) if frozen else {}
        strategy = profile.get("profile") or rsi_profile(chip)
        rsi = result.get("rsi") or {}
        imaging = previews.get(chip, {})
        actions = {action["day"]: action for action in result.get("actions", [])}
        daily = {}
        if result:
            for index, day in enumerate(days):
                action = actions.get(day)
                daily[day] = {
                    "command": [action["a"], action["b"]] if action else None,
                    "fractions": action.get("fractions") if action else None,
                    "outlet": action.get("outlet") if action else None,
                    "bypass": action.get("bypass") if action else None,
                    "fallback": action.get("qc_fallback") if action else None,
                    "exposure": result["delivered"][index - 1] if action else None,
                    "qc_failed": result["qc_failed"][index],
                    "phase": result["phase"][index],
                    "vehicle": result["vehicle"][index],
                }
        chips.append({
            "id": chip, "bank": chip[0], "slot": int(chip[1:]),
            "sample": frozen["sample"] if frozen else current[chip],
            "included": frozen is not None,
            "allocated_flow": result.get("flow", planned_flow.get(chip)),
            "hydraulics": result.get("hydraulics"),
            "rsi": {
                "strategy": strategy["label"],
                "objective": strategy["goal"],
                "used_version": rsi.get("used_version", profile.get("memory", {}).get("version")),
                "retained_version": rsi.get("retained_version"),
                "publication": rsi.get("publication"),
                "rounds": [{"round":entry["round"], "delta":entry["delta"], "accepted":entry["accepted"]}
                           for entry in rsi.get("rounds", [])],
            },
            "imaging": {"baseline":imaging.get("baseline_frame"), "predicted":imaging.get("predicted_frame"),
                        "endpoint":result.get("frame")},
            "daily": daily,
        })
    planned_banks = {}
    for bank in "ABC":
        flows = [c["allocated_flow"] for c in chips if c["bank"] == bank and c["allocated_flow"] is not None]
        planned_banks[bank] = {"count": len(flows), "allocated_flow": sum(flows), "capacity": BANK_CAPACITY}
    return {
        "job": summary, "recipe": snapshot.get("recipe"), "target_flow": target,
        "amplitude": snapshot.get("amplitude"), "days": days,
        "probe_first_day": bool(snapshot) and snapshot.get("kind") != "screen" and snapshot["engine"] != LEGACY_ENGINE,
        "washout_start": output.get("washout_start"), "banks": planned_banks, "chips": chips,
        "geometry": {**flow_profile(4)["cad"], "valves": CORES, "gas_ports": GAS_PORTS, "window": WINDOW},
    }


@router.get("/jobs/{job_id}/lineage")
def lineage(job_id: str,chip: str):
    run = detail(job_id)
    snap = run["snapshot"]
    chosen = next((item for item in snap["chips"] if item["id"]==chip),None)
    if chosen is None:
        raise HTTPException(404,"任务中没有该芯片")
    sample = chosen["sample"]
    nodes = []

    def node(id_,title,kind,value,parents=()):
        nodes.append({"id":id_,"title":title,"kind":kind,"value":value,"parents":list(parents)})

    node("sample","登记样本","registry",sample)
    node("chip","ISL6 R0 芯片","device",{"chip":chip,"bank":chip[0]})
    if snap.get("kind") == "screen":
        node("chemistry","化合物与文献","recipe",{"name":snap["recipe"]["name"], "compounds":snap["compounds"]})
        node("model","筛选参数","model",{"name":snap["engine"], **snap["design"]})
        node("task","筛选任务快照","task",{"job":job_id,"seed":chosen["seed"],"flow":snap["flow"],
             "parent":snap.get("parent")},("sample","chip","chemistry","model"))
        if run["output"]:
            rows = [{"compound":c["id"], **next(row for row in c["rows"] if row["chip"] == chip)}
                    for c in run["output"]["candidates"]]
            node("screen","配对洗脱结果","result",{"rows":rows},("task",))
        return {"job":job_id,"chip":chip,"nodes":nodes,"events":run["events"]}
    node("recipe","扰动配方","recipe",{**snap["recipe"],"amplitude":snap["amplitude"]})
    node("models","冻结模型权重","model",{"sha256":snap["model_sha"],"engine":snap["engine"]})
    node("task","集群任务快照","task",{"job":job_id,"seed":chosen["seed"],"created":run["created"],"parent":snap.get("parent")},
         ("sample","chip","recipe","models"))
    active_rsi = chosen.get("rsi")
    if active_rsi:
        memory = active_rsi["memory"]
        node("adapter","本次冻结的 RSI 版本","model",{"profile":active_rsi["profile"]["id"],"context":active_rsi["context"],
              "version":memory["version"],"revision":memory["revision"],"source_job":memory["source_job"]},("task","models"))
    preflight = next((p for p in run["preflight"] or [] if p["chip"]==chip),None)
    if preflight:
        node("perturb","Perturb 虚拟细胞预测","prediction",{k:v for k,v in preflight.items() if not k.endswith("frame")},
             ("task","models","adapter") if active_rsi else ("task","models"))
    if run["output"]:
        result = next(p for p in run["output"]["chips"] if p["chip"]==chip)
        node("execute","Mircronet 阀动作","simulation",{"actions":result["actions"]},("perturb","models"))
        node("flow","流体输运","transport",{"flow":result["flow"],**result["hydraulics"]},("chip","execute"))
        node("result","洗脱后结果","result",{"phase1":result["phase"][-1][0],"phase2":result["phase"][-1][1],
                                                "passed":result["passed"],"delta":result["delta"]},
             ("execute","flow"))
        if result.get("rsi",{}).get("rounds"):
            entry = result["rsi"]
            node("rsi","RSI 候选与发布记录","model",{"profile":entry["profile"]["id"],"publication":entry["publication"],
                  "retained_version":entry["retained_version"],"rounds":[{k:v for k,v in r.items() if k!="candidate_adapter"}
                                                                        for r in entry["rounds"]]},("result","adapter"))
    return {"job":job_id,"chip":chip,"nodes":nodes,"events":run["events"]}


@router.get("/rsi")
def rsi_details(chip: str = "A01", job: str | None = None):
    if chip not in CHIPS:
        raise HTTPException(404,"芯片不存在")
    if not job:
        with connect() as db:
            sample = slots(db)[chip]
            items = db.execute("SELECT context,payload,updated FROM rsi_memory WHERE chip=? AND sample_id=? ORDER BY updated DESC LIMIT 12",
                               (chip,sample["id"])).fetchall()
        contexts = [{"context":row["context"],"updated":row["updated"],**json.loads(row["payload"])} for row in items]
        contexts = [item for item in contexts if item.get("strategy_version")==RSI_VERSION]
        return {"chip":chip,"sample":sample["id"],"profile":rsi_profile(chip),"contexts":contexts,"status":"registry"}
    run = detail(job)
    if run["kind"] == "screen":
        raise HTTPException(409, "小分子筛选使用配对固定暴露。请从该任务的筛选结果查看证据。")
    selected = next((item for item in run["snapshot"]["chips"] if item["id"]==chip),None)
    if selected is None:
        raise HTTPException(404,"任务中没有该芯片")
    selection = selected.get("rsi")
    base = {"chip":chip,"sample":selected["sample"]["id"],"job":job,"recipe":run["recipe_name"],
            "flow":allocate_flow(run["chip_ids"],run["flow"])[chip],"profile":selection["profile"] if selection else rsi_profile(chip)}
    if not selection:
        return {**base,"status":"legacy"}
    if not run["output"]:
        return {**base,"status":run["status"],"used_version":selection["memory"]["version"]}
    result = next(item for item in run["output"]["chips"] if item["chip"]==chip)
    return {**base,**result["rsi"],"status":"completed"}


@router.get("/jobs/{job_id}/results.csv")
def download(job_id: str):
    run = detail(job_id)
    if not run["output"]:
        raise HTTPException(409,"任务尚无结果")
    stream = io.StringIO()
    writer = csv.writer(stream)
    headers = {"Content-Disposition":f'attachment; filename="{job_id}.csv"'}
    if run["kind"] == "screen":
        compounds = {item["id"]: item for item in run["snapshot"]["compounds"]}
        fields = ("chip","sample","scenario","flow","valid","phase1","phase2","vehicle_phase1",
                  "vehicle_phase2","viability","vehicle_viability","joint","vehicle_joint")
        writer.writerow(("job","rank","compound","supplier","shortlisted","worst_pair_delta_phase1",*fields))
        for rank, candidate in enumerate(run["output"]["candidates"], 1):
            item = compounds[candidate["id"]]
            for value in candidate["rows"]:
                writer.writerow((job_id,rank,item["name"],item["supplier"],candidate["shortlisted"],
                                 candidate["worst"]["phase1"],*(value[key] for key in fields)))
        return Response("\ufeff"+stream.getvalue(),media_type="text/csv",headers=headers)
    writer.writerow(("job","chip","sample","scenario","day","flow_ul_min","phase1","phase2","vehicle_phase1",
                     "viability","exposure_a","exposure_b","normalized_command_a","normalized_command_b","camera_qc_failed",
                     "rsi_used_version","rsi_retained_version","rsi_attempts","rsi_accepted"))
    for row in run["output"]["chips"]:
        evolution = row.get("rsi",{})
        for day,(phase,vehicle) in enumerate(zip(row["phase"],row["vehicle"])):
            action = row["actions"][day-1] if day else {"a":0,"b":0}
            exposure = row["delivered"][day-1] if day else (0,0)
            writer.writerow((job_id,row["chip"],row["sample"],row["scenario"],day,row["flow"],*phase,vehicle[0],
                             row["viability"][day],*exposure,action["a"],action["b"],row["qc_failed"][day],
                             evolution.get("used_version"),
                             evolution.get("retained_version"),len(evolution["rounds"]) if evolution else None,
                             sum(round_["accepted"] for round_ in evolution["rounds"]) if evolution else None))
    return Response("\ufeff"+stream.getvalue(),media_type="text/csv",headers=headers)
