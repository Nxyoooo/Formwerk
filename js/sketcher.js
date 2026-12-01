// Interaktiver Skizzen-Editor: Zeichenwerkzeuge, Fang, Abhängigkeiten, Bemaßungen, Trimmen, Abrunden.

import { THREE, frameMatrix } from './viewport.js';
import {
  solveSketch, findRegions, tessellate, distToEntity, entityPoints, arcInfo, arcPoint, circleFrom3,
  normAngle, dist, entById, DIM_TYPES, TAU,
} from './sketch-core.js';
import { tryEvaluate, fmt } from './expr.js';

const C = {
  line: 0x1565c0, done: 0x1b1f24, cons: 0xb07a10, sel: 0x0a84ff, hover: 0x3ea6ff, preview: 0x6a7686,
  point: 0x1565c0, dim: 0x2b3440, profile: 0x5aa9ff,
};

const GLYPH = {
  horizontal: 'H', vertical: 'V', parallel: '∥', perpendicular: '⊥', tangent: 'T', equal: '=', concentric: '◎',
  midpoint: 'M', fix: '⚓', collinear: '≡', symmetric: '⋈', coincident: '•', onCurve: '⊙',
};

export const SKETCH_TOOLS = {
  select: 'Auswählen', line: 'Linie', rect2: 'Rechteck (2 Punkte)', rectc: 'Rechteck (Mitte)', circle: 'Kreis (Mitte)',
  circle3: 'Kreis (3 Punkte)', arc3: 'Bogen (3 Punkte)', arcc: 'Bogen (Mittelpunkt)', polygon: 'Polygon', slot: 'Langloch',
  point: 'Punkt', fillet: 'Skizzen-Abrundung', trim: 'Trimmen', dim: 'Bemaßung', mirror: 'Spiegeln', offset: 'Versatz', project: 'Projizieren',
  horizontal: 'Horizontal', vertical: 'Vertikal', parallel: 'Parallel', perpendicular: 'Lotrecht', tangent: 'Tangential',
  equal: 'Gleich', coincident: 'Koinzident', concentric: 'Konzentrisch', midpoint: 'Mittelpunkt', fix: 'Fixieren',
  collinear: 'Kollinear', symmetric: 'Symmetrisch',
};

// Benötigte Auswahl je Abhängigkeit: Liste von Signaturen (p = Punkt, l = Linie, c = Kreis/Bogen, e = beliebige Kurve)
const CONSTRAINT_SIGS = {
  horizontal: [['l'], ['p', 'p']],
  vertical: [['l'], ['p', 'p']],
  parallel: [['l', 'l']],
  perpendicular: [['l', 'l']],
  collinear: [['l', 'l']],
  tangent: [['l', 'c'], ['c', 'l'], ['c', 'c']],
  equal: [['l', 'l'], ['c', 'c']],
  coincident: [['p', 'p'], ['p', 'e'], ['e', 'p']],
  concentric: [['c', 'c']],
  midpoint: [['p', 'l'], ['l', 'p']],
  fix: [['p']],
  symmetric: [['p', 'p', 'l']],
};

export class Sketcher {
  constructor(app) {
    this.app = app;
    this.vp = app.viewport;
    this.active = false;
    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;
    this.overlay = document.createElement('div');
    this.overlay.className = 'sk-overlay';
    this.vp.container.appendChild(this.overlay);
    this.vp.on('afterRender', () => this.active && this.layoutOverlay());
    this.gridSnap = false;
    this.showConstraints = true;
    this.polySides = 6;
    this.slotMode = 'center';
  }

  // ---------- Lebenszyklus ----------
  start(featureId, data, frame) {
    this.fid = featureId;
    this.sk = JSON.parse(JSON.stringify(data));
    this.frame = frame;
    this.group.matrix.copy(frameMatrix(frame));
    this.group.matrixWorldNeedsUpdate = true;
    this.vp.gOverlay.add(this.group);
    this.active = true;
    this.sel = [];
    this.hover = null;
    this.op = null;
    this.tool = 'select';
    this.overlay.style.display = '';
    this.solve();
    this.rebuild();
  }

  stop() {
    this.cancelOp();
    this.active = false;
    this.vp.gOverlay.remove(this.group);
    this.clearGroup();
    this.overlay.innerHTML = '';
    this.overlay.style.display = 'none';
    this.closeInput();
    this.vp.redraw();
    return this.sk;
  }

  reload(data) {
    this.sk = JSON.parse(JSON.stringify(data));
    this.sel = [];
    this.cancelOp();
    this.solve();
    this.rebuild();
  }

  setFrame(frame) {
    this.frame = frame;
    this.group.matrix.copy(frameMatrix(frame));
    this.group.matrixWorldNeedsUpdate = true;
    this.rebuild();
  }

  setTool(t) {
    this.cancelOp();
    this.tool = t;
    if (CONSTRAINT_SIGS[t] && this.sel.length) {
      if (this.tryApplyConstraint(t, this.sel)) { this.tool = 'select'; this.app.onSketchToolChanged?.(this.tool); return; }
    }
    if (t === 'mirror' || t === 'offset') this.startModalTool(t);
    this.op = CONSTRAINT_SIGS[t] ? { kind: 'constraint', picks: [] } : null;
    if (t !== 'select') this.sel = [];
    this.app.status(this.hint());
    this.app.onSketchToolChanged?.(this.tool);
    this.rebuild();
  }

  hint() {
    const h = {
      select: 'Klicken zum Auswählen, Punkte/Linien ziehen. Entf löscht. Doppelklick auf Maß bearbeitet es.',
      line: 'Startpunkt klicken, weitere Punkte klicken. Esc/Rechtsklick beendet die Kette.',
      rect2: 'Erste Ecke klicken, dann gegenüberliegende Ecke.',
      rectc: 'Mittelpunkt klicken, dann eine Ecke.',
      circle: 'Mittelpunkt klicken, dann Radius.',
      circle3: 'Drei Punkte auf dem Kreis klicken.',
      arc3: 'Startpunkt, Endpunkt, dann Punkt auf dem Bogen klicken.',
      arcc: 'Mittelpunkt, Startpunkt, dann Endpunkt klicken.',
      polygon: `Mittelpunkt klicken, dann Ecke (${this.polySides} Seiten).`,
      slot: 'Ersten Mittelpunkt, zweiten Mittelpunkt, dann Breite klicken.',
      point: 'Klicken, um Punkte zu setzen.',
      fillet: 'Eckpunkt zwischen zwei Linien anklicken.',
      trim: 'Kurvenabschnitt anklicken, der entfernt werden soll.',
      dim: 'Linie/Kreis/Punkte anklicken, dann Maß platzieren und Wert eingeben.',
      project: 'Körperkanten anklicken, um sie fixiert in die Skizze zu übernehmen.',
    };
    if (CONSTRAINT_SIGS[this.tool]) return `${SKETCH_TOOLS[this.tool]}: passende Elemente nacheinander anklicken.`;
    return h[this.tool] || '';
  }

  // ---------- Lösen & Änderungen ----------
  scope() { return this.app.paramScope(); }

  solve(drag) {
    const r = solveSketch(this.sk, this.scope(), drag ? { drag } : {});
    this.solveInfo = r;
    return r;
  }

  commit(label) {
    this.solve();
    this.rebuild();
    this.app.onSketchChanged(this.fid, this.sk, label);
  }

  // ---------- Hilfsfunktionen ----------
  P(id) { return this.sk.points[id]; }
  newId(prefix) { return `${prefix}${this.sk.nextId++}`; }
  addPoint(x, y) { const id = this.newId('p'); this.sk.points[id] = { x, y }; return id; }
  addEnt(e) { e.id = this.newId(e.type[0]); this.sk.entities.push(e); return e; }
  addCons(c) {
    c.id = this.newId('k');
    this.sk.constraints.push(c);
    return c;
  }

  tol() { return this.vp.pixelSize(new THREE.Vector3(...this.frame.o).lerp(this.vp.target, 0.0)) * 9; }

  pointer(e) {
    const p = this.vp.planePoint(e, this.frame);
    if (!p) return null;
    // Toleranz am Treffpunkt
    this._tol = this.vp.pixelSize(p.world) * 9;
    return { x: p.x, y: p.y };
  }

  visiblePoints() {
    const used = new Set(['o']);
    for (const e of this.sk.entities) if (!e.axis) for (const p of entityPoints(e)) used.add(p);
    return [...used];
  }

  nearestPoint(q, exclude = []) {
    let best = null, bd = this._tol;
    for (const id of this.visiblePoints()) {
      if (exclude.includes(id)) continue;
      const p = this.P(id);
      if (!p) continue;
      const d = dist(p, q);
      if (d < bd) { bd = d; best = id; }
    }
    return best;
  }

