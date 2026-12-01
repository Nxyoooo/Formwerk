// 3D-Ansichtsfenster: Kamera-Steuerung, ViewCube, Darstellung von Körpern/Skizzen/Ebenen, Auswahl (Picking).

import * as THREE from '../vendor/three/three.module.min.js';

const UP = new THREE.Vector3(0, 0, 1);
export const COLORS = {
  body: 0xb9c1cc,
  edge: 0x1d2430,
  hover: 0x3ea6ff,
  select: 0x0a84ff,
  sketch: 0x1565c0,
  sketchCons: 0x8a6d1f,
  profile: 0x5aa9ff,
  profileSel: 0x0a6cf0,
  preview: 0x2f8cff,
  cut: 0xe5484d,
  plane: 0xf0a030,
  section: 0xd9534f,
};

export function frameMatrix(f) {
  const x = new THREE.Vector3(...f.x), n = new THREE.Vector3(...f.n);
  const y = new THREE.Vector3().crossVectors(n, x);
  const m = new THREE.Matrix4().makeBasis(x, y, n);
  m.setPosition(new THREE.Vector3(...f.o));
  return m;
}

function shapeFromPoly(poly, holes) {
  const s = new THREE.Shape(poly.map((p) => new THREE.Vector2(p.x, p.y)));
  for (const h of holes || []) s.holes.push(new THREE.Path(h.map((p) => new THREE.Vector2(p.x, p.y))));
  return s;
}

export class Viewport {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    this.renderer.autoClear = false;
    container.appendChild(this.renderer.domElement);
    this.canvas = this.renderer.domElement;

