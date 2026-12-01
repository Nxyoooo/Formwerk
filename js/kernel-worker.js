// Geometrie-Kernel im Web Worker: OpenCascade (B-Rep) über replicad.
// Baut die parametrische Zeitleiste auf, cached Zwischenstände und liefert Netze für die Anzeige.

import opencascade from '../vendor/replicad/replicad_single.js';
import * as R from '../vendor/replicad/replicad.js';
import { evaluateParams, tryEvaluate } from './expr.js';
import { prepareSketch, findRegions, regionAt, chainFrom } from './sketch-core.js';

let ready = null;
async function init() {
  const wasmUrl = new URL('../vendor/replicad/replicad_single.wasm', import.meta.url);
  const OC = await opencascade({ locateFile: () => (wasmUrl.protocol === 'file:' ? wasmUrl.pathname : wasmUrl.href) });
  R.setOC(OC);
}

// ---------- Vektor-Helfer ----------
const V = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
};
const AX = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

export const STD_FRAMES = {
  XY: { o: [0, 0, 0], x: [1, 0, 0], n: [0, 0, 1] },
  XZ: { o: [0, 0, 0], x: [1, 0, 0], n: [0, -1, 0] },
  YZ: { o: [0, 0, 0], x: [0, 1, 0], n: [1, 0, 0] },
};

function frameFromNormal(origin, n) {
  n = V.norm(n);
  let x;
  if (Math.abs(n[2]) > 0.999) x = [1, 0, 0];
  else x = V.norm(V.cross([0, 0, 1], n));
  return { o: origin, x, n };
}
const frameY = (f) => V.cross(f.n, f.x);
const to3 = (f, p) => V.add(f.o, V.add(V.mul(f.x, p.x), V.mul(frameY(f), p.y)));
const rPlane = (f) => new R.Plane(f.o, f.x, f.n);

// ---------- Topologische Referenzen ----------
function faceData(face) {
  let normal = null;
  const type = face.geomType;
  const c = face.center.toTuple();
  try { if (type === 'PLANE') normal = V.norm(face.normalAt(c).toTuple()); } catch { normal = null; }
  return { type, center: c, normal };
}

function matchFace(shape, ref) {
  let best = null, bestS = Infinity;
  for (const f of shape.faces) {
    const d = faceData(f);
    let s = V.dist(d.center, ref.center);
    if (ref.normal) {
      if (!d.normal) s += 1e6;
      else if (V.dot(d.normal, ref.normal) < 0.99) s += 1e5;
    }
    if (ref.type && d.type !== ref.type) s += 1e3;
    if (s < bestS) { bestS = s; best = f; }
  }
  if (!best || bestS > 1e4) throw new Error('Referenzierte Fläche nicht mehr vorhanden');
  return best;
}

function matchEdge(shape, ref) {
  let best = null, bestS = Infinity;
  for (const e of shape.edges) {
    let s = V.dist(e.pointAt(0.5).toTuple(), ref.mid);
    if (ref.type && e.geomType !== ref.type) s += 50;
    if (s < bestS) { bestS = s; best = e; }
  }
  if (!best) throw new Error('Referenzierte Kante nicht mehr vorhanden');
  return best;
}

// ---------- Zustand ----------
function cloneState(s) {
  return {
    bodies: new Map(s.bodies),
    sketches: { ...s.sketches },
    cplanes: { ...s.cplanes },
    errors: { ...s.errors },
    bodyOrigin: { ...s.bodyOrigin },
  };
}
const emptyState = () => ({ bodies: new Map(), sketches: {}, cplanes: {}, errors: {}, bodyOrigin: {} });

function getBody(state, id) {
  const b = state.bodies.get(id);
  if (!b) throw new Error(`Körper „${id}“ existiert nicht (mehr)`);
  return b;
}

function isEmpty(shape) {
  try {
    if (!shape) return true;
    if (shape.solids && shape.solids.length === 0) return true;
    return R.measureVolume(shape) < 1e-9;
  } catch { return false; }
}

function bboxOverlap(a, b) {
  try { return !a.boundingBox.isOut(b.boundingBox); } catch { return true; }
}

