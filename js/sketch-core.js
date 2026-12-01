// Skizzen-Kern: Datenmodell, geometrischer Constraint-Solver und Profil-(Regionen-)Erkennung.
// Wird sowohl im Haupt-Thread (interaktives Skizzieren) als auch im Kernel-Worker (Neuaufbau) genutzt.

import { tryEvaluate } from './expr.js';

export const TAU = Math.PI * 2;

export function newSketchData() {
  return {
    points: {
      o: { x: 0, y: 0, fixed: true, sys: true },
      ox: { x: 1, y: 0, fixed: true, sys: true, hidden: true },
      oy: { x: 0, y: 1, fixed: true, sys: true, hidden: true },
    },
    entities: [
      { id: 'X', type: 'line', p1: 'o', p2: 'ox', cons: true, axis: true },
      { id: 'Y', type: 'line', p1: 'o', p2: 'oy', cons: true, axis: true },
    ],
    constraints: [],
    nextId: 1,
  };
}

export const uid = (sk, prefix) => `${prefix}${sk.nextId++}`;
export const entById = (sk, id) => sk.entities.find((e) => e.id === id);

// ---------- Geometrie-Helfer ----------
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const len = (a) => Math.hypot(a.x, a.y);
const cross = (a, b) => a.x * b.y - a.y * b.x;
const dot = (a, b) => a.x * b.x + a.y * b.y;
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function normAngle(a) {
  a %= TAU;
  return a < 0 ? a + TAU : a;
}

export function arcInfo(c, p1, p2) {
  const r = dist(c, p1);
  const a1 = Math.atan2(p1.y - c.y, p1.x - c.x);
  const a2 = Math.atan2(p2.y - c.y, p2.x - c.x);
  let sweep = normAngle(a2 - a1);
  if (sweep < 1e-9) sweep = TAU;
  return { r, a1, a2, sweep };
}

export function arcPoint(c, r, a) {
  return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
}

// Kreis durch drei Punkte
export function circleFrom3(a, b, c) {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a.x * a.x + a.y * a.y, b2 = b.x * b.x + b.y * b.y, c2 = c.x * c.x + c.y * c.y;
  const x = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const y = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { x, y };
}

// Punkte entlang einer Entität (für Darstellung und Treffertest)
export function tessellate(sk, e, segs = 48) {
  const P = sk.points;
  if (e.type === 'line') return [P[e.p1], P[e.p2]];
  if (e.type === 'circle') {
    const c = P[e.c], out = [];
    for (let i = 0; i <= segs; i++) out.push(arcPoint(c, e.r, (i / segs) * TAU));
    return out;
  }
  if (e.type === 'arc') {
    const c = P[e.c];
    const { r, a1, sweep } = arcInfo(c, P[e.p1], P[e.p2]);
    const n = Math.max(4, Math.ceil((segs * sweep) / TAU));
    const out = [];
    for (let i = 0; i <= n; i++) out.push(arcPoint(c, r, a1 + (sweep * i) / n));
    return out;
  }
  if (e.type === 'point') return [P[e.p]];
  return [];
}

export function distToSegment(p, a, b) {
  const d = sub(b, a);
  const l2 = dot(d, d);
  let t = l2 > 0 ? dot(sub(p, a), d) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return dist(p, { x: a.x + d.x * t, y: a.y + d.y * t });
}

export function distToEntity(sk, e, p) {
  const P = sk.points;
  if (e.type === 'line') {
    if (e.axis) {
      // Achsen sind unendlich lang
      const a = P[e.p1], b = P[e.p2], d = sub(b, a);
      return Math.abs(cross(d, sub(p, a))) / len(d);
    }
    return distToSegment(p, P[e.p1], P[e.p2]);
  }
  if (e.type === 'circle') return Math.abs(dist(p, P[e.c]) - e.r);
  if (e.type === 'arc') {
    const c = P[e.c];
    const { r, a1, sweep } = arcInfo(c, P[e.p1], P[e.p2]);
    const a = normAngle(Math.atan2(p.y - c.y, p.x - c.x) - a1);
    if (a <= sweep) return Math.abs(dist(p, c) - r);
    return Math.min(dist(p, P[e.p1]), dist(p, P[e.p2]));
  }
  if (e.type === 'point') return dist(p, P[e.p]);
  return Infinity;
}

