import * as THREE from "three";
import { OrbitControls } from "./vendor/three-0.180.0/OrbitControls.js";
import { buildLaboratory } from "./cluster_lab_world.js?v=flow3";
import { buildChassis, bankColors } from "./cluster_chassis.js?v=glass";
import { parkedPose, rackSlot } from "./cluster_lab_motion.js?v=chassis";

const labViews={
  lab:{target:[-48,-11,-14],direction:[.58,1.34,1.47],distance:1020},
  dosing:{target:[170,31,-82],direction:[.48,1.12,1.03],distance:342,marks:["lab-fluid","lab-rack","lab-port-1","lab-port-2","lab-port-3","lab-port-4"]},
  monitor:{target:[214,49,22],direction:[.04,.34,1],distance:147,marks:[]},
  effluent:{target:[160,29,80],direction:[.92,.74,1.66],distance:348,marks:["lab-effluent","lab-rack"]},
};

export function createRackRenderer(stage, marks, data, select, liquidColors) {
  const [width, depth] = data.geometry.size_mm;
  const { channels, valves, gas_ports: gasPorts, well, window: windowRect } = data.geometry;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.7));
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.setAttribute("aria-label", "微流控实验室与服务器式机箱三维模型");
  renderer.domElement.setAttribute("role", "img");
  stage.prepend(renderer.domElement);

  const room = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 1, 2800);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = false;
  orbit.maxPolarAngle = Math.PI * 0.47;
  orbit.zoomSpeed = 0.82;
  room.add(new THREE.HemisphereLight(0xd9f5ff, 0x425571, 2.15));
  const key = new THREE.DirectionalLight(0xdceeff, 2.25);
  key.position.set(-150, 270, 190);
  room.add(key);

  const geometry = new Set(), materials = new Set();
  const ownGeometry = value => (geometry.add(value), value);
  const material = value => (materials.add(value), value);
  const box = ownGeometry(new THREE.BoxGeometry(1, 1, 1));
  const edgeBox = ownGeometry(new THREE.EdgesGeometry(box));
  const cylinder = ownGeometry(new THREE.CylinderGeometry(1, 1, 1, 14));
  const solid = (color, extra = {}) => material(new THREE.MeshStandardMaterial({ color, roughness: 0.65, ...extra }));
  const line = color => material(new THREE.LineBasicMaterial({ color }));
  const shell = solid(0x305167), selectedShell = solid(0x3c8279);
  const rim = line(0x83a5b6), selectedRim = line(0x93ffda);
  const trayEdge = line(0x4f6b88);
  const connector = solid(0x829faf, { metalness: 0.3 });
  const board = solid(0x253d64), windowMaterial = solid(0x45859d);
  const chamberIdle = solid(0x496d7a), chamberActive = solid(0x75dbcb, { emissive: 0x246c64 });
  const gas = line(0xac8cd4), valveIdle = solid(0x4e4d6e);
  const valveActive = solid(0xb6a0df, { emissive: 0x4f376e });
  const idleLine = line(0x9bb6c6);
  const activeLines = liquidColors.map(line);
  const liquidPoints = material(new THREE.PointsMaterial({
    size: 2.1, sizeAttenuation: true, vertexColors: true, transparent: true, opacity: 0.96,
  }));
  const colorValues = liquidColors.map(value => new THREE.Color(value));

  function place(parent, geo, mat, x, y, z, sx, sy, sz) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    parent.add(mesh);
    return mesh;
  }

  function edgedBox(parent, mat, edgeMat, x, y, z, sx, sy, sz) {
    const mesh = place(parent, box, mat, x, y, z, sx, sy, sz);
    mesh.add(new THREE.LineSegments(edgeBox, edgeMat));
    return mesh;
  }

  const coords = ([x, z], y) => new THREE.Vector3(x - width / 2, y, z - depth / 2);
  const wire = (path, y) => ownGeometry(new THREE.BufferGeometry().setFromPoints(path.map(point => coords(point, y))));
  const traces = channels.map(path => wire(path, 3.06));
  const gasTraces = valves.map(([x, z], i) => wire([[x, z], gasPorts[i]], 4.85));
  const [x0, z0, x1, z1] = windowRect;
  const [wx, wz, wr] = well;
  const trunk = channels[5];
  const split = trunk.findIndex(([x]) => x === channels[6][0][0]);

  function makePath(points) {
    const vectors = points.map(point => coords(point, 4.1));
    const path = new THREE.CurvePath();
    vectors.slice(1).forEach((point, i) => {
      if (!point.equals(vectors[i])) path.add(new THREE.LineCurve3(vectors[i], point));
    });
    path.getLength();
    return path;
  }

  const routes = {
    main: channels.slice(0, 4).map(entry => makePath([...entry, ...trunk, [wx, wz], ...channels[7]])),
    bypass: channels.slice(0, 4).map(entry => makePath([...entry, ...trunk.slice(0, split + 1), ...channels[6]])),
  };

  const rack = new THREE.Group();
  room.add(rack);
  const chassis = buildChassis({box,cylinder,place,edgedBox,solid,line});
  rack.add(chassis.enclosure);
  const grid = new THREE.GridHelper(660, 33, 0x284253, 0x203547);
  grid.position.y = -7.4;
  grid.material.transparent = true;
  grid.material.opacity = 0.44;
  geometry.add(grid.geometry);
  materials.add(grid.material);
  room.add(grid);
  const lab = buildLaboratory({box,cylinder,place,edgedBox,solid,line,ownGeometry,material},data,liquidColors);
  lab.root.visible=false;
  room.add(lab.root);
  const position = new THREE.Vector3(), projected = new THREE.Vector3();
  const labels = new Map([...marks.querySelectorAll("[data-mark]")].map(node => [node.dataset.mark, node]));
  Object.entries(bankColors).forEach(([bank, color]) => labels.get(bank).style.setProperty("--mark-color", color));
  const chips = new Map();
  for (const chip of data.chips) {
    const group = new THREE.Group();
    const slot = rackSlot(chip);
    group.position.set(...slot);
    group.rotation.set(Math.PI/2,Math.PI/2,0,"YXZ");
    rack.add(group);
    edgedBox(group, board, trayEdge, 0, 0.2, 0, width + 2.8, 2.2, depth + 2.3);
    const lid = edgedBox(group, shell, rim, 0, 1.94, 0, width, 2.02, depth);
    lid.userData.chip = chip.id;
    const housing=chassis.addCartridge(group,chip,width);
    const window = coords([(x0 + x1) / 2, (z0 + z1) / 2], 3.12);
    place(group, box, windowMaterial, window.x, window.y, window.z, x1 - x0, .24, z1 - z0);
    const chamber = coords([wx, wz], 3.5);
    const chamberMesh = place(group, cylinder, chamberIdle, chamber.x, chamber.y, chamber.z, wr + 0.64, 0.7, wr + 0.64);
    place(group, cylinder, connector, chamber.x, 3.3, chamber.z, wr + 1.22, .34, wr + 1.22);
    for (const path of [...channels.slice(0, 4), channels[6], channels[7]]) {
      const port = coords(path === channels[6] || path === channels[7] ? path.at(-1) : path[0], 3.5);
      place(group, cylinder, connector, port.x, port.y, port.z, 1.2, 1.0, 1.2);
    }
    const liquidGroup = new THREE.Group(), gasGroup = new THREE.Group();
    group.add(liquidGroup, gasGroup);
    const lines = traces.map(geo => {
      const trace = new THREE.Line(geo, idleLine);
      liquidGroup.add(trace);
      return trace;
    });
    const cores = valves.map((point, i) => {
      const center = coords(point, 4.1);
      const port = coords(gasPorts[i], 4.18);
      gasGroup.add(new THREE.Line(gasTraces[i], gas));
      place(gasGroup, cylinder, valveIdle, port.x, port.y, port.z, .45, 1.44, .45);
      return place(gasGroup, cylinder, valveIdle, center.x, center.y, center.z, 1.02, 1.46, 1.02);
    });
    const pointsGeometry = ownGeometry(new THREE.BufferGeometry());
    const count = 5 * 4;
    pointsGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    pointsGeometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    const points = new THREE.Points(pointsGeometry, liquidPoints);
    points.frustumCulled = false;
    points.visible = false;
    liquidGroup.add(points);
    chips.set(chip.id, { chip, slot, group, lid, housing, lines, cores, chamberMesh, liquidGroup, gasGroup, points, active: null });
  }

  const hits = [...chassis.faceHits,...[...chips.values()].map(item=>item.lid)];
  const ray = new THREE.Raycaster(), pointer = new THREE.Vector2();
  let selected, view = "rack", anchorDirty = true, start, day = null, phase = 0;
  let carrierId=null, carrierPose=null, docked=false, coverOpen=false, capturing=false, disposed=false;
  let size = { width: 0, height: 0 };

  function layoutLabels() {
    function setLabel(p, label) {
      projected.copy(p).project(camera);
      const inFrame = projected.z > -1 && projected.z < 1 && Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1;
      label.hidden = !inFrame;
      if (inFrame) {
        const margin=label.classList.contains("lab-station-mark")?36:14;
        const x=Math.max(margin,Math.min(size.width-margin,(projected.x+1)*size.width/2));
        const y=Math.max(12,Math.min(size.height-12,(1-projected.y)*size.height/2));
        label.style.transform=`translate(${x}px,${y}px) translate(-50%,-50%)`;
      }
    }
    for (const [id, item] of chips) {
      const label = labels.get(id);
      if (labViews[view]?.marks || ((view === "chip" || view === "lab") && id !== selected)) {
        label.hidden=true;
        continue;
      }
      if (view==="chip") position.set(width/2-9,3.8,-depth/2+3.7);
      else position.set(-width/2-15,0,1);
      setLabel(item.group.localToWorld(position), label);
    }
    for (const [bank, point] of Object.entries(chassis.anchors)) {
      const label = labels.get(bank);
      if (view === "chip" || lab.root.visible) label.hidden = true;
      else setLabel(point, label);
    }
    const item = chips.get(selected);
    for (const [feature, offset] of [["imaging", [wx, wz]], ["valves", [valves[1][0], depth / 2]]]) {
      const label = labels.get(feature);
      if (view !== "chip" || !item) label.hidden = true;
      else setLabel(item.group.localToWorld(position.copy(coords(offset, 10))), label);
    }
    for (const [feature, point] of Object.entries(lab.anchors)) {
      const label=labels.get(feature);
      if ((view==="lab" && !feature.startsWith("lab-port-")) || labViews[view]?.marks?.includes(feature)) setLabel(point,label);
      else label.hidden=true;
    }
  }

  function draw() {
    if (capturing || !size.width || !size.height) return;
    renderer.render(room, camera);
    if (anchorDirty) {
      layoutLabels();
      anchorDirty = false;
    }
  }

  function frame(value) {
    phase = value;
    if (lab.root.visible) lab.instruments.animate(value);
    for (const item of chips.values()) {
      if (!item.active) continue;
      const { fractions, outlet } = item.active;
      const paths = outlet === "W1" ? routes.bypass : routes.main;
      const pos = item.points.geometry.attributes.position;
      const colors = item.points.geometry.attributes.color;
      let index = 0;
      fractions.forEach((fraction, port) => {
        if (fraction <= 0 || !paths[port]) return;
        const count = Math.max(1, Math.round(fraction * 5));
        for (let dot = 0; dot < count; dot++) {
          const flow = item.chip.allocated_flow || 4;
          const u = (phase * (.24 + flow * .015) + dot / count + port * .19 + item.chip.slot * .027) % 1;
          paths[port].getPointAt(u, position);
          pos.setXYZ(index, position.x, position.y, position.z);
          const c = colorValues[port];
          colors.setXYZ(index++, c.r, c.g, c.b);
        }
      });
      item.points.geometry.setDrawRange(0, index);
      pos.needsUpdate = true;
      colors.needsUpdate = true;
    }
    draw();
  }

  function setDay(value) {
    day = value;
    for (const item of chips.values()) {
      const staged = lab.root.visible && item.chip.id===carrierId && !docked;
      const reading = staged ? null : item.chip.daily[day];
      const fraction = reading?.fractions;
      const knownRoute = reading?.outlet === "W1" || reading?.outlet === "W2";
      item.active = fraction && knownRoute ? reading : null;
      chassis.setStatus(item.chip.id,item.chip.id===selected,Boolean(item.active));
      item.points.visible = Boolean(item.active);
      for (let i = 0; i < item.lines.length; i++) {
        const active = i < 4 ? fraction?.[i] > 0 : knownRoute && (i < 6 || reading.outlet === (i === 6 ? "W1" : "W2"));
        item.lines[i].material = active ? (i < 4 ? activeLines[i] : activeLines[0]) : idleLine;
      }
      item.cores.forEach((core, i) => {
        const active = i < 4 ? fraction?.[i] > 0 : reading?.outlet === (i === 4 ? "W1" : "W2");
        core.material = active ? valveActive : valveIdle;
      });
      item.chamberMesh.material = reading?.outlet === "W2" ? chamberActive : chamberIdle;
    }
    lab.instruments.setFrame(day,selected,lab.root.visible?carrierId:null,!lab.root.visible||docked);
    frame(phase);
  }

  function setSelected(id) {
    selected = id;
    for (const [key, item] of chips) {
      item.lid.material = key === selected ? selectedShell : shell;
      item.lid.children[0].material = key === selected ? selectedRim : rim;
      if (view==="chip") item.group.visible=key===selected;
      chassis.setStatus(key,key===selected,Boolean(item.active));
    }
    anchorDirty = true;
    lab.instruments.setFrame(day,selected,lab.root.visible?carrierId:null,!lab.root.visible||docked);
    draw();
  }

  function setView(mode) {
    const wasLab=lab.root.visible;
    view = mode;
    const preset=labViews[mode];
    lab.root.visible=Boolean(preset);
    grid.visible=!preset;
    chassis.enclosure.visible=mode!=="chip";
    chassis.servicePanels.visible=!coverOpen;
    for (const [id,item] of chips) {
      item.group.visible=mode!=="chip" || id===selected;
      item.group.rotation.x=mode==="chip"?0:Math.PI/2;
      item.housing.visible=mode!=="chip";
    }
    const carrier=chips.get(carrierId);
    if (carrier) carrier.group.position.set(...(preset ? carrierPose.carrier : carrier.slot));
    const focus = chips.get(selected);
    const narrow = Math.min(1, camera.aspect);
    orbit.target.copy(mode === "chip" && focus ? focus.group.position :
      preset ? new THREE.Vector3(...preset.target) : new THREE.Vector3(0,42,-9));
    const direction = preset ? new THREE.Vector3(...preset.direction) : mode === "top" ? new THREE.Vector3(0, 1, .001) :
      mode === "chip" ? new THREE.Vector3(.77, .88, .63) : new THREE.Vector3(.68,.63,1.55);
    const fit=mode==="monitor"?Math.min(1,camera.aspect/1.3):narrow;
    const distance = (preset?.distance ?? (mode === "chip" ? 137 : mode === "top" ? 470 : 480)) / Math.max(.54,fit);
    camera.position.copy(orbit.target).addScaledVector(direction.normalize(), distance);
    orbit.minDistance = mode === "chip" ? 22 : 60;
    orbit.maxDistance = 2100;
    anchorDirty = true;
    orbit.update();
    if (wasLab!==lab.root.visible) setDay(day);
    else draw();
  }

  function setCover(open) {
    coverOpen=open;
    chassis.servicePanels.visible=!open;
    draw();
  }

  function setLabState(id, pose, connected) {
    const refreshDay=carrierId!==id || docked!==connected;
    if (carrierId!==id && chips.has(carrierId)) {
      const old=chips.get(carrierId);
      old.group.position.set(...old.slot);
    }
    carrierId=id;
    carrierPose=pose;
    docked=connected;
    const carrier=chips.get(id);
    if (carrier && lab.root.visible) carrier.group.position.set(...pose.carrier);
    lab.setPose(pose);
    if (!lab.root.visible) return;
    anchorDirty=true;
    if (refreshDay) setDay(day);
    else draw();
  }

  function setLayers(layers) {
    for (const item of chips.values()) {
      item.liquidGroup.visible = layers.liquid;
      item.gasGroup.visible = layers.gas;
    }
    draw();
  }

  const change = () => { anchorDirty = true; draw(); };
  const down = event => { start = [event.clientX, event.clientY]; };
  const up = event => {
    if (!start || event.button !== 0 || Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 5) return;
    const bounds = renderer.domElement.getBoundingClientRect();
    pointer.set(2 * (event.clientX - bounds.left) / bounds.width - 1, 1 - 2 * (event.clientY - bounds.top) / bounds.height);
    ray.setFromCamera(pointer, camera);
    const candidates=view==="chip" && chips.has(selected)?[chips.get(selected).lid]:hits;
    const hit = ray.intersectObjects(candidates, false)[0];
    if (hit) select(hit.object.userData.chip);
  };
  const resize = () => {
    if (capturing || disposed) return;
    const width = stage.clientWidth, height = stage.clientHeight;
    if (!width || !height || (size.width === width && size.height === height)) return;
    const first = !size.width;
    const oldAspect = camera.aspect;
    size = { width, height };
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    if (first || Math.abs(oldAspect - camera.aspect) > .25) setView(view);
    else change();
  };
  orbit.addEventListener("change", change);
  renderer.domElement.addEventListener("pointerdown", down);
  renderer.domElement.addEventListener("pointerup", up);
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  resize();

  function capture(width,height) {
    const saved={view,day,phase,coverOpen,carrierId,carrierPose,docked,
      position:camera.position.clone(),target:orbit.target.clone(),aspect:camera.aspect,
      pixelRatio:renderer.getPixelRatio()};
    capturing=true;
    renderer.setPixelRatio(1);
    renderer.setSize(width,height,false);
    camera.aspect=width/height;
    camera.updateProjectionMatrix();
    setCover(false);
    if (carrierId && chips.has(carrierId)) setLabState(carrierId,parkedPose(chips.get(carrierId).slot),true);
    let lastShot;
    return {
      render(context,mode,clock,desiredDay) {
        if (lastShot!==mode) {
          setView(mode);
          lastShot=mode;
        }
        if (day!==desiredDay) setDay(desiredDay);
        frame(clock);
        renderer.render(room,camera);
        context.drawImage(renderer.domElement,0,0,width,height);
      },
      close() {
        if (disposed) return;
        renderer.setPixelRatio(saved.pixelRatio);
        renderer.setSize(size.width,size.height,false);
        camera.aspect=saved.aspect;
        camera.updateProjectionMatrix();
        setCover(saved.coverOpen);
        if (saved.carrierPose) setLabState(saved.carrierId,saved.carrierPose,saved.docked);
        setView(saved.view);
        camera.position.copy(saved.position);
        orbit.target.copy(saved.target);
        orbit.update();
        setDay(saved.day);
        capturing=false;
        frame(saved.phase);
        resize();
      },
    };
  }

  return {
    setDay, frame, setSelected, setView, setLayers, setLabState, setCover,capture,
    dispose() {
      disposed=true;
      observer.disconnect();
      orbit.removeEventListener("change", change);
      orbit.dispose();
      renderer.domElement.removeEventListener("pointerdown", down);
      renderer.domElement.removeEventListener("pointerup", up);
      for (const item of geometry) item.dispose();
      for (const item of materials) item.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