// Ergebnis einer Formoperation (neu / vereinigen / schneiden / Schnittmenge) in den Zustand einbringen
function applyOperation(state, fid, tool, op, targets, preview) {
  if (preview) preview.tools.push({ shape: tool, op });
  const ids = (targets && targets.length ? targets : [...state.bodies.keys()]).filter((id) => state.bodies.has(id));
  if (op === 'new') {
    let id = fid, k = 1;
    while (state.bodies.has(id)) id = `${fid}.${k++}`;
    state.bodies.set(id, tool);
    state.bodyOrigin[id] = fid;
    if (preview) preview.changed.add(id);
    return;
  }
  if (op === 'join') {
    const hits = ids.filter((id) => bboxOverlap(state.bodies.get(id), tool));
    if (!hits.length) return applyOperation(state, fid, tool, 'new', null, preview && { ...preview, tools: [] });
    let res = state.bodies.get(hits[0]).fuse(tool);
    for (const id of hits.slice(1)) { res = res.fuse(state.bodies.get(id)); state.bodies.delete(id); }
    state.bodies.set(hits[0], res);
    if (preview) preview.changed.add(hits[0]);
    return;
  }
  let touched = 0;
  for (const id of ids) {
    const b = state.bodies.get(id);
    if (!bboxOverlap(b, tool)) { if (op === 'intersect' && targets && targets.length) state.bodies.delete(id); continue; }
    const res = op === 'cut' ? b.cut(tool) : b.intersect(tool);
    touched++;
    if (isEmpty(res)) state.bodies.delete(id);
    else { state.bodies.set(id, res); if (preview) preview.changed.add(id); }
  }
  if (!touched && op === 'cut') throw new Error('Das Werkzeug schneidet keinen Körper');
}

// ---------- Ebenen ----------
function resolvePlane(state, ref) {
  if (!ref || ref.kind === 'std') return STD_FRAMES[ref?.name || 'XY'];
  if (ref.kind === 'cplane') {
    const f = state.cplanes[ref.id];
    if (!f) throw new Error('Konstruktionsebene fehlt');
    return f;
  }
  if (ref.kind === 'face') {
    const body = getBody(state, ref.body);
    const face = matchFace(body, ref);
    const d = faceData(face);
    if (d.type !== 'PLANE' || !d.normal) throw new Error('Fläche ist nicht eben');
    // Ursprung: Projektion des Weltursprungs auf die Ebene
    const n = d.normal;
    const o = V.mul(n, V.dot(d.center, n));
    return frameFromNormal(o, n);
  }
  throw new Error('Unbekannte Ebene');
}

// ---------- Skizzen → replicad ----------
function loopDrawing(loop) {
  const s0 = loop.segs[0];
  if (s0.kind === 'circle') return R.drawCircle(s0.r).translate(s0.c.x, s0.c.y);
  let pen = R.draw([s0.a.x, s0.a.y]);
  loop.segs.forEach((s, i) => {
    const last = i === loop.segs.length - 1;
    if (s.kind === 'line') { if (!last) pen = pen.lineTo([s.b.x, s.b.y]); }
    else pen = pen.threePointsArcTo([s.b.x, s.b.y], [s.mid.x, s.mid.y]);
  });
  return pen.close();
}

function regionDrawing(region) {
  let d = loopDrawing(region.outer);
  for (const h of region.holes) d = d.cut(loopDrawing(h));
  return d;
}

function sketchOf(state, id) {
  const s = state.sketches[id];
  if (!s) throw new Error('Skizze nicht gefunden (evtl. nach der Zeitleisten-Markierung)');
  return s;
}

function profilesDrawings(state, profiles) {
  // nach Skizze gruppieren
  const groups = new Map();
  for (const pr of profiles || []) {
    const s = sketchOf(state, pr.sketch);
    const reg = regionAt(s.regions, pr.pt);
    if (!reg) throw new Error('Profil nicht mehr gefunden – Skizze geändert?');
    if (!groups.has(pr.sketch)) groups.set(pr.sketch, { frame: s.frame, regs: [] });
    const g = groups.get(pr.sketch);
    if (!g.regs.includes(reg)) g.regs.push(reg);
  }
  if (!groups.size) throw new Error('Kein Profil ausgewählt');
  return [...groups.values()].map((g) => {
    let d = null;
    for (const r of g.regs) d = d ? d.fuse(regionDrawing(r)) : regionDrawing(r);
    return { frame: g.frame, drawing: d };
  });
}

function fuseAll(shapes) {
  let s = shapes[0];
  for (const t of shapes.slice(1)) s = s.fuse(t);
  return s;
}

function sceneSize(state) {
  let size = 100;
  for (const b of state.bodies.values()) {
    try {
      const [lo, hi] = b.boundingBox.bounds;
      size = Math.max(size, V.len(V.sub(hi, lo)) + V.len(lo) + V.len(hi));
    } catch { /* ignore */ }
  }
  return size * 2;
}