export function entityPoints(e) {
  if (e.type === 'line') return [e.p1, e.p2];
  if (e.type === 'circle') return [e.c];
  if (e.type === 'arc') return [e.c, e.p1, e.p2];
  if (e.type === 'point') return [e.p];
  return [];
}

// ---------- Constraint-Solver ----------
// Minimum-Norm-Gauss-Newton: dx = -W⁻¹Jᵀ (J W⁻¹ Jᵀ + μI)⁻¹ r
// Unterbestimmte Skizzen bewegen sich dadurch möglichst wenig.

export const DIM_TYPES = new Set(['distance', 'hdistance', 'vdistance', 'length', 'radius', 'diameter', 'angle', 'ptLineDist']);

export function constraintRefs(c) {
  return ['p', 'q', 'e', 'e1', 'e2'].filter((k) => c[k] != null).map((k) => c[k]);
}

function buildSystem(sk, scope) {
  const vars = []; // {kind:'x'|'y'|'r', id}
  const index = {};
  const fixed = new Set(Object.keys(sk.points).filter((k) => sk.points[k].fixed));
  for (const c of sk.constraints) if (c.type === 'fix') fixed.add(c.p);
  for (const [id] of Object.entries(sk.points)) {
    if (fixed.has(id)) continue;
    index[id + '.x'] = vars.push({ kind: 'x', id }) - 1;
    index[id + '.y'] = vars.push({ kind: 'y', id }) - 1;
  }
  for (const e of sk.entities) if (e.type === 'circle' && !e.fixedR) index[e.id + '.r'] = vars.push({ kind: 'r', id: e.id }) - 1;

  const x0 = vars.map((v) => (v.kind === 'r' ? entById(sk, v.id).r : sk.points[v.id][v.kind]));
  const eqs = []; // {deps:[varIdx], f:(get)=>number, w}

  const ents = Object.fromEntries(sk.entities.map((e) => [e.id, e]));
  const pdeps = (pid) => [index[pid + '.x'], index[pid + '.y']].filter((i) => i !== undefined);
  const edeps = (e) => {
    const out = [];
    for (const p of entityPoints(e)) out.push(...pdeps(p));
    if (e.type === 'circle' && index[e.id + '.r'] !== undefined) out.push(index[e.id + '.r']);
    return out;
  };
  const add = (deps, f) => eqs.push({ deps: [...new Set(deps)], f });

  // Zugriffsfunktionen auf den Variablenvektor
  const mk = (X) => {
    const pt = (pid) => {
      const p = sk.points[pid];
      const ix = index[pid + '.x'];
      return ix === undefined ? { x: p.x, y: p.y } : { x: X[ix], y: X[ix + 1] };
    };
    const rad = (e) => {
      if (e.type === 'circle') { const i = index[e.id + '.r']; return i === undefined ? e.r : X[i]; }
      if (e.type === 'arc') return dist(pt(e.c), pt(e.p1));
      return 0;
    };
    const ctr = (e) => pt(e.c);
    const lineDir = (e) => sub(pt(e.p2), pt(e.p1));
    return { pt, rad, ctr, lineDir };
  };

  // implizite Bögen: Endpunkt 2 liegt auf demselben Radius
  for (const e of sk.entities) {
    if (e.type === 'arc') add(edeps(e), (g) => dist(g.pt(e.c), g.pt(e.p2)) - dist(g.pt(e.c), g.pt(e.p1)));
  }

  const isCurve = (e) => e && (e.type === 'circle' || e.type === 'arc');
  const val = (c) => {
    const v = c.expr != null ? tryEvaluate(c.expr, scope, c.value) : c.value;
    return Number.isFinite(v) ? v : c.value;
  };

  for (const c of sk.constraints) {
    const E1 = ents[c.e1], E2 = ents[c.e2], E = ents[c.e];
    switch (c.type) {
      case 'coincident':
        add([...pdeps(c.p), ...pdeps(c.q)], (g) => g.pt(c.p).x - g.pt(c.q).x);
        add([...pdeps(c.p), ...pdeps(c.q)], (g) => g.pt(c.p).y - g.pt(c.q).y);
        break;
      case 'onCurve':
        if (!E) break;
        if (E.type === 'line') add([...pdeps(c.p), ...edeps(E)], (g) => { const d = g.lineDir(E); return cross(d, sub(g.pt(c.p), g.pt(E.p1))) / (len(d) || 1); });
        else add([...pdeps(c.p), ...edeps(E)], (g) => dist(g.pt(c.p), g.ctr(E)) - g.rad(E));
        break;
      case 'horizontal':
        if (E) add(edeps(E), (g) => g.pt(E.p2).y - g.pt(E.p1).y);
        else if (c.p && c.q) add([...pdeps(c.p), ...pdeps(c.q)], (g) => g.pt(c.q).y - g.pt(c.p).y);
        break;
      case 'vertical':
        if (E) add(edeps(E), (g) => g.pt(E.p2).x - g.pt(E.p1).x);
        else if (c.p && c.q) add([...pdeps(c.p), ...pdeps(c.q)], (g) => g.pt(c.q).x - g.pt(c.p).x);
        break;
      case 'parallel':
        add([...edeps(E1), ...edeps(E2)], (g) => { const a = g.lineDir(E1), b = g.lineDir(E2); return cross(a, b) / ((len(a) * len(b)) || 1); });
        break;
      case 'perpendicular':
        add([...edeps(E1), ...edeps(E2)], (g) => { const a = g.lineDir(E1), b = g.lineDir(E2); return dot(a, b) / ((len(a) * len(b)) || 1); });
        break;
      case 'collinear':
        add([...edeps(E1), ...edeps(E2)], (g) => { const a = g.lineDir(E1), b = g.lineDir(E2); return cross(a, b) / ((len(a) * len(b)) || 1); });
        add([...edeps(E1), ...edeps(E2)], (g) => { const a = g.lineDir(E1); return cross(a, sub(g.pt(E2.p1), g.pt(E1.p1))) / (len(a) || 1); });
        break;
      case 'equal':
        if (isCurve(E1) && isCurve(E2)) add([...edeps(E1), ...edeps(E2)], (g) => g.rad(E1) - g.rad(E2));
        else if (E1?.type === 'line' && E2?.type === 'line') add([...edeps(E1), ...edeps(E2)], (g) => len(g.lineDir(E1)) - len(g.lineDir(E2)));
        break;
      case 'tangent': {
        if (!E1 || !E2) break;
        const L = E1.type === 'line' ? E1 : E2.type === 'line' ? E2 : null;
        if (L) {
          const K = L === E1 ? E2 : E1;
          add([...edeps(L), ...edeps(K)], (g) => { const d = g.lineDir(L); return Math.abs(cross(d, sub(g.ctr(K), g.pt(L.p1)))) / (len(d) || 1) - g.rad(K); });
        } else if (c.internal) add([...edeps(E1), ...edeps(E2)], (g) => dist(g.ctr(E1), g.ctr(E2)) - Math.abs(g.rad(E1) - g.rad(E2)));
        else add([...edeps(E1), ...edeps(E2)], (g) => dist(g.ctr(E1), g.ctr(E2)) - (g.rad(E1) + g.rad(E2)));
        break;
      }
      case 'concentric':
        add([...edeps(E1), ...edeps(E2)], (g) => g.ctr(E1).x - g.ctr(E2).x);
        add([...edeps(E1), ...edeps(E2)], (g) => g.ctr(E1).y - g.ctr(E2).y);
        break;
      case 'midpoint':
        add([...pdeps(c.p), ...edeps(E)], (g) => g.pt(c.p).x - (g.pt(E.p1).x + g.pt(E.p2).x) / 2);
        add([...pdeps(c.p), ...edeps(E)], (g) => g.pt(c.p).y - (g.pt(E.p1).y + g.pt(E.p2).y) / 2);
        break;
      case 'symmetric':
        add([...pdeps(c.p), ...pdeps(c.q), ...edeps(E)], (g) => {
          const a = g.pt(c.p), b = g.pt(c.q), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, d = g.lineDir(E);
          return cross(d, sub(m, g.pt(E.p1))) / (len(d) || 1);
        });
        add([...pdeps(c.p), ...pdeps(c.q), ...edeps(E)], (g) => { const d = g.lineDir(E); return dot(d, sub(g.pt(c.q), g.pt(c.p))) / (len(d) || 1); });
        break;
      case 'distance':
        add([...pdeps(c.p), ...pdeps(c.q)], (g) => dist(g.pt(c.p), g.pt(c.q)) - val(c));
        break;
      case 'hdistance':
        add([...pdeps(c.p), ...pdeps(c.q)], (g) => Math.abs(g.pt(c.q).x - g.pt(c.p).x) - val(c));
        break;
      case 'vdistance':
        add([...pdeps(c.p), ...pdeps(c.q)], (g) => Math.abs(g.pt(c.q).y - g.pt(c.p).y) - val(c));
        break;
      case 'length':
        if (E) add(edeps(E), (g) => len(g.lineDir(E)) - val(c));
        break;
      case 'radius':
        if (E) add(edeps(E), (g) => g.rad(E) - val(c));
        break;
      case 'diameter':
        if (E) add(edeps(E), (g) => 2 * g.rad(E) - val(c));
        break;
      case 'angle':
        add([...edeps(E1), ...edeps(E2)], (g) => {
          const a = g.lineDir(E1), b = g.lineDir(E2);
          let ang = Math.abs(Math.atan2(cross(a, b), dot(a, b)));
          if (c.supp) ang = Math.PI - ang;
          return ang - (val(c) * Math.PI) / 180;
        });
        break;
      case 'ptLineDist':
        add([...pdeps(c.p), ...edeps(E)], (g) => { const d = g.lineDir(E); return Math.abs(cross(d, sub(g.pt(c.p), g.pt(E.p1)))) / (len(d) || 1) - val(c); });
        break;
      default:
        break;
    }
  }
  for (const eq of eqs) eq.deps = eq.deps.filter((i) => i !== undefined);
  return { vars, index, x0, eqs, mk };
}

