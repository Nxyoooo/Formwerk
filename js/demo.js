// Beispielmodell: parametrischer Lagerbock (zeigt Skizze, Extrusion, Abrundung, Bohrungen, Fase, Rippen, Parameter).

import { newSketchData } from './sketch-core.js';

function centeredRect(wExpr, dExpr, w, d) {
  const sk = newSketchData();
  const P = sk.points;
  Object.assign(P, { a: { x: -w / 2, y: -d / 2 }, b: { x: w / 2, y: -d / 2 }, c: { x: w / 2, y: d / 2 }, e: { x: -w / 2, y: d / 2 } });
  sk.entities.push(
    { id: 'l1', type: 'line', p1: 'a', p2: 'b' }, { id: 'l2', type: 'line', p1: 'b', p2: 'c' },
    { id: 'l3', type: 'line', p1: 'c', p2: 'e' }, { id: 'l4', type: 'line', p1: 'e', p2: 'a' },
    { id: 'd1', type: 'line', p1: 'a', p2: 'c', cons: true },
  );
  sk.constraints.push(
    { id: 'k1', type: 'horizontal', e: 'l1' }, { id: 'k2', type: 'horizontal', e: 'l3' },
    { id: 'k3', type: 'vertical', e: 'l2' }, { id: 'k4', type: 'vertical', e: 'l4' },
    { id: 'k5', type: 'midpoint', p: 'o', e: 'd1' },
    { id: 'k6', type: 'length', e: 'l1', expr: wExpr, value: w, pos: { x: 0, y: -d / 2 - 12 } },
    { id: 'k7', type: 'length', e: 'l2', expr: dExpr, value: d, pos: { x: w / 2 + 12, y: 0 } },
  );
  sk.nextId = 20;
  return sk;
}

function ribSketch() {
  const sk = newSketchData();
  const P = sk.points;
  Object.assign(P, {
    a: { x: 14, y: 8 }, b: { x: 36, y: 8 }, c: { x: 14, y: 30 },
    d: { x: -14, y: 8 }, e: { x: -36, y: 8 }, f: { x: -14, y: 30 },
  });
  sk.entities.push(
    { id: 'l1', type: 'line', p1: 'a', p2: 'b' }, { id: 'l2', type: 'line', p1: 'b', p2: 'c' }, { id: 'l3', type: 'line', p1: 'c', p2: 'a' },
    { id: 'l4', type: 'line', p1: 'e', p2: 'd' }, { id: 'l5', type: 'line', p1: 'd', p2: 'f' }, { id: 'l6', type: 'line', p1: 'f', p2: 'e' },
  );
  sk.constraints.push(
    { id: 'k1', type: 'horizontal', e: 'l1' }, { id: 'k2', type: 'vertical', e: 'l3' },
    { id: 'k3', type: 'horizontal', e: 'l4' }, { id: 'k4', type: 'vertical', e: 'l5' },
    { id: 'k5', type: 'symmetric', p: 'a', q: 'd', e: 'Y' }, { id: 'k6', type: 'symmetric', p: 'c', q: 'f', e: 'Y' },
    { id: 'k7', type: 'symmetric', p: 'b', q: 'e', e: 'Y' },
    { id: 'k8', type: 'length', e: 'l1', expr: '22', value: 22, pos: { x: 25, y: 3 } },
    { id: 'k9', type: 'length', e: 'l3', expr: '22', value: 22, pos: { x: 8, y: 19 } },
    { id: 'k10', type: 'vdistance', p: 'o', q: 'a', expr: 'dicke', value: 8, pos: { x: 44, y: 4 } },
    { id: 'k11', type: 'hdistance', p: 'o', q: 'a', expr: 'nabe_d / 2 - 1', value: 14, pos: { x: 7, y: -6 } },
  );
  sk.nextId = 20;
  return sk;
}

export function demoDocument() {
  const ref = (body, center, normal) => ({ kind: 'face', body, center, normal, type: 'PLANE' });
  return {
    version: 1,
    name: 'Lagerbock',
    params: [
      { name: 'breite', expr: '80 mm', comment: 'Plattenbreite' },
      { name: 'tiefe', expr: '50 mm', comment: 'Plattentiefe' },
      { name: 'dicke', expr: '8 mm', comment: 'Plattendicke' },
      { name: 'nabe_d', expr: '30 mm', comment: 'Nabendurchmesser' },
      { name: 'nabe_h', expr: '35 mm', comment: 'Nabenhöhe' },
      { name: 'welle', expr: '12 mm', comment: 'Wellendurchmesser' },
    ],
    features: [
      { id: 'f1', type: 'sketch', name: 'Grundplatte', hidden: true, p: { plane: { kind: 'std', name: 'XY' }, data: centeredRect('breite', 'tiefe', 80, 50) } },
      { id: 'f2', type: 'extrude', name: 'Platte', p: { profiles: [{ sketch: 'f1', pt: { x: 1, y: 1 } }], extent: 'dist', distance: 'dicke', distance2: '5', taper: '0', flip: false, op: 'new' } },
      { id: 'f3', type: 'fillet', name: 'Ecken abrunden', p: { edges: [[-40, -25], [40, -25], [40, 25], [-40, 25]].map(([x, y]) => ({ body: 'f2', mid: [x, y, 4], type: 'LINE' })), radius: '6' } },
      { id: 'f4', type: 'cylinder', name: 'Nabe', p: { r: 'nabe_d / 2', h: 'nabe_h', x: '0', y: '0', z: '0', axis: 'Z', op: 'join' } },
      { id: 'f5', type: 'sketch', name: 'Rippen', hidden: true, p: { plane: { kind: 'std', name: 'XZ' }, data: ribSketch() } },
      { id: 'f6', type: 'extrude', name: 'Rippen', p: { profiles: [{ sketch: 'f5', pt: { x: 20, y: 12 } }, { sketch: 'f5', pt: { x: -20, y: 12 } }], extent: 'sym', distance: '6', distance2: '5', taper: '0', flip: false, op: 'join' } },
      { id: 'f7', type: 'hole', name: 'Wellenbohrung', p: { face: ref('f2', [0, 0, 35], [0, 0, 1]), points: [[0, 0, 35]], kind: 'simple', diameter: 'welle', through: true, depth: '10', tipAngle: '118', cbDiameter: '9', cbDepth: '3', csAngle: '90' } },
      { id: 'f8', type: 'hole', name: 'Befestigungsbohrungen', p: { face: ref('f2', [0, 0, 8], [0, 0, 1]), points: [[-30, -16, 8], [30, -16, 8], [30, 16, 8], [-30, 16, 8]], kind: 'cbore', diameter: '6.6', through: true, depth: '10', tipAngle: '118', cbDiameter: '11', cbDepth: '3', csAngle: '90' } },
      { id: 'f9', type: 'chamfer', name: 'Fase Nabe', p: { edges: [{ body: 'f2', mid: [-15, 0, 35], type: 'CIRCLE' }, { body: 'f2', mid: [-6, 0, 35], type: 'CIRCLE' }], radius: '1' } },
    ],
    rollIndex: null,
    bodyMeta: { f2: { name: 'Lagerbock', material: 'aluminium', visible: true } },
    nextFid: 10,
    bodyCounter: 1,
  };
}