// Rotation, die die Z-Achse auf n dreht (Achse+Winkel)
function orientZ(shape, n, origin) {
  n = V.norm(n);
  const d = n[2];
  if (d < -0.999999) shape = shape.rotate(180, [0, 0, 0], [1, 0, 0]);
  else if (d < 0.999999) {
    const axis = V.norm(V.cross([0, 0, 1], n));
    shape = shape.rotate((Math.acos(d) * 180) / Math.PI, [0, 0, 0], axis);
  }
  return shape.translate(origin[0], origin[1], origin[2]);
}

// Rotationsprofil (r,z) um Z-Achse
function revolveProfile(pts) {
  let pen = R.draw([pts[0][0], pts[0][1]]);
  for (const p of pts.slice(1)) pen = pen.lineTo([p[0], p[1]]);
  return pen.close().sketchOnPlane('XZ').revolve([0, 0, 1], { origin: [0, 0, 0] });
}

// ---------- Features ----------
function build(state, f, scope, preview) {
  const p = f.p || {};
  const num = (v, name = 'Wert') => {
    const x = tryEvaluate(v, scope);
    if (!Number.isFinite(x)) throw new Error(`${name}: ungültiger Ausdruck „${v}“`);
    return x;
  };
  switch (f.type) {
    case 'sketch': {
      const frame = resolvePlane(state, p.plane);
      const sk = prepareSketch(p.data, scope);
      const regions = findRegions(sk);
      state.sketches[f.id] = { frame, sk, regions };
      return;
    }
    case 'cplane': {
      const base = resolvePlane(state, p.base);
      const off = num(p.offset ?? 0, 'Abstand');
      let fr = { o: V.add(base.o, V.mul(base.n, off)), x: base.x, n: base.n };
      const ang = num(p.angle ?? 0, 'Winkel');
      if (Math.abs(ang) > 1e-9) {
        // Drehung um die X-Richtung der Basisebene
        const a = (ang * Math.PI) / 180, y = frameY(fr);
        fr = { o: fr.o, x: fr.x, n: V.norm(V.add(V.mul(fr.n, Math.cos(a)), V.mul(y, -Math.sin(a)))) };
      }
      state.cplanes[f.id] = fr;
      return;
    }
    case 'extrude': {
      const parts = profilesDrawings(state, p.profiles);
      const extent = p.extent || 'dist';
      let d1 = extent === 'all' ? sceneSize(state) : num(p.distance, 'Abstand');
      const d2 = extent === 'two' ? num(p.distance2, 'Abstand 2') : 0;
      if (p.flip) d1 = -d1;
      const tools = [];
      for (const { frame, drawing } of parts) {
        const n = frame.n;
        const mk = (dist, from = 0) => {
          if (Math.abs(dist) < 1e-9) return null;
          const dir = dist < 0 ? V.mul(n, -1) : n;
          const fr = { o: V.add(frame.o, V.mul(n, from)), x: frame.x, n };
          const taper = num(p.taper ?? 0, 'Verjüngung');
          const opts = { extrusionDirection: dir };
          if (Math.abs(taper) > 1e-9) {
            // lineare Skalierung als Näherung der Verjüngung
            const bb = drawing.boundingBox;
            const w = Math.max(bb.width, bb.height) / 2 || 1;
            const endFactor = Math.max(0.01, 1 - (Math.abs(dist) * Math.tan((taper * Math.PI) / 180)) / w);
            opts.extrusionProfile = { profile: 'linear', endFactor };
          }
          return drawing.clone().sketchOnPlane(rPlane(fr)).extrude(Math.abs(dist), opts);
        };
        let solid;
        if (extent === 'sym') solid = mk(Math.abs(d1), -Math.abs(d1) / 2);
        else if (extent === 'two') solid = fuseAll([mk(d1), mk(-Math.abs(d2))].filter(Boolean));
        else solid = mk(d1);
        if (!solid) throw new Error('Abstand darf nicht 0 sein');
        tools.push(solid);
      }
      applyOperation(state, f.id, fuseAll(tools), p.op || 'new', p.targets, preview);
      return;
    }
    case 'revolve': {
      const parts = profilesDrawings(state, p.profiles);
      const angle = num(p.angle ?? 360, 'Winkel');
      const tools = [];
      for (const { frame, drawing } of parts) {
        let origin, dir;
        const ax = p.axis || { kind: 'sketch', name: 'Y' };
        if (ax.kind === 'line') {
          const s = sketchOf(state, ax.sketch);
          const e = s.sk.entities.find((x) => x.id === ax.entity);
          if (!e || e.type !== 'line') throw new Error('Drehachse nicht gefunden');
          const a = to3(s.frame, s.sk.points[e.p1]), b = to3(s.frame, s.sk.points[e.p2]);
          origin = a; dir = V.norm(V.sub(b, a));
        } else if (ax.kind === 'world') { origin = [0, 0, 0]; dir = AX[ax.name]; }
        else { origin = frame.o; dir = ax.name === 'X' ? frame.x : frameY(frame); }
        const sk = drawing.clone().sketchOnPlane(rPlane(frame));
        tools.push(sk.revolve(dir, { origin, angle }));
      }
      applyOperation(state, f.id, fuseAll(tools), p.op || 'new', p.targets, preview);
      return;
    }
    case 'loft': {
      const secs = (p.sections || []).map((pr) => {
        const s = sketchOf(state, pr.sketch);
        const reg = regionAt(s.regions, pr.pt);
        if (!reg) throw new Error('Loft-Profil nicht gefunden');
        return loopDrawing(reg.outer).sketchOnPlane(rPlane(s.frame));
      });
      if (secs.length < 2) throw new Error('Mindestens zwei Profile wählen');
      const solid = secs[0].loftWith(secs.slice(1), { ruled: !!p.ruled });
      applyOperation(state, f.id, solid, p.op || 'new', p.targets, preview);
      return;
    }
    case 'sweep': {
      if (!p.profile || !p.path) throw new Error('Profil und Pfad wählen');
      const ps = sketchOf(state, p.profile.sketch);
      const reg = regionAt(ps.regions, p.profile.pt);
      if (!reg) throw new Error('Sweep-Profil nicht gefunden');
      const prof = loopDrawing(reg.outer).sketchOnPlane(rPlane(ps.frame));
      const pathS = sketchOf(state, p.path.sketch);
      const chain = chainFrom(pathS.sk, p.path.entity);
      if (!chain.length) throw new Error('Pfad nicht gefunden');
      let pen = R.draw([chain[0].a.x, chain[0].a.y]);
      for (const s of chain) pen = s.kind === 'line' ? pen.lineTo([s.b.x, s.b.y]) : pen.threePointsArcTo([s.b.x, s.b.y], [s.mid.x, s.mid.y]);
      const spine = pen.done().sketchOnPlane(rPlane(pathS.frame));
      const solid = R.genericSweep(prof.wire, spine.wire, { frenet: true });
      applyOperation(state, f.id, solid, p.op || 'new', p.targets, preview);
      return;
    }
    case 'pushpull': {
      const body = getBody(state, p.face.body);
      const face = matchFace(body, p.face);
      const d = faceData(face);
      if (!d.normal) throw new Error('Nur ebene Flächen');
      const dist = num(p.distance, 'Abstand');
      const prism = R.basicFaceExtrusion(face, new R.Vector(V.mul(d.normal, dist)));
      applyOperation(state, f.id, prism, dist >= 0 ? 'join' : 'cut', [p.face.body], preview);
      return;
    }
    case 'fillet':
    case 'chamfer': {
      const r = num(p.radius, f.type === 'fillet' ? 'Radius' : 'Abstand');
      if (!(r > 0)) throw new Error('Wert muss größer 0 sein');
      const byBody = new Map();
      for (const ref of p.edges || []) {
        if (!byBody.has(ref.body)) byBody.set(ref.body, []);
        byBody.get(ref.body).push(ref);
      }
      if (!byBody.size) throw new Error('Keine Kanten ausgewählt');
      for (const [bid, refs] of byBody) {
        const body = getBody(state, bid);
        const edges = refs.map((ref) => matchEdge(body, ref));
        const pick = (e) => (edges.some((x) => x.isSame(e)) ? r : null);
        const res = f.type === 'fillet' ? body.fillet(pick) : body.chamfer(pick);
        state.bodies.set(bid, res);
        if (preview) preview.changed.add(bid);
      }
      return;
    }
    case 'shell': {
      const t = num(p.thickness, 'Dicke');
      const refs = p.faces || [];
      if (!refs.length) throw new Error('Mindestens eine Fläche zum Entfernen wählen');
      const bid = refs[0].body;
      const body = getBody(state, bid);
      const faces = refs.filter((r) => r.body === bid).map((ref) => matchFace(body, ref));
      const res = body.shell(p.outside ? -t : t, (fd) => fd.when(({ element }) => faces.some((x) => x.isSame(element))));
      state.bodies.set(bid, res);
      if (preview) preview.changed.add(bid);
      return;
    }
    case 'hole': {
      const face = p.face && matchFace(getBody(state, p.face.body), p.face);
      const n = face ? faceData(face).normal : null;
      if (!n) throw new Error('Bohrung braucht eine ebene Fläche');
      const r = num(p.diameter, 'Durchmesser') / 2;
      const depth = p.through ? sceneSize(state) : num(p.depth, 'Tiefe');
      const tip = p.through ? 0 : r / Math.tan(((num(p.tipAngle ?? 118) / 2) * Math.PI) / 180);
      let prof;
      const top = 0.01; // minimal über die Fläche hinaus
      if (p.kind === 'cbore') {
        const R2 = num(p.cbDiameter, 'Senkungs-Ø') / 2, cd = num(p.cbDepth, 'Senkungstiefe');
        prof = [[0, top], [R2, top], [R2, -cd], [r, -cd], [r, -depth], [0, -depth - tip]];
      } else if (p.kind === 'csink') {
        const R2 = num(p.cbDiameter, 'Senkungs-Ø') / 2, ang = num(p.csAngle ?? 90);
        const cd = (R2 - r) / Math.tan(((ang / 2) * Math.PI) / 180);
        prof = [[0, top], [R2, top], [R2, 0], [r, -cd], [r, -depth], [0, -depth - tip]];
      } else prof = [[0, top], [r, top], [r, -depth], [0, -depth - tip]];
      const pts = p.points || [];
      if (!pts.length) throw new Error('Mindestens einen Bohrungspunkt auf der Fläche wählen');
      const proto = revolveProfile(prof);
      const tools = pts.map((pt) => orientZ(proto.clone(), n, pt));
      applyOperation(state, f.id, fuseAll(tools), 'cut', [p.face.body], preview);
      return;
    }
    case 'box':
    case 'cylinder':
    case 'sphere':
    case 'torus':
    case 'cone':
    case 'coil': {
      const pos = [num(p.x ?? 0), num(p.y ?? 0), num(p.z ?? 0)];
      const dir = AX[p.axis || 'Z'];
      let s;
      if (f.type === 'box') {
        const w = num(p.w, 'Breite'), d = num(p.d, 'Tiefe'), h = num(p.h, 'Höhe');
        s = R.makeBox([-w / 2, -d / 2, 0], [w / 2, d / 2, h]);
      } else if (f.type === 'cylinder') {
        s = R.makeCylinder(num(p.r, 'Radius'), num(p.h, 'Höhe'), [0, 0, 0], [0, 0, 1]);
      } else if (f.type === 'sphere') {
        s = R.makeSphere(num(p.r, 'Radius'));
      } else if (f.type === 'torus') {
        const Rm = num(p.R, 'Hauptradius'), rm = num(p.r, 'Rohrradius');
        if (rm >= Rm) throw new Error('Rohrradius muss kleiner als der Hauptradius sein');
        s = R.drawCircle(rm).translate(Rm, 0).sketchOnPlane('XZ').revolve([0, 0, 1], { origin: [0, 0, 0] });
      } else if (f.type === 'cone') {
        const r1 = num(p.r, 'Grundradius'), r2 = Math.max(0, num(p.r2 ?? 0, 'Spitzenradius')), h = num(p.h, 'Höhe');
        s = revolveProfile(r2 > 1e-9 ? [[0, 0], [r1, 0], [r2, h], [0, h]] : [[0, 0], [r1, 0], [0, h]]);
      } else {
        // Spirale/Feder: Kreisprofil entlang einer Helix
        const Rm = num(p.R, 'Radius'), pitch = num(p.pitch, 'Steigung'), turns = num(p.turns, 'Windungen'), rm = num(p.r, 'Drahtradius');
        const helix = R.makeHelix(pitch, pitch * turns, Rm);
        const start = helix.startPoint.toTuple(), tan = V.norm(helix.tangentAt(0).toTuple());
        const prof = R.drawCircle(rm).sketchOnPlane(new R.Plane(start, [0, 0, 1], tan));
        s = R.genericSweep(prof.wire, R.assembleWire([helix]), { auxiliary: undefined, frenet: true });
      }
      if (f.type !== 'sphere') s = orientZ(s, dir, pos);
      else s = s.translate(pos[0], pos[1], pos[2]);
      applyOperation(state, f.id, s, p.op || 'new', p.targets, preview);
      return;
    }
    case 'pattern': {
      const ids = (p.bodies || []).filter((id) => state.bodies.has(id));
      if (!ids.length) throw new Error('Körper wählen');
      const copies = [];
      for (const id of ids) {
        const base = state.bodies.get(id);
        if (p.kind === 'circ') {
          const n = Math.max(1, Math.round(num(p.count, 'Anzahl')));
          const total = num(p.angle ?? 360, 'Winkel');
          const step = Math.abs(total - 360) < 1e-9 ? 360 / n : total / Math.max(1, n - 1);
          const c = [num(p.cx ?? 0), num(p.cy ?? 0), num(p.cz ?? 0)];
          for (let i = 1; i < n; i++) copies.push({ src: id, shape: base.clone().rotate(step * i, c, AX[p.axis || 'Z']) });
        } else {
          const n1 = Math.max(1, Math.round(num(p.n1, 'Anzahl 1'))), n2 = Math.max(1, Math.round(num(p.n2 ?? 1, 'Anzahl 2')));
          const s1 = num(p.s1, 'Abstand 1'), s2 = num(p.s2 ?? 0, 'Abstand 2');
          const a1 = AX[p.dir1 || 'X'], a2 = AX[p.dir2 || 'Y'];
          for (let i = 0; i < n1; i++) for (let j = 0; j < n2; j++) {
            if (!i && !j) continue;
            const t = V.add(V.mul(a1, s1 * i), V.mul(a2, s2 * j));
            copies.push({ src: id, shape: base.clone().translate(t[0], t[1], t[2]) });
          }
        }
      }
      if (p.merge) {
        for (const id of ids) {
          let s = state.bodies.get(id);
          for (const c of copies.filter((x) => x.src === id)) s = s.fuse(c.shape);
          state.bodies.set(id, s);
          if (preview) preview.changed.add(id);
        }
      } else copies.forEach((c, i) => { const nid = `${f.id}.${i + 1}`; state.bodies.set(nid, c.shape); state.bodyOrigin[nid] = f.id; if (preview) preview.changed.add(nid); });
      return;
    }
    case 'mirror': {
      const ids = (p.bodies || []).filter((id) => state.bodies.has(id));
      if (!ids.length) throw new Error('Körper wählen');
      const fr = resolvePlane(state, p.plane);
      ids.forEach((id, i) => {
        const m = state.bodies.get(id).clone().mirror(fr.n, fr.o);
        if (p.merge) { state.bodies.set(id, state.bodies.get(id).fuse(m)); if (preview) preview.changed.add(id); }
        else { const nid = `${f.id}.${i + 1}`; state.bodies.set(nid, m); state.bodyOrigin[nid] = f.id; if (preview) preview.changed.add(nid); }
      });
      return;
    }
    case 'move': {
      const ids = (p.bodies || []).filter((id) => state.bodies.has(id));
      if (!ids.length) throw new Error('Körper wählen');
      const t = [num(p.tx ?? 0), num(p.ty ?? 0), num(p.tz ?? 0)];
      const ang = num(p.angle ?? 0);
      const c = [num(p.cx ?? 0), num(p.cy ?? 0), num(p.cz ?? 0)];
      ids.forEach((id, i) => {
        let s = state.bodies.get(id).clone();
        if (Math.abs(ang) > 1e-12) s = s.rotate(ang, c, AX[p.axis || 'Z']);
        s = s.translate(t[0], t[1], t[2]);
        if (p.copy) { const nid = `${f.id}.${i + 1}`; state.bodies.set(nid, s); state.bodyOrigin[nid] = f.id; if (preview) preview.changed.add(nid); }
        else { state.bodies.set(id, s); if (preview) preview.changed.add(id); }
      });
      return;
    }
    case 'scale': {
      const ids = (p.bodies || []).filter((id) => state.bodies.has(id));
      const k = num(p.factor, 'Faktor');
      if (!(k > 0)) throw new Error('Faktor muss positiv sein');
      const c = [num(p.cx ?? 0), num(p.cy ?? 0), num(p.cz ?? 0)];
      for (const id of ids) { state.bodies.set(id, state.bodies.get(id).clone().scale(k, c)); if (preview) preview.changed.add(id); }
      return;
    }
    case 'combine': {
      if (!p.target || !state.bodies.has(p.target)) throw new Error('Zielkörper wählen');
      const tools = (p.tools || []).filter((id) => id !== p.target && state.bodies.has(id));
      if (!tools.length) throw new Error('Werkzeugkörper wählen');
      let s = state.bodies.get(p.target);
      for (const id of tools) {
        const t = state.bodies.get(id);
        s = p.op === 'cut' ? s.cut(t) : p.op === 'intersect' ? s.intersect(t) : s.fuse(t);
        if (!p.keep) state.bodies.delete(id);
      }
      if (isEmpty(s)) state.bodies.delete(p.target);
      else state.bodies.set(p.target, s);
      if (preview) preview.changed.add(p.target);
      return;
    }
    case 'split': {
      const body = getBody(state, p.body);
      const fr = resolvePlane(state, p.plane);
      const pl = rPlane(fr);
      const a = body.clone().cutPlane(pl, 0, 'positive');
      const b = body.clone().cutPlane(pl, 0, 'negative');
      const parts = [a, b].filter((s) => s && !isEmpty(s));
      if (parts.length < 2) throw new Error('Die Ebene schneidet den Körper nicht');
      state.bodies.set(p.body, parts[0]);
      state.bodies.set(`${f.id}.1`, parts[1]);
      state.bodyOrigin[`${f.id}.1`] = f.id;
      if (preview) { preview.changed.add(p.body); preview.changed.add(`${f.id}.1`); }
      return;
    }
    case 'remove': {
      for (const id of p.bodies || []) state.bodies.delete(id);
      return;
    }
    case 'import': {
      throw new Error('STEP-Import wird asynchron geladen');
    }
    default:
      throw new Error(`Unbekanntes Feature „${f.type}“`);
  }
}