function solveLinear(A, b) {
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[piv][i])) piv = k;
    if (Math.abs(A[piv][i]) < 1e-14) continue;
    [A[i], A[piv]] = [A[piv], A[i]];
    [b[i], b[piv]] = [b[piv], b[i]];
    for (let k = i + 1; k < n; k++) {
      const f = A[k][i] / A[i][i];
      if (!f) continue;
      for (let j = i; j < n; j++) A[k][j] -= f * A[i][j];
      b[k] -= f * b[i];
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    if (Math.abs(A[i][i]) < 1e-14) { x[i] = 0; continue; }
    let s = b[i];
    for (let j = i + 1; j < n; j++) s -= A[i][j] * x[j];
    x[i] = s / A[i][i];
  }
  return x;
}

function numericRank(J, nCols) {
  const M = J.map((r) => r.slice());
  let rank = 0;
  const rows = M.length;
  for (let col = 0; col < nCols && rank < rows; col++) {
    let piv = rank;
    for (let k = rank + 1; k < rows; k++) if (Math.abs(M[k][col]) > Math.abs(M[piv][col])) piv = k;
    if (Math.abs(M[piv][col]) < 1e-7) continue;
    [M[rank], M[piv]] = [M[piv], M[rank]];
    for (let k = rank + 1; k < rows; k++) {
      const f = M[k][col] / M[rank][col];
      if (f) for (let j = col; j < nCols; j++) M[k][j] -= f * M[rank][j];
    }
    rank++;
  }
  return rank;
}