  nearestEntity(q, filter = () => true) {
    let best = null, bd = this._tol * 0.8;
    for (const e of this.sk.entities) {
      if (e.type === 'point' || !filter(e)) continue;
      const d = distToEntity(this.sk, e, q);
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  nearestConstraintTarget(q) {
    const pid = this.nearestPoint(q);
    if (pid) return { kind: 'p', id: pid };
    const e = this.nearestEntity(q);
    if (e) return { kind: e.type === 'line' ? 'l' : 'c', id: e.id };
    return null;
  }

  // Fang: Punkte, Kurven, Raster
  snap(q, { exclude = [], allowCurve = true } = {}) {
    const pid = this.nearestPoint(q, exclude);
    if (pid) { const p = this.P(pid); return { x: p.x, y: p.y, pid }; }
    if (allowCurve) {
      // Mittelpunkte von Linien
      for (const e of this.sk.entities) {
        if (e.type !== 'line' || e.axis) continue;
        const a = this.P(e.p1), b = this.P(e.p2);
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (dist(m, q) < this._tol * 0.7) return { ...m, mid: e.id };
      }
      const e = this.nearestEntity(q);
      if (e) {
        const pr = this.projectOn(e, q);
        return { ...pr, onEnt: e.id };
      }
    }
    if (this.gridSnap) {
      const s = this.gridStep();
      return { x: Math.round(q.x / s) * s, y: Math.round(q.y / s) * s };
    }
    return { x: q.x, y: q.y };
  }

  gridStep() { return (this.vp.gridStep || 10) / 5; }

  projectOn(e, q) {
    const P = this.sk.points;
    if (e.type === 'line') {
      const a = P[e.p1], b = P[e.p2];
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
      let t = ((q.x - a.x) * dx + (q.y - a.y) * dy) / l2;
      if (!e.axis) t = Math.max(0, Math.min(1, t));
      return { x: a.x + dx * t, y: a.y + dy * t };
    }
    const c = P[e.c];
    const r = e.type === 'circle' ? e.r : dist(c, P[e.p1]);
    const a = Math.atan2(q.y - c.y, q.x - c.x);
    return arcPoint(c, r, a);
  }

  // Punkt aus Fangergebnis erzeugen/wiederverwenden (+ Abhängigkeit auf Kurve)
  realize(s) {
    if (s.pid) return s.pid;
    const id = this.addPoint(s.x, s.y);
    if (s.onEnt) this.addCons({ type: 'onCurve', p: id, e: s.onEnt });
    if (s.mid) this.addCons({ type: 'midpoint', p: id, e: s.mid });
    return id;
  }

  autoHV(lineId) {
    const e = entById(this.sk, lineId);
    const a = this.P(e.p1), b = this.P(e.p2);
    const ang = Math.abs(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI);
    const has = (t) => this.sk.constraints.some((c) => c.type === t && c.e === lineId);
    if ((ang < 2.5 || ang > 177.5) && !has('horizontal')) { this.addCons({ type: 'horizontal', e: lineId }); a.y = b.y = (a.y + b.y) / 2; }
    else if (Math.abs(ang - 90) < 2.5 && !has('vertical')) { this.addCons({ type: 'vertical', e: lineId }); a.x = b.x = (a.x + b.x) / 2; }
  }

  snapHV(from, to) {
    const ang = Math.abs(Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI);
    if (to.pid || to.onEnt) return to;
    if (ang < 2.5 || ang > 177.5) return { ...to, y: from.y, hv: 'H' };
    if (Math.abs(ang - 90) < 2.5) return { ...to, x: from.x, hv: 'V' };
    return to;
  }

  // ---------- Ereignisse ----------
  onPointerDown(e) {
    if (e.button !== 0) return false;
    const q = this.pointer(e);
    if (!q) return true;
    this.closeInput();
    const t = this.tool;
    if (t === 'select') return this.selectDown(e, q);
    if (CONSTRAINT_SIGS[t]) return this.constraintPick(q);
    if (t === 'dim') return this.dimClick(q);
    if (t === 'trim') { this.trimAt(q); return true; }
    if (t === 'fillet') { this.filletAt(q); return true; }
    if (t === 'project') { this.projectEdge(e); return true; }
    this.drawClick(q, e);
    return true;
  }

  onPointerMove(e) {
    const q = this.pointer(e);
    if (!q) return;
    this.mouse = q;
    if (this.dragging) { this.dragMove(q); return; }
    // Hover
    let hv = null;
    if (this.tool === 'select' || CONSTRAINT_SIGS[this.tool] || this.tool === 'dim' || this.tool === 'trim' || this.tool === 'fillet') {
      const pid = this.nearestPoint(q);
      if (pid) hv = { kind: 'p', id: pid };
      else {
        const en = this.nearestEntity(q);
        if (en) hv = { kind: 'e', id: en.id };
      }
    }
    const changed = JSON.stringify(hv) !== JSON.stringify(this.hover);
    this.hover = hv;
    if (this.op && this.op.kind === 'draw') { this.op.cursor = this.snap(q, { exclude: this.op.exclude || [] }); this.drawPreview(); }
    else if (this.op && this.op.kind === 'dimPlace') { this.op.pos = q; this.drawPreview(); }
    else if (changed) this.rebuild();
    this.vp.redraw();
  }

  onPointerUp() {
    if (this.dragging) {
      const moved = this.dragging.moved;
      this.dragging = null;
      if (moved) this.commit('Skizze verschieben');
      return true;
    }
    return false;
  }

  onDblClick(e) {
    const q = this.pointer(e);
    if (!q) return;
    if (this.tool === 'line' && this.op) { this.cancelOp(); this.rebuild(); }
  }

  onKey(e) {
    if (e.key === 'Escape') {
      if (this.inputEl) { this.closeInput(); return true; }
      if (this.op) { this.cancelOp(); this.rebuild(); return true; }
      if (this.tool !== 'select') { this.setTool('select'); return true; }
      if (this.sel.length) { this.sel = []; this.rebuild(); return true; }
      return false;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.sel.length) { this.deleteSelection(); return true; }
    if (e.key === 'x' || e.key === 'X') { this.toggleConstruction(); return true; }
    return false;
  }

  onContext() {
    if (this.op) { this.cancelOp(); this.rebuild(); return true; }
    return false;
  }

  cancelOp() {
    this.op = CONSTRAINT_SIGS[this.tool] ? { kind: 'constraint', picks: [] } : null;
    this.clearPreview();
  }

  // ---------- Auswahl & Ziehen ----------
  selectDown(e, q) {
    const pid = this.nearestPoint(q);
    const ent = pid ? null : this.nearestEntity(q);
    const item = pid ? { kind: 'p', id: pid } : ent ? { kind: 'e', id: ent.id } : null;
    if (!item) {
      if (!e.shiftKey && !e.ctrlKey) this.sel = [];
      this.rebuild();
      return true;
    }
    const idx = this.sel.findIndex((s) => s.kind === item.kind && s.id === item.id);
    if (e.shiftKey || e.ctrlKey) { if (idx >= 0) this.sel.splice(idx, 1); else this.sel.push(item); }
    else if (idx < 0) this.sel = [item];
    // Ziehen vorbereiten
    let ids = [];
    if (item.kind === 'p') ids = [item.id];
    else {
      const en = entById(this.sk, item.id);
      if (en.axis) ids = [];
      else if (en.type === 'circle') ids = [en.c];
      else ids = entityPoints(en);
      if (en.type === 'circle' && distToEntity(this.sk, en, q) < this._tol) {
        this.dragging = { radius: en.id, start: q, moved: false };
        this.rebuild();
        return true;
      }
    }
    ids = ids.filter((id) => !this.P(id).fixed);
    if (ids.length) this.dragging = { ids, start: q, orig: ids.map((id) => ({ ...this.P(id) })), moved: false };
    this.rebuild();
    return true;
  }

  dragMove(q) {
    const d = this.dragging;
    d.moved = true;
    if (d.radius) {
      const e = entById(this.sk, d.radius);
      const c = this.P(e.c);
      e.r = Math.max(1e-3, dist(c, q));
      this.solve();
      this.rebuild();
      return;
    }
    const dx = q.x - d.start.x, dy = q.y - d.start.y;
    const targets = d.orig.map((o) => ({ x: o.x + dx, y: o.y + dy }));
    this.solve({ ids: d.ids, targets });
    this.rebuild();
  }

  deleteSelection() {
    const delEnts = new Set(this.sel.filter((s) => s.kind === 'e').map((s) => s.id).filter((id) => !entById(this.sk, id)?.axis));
    const delPts = new Set(this.sel.filter((s) => s.kind === 'p').map((s) => s.id).filter((id) => !this.P(id)?.sys));
    const delCons = new Set(this.sel.filter((s) => s.kind === 'k').map((s) => s.id));
    for (const e of this.sk.entities) if (entityPoints(e).some((p) => delPts.has(p))) delEnts.add(e.id);
    this.sk.entities = this.sk.entities.filter((e) => !delEnts.has(e.id));
    this.sk.constraints = this.sk.constraints.filter((c) => !delCons.has(c.id) && ![c.e, c.e1, c.e2].some((x) => x && delEnts.has(x)) && ![c.p, c.q].some((x) => x && delPts.has(x)));
    this.gcPoints();
    this.sel = [];
    this.commit('Löschen');
  }

  gcPoints() {
    const used = new Set();
    for (const e of this.sk.entities) for (const p of entityPoints(e)) used.add(p);
    for (const id of Object.keys(this.sk.points)) {
      if (this.sk.points[id].sys || used.has(id)) continue;
      delete this.sk.points[id];
    }
    this.sk.constraints = this.sk.constraints.filter((c) => [c.p, c.q].every((x) => !x || this.sk.points[x]) && [c.e, c.e1, c.e2].every((x) => !x || entById(this.sk, x)));
  }

  toggleConstruction() {
    const ents = this.sel.filter((s) => s.kind === 'e').map((s) => entById(this.sk, s.id)).filter((e) => e && !e.axis);
    if (!ents.length) return;
    const on = !ents.every((e) => e.cons);
    for (const e of ents) e.cons = on;
    this.commit('Konstruktion');
  }

  // ---------- Zeichnen ----------
  drawClick(q, ev) {
    const t = this.tool;
    const s = this.op?.cursor && this.op.kind === 'draw' ? this.snap(q, { exclude: this.op.exclude || [] }) : this.snap(q);
    if (!this.op) {
      if (t === 'point') {
        const id = this.realize(s);
        if (!s.pid) this.addEnt({ type: 'point', p: id });
        this.commit('Punkt');
        return;
      }
      this.op = { kind: 'draw', clicks: [s], cursor: s };
      if (t === 'line') this.op.chainStart = s;
      this.drawPreview();
      return;
    }
    const op = this.op;
    let s2 = s;
    if ((t === 'line') && op.clicks.length) s2 = this.snapHV(op.clicks[op.clicks.length - 1], s);
    op.clicks.push(s2);
    const k = op.clicks;
    switch (t) {
      case 'line': {
        const a = k[k.length - 2], b = k[k.length - 1];
        if (dist(a, b) < 1e-9) { k.pop(); return; }
        const pa = op.lastPid || this.realize(a);
        const pb = this.realize(b);
        const ln = this.addEnt({ type: 'line', p1: pa, p2: pb });
        if (b.hv === 'H') this.addCons({ type: 'horizontal', e: ln.id });
        else if (b.hv === 'V') this.addCons({ type: 'vertical', e: ln.id });
        else this.autoHV(ln.id);
        op.lastPid = pb;
        op.exclude = [pb];
        const closed = b.pid && op.firstPid === b.pid;
        if (!op.firstPid) op.firstPid = pa;
        this.commit('Linie');
        if (closed || ev?.detail >= 2) { this.cancelOp(); this.rebuild(); }
        else { this.op = op; this.drawPreview(); }
        return;
      }
      case 'rect2': case 'rectc': {
        const [a, b] = k;
        let c1, c2;
        if (t === 'rect2') { c1 = a; c2 = b; }
        else c1 = { x: 2 * a.x - b.x, y: 2 * a.y - b.y }, c2 = b;
        if (Math.abs(c1.x - c2.x) < 1e-9 || Math.abs(c1.y - c2.y) < 1e-9) { k.pop(); return; }
        const p1 = t === 'rect2' ? this.realize(c1) : this.addPoint(c1.x, c1.y);
        const p3 = this.realize(c2);
        const p2 = this.addPoint(c2.x, c1.y), p4 = this.addPoint(c1.x, c2.y);
        const l1 = this.addEnt({ type: 'line', p1, p2 }), l2 = this.addEnt({ type: 'line', p1: p2, p2: p3 });
        const l3 = this.addEnt({ type: 'line', p1: p3, p2: p4 }), l4 = this.addEnt({ type: 'line', p1: p4, p2: p1 });
        this.addCons({ type: 'horizontal', e: l1.id }); this.addCons({ type: 'horizontal', e: l3.id });
        this.addCons({ type: 'vertical', e: l2.id }); this.addCons({ type: 'vertical', e: l4.id });
        if (t === 'rectc') {
          const pc = this.realize(a);
          const d1 = this.addEnt({ type: 'line', p1, p2: p3, cons: true });
          this.addEnt({ type: 'line', p1: p2, p2: p4, cons: true });
          this.addCons({ type: 'midpoint', p: pc, e: d1.id });
        }
        this.op = null;
        this.commit('Rechteck');
        this.clearPreview();
        return;
      }
      case 'circle': {
        const [c, b] = k;
        const r = dist(c, b);
        if (r < 1e-9) { k.pop(); return; }
        const pc = this.realize(c);
        const ent = this.addEnt({ type: 'circle', c: pc, r });
        if (b.pid || b.onEnt) {
          const pid = this.realize(b);
          this.addCons({ type: 'onCurve', p: pid, e: ent.id });
        }
        this.op = null;
        this.commit('Kreis');
        this.clearPreview();
        return;
      }
      case 'circle3': {
        if (k.length < 3) { this.drawPreview(); return; }
        const cc = circleFrom3(k[0], k[1], k[2]);
        if (!cc) { k.pop(); return; }
        const pc = this.addPoint(cc.x, cc.y);
        const ent = this.addEnt({ type: 'circle', c: pc, r: dist(cc, k[0]) });
        for (const s3 of k) if (s3.pid || s3.onEnt) this.addCons({ type: 'onCurve', p: this.realize(s3), e: ent.id });
        this.op = null;
        this.commit('Kreis');
        this.clearPreview();
        return;
      }
      case 'arc3': {
        if (k.length < 3) { this.drawPreview(); return; }
        const [a, b, m] = k;
        const cc = circleFrom3(a, b, m);
        if (!cc) { k.pop(); return; }
        let pa = this.realize(a), pb = this.realize(b);
        // Richtung: Bögen laufen gegen den Uhrzeigersinn von p1 nach p2
        const cw = (b.x - a.x) * (m.y - a.y) - (b.y - a.y) * (m.x - a.x) > 0;
        if (cw) [pa, pb] = [pb, pa];
        const pc = this.addPoint(cc.x, cc.y);
        this.addEnt({ type: 'arc', c: pc, p1: pa, p2: pb });
        this.op = null;
        this.commit('Bogen');
        this.clearPreview();
        return;
      }
      case 'arcc': {
        if (k.length < 3) { op.sweepSign = 0; this.drawPreview(); return; }
        const [c, a, b] = k;
        const r = dist(c, a);
        const ang = Math.atan2(b.y - c.y, b.x - c.x);
        const pc = this.realize(c);
        let pa = this.realize(a);
        let pb = this.addPoint(c.x + r * Math.cos(ang), c.y + r * Math.sin(ang));
        if (b.pid) { pb = b.pid; }
        if ((op.sweepSign || 1) < 0) [pa, pb] = [pb, pa];
        this.addEnt({ type: 'arc', c: pc, p1: pa, p2: pb });
        this.op = null;
        this.commit('Bogen');
        this.clearPreview();
        return;
      }
      case 'polygon': {
        const [c, b] = k;
        const r = dist(c, b);
        if (r < 1e-9) { k.pop(); return; }
        const n = Math.max(3, Math.round(this.polySides));
        const pc = this.realize(c);
        const circ = this.addEnt({ type: 'circle', c: pc, r, cons: true });
        const a0 = Math.atan2(b.y - c.y, b.x - c.x);
        const pts = [];
        for (let i = 0; i < n; i++) {
          const pt = arcPoint(c, r, a0 + (i * TAU) / n);
          const id = i === 0 && (b.pid) ? b.pid : this.addPoint(pt.x, pt.y);
          pts.push(id);
          this.addCons({ type: 'onCurve', p: id, e: circ.id });
        }
        const lines = [];
        for (let i = 0; i < n; i++) lines.push(this.addEnt({ type: 'line', p1: pts[i], p2: pts[(i + 1) % n] }));
        for (let i = 1; i < n; i++) this.addCons({ type: 'equal', e1: lines[0].id, e2: lines[i].id });
        this.op = null;
        this.commit('Polygon');
        this.clearPreview();
        return;
      }
      case 'slot': {
        if (k.length < 3) { this.drawPreview(); return; }
        const [a, b, w] = k;
        const L = dist(a, b);
        if (L < 1e-9) { k.pop(); return; }
        const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
        const r = Math.abs((w.x - a.x) * -uy + (w.y - a.y) * ux) || L / 4;
        const nx = -uy * r, ny = ux * r;
        const ca = this.realize(a), cb = this.realize(b);
        const a1 = this.addPoint(a.x + nx, a.y + ny), a2 = this.addPoint(a.x - nx, a.y - ny);
        const b1 = this.addPoint(b.x + nx, b.y + ny), b2 = this.addPoint(b.x - nx, b.y - ny);
        const l1 = this.addEnt({ type: 'line', p1: a2, p2: b2 });
        const l2 = this.addEnt({ type: 'line', p1: b1, p2: a1 });
        const arcB = this.addEnt({ type: 'arc', c: cb, p1: b2, p2: b1 });
        const arcA = this.addEnt({ type: 'arc', c: ca, p1: a1, p2: a2 });
        const ctr = this.addEnt({ type: 'line', p1: ca, p2: cb, cons: true });
        for (const [l, ar] of [[l1, arcA], [l1, arcB], [l2, arcA], [l2, arcB]]) this.addCons({ type: 'tangent', e1: l.id, e2: ar.id });
        this.addCons({ type: 'equal', e1: arcA.id, e2: arcB.id });
        this.autoHV(ctr.id);
        this.op = null;
        this.commit('Langloch');
        this.clearPreview();
        return;
      }
      default:
        this.op = null;
    }
  }

  // ---------- Abhängigkeiten ----------
  constraintPick(q) {
    const tgt = this.nearestConstraintTarget(q);
    if (!tgt) return true;
    const picks = this.op?.picks || [];
    if (!picks.some((p) => p.id === tgt.id)) picks.push(tgt);
    this.sel = picks.map((p) => ({ kind: p.kind === 'p' ? 'p' : 'e', id: p.id }));
    this.op = { kind: 'constraint', picks };
    if (this.tryApplyConstraint(this.tool, this.sel)) {
      this.op = { kind: 'constraint', picks: [] };
      this.sel = [];
    } else {
      const sigs = CONSTRAINT_SIGS[this.tool];
      const maxLen = Math.max(...sigs.map((s) => s.length));
      if (picks.length >= maxLen) { this.op = { kind: 'constraint', picks: [] }; this.sel = []; this.app.toast('Diese Auswahl passt nicht zur Abhängigkeit', 'warn'); }
    }
    this.rebuild();
    return true;
  }

  classify(item) {
    if (item.kind === 'p') return 'p';
    const e = entById(this.sk, item.id);
    if (!e) return '?';
    if (e.type === 'line') return 'l';
    if (e.type === 'circle' || e.type === 'arc') return 'c';
    if (e.type === 'point') return 'p';
    return '?';
  }

  tryApplyConstraint(type, items) {
    const kinds = items.map((i) => this.classify(i));
    const ids = items.map((i) => {
      if (i.kind === 'e') { const e = entById(this.sk, i.id); if (e?.type === 'point') return e.p; }
      return i.id;
    });
    const match = (sig) => sig.length === kinds.length && sig.every((s, i) => s === kinds[i] || (s === 'e' && (kinds[i] === 'l' || kinds[i] === 'c')));
    const sig = CONSTRAINT_SIGS[type].find(match);
    if (!sig) return false;
    const c = { type };
    if (type === 'coincident') {
      if (sig[0] === 'p' && sig[1] === 'p') {
        this.mergePoints(ids[0], ids[1]);
        this.commit('Koinzident');
        return true;
      }
      const pi = sig[0] === 'p' ? 0 : 1;
      Object.assign(c, { type: 'onCurve', p: ids[pi], e: ids[1 - pi] });
    } else if (type === 'midpoint') {
      const pi = sig[0] === 'p' ? 0 : 1;
      Object.assign(c, { p: ids[pi], e: ids[1 - pi] });
    } else if (type === 'fix') c.p = ids[0];
    else if (type === 'symmetric') Object.assign(c, { p: ids[0], q: ids[1], e: ids[2] });
    else if ((type === 'horizontal' || type === 'vertical') && sig.length === 2) Object.assign(c, { p: ids[0], q: ids[1] });
    else if (sig.length === 1) c.e = ids[0];
    else {
      c.e1 = ids[0]; c.e2 = ids[1];
      if (type === 'tangent' && sig[0] === 'c' && sig[1] === 'c') {
        const e1 = entById(this.sk, ids[0]), e2 = entById(this.sk, ids[1]);
        const r1 = e1.type === 'circle' ? e1.r : dist(this.P(e1.c), this.P(e1.p1));
        const r2 = e2.type === 'circle' ? e2.r : dist(this.P(e2.c), this.P(e2.p1));
        const d = dist(this.P(e1.c), this.P(e2.c));
        c.internal = Math.abs(d - Math.abs(r1 - r2)) < Math.abs(d - (r1 + r2));
      }
    }
    if (c.e && entById(this.sk, c.e)?.axis && type !== 'onCurve' && c.type !== 'onCurve' && type !== 'midpoint' && type !== 'symmetric') return false;
    this.addCons(c);
    const before = JSON.stringify(this.sk.points);
    const r = this.solve();
    if (!r.ok) {
      this.sk.constraints.pop();
      this.sk.points = JSON.parse(before);
      this.solve();
      this.app.toast('Abhängigkeit widerspricht bestehenden Abhängigkeiten', 'warn');
      this.rebuild();
      return true;
    }
    this.commit(SKETCH_TOOLS[type]);
    return true;
  }

  mergePoints(keep, drop) {
    if (this.P(drop).sys && !this.P(keep).sys) [keep, drop] = [drop, keep];
    if (keep === drop) return;
    for (const e of this.sk.entities) for (const k of ['p1', 'p2', 'c', 'p']) if (e[k] === drop) e[k] = keep;
    for (const c of this.sk.constraints) for (const k of ['p', 'q']) if (c[k] === drop) c[k] = keep;
    if (!this.P(drop).sys) delete this.sk.points[drop];
    // Linien mit identischen Endpunkten entfernen
    this.sk.entities = this.sk.entities.filter((e) => !(e.type === 'line' && e.p1 === e.p2));
    this.gcPoints();
  }

  // ---------- Bemaßung ----------
  dimClick(q) {
    const tgt = this.nearestConstraintTarget(q);
    if (this.op?.kind === 'dimPlace') {
      // zweites Element oder Platzierung
      if (tgt && this.op.picks.length === 1 && !(tgt.kind === this.op.picks[0].kind && tgt.id === this.op.picks[0].id)) {
        this.op.picks.push(tgt);
        this.drawPreview();
        return true;
      }
      this.placeDimension(q);
      return true;
    }
    if (!tgt) return true;
    this.op = { kind: 'dimPlace', picks: [tgt], pos: q };
    this.sel = [{ kind: tgt.kind === 'p' ? 'p' : 'e', id: tgt.id }];
    this.drawPreview();
    return true;
  }

  dimFromPicks(picks, pos) {
    const k = picks.map((p) => p.kind);
    const P = this.sk.points;
    if (picks.length === 1) {
      if (k[0] === 'l') {
        const e = entById(this.sk, picks[0].id);
        if (e.axis) return null;
        return { type: 'length', e: e.id, value: dist(P[e.p1], P[e.p2]) };
      }
      if (k[0] === 'c') {
        const e = entById(this.sk, picks[0].id);
        const r = e.type === 'circle' ? e.r : dist(P[e.c], P[e.p1]);
        return e.type === 'circle' ? { type: 'diameter', e: e.id, value: 2 * r } : { type: 'radius', e: e.id, value: r };
      }
      return null;
    }
    const [a, b] = picks;
    if (a.kind === 'p' && b.kind === 'p') {
      const A = P[a.id], B = P[b.id];
      const minX = Math.min(A.x, B.x), maxX = Math.max(A.x, B.x), minY = Math.min(A.y, B.y), maxY = Math.max(A.y, B.y);
      let type = 'distance';
      if (pos.y > maxY || pos.y < minY) { if (pos.x >= minX && pos.x <= maxX) type = 'hdistance'; }
      if (pos.x > maxX || pos.x < minX) { if (pos.y >= minY && pos.y <= maxY) type = 'vdistance'; }
      const value = type === 'hdistance' ? Math.abs(B.x - A.x) : type === 'vdistance' ? Math.abs(B.y - A.y) : dist(A, B);
      return { type, p: a.id, q: b.id, value };
    }
    if (a.kind === 'l' && b.kind === 'l') {
      const e1 = entById(this.sk, a.id), e2 = entById(this.sk, b.id);
      const d1 = { x: P[e1.p2].x - P[e1.p1].x, y: P[e1.p2].y - P[e1.p1].y };
      const d2 = { x: P[e2.p2].x - P[e2.p1].x, y: P[e2.p2].y - P[e2.p1].y };
      const cr = d1.x * d2.y - d1.y * d2.x, dt = d1.x * d2.x + d1.y * d2.y;
      if (Math.abs(cr) / (Math.hypot(d1.x, d1.y) * Math.hypot(d2.x, d2.y)) < 1e-6) {
        // parallele Linien: Abstand Punkt–Linie
        return { type: 'ptLineDist', p: e2.p1, e: e1.id, value: Math.abs(cr) || distToEntity(this.sk, { ...e1, axis: true }, P[e2.p1]) };
      }
      return { type: 'angle', e1: e1.id, e2: e2.id, value: Math.abs(Math.atan2(cr, dt)) * 180 / Math.PI };
    }
    const pi = a.kind === 'p' ? a : b.kind === 'p' ? b : null;
    const li = a.kind === 'l' ? a : b.kind === 'l' ? b : null;
    if (pi && li) {
      const e = entById(this.sk, li.id);
      return { type: 'ptLineDist', p: pi.id, e: e.id, value: distToEntity(this.sk, { ...e, axis: true }, P[pi.id]) };
    }
    const ci = [a, b].filter((x) => x.kind === 'c');
    if (ci.length === 2 || (ci.length === 1 && pi)) {
      // Abstand Mittelpunkt–Mittelpunkt bzw. Punkt–Mittelpunkt
      const pts = [a, b].map((x) => (x.kind === 'p' ? x.id : entById(this.sk, x.id).c));
      return { type: 'distance', p: pts[0], q: pts[1], value: dist(P[pts[0]], P[pts[1]]) };
    }
    return null;
  }

  placeDimension(pos) {
    const c = this.dimFromPicks(this.op.picks, pos);
    this.clearPreview();
    this.op = null;
    this.sel = [];
    if (!c) { this.app.toast('Für diese Auswahl gibt es keine Bemaßung', 'warn'); this.rebuild(); return; }
    c.pos = { x: pos.x, y: pos.y };
    c.expr = fmt(c.value, 3);
    this.addCons(c);
    const r = this.solve();
    if (!r.ok) {
      this.sk.constraints.pop();
      this.solve();
      this.app.toast('Bemaßung würde die Skizze überbestimmen', 'warn');
      this.rebuild();
      return;
    }
    this.commit('Bemaßung');
    this.editDimension(c.id);
  }

  editDimension(id) {
    const c = this.sk.constraints.find((x) => x.id === id);
    if (!c) return;
    const label = this.overlay.querySelector(`[data-cid="${id}"]`);
    const r = label?.getBoundingClientRect();
    const host = this.vp.container.getBoundingClientRect();
    this.closeInput();
    const inp = document.createElement('input');
    inp.className = 'sk-input';
    inp.value = c.expr ?? fmt(c.value, 3);
    inp.style.left = (r ? r.left - host.left : 100) + 'px';
    inp.style.top = (r ? r.top - host.top - 2 : 100) + 'px';
    this.vp.container.appendChild(inp);
    this.inputEl = inp;
    // Fokus erst nach dem Mausereignis setzen (sonst übernimmt die Zeichenfläche den Fokus)
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
    inp.addEventListener('pointerdown', (e) => e.stopPropagation());
    const apply = () => {
      const v = tryEvaluate(inp.value, this.scope());
      if (!Number.isFinite(v) || v < 0 || (v === 0 && c.type !== 'angle')) { inp.classList.add('bad'); return; }
      const old = { expr: c.expr, value: c.value };
      const oldPts = JSON.stringify(this.sk.points), oldEnts = JSON.stringify(this.sk.entities);
      c.expr = inp.value.trim();
      c.value = v;
      const res = this.solve();
      if (!res.ok) {
        Object.assign(c, old);
        this.sk.points = JSON.parse(oldPts);
        this.sk.entities = JSON.parse(oldEnts);
        this.solve();
        inp.classList.add('bad');
        this.app.toast('Wert lässt sich nicht lösen', 'warn');
        return;
      }
      this.closeInput();
      this.commit('Maß ändern');
    };
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') apply();
      if (e.key === 'Escape') this.closeInput();
    });
    inp.addEventListener('input', () => inp.classList.toggle('bad', !Number.isFinite(tryEvaluate(inp.value, this.scope()))));
  }

