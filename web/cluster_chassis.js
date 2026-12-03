import * as THREE from "three";
import { chassis, rackSlot } from "./cluster_lab_motion.js?v=chassis";

export const bankColors = {A:"#7ce2c6",B:"#8abfff",C:"#c6a8f2"};

export function buildChassis({box,cylinder,place,edgedBox,solid,line}) {
  const enclosure=new THREE.Group();
  const servicePanels=new THREE.Group();
  enclosure.add(servicePanels);
  const steel=solid(0x293745,{metalness:.26});
  const graphite=solid(0x172530,{metalness:.16});
  const alloy=solid(0x52697b,{metalness:.35});
  const frame=solid(0x354958,{metalness:.28});
  const grille=solid(0x12232a);
  const shell=solid(0x6795b9,{roughness:.31,transparent:true,opacity:.26,depthWrite:false});
  const shelf=solid(0x38586e,{transparent:true,opacity:.18,depthWrite:false});
  const edge=line(0x597687);
  const shellEdge=line(0x7da7c1);
  const status=Object.fromEntries(Object.entries(bankColors).map(([bank,value])=>
    [bank,solid(value,{emissive:value,emissiveIntensity:.26})]));
  const {front,rear,width,bottom,roof,baySpacing}=chassis;
  const depth=front-rear, mid=(front+rear)/2;
  const railBox=(x,y,z,w,h,d,mat=frame)=>edgedBox(enclosure,mat,edge,x,y,z,w,h,d);
  const simple=(parent,x,y,z,w,h,d,mat)=>place(parent,box,mat,x,y,z,w,h,d);

  railBox(0,bottom+2,mid,width,4,depth+6,steel);
  railBox(0,roof-2,rear+3,width,5,10,steel);
  const wallHeight=roof-bottom;
  const wallCenter=(roof+bottom)/2;
  edgedBox(enclosure,shell,shellEdge,0,wallCenter,rear,width,wallHeight,4);
  edgedBox(enclosure,shell,shellEdge,-width/2+3,wallCenter,mid,5,wallHeight,depth);
  edgedBox(servicePanels,shell,shellEdge,width/2-3,wallCenter,mid,5,wallHeight,depth);
  edgedBox(servicePanels,shell,shellEdge,0,roof,mid,width,4,depth+3);

  for (const x of [-105,105]) {
    for (const z of [rear+13,front-13]) simple(enclosure,x,bottom+.4,z,20,4,16,graphite);
  }
  for (const x of [-width/2+9,width/2-9]) {
    railBox(x,(roof+bottom)/2,front+1,12,roof-bottom,6,frame);
    railBox(x,(roof+bottom)/2,front+14,5,63,6,alloy);
    for (const y of [17,77]) simple(enclosure,x,y,front+9,5,6,8,alloy);
    for (const y of [4,90]) {
      const screw=place(enclosure,cylinder,alloy,x,y,front+4.2,2.2,1.4,2.2);
      screw.rotation.x=Math.PI/2;
    }
  }

  const anchors={};
  for (const bank of "ABC") {
    const [,y]=rackSlot({bank,slot:1});
    anchors[bank]=new THREE.Vector3(-108,y,front+8);
    railBox(0,y-15.5,mid,width-24,2.1,depth,shelf);
    simple(enclosure,0,y-15.5,front+2,width-26,1.7,5,alloy);
    simple(enclosure,0,y+13.5,rear+11,width-30,4,8,frame);
    simple(enclosure,-104,y,front+3,3,13,2,status[bank]);
    for (let slot=1;slot<=6;slot++) {
      const [x]=rackSlot({bank,slot});
      for (const offset of [-14,14]) simple(enclosure,x+offset,y-13.4,mid,2.3,2,depth-8,alloy);
      simple(enclosure,x,y,rear+9,29,26,2,grille);
    }
  }
  railBox(0,13+2*baySpacing+15.5,front, width-22,2,4,frame);
  for (let i=0;i<13;i++) {
    simple(servicePanels,-65+i*10,roof+2.1,mid,4,0.6,47,grille);
    simple(servicePanels,width/2-.2,13+i*5,mid,0.7,1.1,67,grille);
  }

  const ventTrim=solid(0x354850);
  const lights=new Map();
  const faceHits=[];
  function addCartridge(group,chip,plateWidth) {
    const hardware=new THREE.Group();
    group.add(hardware);
    const frontX=-plateWidth/2-6;
    const face=edgedBox(hardware,frame,edge,frontX,1,0,3.7,31,27);
    face.userData.chip=chip.id;
    faceHits.push(face);
    simple(hardware,frontX-2,1,0,1,25,22,graphite);
    for (const z of [-7,-3,1,5]) simple(hardware,frontX-2.65,1,z,.7,13,1.15,ventTrim);
    for (const o of [-9,9]) simple(hardware,frontX-5,o,5,5,4,4,alloy);
    simple(hardware,frontX-8,0,5,3.5,22,3,alloy);
    const led=place(hardware,cylinder,graphite,frontX-3.1,10,-8,1.7,1.4,1.7);
    led.rotation.z=Math.PI/2;
    lights.set(chip.id,{led,bank:chip.bank});
    simple(hardware,10,-2,-9,46,1.45,2,alloy);
    simple(hardware,10,-2,9,46,1.45,2,alloy);
    return hardware;
  }

  function setStatus(id,selected,active) {
    const {led,bank}=lights.get(id);
    led.material=selected||active?status[bank]:graphite;
  }

  return {enclosure,servicePanels,anchors,faceHits,addCartridge,setStatus};
}