/**
 * Löst die Skizze in-place.
 * opts.drag: { ids: [pointId], targets: [{x,y}] } – gezogene Punkte werden bevorzugt festgehalten.
 */
export function solveSketch(sk, scope = {}, opts = {}) {
  const sys = buildSystem(sk, scope);
  const { vars, index, eqs, mk } = sys;
  const X = sys.x0.slice();
  const W = new Array(vars.length).fill(1);
  if (opts.drag) {
    opts.drag.ids.forEach((pid, k) => {
      const ix = index[pid + '.x'];
      if (ix === undefined) return;
      X[ix] = opts.drag.targets[k].x;
      X[ix + 1] = opts.drag.targets[k].y;
      W[ix] = W[ix + 1] = 1e4;
    });
  }
  const m = eqs.length, n = vars.length;
  const residuals = (Xv) => { const g = mk(Xv); return eqs.map((eq) => eq.f(g)); };
  const norm = (r) => Math.sqrt(r.reduce((s, v) => s + v * v, 0));
  let r = residuals(X);
  let err = norm(r);
  let J = null;
  const jac = () => {
    const Jm = Array.from({ length: m }, () => new Array(n).fill(0));
    const h = 1e-7;
    eqs.forEach((eq, i) => {
      for (const j of eq.deps) {
        const old = X[j];
        X[j] = old + h; const fp = eq.f(mk(X));
        X[j] = old - h; const fm = eq.f(mk(X));
        X[j] = old;
        Jm[i][j] = (fp - fm) / (2 * h);
      }
    });
    return Jm;
  };
  let iter = 0;
  for (; iter < 60 && m > 0 && err > 1e-10; iter++) {
    J = jac();
    const A = Array.from({ length: m }, () => new Array(m).fill(0));
    for (let i = 0; i < m; i++) {
      for (let k = i; k < m; k++) {
        let s = 0;
        const Ji = J[i], Jk = J[k];
        for (const j of eqs[i].deps) s += (Ji[j] * Jk[j]) / W[j];
        A[i][k] = A[k][i] = s;
      }
      A[i][i] += 1e-10;
    }
    const y = solveLinear(A, r.slice());
    const dx = new Array(n).fill(0);
    for (let i = 0; i < m; i++) for (const j of eqs[i].deps) dx[j] -= (J[i][j] * y[i]) / W[j];
    let step = 1, improved = false;
    for (let ls = 0; ls < 12; ls++) {
      const Xn = X.map((v, j) => v + step * dx[j]);
      const rn = residuals(Xn);
      const en = norm(rn);
      if (en < err || ls === 11) {
        for (let j = 0; j < n; j++) X[j] = Xn[j];
        r = rn; improved = en < err; err = en;
        break;
      }
      step /= 2;
    }
    if (!improved && err > 1e-6) break;
  }
  // Freiheitsgrade
  let dof = n;
  if (m > 0) dof = n - numericRank(J || jac(), n);
  // Rückschreiben
  vars.forEach((v, j) => {
    if (v.kind === 'r') entById(sk, v.id).r = Math.abs(X[j]);
    else sk.points[v.id][v.kind] = X[j];
  });
  return { ok: err < 1e-6, error: err, dof, iterations: iter };
}