  closeInput() {
    if (this.inputEl) { this.inputEl.remove(); this.inputEl = null; }
  }

  // ---------- Trimmen ----------
  intersectionsOn(e) {
    // Liefert Parameter entlang e (Linie: t∈[0,1], Kreis/Bogen: Winkel)
    const P = this.sk.points;
    const res = [];
    const others = this.sk.entities.filter((o) => o.id !== e.id && o.type !== 'point');
    const lineLine = (a, b, c, d) => {
      const r = { x: b.x - a.x, y: b.y - a.y }, s = { x: d.x - c.x, y: d.y - c.y };
      const den = r.x * s.y - r.y * s.x;
      if (Math.abs(den) < 1e-12) return null;
      const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den;
      const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / den;
      return { t, u };
    };
    const lineCircle = (a, b, c, r) => {
      const d = { x: b.x - a.x, y: b.y - a.y }, f = { x: a.x - c.x, y: a.y - c.y };
      const A = d.x * d.x + d.y * d.y, B = 2 * (f.x * d.x + f.y * d.y), Cc = f.x * f.x + f.y * f.y - r * r;
      const disc = B * B - 4 * A * Cc;
      if (disc < 0) return [];
      const s = Math.sqrt(disc);
      return [(-B - s) / (2 * A), (-B + s) / (2 * A)];
    };
    const circCirc = (c1, r1, c2, r2) => {
      const d = dist(c1, c2);
      if (d < 1e-12 || d > r1 + r2 || d < Math.abs(r1 - r2)) return [];
      const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
      const m = { x: c1.x + (a * (c2.x - c1.x)) / d, y: c1.y + (a * (c2.y - c1.y)) / d };
      return [{ x: m.x + (h * (c2.y - c1.y)) / d, y: m.y - (h * (c2.x - c1.x)) / d }, { x: m.x - (h * (c2.y - c1.y)) / d, y: m.y + (h * (c2.x - c1.x)) / d }];
    };
    const onArc = (o, pt) => {
      if (o.type !== 'arc') return true;
      const { a1, sweep } = arcInfo(P[o.c], P[o.p1], P[o.p2]);
      return normAngle(Math.atan2(pt.y - P[o.c].y, pt.x - P[o.c].x) - a1) <= sweep + 1e-9;
    };
    const radius = (o) => (o.type === 'circle' ? o.r : dist(P[o.c], P[o.p1]));
    const paramOf = (pt) => {
      if (e.type === 'line') {
        const a = P[e.p1], b = P[e.p2], dx = b.x - a.x, dy = b.y - a.y;
        return ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / (dx * dx + dy * dy);
      }
      return Math.atan2(pt.y - P[e.c].y, pt.x - P[e.c].x);
    };
    for (const o of others) {
      let pts = [];
      if (e.type === 'line' && o.type === 'line') {
        const r = lineLine(P[e.p1], P[e.p2], P[o.p1], P[o.p2]);
        if (r && (o.axis || (r.u >= -1e-9 && r.u <= 1 + 1e-9))) pts.push({ x: P[e.p1].x + (P[e.p2].x - P[e.p1].x) * r.t, y: P[e.p1].y + (P[e.p2].y - P[e.p1].y) * r.t });
      } else if (e.type === 'line' || o.type === 'line') {
        const L = e.type === 'line' ? e : o, K = e.type === 'line' ? o : e;
        const ts = lineCircle(P[L.p1], P[L.p2], P[K.c], radius(K));
        for (const t of ts) {
          if (!L.axis && (t < -1e-9 || t > 1 + 1e-9)) continue;
          pts.push({ x: P[L.p1].x + (P[L.p2].x - P[L.p1].x) * t, y: P[L.p1].y + (P[L.p2].y - P[L.p1].y) * t });
        }
      } else pts = circCirc(P[e.c], radius(e), P[o.c], radius(o));
      for (const pt of pts) if (onArc(o, pt) && onArc(e, pt)) res.push({ param: paramOf(pt), pt, other: o.id });
    }
    return res;
  }

