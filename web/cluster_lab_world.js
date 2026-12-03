import * as THREE from "three";
import { elbowAt, labLayout } from "./cluster_lab_motion.js?v=chassis";
import { buildInstruments } from "./cluster_lab_instruments.js?v=2";

export function buildLaboratory(helpers,data,liquidColors) {
  const {box,cylinder,place,edgedBox,solid,line,ownGeometry,material}=helpers;
  const root = new THREE.Group();
  const bench = solid(0x2e5763);
  const cabinet = solid(0x2b4659);
  const steel = solid(0x7f9da7, {metalness:.32});
  const trim = solid(0x152839);
  const floor = solid(0x23384b);
  const wall = solid(0x374f64);
  const teal = solid(0x4ba19e, {emissive:0x145555});
  const amber = solid(0xdfa149, {metalness:.2, roughness:.48});
  const darkAmber = solid(0x815533);
  const edges = line(0x597787);
  const cyanEdge = line(0x6bddc6);
  const raisedBox = (x,y,z,w,h,d,mat=bench) => edgedBox(root,mat,edges,x,y,z,w,h,d);

  raisedBox(-55,-88,-15,695,7,500,floor);
  const floorGrid = new THREE.GridHelper(480,24,0x3c5b70,0x304c60);
  floorGrid.position.set(-55,-83.9,-15);
  floorGrid.scale.x=1.44;
  ownGeometry(floorGrid.geometry);
  material(floorGrid.material);
  root.add(floorGrid);
  raisedBox(-55,-22,-266,695,122,6,wall);
  raisedBox(-401,-51,-72,6,66,380,wall);
  raisedBox(-70,-35,-261,615,4,4,trim);
  for (const x of [-320,-182,-44,94,212]) raisedBox(x,-25,-260,3,101,3,steel);

  raisedBox(-78,-13,0,520,12,346);
  for (const x of [-323,159]) {
    for (const z of [-157,157]) raisedBox(x,-49,z,10,67,10,steel);
  }
  raisedBox(-80,-26,161,492,8,5,trim);
  raisedBox(31,-49,0,180,7,275,trim);
  raisedBox(-287,-48,-39,75,62,16,cabinet);

  function dock(point, mat, edge) {
    const [x,y,z]=point;
    const surface=y-14;
    edgedBox(root,mat,edge,x,(surface-7)/2,z,55,surface+7,96);
    for (const dx of [-19,19]) place(root,box,steel,x+dx,surface+1.25,z,3,2.5,78);
    place(root,box,mat,x,surface+1,z-41,31,2,4);
  }
  dock(labLayout.input,solid(0x367877),cyanEdge);
  dock(labLayout.output,darkAmber,line(0xe5bd79));
  raisedBox(-305,-3,-110,33,8,83,trim);
  for (const z of [-136,-111,-86]) {
    place(root,cylinder,steel,-304,6,z,6,15,6);
    place(root,cylinder,teal,-304,14,z,5,3,5);
  }

  raisedBox(210,-15,-2,135,10,325,bench);
  raisedBox(213,-53,-2,124,66,309,cabinet);
  for (const z of [-103,-17,70]) {
    raisedBox(221,-49,z+15,81,46,3,trim);
    place(root,box,steel,221,-38,z+17,24,2,3);
  }
  const instruments=buildInstruments(root,data,helpers,liquidColors);

  raisedBox(-252,-25,-213,221,9,61);
  raisedBox(-252,-56,-213,214,54,54,cabinet);
  for (const x of [-329,-257,-185]) {
    raisedBox(x,-50,-183,64,41,3,trim);
    place(root,box,steel,x,-40,-180,17,2,2);
  }
  raisedBox(-314,-17,-215,58,3,37,steel);
  place(root,box,trim,-314,-15,-215,47,2,28);
  place(root,cylinder,steel,-314,-8,-237,2.4,19,2.4);
  place(root,box,steel,-314,1,-230,4.5,4.5,17);
  raisedBox(-205,-11,-216,63,20,31,trim);
  for (const x of [-224,-205,-186]) {
    place(root,cylinder,steel,x,4,-214,5,27,5);
    place(root,cylinder,teal,x,18,-214,5,4,5);
  }

  const shoulder = new THREE.Vector3(...labLayout.shoulder);
  place(root,cylinder,trim,shoulder.x,-4,shoulder.z,22,6,22);
  place(root,cylinder,darkAmber,shoulder.x,2,shoulder.z,17,7,17);
  place(root,cylinder,steel,shoulder.x,16,shoulder.z,13.5,27,13.5);
  const joints = ownGeometry(new THREE.SphereGeometry(1,14,10));
  place(root,joints,amber,shoulder.x,shoulder.y,shoulder.z,14,14,14);
  const elbow = place(root,joints,amber,0,0,0,13,13,13);
  const fore = new THREE.Vector3(), target = new THREE.Vector3(), axis = new THREE.Vector3(0,1,0);
  const direction = new THREE.Vector3();

  function link(length, w, depth) {
    const group = new THREE.Group();
    root.add(group);
    place(group,box,amber,0,0,0,w,length-13,depth);
    place(group,box,darkAmber,0,0,depth/2,w*.45,length-33,2);
    place(group,box,steel,0,0,-depth/2,w*.37,length-29,2);
    return group;
  }
  const upper = link(labLayout.upper,18,16), lower = link(labLayout.forearm,13,13);
  const hand = new THREE.Group();
  root.add(hand);
  place(hand,joints,steel,0,0,0,8,8,8);
  place(hand,box,trim,0,-5,0,39,5,12);
  const fingers=[-1,1].map(side=>{
    const finger = new THREE.Group();
    hand.add(finger);
    place(finger,box,steel,0,-9,0,4,10,9);
    place(finger,box,amber,-side*1.4,-13,0,5,3,9);
    return finger;
  });
  const anchors = {
    "lab-input": new THREE.Vector3(-288,11,-76),
    "lab-output": new THREE.Vector3(-266,8,142),
    "lab-arm": new THREE.Vector3(labLayout.shoulder[0],23,labLayout.shoulder[2]+21),
    "lab-rack": new THREE.Vector3(110,37,49),
    "lab-imaging": new THREE.Vector3(214,89,22),
    "lab-fluid": new THREE.Vector3(216,49,-126),
    "lab-effluent": new THREE.Vector3(219,51,129),
  };
  for (let i=0;i<4;i++) anchors[`lab-port-${i+1}`]=new THREE.Vector3(165+i*29,24,-116);

  function setPose({tool,closure}) {
    target.set(...tool);
    fore.set(...elbowAt(tool));
    elbow.position.copy(fore);
    hand.position.copy(target);
    upper.position.copy(shoulder).lerp(fore,.5);
    lower.position.copy(fore).lerp(target,.5);
    upper.quaternion.setFromUnitVectors(axis,direction.copy(fore).sub(shoulder).normalize());
    lower.quaternion.setFromUnitVectors(axis,direction.copy(target).sub(fore).normalize());
    fingers.forEach((finger,i)=>{finger.position.x=(i===0?-1:1)*(18-closure*3);});
  }

  return {root,anchors,setPose,instruments};
}