// ---------- Profil-/Regionen-Erkennung ----------

function segPoints(seg, P, density = 64) {
  if (seg.kind === 'line') return [seg.a];
  // Bogen (in Durchlaufrichtung)
  const c = seg.c, r = seg.r;
  const n = Math.max(3, Math.ceil((density * Math.abs(seg.sweep)) / TAU));
  const out = [];
  for (let i = 0; i < n; i++) out.push(arcPoint(c, r, seg.start + (seg.sweep * i) / n));
  return out;
}

function polyArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j].x * poly[i].y - poly[i].x * poly[j].y);
  return a / 2;
}

export function pointInPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function interiorSample(outer, holes) {
  const all = [outer, ...holes];
  let minY = Infinity, maxY = -Infinity;
  for (const q of outer) { minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y); }
  let best = null, bestW = -1;
  for (const f of [0.5, 0.37, 0.63, 0.25, 0.75, 0.13, 0.87, 0.06, 0.94]) {
    const y = minY + (maxY - minY) * f;
    const xs = [];
    for (const poly of all) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i], b = poly[j];
        if ((a.y > y) !== (b.y > y)) xs.push(((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x);
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const w = xs[i + 1] - xs[i];
      if (w > bestW) { bestW = w; best = { x: (xs[i] + xs[i + 1]) / 2, y }; }
    }
    if (bestW > (maxY - minY) * 0.2) break;
  }
  return best || outer[0];
}

/**
 * Findet geschlossene Regionen der Skizze (ohne Konstruktionsgeometrie).
 * Rückgabe: [{ outer: Loop, holes: [Loop], area, sample:{x,y}, poly, holePolys }]
 * Loop = { segs: [{kind:'line',a,b} | {kind:'arc',a,b,mid,c,r,start,sweep} | {kind:'circle',c,r}] , poly }
 */