  trimAt(q) {
    const e = this.nearestEntity(q, (x) => !x.axis);
    if (!e) return;
    const P = this.sk.points;
    const xs = this.intersectionsOn(e);
    const keepCons = (fromId, toId) => {
      for (const c of this.sk.constraints.filter((k) => k.e === fromId && ['horizontal', 'vertical'].includes(k.type))) this.addCons({ ...c, id: undefined, e: toId });
    };
    const removeEnt = () => {
      this.sk.entities = this.sk.entities.filter((x) => x.id !== e.id);
      this.gcPoints();
    };
    const newPt = (x) => {
      const id = this.addPoint(x.pt.x, x.pt.y);
      const other = entById(this.sk, x.other);
      if (other) this.addCons({ type: 'onCurve', p: id, e: other.id });
      return id;
    };
    if (e.type === 'line') {
      const a = P[e.p1], b = P[e.p2], dx = b.x - a.x, dy = b.y - a.y;
      const tq = ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy);
      const inner = xs.filter((x) => x.param > 1e-6 && x.param < 1 - 1e-6);
      const lo = inner.filter((x) => x.param < tq).sort((u, v) => v.param - u.param)[0];
      const hi = inner.filter((x) => x.param > tq).sort((u, v) => u.param - v.param)[0];
      // Längenmaße passen nach dem Trimmen nicht mehr
      this.sk.constraints = this.sk.constraints.filter((c) => !(c.e === e.id && c.type === 'length'));
      if (!lo && !hi) removeEnt();
      else if (!lo) e.p1 = newPt(hi);
      else if (!hi) e.p2 = newPt(lo);
      else {
        const pLo = newPt(lo), pHi = newPt(hi);
        const old2 = e.p2;
        e.p2 = pLo;
        const n = this.addEnt({ type: 'line', p1: pHi, p2: old2 });
        keepCons(e.id, n.id);
      }
    } else {
      const c = P[e.c];
      const aq = Math.atan2(q.y - c.y, q.x - c.x);
      if (e.type === 'circle') {
        if (xs.length < 2) removeEnt();
        else {
          const rel = (x) => normAngle(x.param - aq);
          const sorted = xs.slice().sort((u, v) => rel(u) - rel(v));
          const next = sorted[0], prev = sorted[sorted.length - 1];
          // Bogen von "next" (CCW nach dem Klick) bis "prev"
          const p1 = newPt(next), p2 = newPt(prev);
          const arc = { type: 'arc', c: e.c, p1, p2, cons: e.cons };
          const idx = this.sk.entities.indexOf(e);
          arc.id = this.newId('a');
          this.sk.entities.splice(idx, 1, arc);
          for (const k of this.sk.constraints) for (const f of ['e', 'e1', 'e2']) if (k[f] === e.id) k[f] = arc.id;
          this.sk.constraints = this.sk.constraints.filter((k) => !(k.e === arc.id && k.type === 'diameter'));
        }
      } else {
        const { a1, sweep } = arcInfo(c, P[e.p1], P[e.p2]);
        const tq = normAngle(aq - a1);
        const inner = xs.map((x) => ({ ...x, t: normAngle(x.param - a1) })).filter((x) => x.t > 1e-6 && x.t < sweep - 1e-6);
        const lo = inner.filter((x) => x.t < tq).sort((u, v) => v.t - u.t)[0];
        const hi = inner.filter((x) => x.t > tq).sort((u, v) => u.t - v.t)[0];
        if (!lo && !hi) removeEnt();
        else if (!lo) e.p1 = newPt(hi);
        else if (!hi) e.p2 = newPt(lo);
        else {
          const pLo = newPt(lo), pHi = newPt(hi);
          const old2 = e.p2;
          e.p2 = pLo;
          this.addEnt({ type: 'arc', c: e.c, p1: pHi, p2: old2, cons: e.cons });
        }
      }
    }
    this.gcPoints();
    this.commit('Trimmen');
  }

  // ---------- Abrunden ----------
  filletAt(q) {
    const pid = this.nearestPoint(q);
    if (!pid) return;
    const lines = this.sk.entities.filter((e) => e.type === 'line' && !e.axis && !e.cons && (e.p1 === pid || e.p2 === pid));
    if (lines.length !== 2) { this.app.toast('Eckpunkt muss genau zwei Linien verbinden', 'warn'); return; }
    this.app.prompt('Radius der Skizzen-Abrundung', '2', (val) => {
      const r = tryEvaluate(val, this.scope());
      if (!(r > 0)) return;
      const P = this.sk.points, Pc = P[pid];
      const [L1, L2] = lines;
      const other = (L) => P[L.p1 === pid ? L.p2 : L.p1];
      const u1 = norm2({ x: other(L1).x - Pc.x, y: other(L1).y - Pc.y });
      const u2 = norm2({ x: other(L2).x - Pc.x, y: other(L2).y - Pc.y });
      const th = Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y)));
      if (th < 1e-3 || th > Math.PI - 1e-3) { this.app.toast('Linien sind parallel', 'warn'); return; }
      const d = r / Math.tan(th / 2);
      if (d > dist(Pc, other(L1)) || d > dist(Pc, other(L2))) { this.app.toast('Radius zu groß', 'warn'); return; }
      const bis = norm2({ x: u1.x + u2.x, y: u1.y + u2.y });
      const h = r / Math.sin(th / 2);
      const t1 = this.addPoint(Pc.x + u1.x * d, Pc.y + u1.y * d);
      const t2 = this.addPoint(Pc.x + u2.x * d, Pc.y + u2.y * d);
      const cc = this.addPoint(Pc.x + bis.x * h, Pc.y + bis.y * h);
      for (const [L, t] of [[L1, t1], [L2, t2]]) { if (L.p1 === pid) L.p1 = t; else L.p2 = t; }
      // Bogenrichtung (CCW von p1 nach p2)
      const C2 = P[cc], A = P[t1], B = P[t2];
      const ccw = ((A.x - C2.x) * (B.y - C2.y) - (A.y - C2.y) * (B.x - C2.x)) > 0;
      const arc = this.addEnt({ type: 'arc', c: cc, p1: ccw ? t1 : t2, p2: ccw ? t2 : t1 });
      this.addCons({ type: 'tangent', e1: L1.id, e2: arc.id });
      this.addCons({ type: 'tangent', e1: L2.id, e2: arc.id });
      this.addCons({ type: 'onCurve', p: t1, e: L1.id });
      const rc = this.addCons({ type: 'radius', e: arc.id, value: r, expr: val.trim(), pos: { x: C2.x + bis.x * r * 0.3, y: C2.y + bis.y * r * 0.3 } });
      void rc;
      // Ecke entfernen, falls nicht mehr gebraucht
      const stillUsed = this.sk.entities.some((e) => entityPoints(e).includes(pid));
      if (!stillUsed) this.sk.constraints = this.sk.constraints.filter((k) => k.p !== pid && k.q !== pid);
      this.gcPoints();
      this.commit('Skizzen-Abrundung');
    });
  }

  // ---------- Projizieren ----------
  to2D(p3) {
    const f = this.frame;
    const d = [p3[0] - f.o[0], p3[1] - f.o[1], p3[2] - f.o[2]];
    const y = [f.n[1] * f.x[2] - f.n[2] * f.x[1], f.n[2] * f.x[0] - f.n[0] * f.x[2], f.n[0] * f.x[1] - f.n[1] * f.x[0]];
    return { x: d[0] * f.x[0] + d[1] * f.x[1] + d[2] * f.x[2], y: d[0] * y[0] + d[1] * y[1] + d[2] * y[2] };
  }

  projectEdge(e) {
    const it = this.vp.pick(e, new Set(['edge']));
    if (!it) { this.app.toast('Keine Körperkante getroffen', 'warn'); return; }
    const fixPt = (q) => {
      const near = Object.entries(this.sk.points).find(([, p]) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6);
      if (near) return near[0];
      const id = this.addPoint(q.x, q.y);
      this.addCons({ type: 'fix', p: id });
      return id;
    };
    if (it.type === 'LINE' && it.a && it.b) {
      const a = this.to2D(it.a), b = this.to2D(it.b);
      if (dist(a, b) < 1e-6) { this.app.toast('Kante steht senkrecht zur Skizzenebene', 'warn'); return; }
      this.addEnt({ type: 'line', p1: fixPt(a), p2: fixPt(b), proj: true });
    } else if (it.type === 'CIRCLE' && it.a && it.b) {
      const a = this.to2D(it.a), b = this.to2D(it.b), m = this.to2D(it.mid);
      if (dist(a, b) < 1e-6) {
        const c = { x: (a.x + m.x) / 2, y: (a.y + m.y) / 2 };
        this.addEnt({ type: 'circle', c: fixPt(c), r: dist(a, m) / 2, fixedR: true, proj: true });
      } else {
        const c = circleFrom3(a, m, b);
        if (!c) return;
        const ccw = (b.x - a.x) * (m.y - a.y) - (b.y - a.y) * (m.x - a.x) < 0;
        this.addEnt({ type: 'arc', c: fixPt(c), p1: fixPt(ccw ? a : b), p2: fixPt(ccw ? b : a), proj: true });
      }
    } else {
      // sonstige Kurven: als Sehne übernehmen
      if (!it.a || !it.b) return;
      this.addEnt({ type: 'line', p1: fixPt(this.to2D(it.a)), p2: fixPt(this.to2D(it.b)), proj: true });
    }
    this.commit('Projizieren');
  }

  // ---------- DXF-Export ----------
  static toDXF(sk) {
    const P = sk.points;
    const out = ['0', 'SECTION', '2', 'ENTITIES'];
    const f = (v) => (Math.round(v * 1e6) / 1e6).toString();
    for (const e of sk.entities) {
      if (e.axis) continue;
      const layer = e.cons ? 'KONSTRUKTION' : '0';
      if (e.type === 'line') out.push('0', 'LINE', '8', layer, '10', f(P[e.p1].x), '20', f(P[e.p1].y), '30', '0', '11', f(P[e.p2].x), '21', f(P[e.p2].y), '31', '0');
      else if (e.type === 'circle') out.push('0', 'CIRCLE', '8', layer, '10', f(P[e.c].x), '20', f(P[e.c].y), '30', '0', '40', f(e.r));
      else if (e.type === 'arc') {
        const c = P[e.c], { r, a1, sweep } = arcInfo(c, P[e.p1], P[e.p2]);
        out.push('0', 'ARC', '8', layer, '10', f(c.x), '20', f(c.y), '30', '0', '40', f(r), '50', f((a1 * 180) / Math.PI), '51', f(((a1 + sweep) * 180) / Math.PI));
      } else if (e.type === 'point') out.push('0', 'POINT', '8', layer, '10', f(P[e.p].x), '20', f(P[e.p].y), '30', '0');
    }
    out.push('0', 'ENDSEC', '0', 'EOF');
    return out.join('\n');
  }

  // ---------- Spiegeln & Versatz ----------
  startModalTool(t) {
    const ents = this.sel.filter((s) => s.kind === 'e').map((s) => entById(this.sk, s.id)).filter((e) => e && !e.axis);
    if (t === 'mirror') {
      const axis = ents.find((e) => e.type === 'line' && e.cons) || null;
      const items = ents.filter((e) => e !== axis);
      if (!axis || !items.length) { this.app.toast('Erst Elemente und eine Konstruktionslinie als Spiegelachse auswählen', 'warn'); this.tool = 'select'; return; }
      this.mirrorEntities(items, axis);
    } else {
      if (!ents.length) { this.app.toast('Erst Linien/Bögen/Kreise auswählen', 'warn'); this.tool = 'select'; return; }
      this.app.prompt('Versatzabstand (negativ = nach innen)', '2', (val) => {
        const d = tryEvaluate(val, this.scope());
        if (Number.isFinite(d) && d !== 0) this.offsetEntities(ents, d);
      });
    }
    this.tool = 'select';
  }

  mirrorEntities(items, axis) {
    const P = this.sk.points;
    const a = P[axis.p1], b = P[axis.p2];
    const u = norm2({ x: b.x - a.x, y: b.y - a.y });
    const refl = (p) => {
      const d = { x: p.x - a.x, y: p.y - a.y };
      const t = d.x * u.x + d.y * u.y;
      return { x: a.x + 2 * t * u.x - d.x, y: a.y + 2 * t * u.y - d.y };
    };
    const map = {};
    const mp = (id) => {
      if (map[id]) return map[id];
      const p = P[id];
      // Punkte auf der Achse bleiben
      const d = Math.abs((p.x - a.x) * u.y - (p.y - a.y) * u.x);
      if (d < 1e-6) return (map[id] = id);
      const r = refl(p);
      const nid = this.addPoint(r.x, r.y);
      this.addCons({ type: 'symmetric', p: id, q: nid, e: axis.id });
      return (map[id] = nid);
    };
    for (const e of items) {
      if (e.type === 'line') this.addEnt({ type: 'line', p1: mp(e.p1), p2: mp(e.p2), cons: e.cons });
      else if (e.type === 'circle') { const n = this.addEnt({ type: 'circle', c: mp(e.c), r: e.r, cons: e.cons }); this.addCons({ type: 'equal', e1: e.id, e2: n.id }); }
      else if (e.type === 'arc') this.addEnt({ type: 'arc', c: mp(e.c), p1: mp(e.p2), p2: mp(e.p1), cons: e.cons });
    }
    this.sel = [];
    this.commit('Spiegeln');
  }

  offsetEntities(ents, d) {
    const P = this.sk.points;
    const map = new Map();
    // Linien parallel verschieben, Kreise/Bögen Radius ändern; Ecken über Schnittpunkte verbinden
    const lines = ents.filter((e) => e.type === 'line');
    const newPtFor = (pid, x, y) => {
      if (map.has(pid)) {
        const q = P[map.get(pid)];
        q.x = (q.x + x) / 2; q.y = (q.y + y) / 2;
        return map.get(pid);
      }
      const id = this.addPoint(x, y);
      map.set(pid, id);
      return id;
    };
    const created = [];
    for (const e of lines) {
      const a = P[e.p1], b = P[e.p2];
      const n = norm2({ x: -(b.y - a.y), y: b.x - a.x });
      created.push({ e, a: { x: a.x + n.x * d, y: a.y + n.y * d }, b: { x: b.x + n.x * d, y: b.y + n.y * d } });
    }
    // Ecken: Schnittpunkte benachbarter versetzter Linien
    const corner = {};
    for (const c1 of created) for (const c2 of created) {
      if (c1 === c2) continue;
      const shared = [c1.e.p1, c1.e.p2].find((p) => p === c2.e.p1 || p === c2.e.p2);
      if (!shared) continue;
      const r = { x: c1.b.x - c1.a.x, y: c1.b.y - c1.a.y }, s = { x: c2.b.x - c2.a.x, y: c2.b.y - c2.a.y };
      const den = r.x * s.y - r.y * s.x;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((c2.a.x - c1.a.x) * s.y - (c2.a.y - c1.a.y) * s.x) / den;
      corner[shared] = { x: c1.a.x + r.x * t, y: c1.a.y + r.y * t };
    }
    for (const c of created) {
      const pa = corner[c.e.p1] || c.a, pb = corner[c.e.p2] || c.b;
      const p1 = newPtFor(c.e.p1, pa.x, pa.y), p2 = newPtFor(c.e.p2, pb.x, pb.y);
      const nl = this.addEnt({ type: 'line', p1, p2, cons: c.e.cons });
      this.addCons({ type: 'parallel', e1: c.e.id, e2: nl.id });
    }
    for (const e of ents.filter((x) => x.type === 'circle')) {
      const n = this.addEnt({ type: 'circle', c: e.c, r: Math.max(1e-3, e.r + d), cons: e.cons });
      void n;
    }
    for (const e of ents.filter((x) => x.type === 'arc')) {
      const c = P[e.c];
      const { r, a1, sweep } = arcInfo(c, P[e.p1], P[e.p2]);
      const nr = Math.max(1e-3, r + d);
      const q1 = arcPoint(c, nr, a1), q2 = arcPoint(c, nr, a1 + sweep);
      this.addEnt({ type: 'arc', c: e.c, p1: newPtFor(e.p1, q1.x, q1.y), p2: newPtFor(e.p2, q2.x, q2.y), cons: e.cons });
    }
    this.sel = [];
    this.commit('Versatz');
  }

  // ---------- Darstellung ----------
  clearGroup() {
    for (const c of [...this.group.children]) { this.group.remove(c); c.geometry?.dispose(); c.material?.dispose(); }
  }

  clearPreview() {
    if (this.previewObj) { this.group.remove(this.previewObj); this.previewObj.traverse((c) => { c.geometry?.dispose(); c.material?.dispose(); }); this.previewObj = null; }
    this.vp.redraw();
  }

  isSel(kind, id) { return this.sel.some((s) => s.kind === kind && s.id === id); }

  rebuild() {
    if (!this.active) return;
    this.clearGroup();
    this.previewObj = null;
    const fully = this.solveInfo && this.solveInfo.dof === 0;
    // Profile (leicht gefüllt)
    try {
      const regs = findRegions(this.sk);
      for (const r of regs) {
        const s = new THREE.Shape(r.poly.map((p) => new THREE.Vector2(p.x, p.y)));
        for (const h of r.holePolys) s.holes.push(new THREE.Path(h.map((p) => new THREE.Vector2(p.x, p.y))));
        const m = new THREE.Mesh(new THREE.ShapeGeometry(s), new THREE.MeshBasicMaterial({ color: C.profile, transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false }));
        m.renderOrder = 10;
        this.group.add(m);
      }
    } catch { /* ignore */ }
    for (const e of this.sk.entities) {
      if (e.type === 'point') continue;
      let pts = tessellate(this.sk, e, 96);
      if (e.axis) {
        const L = this.vp.camDistance() * 3;
        const P = this.sk.points, a = P[e.p1], b = P[e.p2];
        pts = [{ x: a.x - (b.x - a.x) * L, y: a.y - (b.y - a.y) * L }, { x: a.x + (b.x - a.x) * L, y: a.y + (b.y - a.y) * L }];
      }
      const g = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p.x, p.y, 0)));
      const sel = this.isSel('e', e.id), hv = this.hover && this.hover.kind === 'e' && this.hover.id === e.id;
      let color = e.axis ? (e.id === 'X' ? 0xe5484d : 0x30a46c) : e.cons ? C.cons : e.proj ? 0x8e44ad : fully ? C.done : C.line;
      if (sel) color = C.sel; else if (hv) color = C.hover;
      const mat = e.cons || e.axis
        ? new THREE.LineDashedMaterial({ color, dashSize: this.vp.pixelSize() * 8, gapSize: this.vp.pixelSize() * 5, depthTest: false, transparent: true, opacity: e.axis ? 0.45 : 1 })
        : new THREE.LineBasicMaterial({ color, depthTest: false });
      const l = new THREE.Line(g, mat);
      if (e.cons || e.axis) l.computeLineDistances();
      l.renderOrder = 20;
      this.group.add(l);
      if ((sel || hv) && !e.axis) {
        // dicker darstellen
        const thick = this.thickLine(pts, color);
        this.group.add(thick);
      }
    }
    // Punkte
    const ptsIds = this.visiblePoints();
    const pos = [], col = [];
    for (const id of ptsIds) {
      const p = this.P(id);
      if (!p || p.hidden) continue;
      pos.push(p.x, p.y, 0);
      const c = new THREE.Color(this.isSel('p', id) ? C.sel : this.hover?.kind === 'p' && this.hover.id === id ? C.hover : id === 'o' ? 0xf0a030 : fully ? C.done : C.point);
      col.push(c.r, c.g, c.b);
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    pg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const pm = new THREE.Points(pg, new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, vertexColors: true, depthTest: false }));
    pm.renderOrder = 22;
    this.group.add(pm);
    // Bemaßungsgeometrie
    for (const c of this.sk.constraints) if (DIM_TYPES.has(c.type)) this.group.add(this.dimGeometry(c, this.isSel('k', c.id) ? C.sel : C.dim));
    this.buildOverlay();
    if (this.op) this.drawPreview();
    this.app.onSketchStatus?.(this.solveInfo);
    this.vp.redraw();
  }

  thickLine(pts, color) {
    const grp = new THREE.Group();
    const r = this.vp.pixelSize() * 1.3;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = new THREE.Vector3(pts[i].x, pts[i].y, 0), b = new THREE.Vector3(pts[i + 1].x, pts[i + 1].y, 0);
      const len = a.distanceTo(b);
      if (len < 1e-9) continue;
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 5, 1, true), new THREE.MeshBasicMaterial({ color, depthTest: false }));
      cyl.position.copy(a).add(b).multiplyScalar(0.5);
      cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      cyl.renderOrder = 21;
      grp.add(cyl);
    }
    return grp;
  }

  // Geometrie (Hilfslinien) einer Bemaßung; liefert zusätzlich Label-Position
  dimLayout(c) {
    const P = this.sk.points;
    const segs = [];
    let label = c.pos ? { ...c.pos } : null;
    const ent = (id) => entById(this.sk, id);
    const arrow = () => {};
    void arrow;
    if (c.type === 'distance' || c.type === 'length' || c.type === 'hdistance' || c.type === 'vdistance') {
      let A, B;
      if (c.type === 'length') { const e = ent(c.e); if (!e) return null; A = P[e.p1]; B = P[e.p2]; }
      else { A = P[c.p]; B = P[c.q]; }
      if (!A || !B) return null;
      const mid = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
      if (!label) {
        const d = norm2({ x: -(B.y - A.y), y: B.x - A.x });
        const off = Math.max(dist(A, B) * 0.15, this.vp.pixelSize() * 25);
        label = { x: mid.x + d.x * off, y: mid.y + d.y * off };
        if (c.type === 'hdistance') label = { x: mid.x, y: Math.max(A.y, B.y) + off };
        if (c.type === 'vdistance') label = { x: Math.max(A.x, B.x) + off, y: mid.y };
      }
      let A2, B2;
      if (c.type === 'hdistance') { A2 = { x: A.x, y: label.y }; B2 = { x: B.x, y: label.y }; }
      else if (c.type === 'vdistance') { A2 = { x: label.x, y: A.y }; B2 = { x: label.x, y: B.y }; }
      else {
        const u = norm2({ x: B.x - A.x, y: B.y - A.y }), n = { x: -u.y, y: u.x };
        const off = (label.x - A.x) * n.x + (label.y - A.y) * n.y;
        A2 = { x: A.x + n.x * off, y: A.y + n.y * off }; B2 = { x: B.x + n.x * off, y: B.y + n.y * off };
      }
      segs.push([A, A2], [B, B2], [A2, B2]);
      return { segs, label };
    }
    if (c.type === 'radius' || c.type === 'diameter') {
      const e = ent(c.e);
      if (!e) return null;
      const cc = P[e.c];
      const r = e.type === 'circle' ? e.r : dist(cc, P[e.p1]);
      if (!label) label = { x: cc.x + r * 0.9, y: cc.y + r * 0.9 };
      const u = norm2({ x: label.x - cc.x, y: label.y - cc.y });
      const onC = { x: cc.x + u.x * r, y: cc.y + u.y * r };
      if (c.type === 'diameter') segs.push([{ x: cc.x - u.x * r, y: cc.y - u.y * r }, onC], [onC, label]);
      else segs.push([cc, onC], [onC, label]);
      return { segs, label };
    }
    if (c.type === 'angle') {
      const e1 = ent(c.e1), e2 = ent(c.e2);
      if (!e1 || !e2) return null;
      const a = P[e1.p1], b = P[e1.p2], cpt = P[e2.p1], d = P[e2.p2];
      const r = { x: b.x - a.x, y: b.y - a.y }, s = { x: d.x - cpt.x, y: d.y - cpt.y };
      const den = r.x * s.y - r.y * s.x;
      if (Math.abs(den) < 1e-12) return null;
      const t = ((cpt.x - a.x) * s.y - (cpt.y - a.y) * s.x) / den;
      const I = { x: a.x + r.x * t, y: a.y + r.y * t };
      if (!label) { const bis = norm2({ x: norm2(r).x + norm2(s).x, y: norm2(r).y + norm2(s).y }); const rad = Math.max(Math.hypot(r.x, r.y), 1) * 0.4; label = { x: I.x + bis.x * rad, y: I.y + bis.y * rad }; }
      const rad = dist(I, label);
      const a1 = Math.atan2(r.y, r.x), a2 = Math.atan2(s.y, s.x);
      let sw = normAngle(a2 - a1);
      let start = a1;
      if (sw > Math.PI) { start = a2; sw = TAU - sw; }
      const pts = [];
      for (let i = 0; i <= 24; i++) pts.push(arcPoint(I, rad, start + (sw * i) / 24));
      for (let i = 0; i + 1 < pts.length; i++) segs.push([pts[i], pts[i + 1]]);
      return { segs, label };
    }
    if (c.type === 'ptLineDist') {
      const e = ent(c.e), p = P[c.p];
      if (!e || !p) return null;
      const a = P[e.p1], b = P[e.p2];
      const u = norm2({ x: b.x - a.x, y: b.y - a.y });
      const t = (p.x - a.x) * u.x + (p.y - a.y) * u.y;
      const foot = { x: a.x + u.x * t, y: a.y + u.y * t };
      if (!label) label = { x: (p.x + foot.x) / 2 + u.x * this.vp.pixelSize() * 20, y: (p.y + foot.y) / 2 + u.y * this.vp.pixelSize() * 20 };
      const off = (label.x - foot.x) * u.x + (label.y - foot.y) * u.y;
      const f2 = { x: foot.x + u.x * off, y: foot.y + u.y * off }, p2 = { x: p.x + u.x * off, y: p.y + u.y * off };
      segs.push([foot, f2], [p, p2], [f2, p2]);
      return { segs, label };
    }
    return null;
  }

  dimGeometry(c, color) {
    const lay = this.dimLayout(c);
    const pts = [];
    if (lay) for (const [a, b] of lay.segs) pts.push(new THREE.Vector3(a.x, a.y, 0), new THREE.Vector3(b.x, b.y, 0));
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.85 }));
    l.renderOrder = 19;
    return l;
  }

  // HTML-Overlay für Maßzahlen und Abhängigkeitssymbole
  buildOverlay() {
    this.overlay.innerHTML = '';
    this.labels = [];
    const P = this.sk.points;
    for (const c of this.sk.constraints) {
      if (DIM_TYPES.has(c.type)) {
        const lay = this.dimLayout(c);
        if (!lay) continue;
        const el = document.createElement('div');
        el.className = 'sk-dim' + (this.isSel('k', c.id) ? ' sel' : '');
        el.dataset.cid = c.id;
        const pre = c.type === 'diameter' ? 'Ø' : c.type === 'radius' ? 'R' : '';
        const unit = c.type === 'angle' ? '°' : '';
        const isExpr = c.expr != null && !/^\s*-?[0-9.,]+\s*(mm)?\s*$/.test(c.expr);
        el.textContent = `${isExpr ? 'fx: ' : ''}${pre}${fmt(c.value, 2)}${unit}`;
        if (isExpr) el.title = c.expr;
        this.attachLabel(el, c, lay.label, true);
        this.overlay.appendChild(el);
        this.labels.push({ el, pos: lay.label });
      } else if (this.showConstraints && GLYPH[c.type] && c.type !== 'coincident') {
        const anchors = [];
        const entMid = (id) => {
          const e = entById(this.sk, id);
          if (!e) return null;
          if (e.type === 'line') {
            const a = P[e.p1], b = P[e.p2];
            if (e.axis) return null;
            return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, n: norm2({ x: -(b.y - a.y), y: b.x - a.x }) };
          }
          const cc = P[e.c];
          if (e.type === 'circle') return { x: cc.x + e.r * 0.7071, y: cc.y + e.r * 0.7071, n: { x: 0.7, y: 0.7 } };
          const { r, a1, sweep } = arcInfo(cc, P[e.p1], P[e.p2]);
          const m = arcPoint(cc, r, a1 + sweep / 2);
          return { ...m, n: norm2({ x: m.x - cc.x, y: m.y - cc.y }) };
        };
        for (const k of ['e', 'e1', 'e2']) if (c[k]) { const m = entMid(c[k]); if (m) anchors.push(m); }
        if (c.type === 'fix' || c.type === 'onCurve' || c.type === 'midpoint' || ((c.type === 'horizontal' || c.type === 'vertical') && c.p)) {
          const p = P[c.p];
          if (p) anchors.splice(0, anchors.length, { x: p.x, y: p.y, n: { x: 0.7, y: -0.7 } });
        }
        anchors.forEach((a, i) => {
          const el = document.createElement('div');
          el.className = 'sk-glyph' + (this.isSel('k', c.id) ? ' sel' : '');
          el.textContent = GLYPH[c.type];
          el.title = `${SKETCH_TOOLS[c.type] || (c.type === 'onCurve' ? 'Punkt auf Kurve' : c.type)} – klicken zum Auswählen, Entf zum Löschen`;
          this.attachLabel(el, c, null, false);
          this.overlay.appendChild(el);
          this.labels.push({ el, pos: a, offsetPx: { x: a.n.x * 12 + i * 2, y: -a.n.y * 12 } });
        });
      }
    }
    this.layoutOverlay();
  }

  attachLabel(el, c, pos, isDim) {
    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      if (e.shiftKey) this.sel.push({ kind: 'k', id: c.id });
      else this.sel = [{ kind: 'k', id: c.id }];
      if (isDim) {
        // Maßzahl verschieben
        const start = this.vp.planePoint(e, this.frame);
        const orig = { ...(c.pos || pos) };
        const move = (ev) => {
          const q = this.vp.planePoint(ev, this.frame);
          if (!q || !start) return;
          c.pos = { x: orig.x + q.x - start.x, y: orig.y + q.y - start.y };
          this.rebuild();
        };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); this.app.onSketchChanged(this.fid, this.sk, 'Maß verschieben', true); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }
      this.rebuild();
    });
    if (isDim) el.addEventListener('dblclick', (e) => { e.stopPropagation(); this.editDimension(c.id); });
  }

  layoutOverlay() {
    if (!this.labels) return;
    const m = frameMatrix(this.frame);
    const v = new THREE.Vector3();
    for (const l of this.labels) {
      v.set(l.pos.x, l.pos.y, 0).applyMatrix4(m);
      const s = this.vp.screenOf(v);
      const ox = l.offsetPx ? l.offsetPx.x : 0, oy = l.offsetPx ? l.offsetPx.y : 0;
      l.el.style.transform = `translate(${s.x + ox}px, ${s.y + oy}px) translate(-50%, -50%)`;
      l.el.style.display = s.behind ? 'none' : '';
    }
  }

  drawPreview() {
    if (this.previewObj) { this.group.remove(this.previewObj); this.previewObj.traverse((c) => { c.geometry?.dispose(); c.material?.dispose(); }); }
    const grp = new THREE.Group();
    this.previewObj = grp;
    this.group.add(grp);
    const line = (pts, color = C.preview, dashed = false) => {
      const g = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p.x, p.y, 0)));
      const mat = dashed ? new THREE.LineDashedMaterial({ color, dashSize: this.vp.pixelSize() * 6, gapSize: this.vp.pixelSize() * 4, depthTest: false }) : new THREE.LineBasicMaterial({ color, depthTest: false });
      const l = new THREE.Line(g, mat);
      if (dashed) l.computeLineDistances();
      l.renderOrder = 30;
      grp.add(l);
    };
    const op = this.op;
    if (!op) return;
    if (op.kind === 'dimPlace') {
      const c = this.dimFromPicks(op.picks, op.pos);
      if (c) {
        c.pos = op.pos;
        grp.add(this.dimGeometry(c, C.sel));
        this.setHudText(`${c.type === 'angle' ? '' : ''}${fmt(c.value, 2)}${c.type === 'angle' ? '°' : ' mm'}`, op.pos);
      }
      this.vp.redraw();
      return;
    }
    if (op.kind !== 'draw') return;
    const k = op.clicks, cur = op.cursor || k[k.length - 1];
    const t = this.tool;
    const circ = (c, r, a0 = 0, sw = TAU) => { const pts = []; for (let i = 0; i <= 64; i++) pts.push(arcPoint(c, r, a0 + (sw * i) / 64)); return pts; };
    let info = '';
    if (t === 'line') {
      const a = k[k.length - 1];
      const b = this.snapHV(a, cur);
      line([a, b]);
      if (b.hv) info = b.hv === 'H' ? ' (horizontal)' : ' (vertikal)';
      const ang = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
      info = `${fmt(dist(a, b), 2)} mm  ${fmt(ang, 1)}°${info}`;
    } else if (t === 'rect2' || t === 'rectc') {
      const a = k[0];
      const c1 = t === 'rect2' ? a : { x: 2 * a.x - cur.x, y: 2 * a.y - cur.y };
      line([c1, { x: cur.x, y: c1.y }, cur, { x: c1.x, y: cur.y }, c1]);
      info = `${fmt(Math.abs(cur.x - c1.x), 2)} × ${fmt(Math.abs(cur.y - c1.y), 2)} mm`;
    } else if (t === 'circle') {
      const r = dist(k[0], cur);
      line(circ(k[0], r));
      line([k[0], cur], C.preview, true);
      info = `Ø ${fmt(2 * r, 2)} mm`;
    } else if (t === 'circle3') {
      if (k.length === 1) line([k[0], cur]);
      else { const cc = circleFrom3(k[0], k[1], cur); if (cc) { line(circ(cc, dist(cc, cur))); info = `Ø ${fmt(2 * dist(cc, cur), 2)} mm`; } }
    } else if (t === 'arc3') {
      if (k.length === 1) line([k[0], cur]);
      else {
        const [a, b] = k;
        const cc = circleFrom3(a, b, cur);
        if (cc) {
          const r = dist(cc, a);
          let a1 = Math.atan2(a.y - cc.y, a.x - cc.x), a2 = Math.atan2(b.y - cc.y, b.x - cc.x);
          const cw = (b.x - a.x) * (cur.y - a.y) - (b.y - a.y) * (cur.x - a.x) > 0;
          if (cw) [a1, a2] = [a2, a1];
          line(circ(cc, r, a1, normAngle(a2 - a1) || TAU));
          info = `R ${fmt(r, 2)} mm`;
        }
      }
    } else if (t === 'arcc') {
      if (k.length === 1) { line([k[0], cur], C.preview, true); line(circ(k[0], dist(k[0], cur)), C.preview, true); }
      else {
        const [c, a] = k;
        const r = dist(c, a);
        const a1 = Math.atan2(a.y - c.y, a.x - c.x), a2 = Math.atan2(cur.y - c.y, cur.x - c.x);
        // Richtung anhand der Mausbewegung verfolgen
        const prevAng = op.lastAng ?? a1;
        let dA = a2 - prevAng;
        while (dA > Math.PI) dA -= TAU;
        while (dA < -Math.PI) dA += TAU;
        op.acc = (op.acc || 0) + dA;
        op.lastAng = a2;
        op.sweepSign = op.acc >= 0 ? 1 : -1;
        const sw = op.sweepSign > 0 ? normAngle(a2 - a1) : -normAngle(a1 - a2);
        line(circ(c, r, a1, sw));
        info = `${fmt(Math.abs(sw) * 180 / Math.PI, 1)}°`;
      }
    } else if (t === 'polygon') {
      const r = dist(k[0], cur), a0 = Math.atan2(cur.y - k[0].y, cur.x - k[0].x);
      const n = Math.max(3, Math.round(this.polySides));
      const pts = [];
      for (let i = 0; i <= n; i++) pts.push(arcPoint(k[0], r, a0 + (i * TAU) / n));
      line(pts);
      line(circ(k[0], r), C.preview, true);
    } else if (t === 'slot') {
      if (k.length === 1) line([k[0], cur], C.preview, true);
      else {
        const [a, b] = k;
        const L = dist(a, b) || 1;
        const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
        const r = Math.abs((cur.x - a.x) * -uy + (cur.y - a.y) * ux) || L / 4;
        const ang = Math.atan2(uy, ux);
        line([...circ(b, r, ang - Math.PI / 2, Math.PI), ...circ(a, r, ang + Math.PI / 2, Math.PI), arcPoint(b, r, ang - Math.PI / 2)]);
        line([a, b], C.preview, true);
        info = `Breite ${fmt(2 * r, 2)} mm`;
      }
    }
    // Fang-Markierung
    if (cur.pid || cur.onEnt || cur.mid) {
      const s = this.vp.pixelSize() * 5;
      const sq = [{ x: cur.x - s, y: cur.y - s }, { x: cur.x + s, y: cur.y - s }, { x: cur.x + s, y: cur.y + s }, { x: cur.x - s, y: cur.y + s }, { x: cur.x - s, y: cur.y - s }];
      line(sq, cur.mid ? 0x30a46c : 0xf0a030);
    }
    this.setHudText(info, cur);
    this.vp.redraw();
  }

  setHudText(text, pos) {
    let el = this.overlay.querySelector('.sk-hud');
    if (!el) { el = document.createElement('div'); el.className = 'sk-hud'; this.overlay.appendChild(el); }
    el.textContent = text;
    el.style.display = text ? '' : 'none';
    if (pos) {
      const v = new THREE.Vector3(pos.x, pos.y, 0).applyMatrix4(frameMatrix(this.frame));
      const s = this.vp.screenOf(v);
      el.style.transform = `translate(${s.x + 16}px, ${s.y + 14}px)`;
    }
  }
}

function norm2(v) {
  const l = Math.hypot(v.x, v.y) || 1;
  return { x: v.x / l, y: v.y / l };
}