// STEP-Importe werden vorab asynchron gelesen und nach Inhalt gecached
const importCache = new Map();
async function preloadImports(features) {
  for (const f of features) {
    if (f.type !== 'import' || importCache.has(f.p.hash)) continue;
    let payload = f.p.data;
    if (f.p.latin1) {
      const u8 = new Uint8Array(payload.length);
      for (let i = 0; i < payload.length; i++) u8[i] = payload.charCodeAt(i) & 0xff;
      payload = u8;
    }
    const blob = new Blob([payload], { type: f.p.format === 'stl' ? 'model/stl' : 'application/step' });
    const shape = f.p.format === 'stl' ? await R.importSTL(blob) : await R.importSTEP(blob);
    importCache.set(f.p.hash, shape);
  }
}

// ---------- Zeitleisten-Auswertung mit Cache ----------
let cache = []; // [{key, state}]
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

function runTimeline(doc, upto) {
  const { scope, errors: perr } = evaluateParams(doc.params || []);
  const pkey = hashStr(JSON.stringify(scope));
  let state = emptyState();
  let key = pkey;
  const feats = doc.features.slice(0, upto);
  let i = 0;
  // längsten gültigen Cache-Präfix finden
  const keys = [];
  for (let k = 0; k < feats.length; k++) {
    key = hashStr(key + '|' + JSON.stringify(feats[k]));
    keys.push(key);
  }
  for (; i < feats.length; i++) {
    if (cache[i] && cache[i].key === keys[i]) state = cache[i].state;
    else break;
  }
  for (; i < feats.length; i++) {
    const f = feats[i];
    state = cloneState(state);
    if (!f.suppressed) {
      try {
        if (f.type === 'import') {
          const s = importCache.get(f.p.hash);
          if (!s) throw new Error('Import nicht geladen');
          applyOperation(state, f.id, s.clone(), 'new', null, null);
        } else build(state, f, scope, null);
        delete state.errors[f.id];
      } catch (e) {
        state.errors[f.id] = e?.message || String(e);
      }
    }
    cache[i] = { key: keys[i], state };
  }
  return { state, scope, perr };
}