    this.scene = new THREE.Scene();
    this.persp = new THREE.PerspectiveCamera(35, 1, 0.1, 100000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
    this.camera = this.persp;
    this.useOrtho = false;
    for (const c of [this.persp, this.ortho]) c.up.copy(UP);
    this.target = new THREE.Vector3(0, 0, 0);
    this.persp.position.set(120, -160, 110);
    this.persp.lookAt(this.target);

    // Licht
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x7d8590, 1.6));
    this.headlight = new THREE.DirectionalLight(0xffffff, 1.6);
    this.scene.add(this.headlight);
    this.scene.add(this.headlight.target);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(-1, 0.5, -1);
    this.scene.add(fill);

    // Gruppen
    this.gGrid = new THREE.Group();
    this.gOrigin = new THREE.Group();
    this.gBodies = new THREE.Group();
    this.gSketches = new THREE.Group();
    this.gPlanes = new THREE.Group();
    this.gPreview = new THREE.Group();
    this.gHighlight = new THREE.Group();
    this.gOverlay = new THREE.Group(); // Werkzeuge (Sketcher, Messen)
    this.scene.add(this.gGrid, this.gOrigin, this.gBodies, this.gSketches, this.gPlanes, this.gPreview, this.gHighlight, this.gOverlay);

    this.clipPlanes = [];
    this.displayMode = 'shadedEdges';
    this.bodyObjs = new Map(); // id -> {mesh, edges, data, back}
    this.sketchObjs = new Map();
    this.planeObjs = [];
    this.showGrid = true;
    this.buildGrid(10, 200);
    this.buildOrigin();
    this.buildViewCube();

    this.needs = true;
    this.listeners = {};
    this.installControls();
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      if (this.anim) this.stepAnim();
      if (this.needs) { this.needs = false; this.render(); }
    };
    loop();
  }

  on(name, fn) { (this.listeners[name] ||= []).push(fn); }
  emit(name, ...a) { for (const fn of this.listeners[name] || []) fn(...a); }
  redraw() { this.needs = true; }

  // ---------- Grundgerüst ----------
  buildGrid(step, size) {
    this.gGrid.clear();
    const mk = (s, n, color, opacity) => {
      const pts = [];
      for (let i = -n; i <= n; i++) {
        pts.push(-n * s, i * s, 0, n * s, i * s, 0, i * s, -n * s, 0, i * s, n * s, 0);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
    };
    const n = Math.round(size / step);
    this.gGrid.add(mk(step / 5, n * 5, 0x8892a0, 0.12));
    this.gGrid.add(mk(step, n, 0x6b7480, 0.28));
    this.gridStep = step;
    this.gGrid.renderOrder = -1;
  }

  updateGridScale() {
    const d = this.camDistance();
    const step = Math.pow(10, Math.floor(Math.log10(Math.max(d, 1) / 8)));
    if (step !== this.gridStep) this.buildGrid(step, step * 20);
  }

  buildOrigin() {
    const L = 30;
    const axes = [
      [[0, 0, 0, L, 0, 0], 0xe5484d],
      [[0, 0, 0, 0, L, 0], 0x30a46c],
      [[0, 0, 0, 0, 0, L], 0x3e7bfa],
    ];
    for (const [p, c] of axes) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: c, depthTest: false, transparent: true }));
      l.renderOrder = 5;
      this.gOrigin.add(l);
    }
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.8, 12, 8), new THREE.MeshBasicMaterial({ color: 0xf0a030, depthTest: false }));
    dot.renderOrder = 6;
    this.originDot = dot;
    this.gOrigin.add(dot);
  }

  // ---------- ViewCube ----------
  buildViewCube() {
    this.cubeScene = new THREE.Scene();
    this.cubeCam = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 100);
    this.cubeCam.up.copy(UP);
    const labels = [
      ['RECHTS', [1, 0, 0]], ['LINKS', [-1, 0, 0]],
      ['HINTEN', [0, 1, 0]], ['VORNE', [0, -1, 0]],
      ['OBEN', [0, 0, 1]], ['UNTEN', [0, 0, -1]],
    ];
    const mats = labels.map(([txt]) => {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const g = c.getContext('2d');
      g.fillStyle = '#eef1f5'; g.fillRect(0, 0, 128, 128);
      g.strokeStyle = '#8a94a3'; g.lineWidth = 4; g.strokeRect(2, 2, 124, 124);
      g.fillStyle = '#39414d'; g.font = '600 22px Inter, system-ui, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(txt, 64, 64);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      return new THREE.MeshBasicMaterial({ map: tex });
    });
    // BoxGeometry-Reihenfolge: +x, -x, +y, -y, +z, -z
    const box = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.6, 1.6), mats);
    // Texturausrichtung für Z-oben korrigieren
    this.cube = box;
    this.cubeNormals = labels.map((l) => new THREE.Vector3(...l[1]));
    this.cubeScene.add(box);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), new THREE.LineBasicMaterial({ color: 0x6b7480 }));
    box.add(edges);
    // Texturen der Seitenflächen drehen, damit Schrift aufrecht steht (Z oben)
    const uv = box.geometry.attributes.uv;
    const rot = (face, turns) => {
      for (let t = 0; t < turns; t++) {
        for (let i = face * 4; i < face * 4 + 4; i++) {
          const u = uv.getX(i), v = uv.getY(i);
          uv.setXY(i, 1 - v, u);
        }
      }
    };
    rot(0, 3); rot(1, 1); rot(2, 2); rot(5, 2);
    // +x: Blick von rechts, -y: Blick von vorne
    uv.needsUpdate = true;
    this.cubeSize = 110;
    this.cubeHover = null;
  }

  // ---------- Größe / Render ----------
  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.updateOrtho();
    this.redraw();
  }

  camDistance() { return this.camera.position.distanceTo(this.target); }

  updateOrtho() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    const d = this.persp.position.distanceTo(this.target);
    const hh = d * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    this.ortho.left = (-hh * w) / h; this.ortho.right = (hh * w) / h;
    this.ortho.top = hh; this.ortho.bottom = -hh;
    this.ortho.position.copy(this.persp.position);
    this.ortho.quaternion.copy(this.persp.quaternion);
    this.ortho.updateProjectionMatrix();
  }

  syncCameras() {
    this.persp.lookAt(this.target);
    this.updateOrtho();
    this.camera = this.useOrtho ? this.ortho : this.persp;
    this.camera.updateMatrixWorld();
  }

  render() {
    this.syncCameras();
    this.updateGridScale();
    const d = this.camDistance();
    this.originDot.scale.setScalar(d / 250);
    this.gOrigin.children.slice(0, 3).forEach((l) => l.scale.setScalar(Math.max(0.2, d / 400)));
    this.headlight.position.copy(this.camera.position).add(new THREE.Vector3(0, 0, d * 0.3));
    this.headlight.target.position.copy(this.target);
    this.emit('beforeRender');
    const r = this.renderer;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    r.setViewport(0, 0, w, h);
    r.setScissorTest(false);
    r.clear();
    r.render(this.scene, this.camera);
    // ViewCube oben rechts
    const s = this.cubeSize;
    const dir = new THREE.Vector3().subVectors(this.camera.position, this.target).normalize();
    this.cubeCam.position.copy(dir.multiplyScalar(10));
    this.cubeCam.up.copy(this.camera.up);
    this.cubeCam.lookAt(0, 0, 0);
    this.cube.material.forEach((m, i) => m.color.set(this.cubeHover === i ? 0x9fd0ff : 0xffffff));
    r.clearDepth();
    r.setScissorTest(true);
    r.setScissor(w - s - 8, h - s - 8, s, s);
    r.setViewport(w - s - 8, h - s - 8, s, s);
    r.render(this.cubeScene, this.cubeCam);
    r.setScissorTest(false);
    this.emit('afterRender');
  }

  // ---------- Kamera-Steuerung ----------
  installControls() {
    const el = this.canvas;
    let drag = null;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      const cubeHit = this.cubePick(e);
      if (cubeHit !== null && e.button === 0) {
        this.viewFromDir(this.cubeNormals[cubeHit]);
        return;
      }
      const orbit = e.button === 2 || (e.button === 1 && e.shiftKey) || (e.button === 0 && this.navMode === 'orbit');
      const pan = (e.button === 1 && !e.shiftKey) || (e.button === 0 && this.navMode === 'pan');
      if (orbit || pan) {
        drag = { mode: orbit ? 'orbit' : 'pan', x: e.clientX, y: e.clientY, moved: false, button: e.button };
        el.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
      this.emit('pointerdown', e);
    });
    el.addEventListener('pointermove', (e) => {
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
        drag.x = e.clientX; drag.y = e.clientY;
        if (drag.mode === 'orbit') this.orbit(dx, dy);
        else this.pan(dx, dy);
        return;
      }
      const ch = this.cubePick(e);
      if (ch !== this.cubeHover) { this.cubeHover = ch; this.redraw(); }
      el.style.cursor = ch !== null ? 'pointer' : '';
      this.emit('pointermove', e);
    });
    el.addEventListener('pointerup', (e) => {
      if (drag) {
        const wasClick = !drag.moved;
        const btn = drag.button;
        drag = null;
        if (wasClick && btn === 2) this.emit('contextmenu', e);
        return;
      }
      this.emit('pointerup', e);
    });
    el.addEventListener('dblclick', (e) => this.emit('dblclick', e));
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomAt(e, Math.pow(1.0015, e.deltaY * (e.deltaMode === 1 ? 30 : 1)));
    }, { passive: false });
    el.addEventListener('pointerleave', () => { if (this.cubeHover !== null) { this.cubeHover = null; this.redraw(); } this.emit('pointerleave'); });
  }

  orbit(dx, dy) {
    const off = new THREE.Vector3().subVectors(this.persp.position, this.target);
    const sph = new THREE.Spherical().setFromVector3(new THREE.Vector3(off.x, off.z, -off.y)); // Z-oben → Y-oben
    sph.theta -= dx * 0.006;
    sph.phi = THREE.MathUtils.clamp(sph.phi - dy * 0.006, 0.001, Math.PI - 0.001);
    const v = new THREE.Vector3().setFromSpherical(sph);
    this.persp.position.copy(this.target).add(new THREE.Vector3(v.x, -v.z, v.y));
    this.redraw();
  }

  pixelSize(at = this.target) {
    const h = this.container.clientHeight || 1;
    if (this.useOrtho) return (this.ortho.top - this.ortho.bottom) / h;
    const d = this.persp.position.distanceTo(at);
    return (2 * d * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2))) / h;
  }

  pan(dx, dy) {
    const ps = this.pixelSize();
    const cam = this.persp;
    cam.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const mv = right.multiplyScalar(-dx * ps).add(up.multiplyScalar(dy * ps));
    cam.position.add(mv);
    this.target.add(mv);
    this.redraw();
  }

  zoomAt(e, factor) {
    // Zoom zum Mauszeiger: Zielpunkt Richtung Cursor verschieben
    const ray = this.rayFromEvent(e);
    const camDir = new THREE.Vector3().subVectors(this.target, this.persp.position).normalize();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir, this.target);
    const hit = new THREE.Vector3();
    const cur = ray.ray.intersectPlane(plane, hit) ? hit : this.target.clone();
    const newDist = THREE.MathUtils.clamp(this.camDistance() * factor, 0.05, 50000);
    const k = 1 - newDist / this.camDistance();
    this.target.lerp(cur, k);
    const dir = new THREE.Vector3().subVectors(this.persp.position, this.target).normalize();
    // Position neu (Ziel wurde verschoben)
    this.persp.position.copy(this.target).add(dir.multiplyScalar(newDist));
    this.redraw();
  }

  viewFromDir(dir, animate = true) {
    const d = this.camDistance();
    const n = dir.clone().normalize();
    const to = this.target.clone().add(n.multiplyScalar(d));
    // Blick genau von oben/unten: leicht kippen, damit "oben" definiert bleibt
    if (Math.abs(dir.z) > 0.999) to.add(new THREE.Vector3(0, -d * 1e-4, 0));
    this.animateTo(to, this.target.clone());
  }

  setView(name) {
    const dirs = {
      front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1],
      iso: [1, -1, 0.8], home: [0.75, -1, 0.7],
    };
    if (name === 'home') { this.fitAll(new THREE.Vector3(...dirs.home)); return; }
    this.viewFromDir(new THREE.Vector3(...dirs[name]));
  }

  animateTo(pos, target, ms = 350) {
    this.anim = { t0: performance.now(), ms, p0: this.persp.position.clone(), p1: pos, q0: this.target.clone(), q1: target };
    this.redraw();
  }

  stepAnim() {
    const a = this.anim;
    let t = (performance.now() - a.t0) / a.ms;
    if (t >= 1) { t = 1; this.anim = null; }
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    // Auf Kugel um das Ziel interpolieren
    const tgt = a.q0.clone().lerp(a.q1, e);
    const d0 = a.p0.clone().sub(a.q0), d1 = a.p1.clone().sub(a.q1);
    const l = THREE.MathUtils.lerp(d0.length(), d1.length(), e);
    const dir = d0.normalize().lerp(d1.normalize(), e);
    if (dir.lengthSq() < 1e-8) dir.copy(d1);
    this.persp.position.copy(tgt).add(dir.normalize().multiplyScalar(l));
    this.target.copy(tgt);
    this.redraw();
  }

  lookAtFrame(f) {
    const n = new THREE.Vector3(...f.n), x = new THREE.Vector3(...f.x);
    const y = new THREE.Vector3().crossVectors(n, x);
    const d = this.camDistance();
    const target = this.target.clone();
    // Ziel in die Ebene projizieren
    const o = new THREE.Vector3(...f.o);
    const k = target.clone().sub(o).dot(n);
    target.sub(n.clone().multiplyScalar(k));
    const pos = target.clone().add(n.clone().multiplyScalar(d));
    // Blick entlang ±Z: leicht versetzen, damit die Skizzen-Y-Achse oben liegt
    if (Math.abs(n.z) > 0.999) pos.add(y.clone().multiplyScalar(-d * 1e-4 * Math.sign(n.z)));
    this.anim = null;
    this.animateTo(pos, target);
    this.sketchUp = y;
  }

  bounds() {
    const box = new THREE.Box3();
    for (const o of this.bodyObjs.values()) if (o.mesh.visible) box.expandByObject(o.mesh);
    for (const o of this.sketchObjs.values()) if (o.group.visible) box.expandByObject(o.group);
    return box;
  }

  fitAll(dir) {
    const box = this.bounds();
    if (box.isEmpty()) box.set(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 30));
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 5);
    const dist = r / Math.sin(THREE.MathUtils.degToRad(this.persp.fov / 2)) * 1.05;
    const d = (dir ? dir.clone() : this.persp.position.clone().sub(this.target)).normalize();
    this.animateTo(c.clone().add(d.multiplyScalar(dist)), c);
  }

  setProjection(ortho) { this.useOrtho = ortho; this.redraw(); }

  // ---------- Strahlen ----------
  ndc(e) {
    const r = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  rayFromEvent(e) {
    this.syncCameras();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(this.ndc(e), this.camera);
    return rc;
  }

  cubePick(e) {
    const r = this.canvas.getBoundingClientRect();
    const s = this.cubeSize;
    const x = e.clientX - r.left - (r.width - s - 8), y = e.clientY - r.top - 8;
    if (x < 0 || y < 0 || x > s || y > s) return null;
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2((x / s) * 2 - 1, -(y / s) * 2 + 1), this.cubeCam);
    const hit = rc.intersectObject(this.cube, false)[0];
    return hit ? hit.face.materialIndex : null;
  }

  // Punkt auf einer Skizzenebene (2D-Koordinaten im Rahmen)
  planePoint(e, frame) {
    const rc = this.rayFromEvent(e);
    const n = new THREE.Vector3(...frame.n), o = new THREE.Vector3(...frame.o);
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(n, o);
    const hit = new THREE.Vector3();
    if (!rc.ray.intersectPlane(pl, hit)) return null;
    const x = new THREE.Vector3(...frame.x), y = new THREE.Vector3().crossVectors(n, x);
    const d = hit.clone().sub(o);
    return { x: d.dot(x), y: d.dot(y), world: hit };
  }

  // ---------- Körper ----------
  makeMaterial(color, opacity = 1) {
    return new THREE.MeshPhongMaterial({
      color, shininess: 40, specular: 0x333333, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      transparent: opacity < 1, opacity, depthWrite: opacity >= 1,
      clippingPlanes: this.clipPlanes,
    });
  }

  setBodies(bodies, meta = {}) {
    const keep = new Set();
    for (const b of bodies) {
      keep.add(b.id);
      let o = this.bodyObjs.get(b.id);
      if (!o || o.data !== b.mesh) {
        if (o) this.disposeBody(b.id);
        o = this.buildBodyObj(b);
        this.bodyObjs.set(b.id, o);
      }
      const m = meta[b.id] || {};
      o.mesh.material.color.set(m.color ?? COLORS.body);
      o.visible = m.visible !== false;
      o.opacity = m.opacity ?? 1;
    }
    for (const id of [...this.bodyObjs.keys()]) if (!keep.has(id)) this.disposeBody(id);
    this.applyDisplayMode();
  }

  buildBodyObj(b) {
    const m = b.mesh;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.vertices, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
    g.setIndex(new THREE.BufferAttribute(m.triangles, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    const mesh = new THREE.Mesh(g, this.makeMaterial(COLORS.body));
    mesh.userData = { body: b.id, kind: 'bodyMesh' };
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(m.lines, 3));
    const edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: COLORS.edge, clippingPlanes: this.clipPlanes }));
    edges.userData = { body: b.id, kind: 'bodyEdges' };
    const back = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: COLORS.section, side: THREE.BackSide, clippingPlanes: this.clipPlanes }));
    back.visible = false;
    this.gBodies.add(mesh, edges, back);
    // Face-Lookup: Dreieck → Flächenindex
    const triFace = new Int32Array(m.triangles.length / 3);
    m.faceGroups.forEach(([start, count], fi) => { for (let t = start / 3; t < (start + count) / 3; t++) triFace[t] = fi; });
    const segEdge = new Int32Array(m.lines.length / 6);
    m.edgeGroups.forEach(([start, count], ei) => { for (let s = start / 2; s < (start + count) / 2; s++) segEdge[s] = ei; });
    return { id: b.id, mesh, edges, back, data: m, triFace, segEdge, origin: b.origin };
  }

  disposeBody(id) {
    const o = this.bodyObjs.get(id);
    if (!o) return;
    this.gBodies.remove(o.mesh, o.edges, o.back);
    o.mesh.geometry.dispose(); o.mesh.material.dispose();
    o.edges.geometry.dispose(); o.edges.material.dispose();
    o.back.material.dispose();
    this.bodyObjs.delete(id);
  }

  setDisplayMode(mode) { this.displayMode = mode; this.applyDisplayMode(); }

  applyDisplayMode() {
    const mode = this.displayMode;
    const section = this.clipPlanes.length > 0;
    for (const o of this.bodyObjs.values()) {
      const op = mode === 'xray' ? 0.35 : o.opacity;
      o.mesh.visible = o.visible && mode !== 'wireframe';
      o.mesh.material.transparent = op < 1;
      o.mesh.material.opacity = op;
      o.mesh.material.depthWrite = op >= 1;
      // Bei aktivem Schnitt nur Vorderseiten zeigen, damit die rote Rückseite als Schnittfläche erscheint
      o.mesh.material.side = section ? THREE.FrontSide : THREE.DoubleSide;
      o.mesh.material.needsUpdate = true;
      o.edges.visible = o.visible && mode !== 'shaded';
      o.back.visible = o.visible && section && mode !== 'wireframe';
    }
    this.redraw();
  }

  setSection(plane) {
    this.clipPlanes.length = 0;
    if (plane) this.clipPlanes.push(plane);
    this.applyDisplayMode();
  }

  // ---------- Vorschau ----------
  setPreview(pv) {
    for (const c of [...this.gPreview.children]) { this.gPreview.remove(c); c.geometry?.dispose(); }
    if (!pv) return this.redraw();
    const add = (m, color, opacity) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.vertices, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
      g.setIndex(new THREE.BufferAttribute(m.triangles, 1));
      const mesh = new THREE.Mesh(g, new THREE.MeshPhongMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, clippingPlanes: this.clipPlanes }));
      mesh.renderOrder = 3;
      const eg = new THREE.BufferGeometry();
      eg.setAttribute('position', new THREE.BufferAttribute(m.lines, 3));
      const lines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9, depthTest: false }));
      lines.renderOrder = 4;
      this.gPreview.add(mesh, lines);
    };
    for (const b of pv.bodies || []) add(b.mesh, COLORS.preview, 0.45);
    for (const t of pv.tools || []) add(t.mesh, COLORS.cut, 0.3);
    this.redraw();
  }

  // ---------- Skizzen (Anzeige außerhalb des Skizziermodus) ----------
  setSketches(list) {
    for (const o of this.sketchObjs.values()) { this.gSketches.remove(o.group); o.group.traverse((c) => c.geometry?.dispose()); }
    this.sketchObjs.clear();
    for (const s of list) {
      const group = new THREE.Group();
      group.matrixAutoUpdate = false;
      group.matrix.copy(frameMatrix(s.frame));
      group.visible = s.visible !== false;
      const lines = [];
      for (const e of s.sk.entities) {
        if (e.axis) continue;
        if (e.type === 'point') continue;
        const pts = tessellate2(s.sk, e);
        const g = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p.x, p.y, 0)));
        const mat = e.cons
          ? new THREE.LineDashedMaterial({ color: COLORS.sketchCons, dashSize: 2, gapSize: 1.5, depthTest: false, transparent: true, opacity: 0.8 })
          : new THREE.LineBasicMaterial({ color: COLORS.sketch, depthTest: true });
        const l = new THREE.Line(g, mat);
        if (e.cons) l.computeLineDistances();
        l.userData = { kind: 'sketchEnt', sketch: s.id, entity: e.id, type: e.type, cons: !!e.cons };
        l.renderOrder = 2;
        group.add(l);
        lines.push(l);
      }
      const fills = [];
      s.regions.forEach((r, i) => {
        const geo = new THREE.ShapeGeometry(shapeFromPoly(r.poly, r.holePolys));
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: COLORS.profile, transparent: true, opacity: 0.0, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 }));
        mesh.userData = { kind: 'profile', sketch: s.id, index: i, sample: r.sample, area: r.area };
        mesh.visible = false;
        mesh.renderOrder = 1;
        group.add(mesh);
        fills.push(mesh);
      });
      this.gSketches.add(group);
      this.sketchObjs.set(s.id, { group, lines, fills, data: s });
    }
    this.redraw();
  }

  showProfiles(on) {
    this.profilesOn = on;
    for (const o of this.sketchObjs.values()) for (const f of o.fills) { f.visible = on && o.group.visible; f.material.opacity = on ? 0.18 : 0; }
    this.redraw();
  }

  // ---------- Ebenen ----------
  setPlanes(list) {
    for (const p of this.planeObjs) { this.gPlanes.remove(p); p.geometry.dispose(); }
    this.planeObjs = [];
    for (const p of list) {
      const size = p.size || 60;
      const g = new THREE.PlaneGeometry(size, size);
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: p.color || COLORS.plane, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }));
      mesh.matrixAutoUpdate = false;
      const m = frameMatrix(p.frame);
      if (p.std) m.multiply(new THREE.Matrix4().makeTranslation(size / 2, size / 2, 0));
      mesh.matrix.copy(m);
      const border = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color: p.color || COLORS.plane, transparent: true, opacity: 0.7 }));
      mesh.add(border);
      mesh.userData = { kind: 'plane', ref: p.ref, label: p.label };
      mesh.renderOrder = 1;
      this.gPlanes.add(mesh);
      this.planeObjs.push(mesh);
    }
    this.redraw();
  }

  // ---------- Picking ----------
  /**
   * filter: Set von Arten: 'face','edge','body','profile','sketchEnt','plane','vertex'
   */
  pick(e, filter) {
    const rc = this.rayFromEvent(e);
    const ps = this.pixelSize();
    const hits = [];
    const wantBodyGeo = filter.has('face') || filter.has('edge') || filter.has('body') || filter.has('vertex');
    let faceHit = null;
    if (wantBodyGeo || filter.has('profile') || filter.has('sketchEnt')) {
      const meshes = [...this.bodyObjs.values()].filter((o) => o.mesh.visible).map((o) => o.mesh);
      const h = rc.intersectObjects(meshes, false).filter((x) => !this.clipPlanes.length || this.clipPlanes.every((pl) => pl.distanceToPoint(x.point) >= 0))[0];
      if (h) faceHit = h;
    }
    const faceDist = faceHit ? faceHit.distance : Infinity;
    // Kanten
    if (filter.has('edge') || filter.has('vertex')) {
      const pxAt = faceHit ? this.pixelSize(faceHit.point) : ps;
      rc.params.Line = { threshold: pxAt * 6 };
      const lines = [...this.bodyObjs.values()].filter((o) => o.edges.visible || o.mesh.visible).map((o) => o.edges);
      const eh = rc.intersectObjects(lines, false).filter((x) => x.distance <= faceDist + pxAt * 4);
      if (eh.length) {
        eh.sort((a, b) => a.distance - b.distance);
        const x = eh[0];
        const o = this.bodyObjs.get(x.object.userData.body);
        const ei = o.segEdge[Math.floor(x.index / 2)];
        const ed = o.data.edges[ei];
        if (filter.has('vertex') && ed.a) {
          const pa = new THREE.Vector3(...ed.a), pb = new THREE.Vector3(...ed.b);
          const da = pa.distanceTo(x.point), db = pb.distanceTo(x.point);
          if (Math.min(da, db) < pxAt * 10) {
            return { kind: 'vertex', body: o.id, point: (da < db ? pa : pb).toArray() };
          }
        }
        if (filter.has('edge')) return { kind: 'edge', body: o.id, index: ei, mid: ed.mid, type: ed.type, length: ed.length, a: ed.a, b: ed.b };
      }
    }
    // Skizzenelemente
    if (filter.has('sketchEnt')) {
      rc.params.Line = { threshold: ps * 6 };
      const lines = [];
      for (const o of this.sketchObjs.values()) if (o.group.visible) lines.push(...o.lines);
      const sh = rc.intersectObjects(lines, false)[0];
      if (sh) return { ...sh.object.userData };
    }
    // Profile
    if (filter.has('profile')) {
      const fills = [];
      for (const o of this.sketchObjs.values()) if (o.group.visible) fills.push(...o.fills);
      const ph = rc.intersectObjects(fills, false);
      if (ph.length) {
        // kleinste Fläche bevorzugen (verschachtelte Profile)
        const near = ph.filter((x) => x.distance <= ph[0].distance + ps * 2);
        near.sort((a, b) => a.object.userData.area - b.object.userData.area);
        const u = near[0].object.userData;
        return { kind: 'profile', sketch: u.sketch, index: u.index, sample: u.sample };
      }
    }
    if (faceHit && (filter.has('face') || filter.has('body'))) {
      const o = this.bodyObjs.get(faceHit.object.userData.body);
      const fi = o.triFace[faceHit.faceIndex];
      const fd = o.data.faces[fi];
      if (filter.has('face')) return { kind: 'face', body: o.id, index: fi, center: fd.center, normal: fd.normal, type: fd.type, point: faceHit.point.toArray() };
      return { kind: 'body', body: o.id, point: faceHit.point.toArray() };
    }
    if (filter.has('plane')) {
      const ph = rc.intersectObjects(this.planeObjs.filter((p) => p.visible), false)[0];
      if (ph) return { kind: 'plane', ref: ph.object.userData.ref, label: ph.object.userData.label };
    }
    void hits;
    return null;
  }

  // ---------- Hervorhebung ----------
  setHighlight(hover, selected = []) {
    for (const c of [...this.gHighlight.children]) { this.gHighlight.remove(c); c.geometry?.dispose(); c.material?.dispose(); }
    // Profile & Skizzenlinien einfärben
    for (const o of this.sketchObjs.values()) {
      for (const f of o.fills) {
        const u = f.userData;
        const sel = selected.some((s) => s.kind === 'profile' && s.sketch === u.sketch && s.index === u.index);
        const hv = hover && hover.kind === 'profile' && hover.sketch === u.sketch && hover.index === u.index;
        f.material.color.set(sel ? COLORS.profileSel : hv ? COLORS.hover : COLORS.profile);
        f.material.opacity = sel ? 0.55 : hv ? 0.4 : this.profilesOn ? 0.18 : 0;
        f.visible = (this.profilesOn || sel) && o.group.visible;
      }
      for (const l of o.lines) {
        const u = l.userData;
        const sel = selected.some((s) => s.kind === 'sketchEnt' && s.sketch === u.sketch && s.entity === u.entity);
        const hv = hover && hover.kind === 'sketchEnt' && hover.sketch === u.sketch && hover.entity === u.entity;
        l.material.color.set(sel ? COLORS.select : hv ? COLORS.hover : u.cons ? COLORS.sketchCons : COLORS.sketch);
      }
    }
    for (const p of this.planeObjs) {
      const u = p.userData;
      const same = (s) => s && s.kind === 'plane' && JSON.stringify(s.ref) === JSON.stringify(u.ref);
      const c = selected.some(same) ? COLORS.select : same(hover) ? COLORS.hover : COLORS.plane;
      p.material.color.set(c);
      p.material.opacity = selected.some(same) ? 0.3 : same(hover) ? 0.25 : 0.12;
    }
    const items = [...selected.map((s) => [s, COLORS.select]), ...(hover ? [[hover, COLORS.hover]] : [])];
    for (const [it, color] of items) {
      const o = this.bodyObjs.get(it.body);
      if (!o) continue;
      if (it.kind === 'face') {
        const [start, count] = o.data.faceGroups[it.index] || [0, 0];
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', o.mesh.geometry.getAttribute('position'));
        g.setAttribute('normal', o.mesh.geometry.getAttribute('normal'));
        g.setIndex(new THREE.BufferAttribute(o.data.triangles.slice(start, start + count), 1));
        const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, clippingPlanes: this.clipPlanes }));
        m.renderOrder = 7;
        this.gHighlight.add(m);
      } else if (it.kind === 'edge') {
        const [start, count] = o.data.edgeGroups[it.index] || [0, 0];
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(o.data.lines.slice(start * 3, (start + count) * 3), 3));
        const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest: false, linewidth: 2 }));
        l.renderOrder = 8;
        this.gHighlight.add(l);
        // Kante dicker wirken lassen: Röhren an den Segmenten
        const pos = g.getAttribute('position');
        const r = this.pixelSize(new THREE.Vector3(...it.mid)) * 1.6;
        for (let i = 0; i < pos.count; i += 2) {
          const a = new THREE.Vector3().fromBufferAttribute(pos, i), b = new THREE.Vector3().fromBufferAttribute(pos, i + 1);
          const len = a.distanceTo(b);
          if (len < 1e-9) continue;
          const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6, 1, true), new THREE.MeshBasicMaterial({ color, depthTest: false }));
          cyl.position.copy(a).add(b).multiplyScalar(0.5);
          cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
          cyl.renderOrder = 8;
          this.gHighlight.add(cyl);
        }
      } else if (it.kind === 'body') {
        const m = new THREE.Mesh(o.mesh.geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, clippingPlanes: this.clipPlanes }));
        m.renderOrder = 7;
        m.geometry = o.mesh.geometry;
        m.userData.shared = true;
        this.gHighlight.add(m);
      } else if (it.kind === 'vertex') {
        const s = new THREE.Mesh(new THREE.SphereGeometry(this.pixelSize(new THREE.Vector3(...it.point)) * 5, 12, 8), new THREE.MeshBasicMaterial({ color, depthTest: false }));
        s.position.set(...it.point);
        s.renderOrder = 9;
        this.gHighlight.add(s);
      }
    }
    // geteilte Geometrien nicht freigeben
    for (const c of this.gHighlight.children) if (c.userData.shared) c.geometry = c.geometry.clone();
    this.redraw();
  }

  screenOf(v3) {
    const v = v3.clone().project(this.camera);
    const r = this.canvas.getBoundingClientRect();
    return { x: ((v.x + 1) / 2) * r.width, y: ((1 - v.y) / 2) * r.height, behind: v.z > 1 };
  }

  snapshot() {
    this.render();
    return this.canvas.toDataURL('image/png');
  }
}

// lokale Tessellierung (ohne Import-Zyklen)
function tessellate2(sk, e) {
  const P = sk.points;
  if (e.type === 'line') return [P[e.p1], P[e.p2]];
  const c = P[e.c];
  if (e.type === 'circle') {
    const out = [];
    for (let i = 0; i <= 64; i++) { const a = (i / 64) * Math.PI * 2; out.push({ x: c.x + e.r * Math.cos(a), y: c.y + e.r * Math.sin(a) }); }
    return out;
  }
  if (e.type === 'arc') {
    const p1 = P[e.p1], p2 = P[e.p2];
    const r = Math.hypot(p1.x - c.x, p1.y - c.y);
    const a1 = Math.atan2(p1.y - c.y, p1.x - c.x);
    let sw = Math.atan2(p2.y - c.y, p2.x - c.x) - a1;
    while (sw <= 1e-9) sw += Math.PI * 2;
    const n = Math.max(6, Math.ceil(sw / 0.08));
    const out = [];
    for (let i = 0; i <= n; i++) { const a = a1 + (sw * i) / n; out.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) }); }
    return out;
  }
  return [];
}

export { THREE };
