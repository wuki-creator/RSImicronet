import * as THREE from "three";
import { makeLabMonitor } from "./cluster_lab_monitor.js";
import { rackSlot } from "./cluster_lab_motion.js?v=chassis";

const bankColors=["#65c8e6","#82b5fb","#be9be5"];

export function buildInstruments(root,data,{box,cylinder,place,edgedBox,solid,line,ownGeometry,material},liquidColors) {
  const casing=solid(0x213947), bracket=solid(0x658693,{metalness:.3});
  const edge=line(0x526f81);
  const clear=solid(0x79a8c7,{transparent:true,opacity:.22,depthWrite:false,roughness:.23});
  const panelMat=solid(0x0d2231);
  const caps=liquidColors.map(color=>solid(color,{roughness:.42}));
  const returns=bankColors.map(color=>solid(color,{roughness:.54}));
  const tint=color=>solid(color,{transparent:true,opacity:.35,depthWrite:false,roughness:.46});
  const bullet=ownGeometry(new THREE.SphereGeometry(1,9,7));
  const pulseMat=color=>material(new THREE.MeshBasicMaterial({color}));
  const v=p=>new THREE.Vector3(...p);
  const addBox=(mat,x,y,z,w,h,d)=>edgedBox(root,mat,edge,x,y,z,w,h,d);
  const sources=[], feeds=[], outlets=[], fills=[];
  const panel=makeLabMonitor(data);

  function path(points,color,radius=1.7,pulseColor=color) {
    const curve=new THREE.CatmullRomCurve3(points.map(v),false,"centripetal");
    const pipe=ownGeometry(new THREE.TubeGeometry(curve,32,radius,7,false));
    root.add(new THREE.Mesh(pipe,tint(color)));
    const dot=pulseMat(pulseColor);
    const particles=Array.from({length:5},()=>place(root,bullet,dot,0,0,0,3,3,3));
    for(const p of particles) p.visible=false;
    return {curve,particles};
  }

  function vessel(x,z,radius,height,cap){
    place(root,cylinder,bracket,x,-7,z,radius+1.8,3,radius+1.8);
    place(root,cylinder,clear,x,-5+height/2,z,radius,height,radius);
    place(root,cylinder,casing,x,height-3,z,radius*.68,4,radius*.68);
    place(root,cylinder,cap,x,height+1,z,radius*.7,5,radius*.7);
    place(root,cylinder,bracket,x,height+5,z,2.6,5,2.6);
    return height+7;
  }

  addBox(casing,209,-7,-121,119,5,45);
  const manifold=[174,10,-91];
  addBox(bracket,...manifold,28,13,15);
  for (const [index,color] of liquidColors.entries()) {
    const x=165+index*29, z=-126;
    const top=vessel(x,z,10,28,caps[index]);
    place(root,cylinder,caps[index],x,4,z,8.9,16,8.9);
    const end=[manifold[0]+index*5-8,16,-96];
    sources.push(path([[x,top,z],[x,top+6,z+5],[x,26,-108],end],color,1.4));
  }

  addBox(casing,213,-7,119,115,5,51);
  const ordered=[..."ABC"];
  ordered.forEach((bank,index)=>{
    const [,y]=rackSlot({bank,slot:6});
    const x=172+index*39, z=124;
    const tubeTop=vessel(x,z,12,35,returns[index]);
    const fill=place(root,cylinder,returns[index],x,-3,z,10.6,2,10.6);
    fills.push(fill);
    const feedPort=[127,y,-48];
    const wastePort=[127,y,13];
    for(const [port,cap] of [[feedPort,caps[0]],[wastePort,returns[index]]]){
      place(root,cylinder,cap,...port,3.6,4.5,3.6).rotation.z=Math.PI/2;
    }
    feeds.push(path([[171,12+index*3,-88],[153-index*3,17+index*7,-75],
                     [143-index*3,y-5,-58],[137,y,-48],feedPort],"#64cbbb",2.0));
    outlets.push(path([wastePort,[138,y,15],[144+index*4,y-6,40],
                        [151+index*6,27+index*5,92],[x,47,108],[x,tubeTop,z]],bankColors[index],1.95,"#bdebff"));
  });

  addBox(bracket,214,-7,36,64,4,32);
  addBox(casing,214,12,16,6,44,6);
  addBox(casing,214,47,21,118,67,6);
  const plane=ownGeometry(new THREE.PlaneGeometry(111,61));
  const screen=material(new THREE.CanvasTexture(panel.canvas));
  screen.colorSpace=THREE.SRGBColorSpace;
  const display=new THREE.Mesh(plane,material(new THREE.MeshBasicMaterial({map:screen})));
  display.position.set(214,47,24.1);
  root.add(display);
  addBox(panelMat,214,11,22,35,3,4);

  const current={source:[0,0,0,0],feed:[0,0,0],out:[0,0,0],level:[0,0,0]};
  const laneRates=data.days.map(day=>{
    const record={source:[0,0,0,0],feed:[0,0,0],out:[0,0,0],carrier:[]};
    data.chips.forEach(chip=>{
      const reading=chip.daily[day];
      if (!reading?.fractions) return;
      const index=ordered.indexOf(chip.bank), q=chip.allocated_flow ?? 0;
      const value={id:chip.id,bank:index,q,fractions:reading.fractions,out:reading.outlet==="W2"?q:0};
      record.carrier.push(value);
      value.fractions.forEach((fraction,i)=>{record.source[i]+=q*fraction;});
      record.feed[index]+=q;
      record.out[index]+=value.out;
    });
    return record;
  });
  const position=new THREE.Vector3();
  let prior=[0,0,0], lastUpdate="";

  function setFrame(day,selected,carrier,connected) {
    const key=`${day}:${selected}:${carrier}:${connected}`;
    if (key===lastUpdate) return;
    lastUpdate=key;
    const index=data.days.indexOf(day);
    const rates=laneRates[index];
    for(const kind of ["source","feed","out"]) {
      current[kind]=rates ? rates[kind].slice() : current[kind].map(()=>0);
    }
    const removed=!connected && rates?.carrier.find(item=>item.id===carrier);
    if(removed){
      removed.fractions.forEach((fraction,i)=>{current.source[i]-=removed.q*fraction;});
      current.feed[removed.bank]-=removed.q;
      current.out[removed.bank]-=removed.out;
    }
    prior=[0,0,0];
    for(let i=0;i<index;i++) {
      const past=laneRates[i];
      past.out.forEach((q,bank)=>{prior[bank]+=q;});
    }
    if(panel.draw(day,selected)) screen.needsUpdate=true;
  }

  function animate(clock) {
    function animateSet(routes,rates){
      routes.forEach((entry,i)=>{
        const rate=Math.max(0,rates[i]);
        const count=Math.min(5,Math.ceil(rate/8));
        entry.particles.forEach((particle,j)=>{
          particle.visible=j<count;
          if (particle.visible) particle.position.copy(entry.curve.getPointAt((clock*(.42+Math.min(rate,48)*.008)+j/count)%1,position));
        });
      });
    }
    animateSet(sources,current.source);
    animateSet(feeds,current.feed);
    animateSet(outlets,current.out);
    fills.forEach((fill,i)=>{
      const level=.06+.77*Math.min(1,(prior[i]+current.out[i]*.55)/(24*8));
      const height=30*level;
      fill.scale.y=height;
      fill.position.y=-3+height/2;
    });
  }

  return {setFrame,animate,screen:panel.canvas};
}