// ---------- Netze ----------
const meshCache = new WeakMap();
function meshBody(shape) {
  if (meshCache.has(shape)) return meshCache.get(shape);
  let tol = 0.05;
  try {
    const [lo, hi] = shape.boundingBox.bounds;
    tol = Math.max(V.dist(lo, hi) / 1500, 0.005);
  } catch { /* ignore */ }
  const m = shape.mesh({ tolerance: tol, angularTolerance: 0.2 });
  const e = shape.meshEdges({ tolerance: tol, angularTolerance: 0.2 });
  const faces = shape.faces.map((fc) => faceData(fc));
  const edges = shape.edges.map((ed) => {
    let a = null, b = null;
    try { a = ed.startPoint.toTuple(); b = ed.endPoint.toTuple(); } catch { /* ignore */ }
    return { type: ed.geomType, mid: ed.pointAt(0.5).toTuple(), a, b, length: ed.length };
  });
  const out = {
    vertices: new Float32Array(m.vertices),
    normals: new Float32Array(m.normals),
    triangles: new Uint32Array(m.triangles),
    faceGroups: m.faceGroups.map((g) => [g.start, g.count]),
    lines: new Float32Array(e.lines),
    edgeGroups: e.edgeGroups.map((g) => [g.start, g.count]),
    faces,
    edges,
  };
  meshCache.set(shape, out);
  return out;
}

