const clearance = 115;
const gripHeight = 9;
const gripOffset = 52;
const lift = point => [point[0],clearance,point[2]];
const grip = point => [point[0],point[1]+gripHeight,point[2]+gripOffset];
const carrierBelow = tool => [tool[0],tool[1]-gripHeight,tool[2]-gripOffset];
const smooth = t => t*t*(3-2*t);

export const labLayout = {
  input: [-251,12,-112],
  output: [-251,12,100],
  shoulder: [-175,35,82],
  park: [-204,104,88],
  upper: 144,
  forearm: 146,
};

export const chassis = {
  front:32, rear:-72, width:252, bottom:-7, roof:98, baySpacing:33, pitch:36, slotDepth:-15, entryDepth:73,
};

export function rackSlot(chip) {
  const bank = "ABC".indexOf(chip.bank);
  return [(chip.slot-3.5)*chassis.pitch, 13+(2-bank)*chassis.baySpacing, chassis.slotDepth];
}

export function parkedPose(carrier) {
  return { tool:labLayout.park, carrier, closure:0, held:false, step:"机械臂待命" };
}

export function transferPlan(kind, slot) {
  const slotGrip=grip(slot);
  const entry=grip([slot[0],slot[1],chassis.entryDepth]);
  const aisle=lift([labLayout.input[0],clearance,entry[2]]);
  const loaded=kind==="load";
  const dock=loaded?labLayout.input:labLayout.output;
  const dockGrip=grip(dock);
  const segments=loaded ? [
    [620,lift(dockGrip),0,false,"移至上样台"],
    [390,dockGrip,0,false,"对位卡匣把手"],
    [240,dockGrip,1,false,"夹紧卡匣"],
    [430,lift(dockGrip),1,true,"提起卡匣"],
    [510,aisle,1,true,"绕行机箱前方"],
    [670,lift(entry),1,true,"移至目标槽位前"],
    [460,entry,1,true,"对齐槽位导轨"],
    [650,slotGrip,1,true,"沿导轨插入卡匣"],
    [240,slotGrip,0,true,"释放卡匣"],
    [320,entry,0,false,"退出槽位"],
    [560,labLayout.park,0,false,"机械臂回待命位"],
  ] : [
    [680,lift(entry),0,false,"移至目标槽位前"],
    [460,entry,0,false,"下降至槽位高度"],
    [360,slotGrip,0,false,"对位卡匣把手"],
    [240,slotGrip,1,false,"夹紧卡匣"],
    [650,entry,1,true,"沿导轨抽出卡匣"],
    [460,lift(entry),1,true,"提起卡匣"],
    [660,aisle,1,true,"绕行机箱前方"],
    [340,lift(dockGrip),1,true,"移至回收台"],
    [440,dockGrip,1,true,"放置卡匣"],
    [240,dockGrip,0,true,"释放卡匣"],
    [320,lift(dockGrip),0,false,"抬升避让"],
    [470,labLayout.park,0,false,"机械臂回待命位"],
  ];
  return {source:loaded?dock:slot,destination:loaded?slot:dock,segments};
}

export function poseAt(plan, elapsed) {
  let from = labLayout.park, closure = 0, remaining = Math.max(0,elapsed);
  let carrier = plan.source;
  for (const [duration, to, endClosure, held, step] of plan.segments) {
    if (remaining < duration) {
      const t=smooth(remaining/duration);
      const tool=from.map((value,i)=>value+(to[i]-value)*t);
      return {tool, closure:closure+(endClosure-closure)*t, held, step, done:false,
              carrier: held ? carrierBelow(tool) : carrier};
    }
    if (held) carrier=carrierBelow(to);
    remaining-=duration;
    from=to;
    closure=endClosure;
  }
  return {...parkedPose(plan.destination), done:true};
}

export function elbowAt(tool) {
  const {shoulder,upper,forearm}=labLayout;
  const delta=tool.map((value,i)=>value-shoulder[i]);
  const d=Math.hypot(...delta) || 1;
  const distance=Math.min(upper+forearm-0.01,Math.max(Math.abs(upper-forearm)+0.01,d));
  const direction=delta.map(value=>value/d);
  const along=(upper*upper-forearm*forearm+distance*distance)/(2*distance);
  const bend=Math.sqrt(Math.max(0,upper*upper-along*along));
  // Favor an elbow position toward the front aisle and above the bench.
  const pole=[0,1.4,1];
  const parallel=direction[1]*pole[1]+direction[2];
  const normal=pole.map((value,i)=>value-parallel*direction[i]);
  const span=Math.hypot(...normal) || 1;
  return shoulder.map((value,i)=>value+direction[i]*along+normal[i]*bend/span);
}