export function findRegions(sk) {
  const P = sk.points;
  const ents = sk.entities.filter((e) => !e.cons && !e.axis && (e.type === 'line' || e.type === 'arc' || e.type === 'circle'));
  const loops = []; // {segs, poly, area, comp}
  const compOuter = []; // pro Komponente die äußere Begrenzung

  // Kreise sind eigene Komponenten
  let compId = 0;
  for (const e of ents.filter((x) => x.type === 'circle')) {
    if (!(e.r > 1e-9)) continue;
    const c = P[e.c];
    const seg = { kind: 'circle', c: { x: c.x, y: c.y }, r: e.r };
    const poly = [];
    for (let i = 0; i < 96; i++) poly.push(arcPoint(c, e.r, (i / 96) * TAU));
    const lp = { segs: [seg], poly, area: Math.PI * e.r * e.r, comp: compId };
    loops.push(lp);
    compOuter.push({ comp: compId, poly, loop: lp });
    compId++;
  }

  // Graph aus Linien und Bögen
  let edges = ents.filter((e) => e.type !== 'circle').map((e) => ({ e, u: e.p1, v: e.p2 })).filter((x) => x.u !== x.v);
  // offene Enden entfernen (iterativ)
  for (;;) {
    const deg = {};
    for (const ed of edges) { deg[ed.u] = (deg[ed.u] || 0) + 1; deg[ed.v] = (deg[ed.v] || 0) + 1; }
    const next = edges.filter((ed) => deg[ed.u] > 1 && deg[ed.v] > 1);
    if (next.length === edges.length) break;
    edges = next;
  }
  // Halbkanten mit Abgangswinkel
  const out = {};
  const half = [];
  const probe = (ed, fromU) => {
    // Richtung zu einem Punkt kurz hinter dem Startknoten
    const e = ed.e;
    if (e.type === 'line') {
      const a = fromU ? P[ed.u] : P[ed.v], b = fromU ? P[ed.v] : P[ed.u];
      return Math.atan2(b.y - a.y, b.x - a.x);
    }
    const c = P[e.c];
    const { r, a1, sweep } = arcInfo(c, P[e.p1], P[e.p2]);
    const t = Math.min(0.02, 0.25) * sweep;
    const startPt = fromU ? P[e.p1] : P[e.p2];
    const q = fromU ? arcPoint(c, r, a1 + t) : arcPoint(c, r, a1 + sweep - t);
    return Math.atan2(q.y - startPt.y, q.x - startPt.x);
  };
  edges.forEach((ed, i) => {
    const h1 = { from: ed.u, to: ed.v, edge: i, fwd: true, ang: probe(ed, true) };
    const h2 = { from: ed.v, to: ed.u, edge: i, fwd: false, ang: probe(ed, false) };
    h1.twin = h2; h2.twin = h1;
    half.push(h1, h2);
    (out[ed.u] ||= []).push(h1);
    (out[ed.v] ||= []).push(h2);
  });
  for (const k in out) out[k].sort((a, b) => a.ang - b.ang);
  // Komponenten (Union-Find)
  const parent = {};
  const find = (a) => (parent[a] === undefined || parent[a] === a ? (parent[a] = a) : (parent[a] = find(parent[a])));
  for (const ed of edges) parent[find(ed.u)] = find(ed.v);
  const compOf = {};
  const visited = new Set();
  for (const h of half) {
    if (visited.has(h)) continue;
    const cycle = [];
    let cur = h, guard = 0;
    while (!visited.has(cur) && guard++ < 10000) {
      visited.add(cur);
      cycle.push(cur);
      const lst = out[cur.to];
      const idx = lst.indexOf(cur.twin);
      cur = lst[(idx - 1 + lst.length) % lst.length];
    }
    // Segmente aufbauen
    const segs = cycle.map((hh) => {
      const ed = edges[hh.edge], e = ed.e;
      const a = P[hh.from], b = P[hh.to];
      if (e.type === 'line') return { kind: 'line', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
      const c = P[e.c];
      const { r, a1, sweep } = arcInfo(c, P[e.p1], P[e.p2]);
      const mid = arcPoint(c, r, a1 + sweep / 2);
      return hh.fwd
        ? { kind: 'arc', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, mid, c: { x: c.x, y: c.y }, r, start: a1, sweep }
        : { kind: 'arc', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, mid, c: { x: c.x, y: c.y }, r, start: a1 + sweep, sweep: -sweep };
    });
    const poly = [];
    for (const s of segs) poly.push(...segPoints(s, P));
    const area = polyArea(poly);
    const key = find(cycle[0].from);
    if (compOf[key] === undefined) compOf[key] = compId++;
    const comp = compOf[key];
    if (area > 1e-9) loops.push({ segs, poly, area, comp });
    else if (area < -1e-9) compOuter.push({ comp, poly: poly.slice().reverse(), loop: { segs: reverseSegs(segs), poly: poly.slice().reverse(), area: -area, comp } });
  }

  // Löcher zuordnen: jede Komponente wird Loch der kleinsten umschließenden Region einer anderen Komponente
  const bounded = loops;
  const holesOf = new Map(bounded.map((l) => [l, []]));
  for (const co of compOuter) {
    const sample = co.poly[0];
    const probeP = co.loop.segs[0].kind === 'circle'
      ? { x: co.loop.segs[0].c.x + co.loop.segs[0].r, y: co.loop.segs[0].c.y }
      : sample;
    let best = null;
    for (const l of bounded) {
      if (l.comp === co.comp) continue;
      if (l.area <= co.loop.area) continue;
      if (pointInPoly(probeP, l.poly) && pointInPoly(centroidish(co.poly), l.poly)) {
        if (!best || l.area < best.area) best = l;
      }
    }
    if (best) holesOf.get(best).push(co.loop);
  }
  return bounded.map((l) => {
    const holes = holesOf.get(l);
    const holePolys = holes.map((h) => h.poly);
    const area = l.area - holes.reduce((s, h) => s + h.area, 0);
    return { outer: l, holes, area, poly: l.poly, holePolys, sample: interiorSample(l.poly, holePolys) };
  });
}

function centroidish(poly) {
  let x = 0, y = 0;
  for (const p of poly) { x += p.x; y += p.y; }
  return { x: x / poly.length, y: y / poly.length };
}

function reverseSegs(segs) {
  return segs.slice().reverse().map((s) => {
    if (s.kind === 'line') return { kind: 'line', a: s.b, b: s.a };
    if (s.kind === 'arc') return { ...s, a: s.b, b: s.a, start: s.start + s.sweep, sweep: -s.sweep };
    return s;
  });
}

// Region anhand eines gespeicherten Innenpunkts wiederfinden
export function regionAt(regions, p) {
  let best = null;
  for (const r of regions) {
    if (!pointInPoly(p, r.poly)) continue;
    if (r.holePolys.some((h) => pointInPoly(p, h))) continue;
    if (!best || r.area < best.area) best = r;
  }
  return best;
}

// Verkettete offene Kurve (für Sweep-Pfade): sammelt Segmente ausgehend von einer Entität
export function chainFrom(sk, startId) {
  const P = sk.points;
  const pool = sk.entities.filter((e) => !e.axis && (e.type === 'line' || e.type === 'arc'));
  const start = pool.find((e) => e.id === startId);
  if (!start) return [];
  const used = new Set([start.id]);
  const chain = [{ e: start, fwd: true }];
  const ends = (e) => [e.p1, e.p2];
  // vorwärts
  let tail = start.p2;
  for (;;) {
    const nx = pool.find((e) => !used.has(e.id) && ends(e).includes(tail));
    if (!nx) break;
    used.add(nx.id);
    const fwd = nx.p1 === tail;
    chain.push({ e: nx, fwd });
    tail = fwd ? nx.p2 : nx.p1;
  }
  let head = start.p1;
  for (;;) {
    const nx = pool.find((e) => !used.has(e.id) && ends(e).includes(head));
    if (!nx) break;
    used.add(nx.id);
    const fwd = nx.p2 === head;
    chain.unshift({ e: nx, fwd });
    head = fwd ? nx.p1 : nx.p2;
  }
  return chain.map(({ e, fwd }) => {
    const a = fwd ? P[e.p1] : P[e.p2], b = fwd ? P[e.p2] : P[e.p1];
    if (e.type === 'line') return { kind: 'line', a: { ...a }, b: { ...b } };
    const c = P[e.c];
    const { r, a1, sweep } = arcInfo(c, P[e.p1], P[e.p2]);
    return { kind: 'arc', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, mid: arcPoint(c, r, a1 + sweep / 2) };
  });
}

// Skizze vollständig lösen (wird vom Worker vor dem Profilaufbau aufgerufen)
export function prepareSketch(data, scope) {
  const sk = JSON.parse(JSON.stringify(data));
  if (sk.constraints.length) solveSketch(sk, scope);
  return sk;
}