function sketchOut(s) {
  return {
    frame: s.frame,
    sk: s.sk,
    regions: s.regions.map((r) => ({ poly: r.poly, holePolys: r.holePolys, sample: r.sample, area: r.area })),
  };
}

function stateOut(state) {
  const bodies = [];
  for (const [id, shape] of state.bodies) {
    try { bodies.push({ id, origin: state.bodyOrigin[id] || id.split('.')[0], mesh: meshBody(shape) }); } catch (e) { state.errors[id] = 'Netzfehler: ' + e.message; }
  }
  const sketches = {};
  for (const [id, s] of Object.entries(state.sketches)) sketches[id] = sketchOut(s);
  return { bodies, sketches, cplanes: state.cplanes, errors: state.errors };
}

// ---------- Nachrichten ----------
async function handle(msg) {
  await ready;
  const { doc } = msg;
  switch (msg.cmd) {
    case 'build': {
      await preloadImports(doc.features);
      const upto = Math.min(msg.upto ?? doc.features.length, doc.features.length);
      const { state, perr } = runTimeline(doc, upto);
      const res = stateOut(state);
      res.paramErrors = perr;
      if (msg.preview) {
        const pv = { tools: [], changed: new Set() };
        const scope = evaluateParams(doc.params || []).scope;
        const st = cloneState(state);
        try {
          build(st, msg.preview, scope, pv);
          res.preview = {
            bodies: [...pv.changed].filter((id) => st.bodies.has(id)).map((id) => ({ id, mesh: meshBody(st.bodies.get(id)) })),
            tools: pv.tools.filter((t) => t.op === 'cut' || t.op === 'intersect').map((t) => ({ op: t.op, mesh: meshBody(t.shape) })),
            sketch: st.sketches[msg.preview.id] ? sketchOut(st.sketches[msg.preview.id]) : null,
            cplane: st.cplanes[msg.preview.id] || null,
          };
        } catch (e) {
          res.preview = { error: e?.message || String(e) };
        }
      }
      return res;
    }
    case 'props': {
      const { state } = runTimeline(doc, msg.upto ?? doc.features.length);
      const s = state.bodies.get(msg.body);
      if (!s) throw new Error('Körper nicht gefunden');
      const vp = R.measureShapeVolumeProperties(s);
      const sp = R.measureShapeSurfaceProperties(s);
      const bb = s.boundingBox.bounds;
      return { volume: vp.volume, center: vp.centerOfMass, area: sp.area, bbox: bb, faces: s.faces.length, edges: s.edges.length };
    }
    case 'export': {
      const { state } = runTimeline(doc, msg.upto ?? doc.features.length);
      const ids = msg.bodies && msg.bodies.length ? msg.bodies : [...state.bodies.keys()];
      const shapes = ids.filter((id) => state.bodies.has(id)).map((id) => ({ id, shape: state.bodies.get(id) }));
      if (!shapes.length) throw new Error('Keine Körper zum Exportieren');
      if (msg.format === 'step') {
        const blob = R.exportSTEP(shapes.map((s) => ({ shape: s.shape, name: msg.names?.[s.id] || s.id, color: msg.colors?.[s.id] })));
        return { blob };
      }
      if (msg.format === 'stl') {
        const shape = shapes.length === 1 ? shapes[0].shape : R.makeCompound(shapes.map((s) => s.shape));
        let tol = 0.02;
        try { const [lo, hi] = shape.boundingBox.bounds; tol = Math.max(V.dist(lo, hi) / 3000, 0.005); } catch { /* ignore */ }
        return { blob: shape.blobSTL({ binary: true, tolerance: tol, angularTolerance: 0.15 }) };
      }
      throw new Error('Unbekanntes Format');
    }
    case 'measure': {
      const { state } = runTimeline(doc, msg.upto ?? doc.features.length);
      const get = (ref) => {
        if (ref.kind === 'point') return R.makeVertex(ref.point);
        const body = getBody(state, ref.body);
        if (ref.kind === 'face') return matchFace(body, ref);
        if (ref.kind === 'edge') return matchEdge(body, ref);
        return body;
      };
      const a = get(msg.a);
      const out = {};
      if (msg.b) {
        const b = get(msg.b);
        out.distance = R.measureDistanceBetween(a, b);
      }
      if (msg.a.kind === 'face') out.area = R.measureArea(a);
      if (msg.a.kind === 'edge') out.length = R.measureLength(a);
      return out;
    }
    case 'reset':
      cache = [];
      return {};
    default:
      throw new Error('Unbekannter Befehl');
  }
}

ready = init();
ready.then(() => self.postMessage({ type: 'ready' })).catch((e) => self.postMessage({ type: 'fatal', error: String(e?.message || e) }));

self.onmessage = async (ev) => {
  const msg = ev.data;
  try {
    const result = await handle(msg);
    const transfer = [];
    self.postMessage({ type: 'result', id: msg.id, result }, transfer);
  } catch (e) {
    self.postMessage({ type: 'result', id: msg.id, error: e?.message || String(e) });
  }
};
