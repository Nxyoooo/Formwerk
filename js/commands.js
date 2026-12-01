// Befehls-/Feature-Definitionen: Dialogfelder, Standardwerte, Zuordnung von Auswahl zu Parametern.

export const OPS = [['new', 'Neuer Körper'], ['join', 'Verbinden'], ['cut', 'Ausschneiden'], ['intersect', 'Schnittmenge']];
export const AXES = [['X', 'X-Achse'], ['Y', 'Y-Achse'], ['Z', 'Z-Achse']];
const STD_PLANES = [['XY', 'XY-Ebene'], ['XZ', 'XZ-Ebene'], ['YZ', 'YZ-Ebene']];

// Auswahl → gespeicherte Referenz
export const toRef = {
  profile: (it) => ({ sketch: it.sketch, pt: it.sample }),
  face: (it) => ({ kind: 'face', body: it.body, center: it.center, normal: it.normal, type: it.type }),
  edge: (it) => ({ body: it.body, mid: it.mid, type: it.type }),
  body: (it) => it.body,
  sketchEnt: (it) => ({ sketch: it.sketch, entity: it.entity }),
  plane: (it) => (it.kind === 'plane' ? it.ref : { kind: 'face', body: it.body, center: it.center, normal: it.normal, type: it.type }),
};

const pos3 = (label = 'Position') => [
  { key: 'x', kind: 'expr', label: `${label} X`, unit: 'mm' },
  { key: 'y', kind: 'expr', label: `${label} Y`, unit: 'mm' },
  { key: 'z', kind: 'expr', label: `${label} Z`, unit: 'mm' },
];

export const COMMANDS = {
  sketch: { label: 'Skizze', icon: 'sketch', group: 'create' },
  extrude: {
    label: 'Extrusion', icon: 'extrude', key: 'E',
    fields: [
      { key: 'profiles', kind: 'select', label: 'Profile', filter: ['profile'], multi: true, ref: 'profile' },
      { key: 'extent', kind: 'choice', label: 'Umfang', options: [['dist', 'Abstand'], ['sym', 'Symmetrisch'], ['two', 'Zwei Seiten'], ['all', 'Durch alle']] },
      { key: 'distance', kind: 'expr', label: 'Abstand', unit: 'mm', show: (p) => p.extent !== 'all', drag: true },
      { key: 'distance2', kind: 'expr', label: 'Abstand Seite 2', unit: 'mm', show: (p) => p.extent === 'two' },
      { key: 'taper', kind: 'expr', label: 'Verjüngungswinkel', unit: '°', show: (p) => p.extent === 'dist' },
      { key: 'flip', kind: 'check', label: 'Richtung umkehren', show: (p) => p.extent !== 'sym' },
      { key: 'op', kind: 'choice', label: 'Vorgang', options: OPS },
    ],
    defaults: () => ({ profiles: [], extent: 'dist', distance: '10', distance2: '5', taper: '0', flip: false, op: 'new' }),
  },
  revolve: {
    label: 'Drehung', icon: 'revolve',
    fields: [
      { key: 'profiles', kind: 'select', label: 'Profile', filter: ['profile'], multi: true, ref: 'profile' },
      { key: 'axisKind', kind: 'choice', label: 'Achse', options: [['line', 'Skizzenlinie'], ['X', 'Welt X'], ['Y', 'Welt Y'], ['Z', 'Welt Z'], ['sx', 'Skizze X'], ['sy', 'Skizze Y']] },
      { key: 'axisLine', kind: 'select', label: 'Achslinie', filter: ['sketchEnt'], multi: false, ref: 'sketchEnt', show: (p) => p.axisKind === 'line' },
      { key: 'angle', kind: 'expr', label: 'Winkel', unit: '°' },
      { key: 'op', kind: 'choice', label: 'Vorgang', options: OPS },
    ],
    defaults: () => ({ profiles: [], axisKind: 'sy', axisLine: null, angle: '360', op: 'new' }),
    toFeature: (p) => {
      const axis = p.axisKind === 'line' ? (p.axisLine ? { kind: 'line', sketch: p.axisLine.sketch, entity: p.axisLine.entity } : null)
        : ['X', 'Y', 'Z'].includes(p.axisKind) ? { kind: 'world', name: p.axisKind }
          : { kind: 'sketch', name: p.axisKind === 'sx' ? 'X' : 'Y' };
      return { ...p, axis };
    },
  },
  loft: {
    label: 'Erhebung (Loft)', short: 'Loft', icon: 'loft',
    fields: [
      { key: 'sections', kind: 'select', label: 'Profile (in Reihenfolge)', filter: ['profile'], multi: true, ref: 'profile' },
      { key: 'ruled', kind: 'check', label: 'Gerade Übergänge' },
      { key: 'op', kind: 'choice', label: 'Vorgang', options: OPS },
    ],
    defaults: () => ({ sections: [], ruled: false, op: 'new' }),
  },
  sweep: {
    label: 'Sweep', icon: 'sweep',
    fields: [
      { key: 'profile', kind: 'select', label: 'Profil', filter: ['profile'], multi: false, ref: 'profile' },
      { key: 'path', kind: 'select', label: 'Pfad (Skizzenkurve)', filter: ['sketchEnt'], multi: false, ref: 'sketchEnt' },
      { key: 'op', kind: 'choice', label: 'Vorgang', options: OPS },
    ],
    defaults: () => ({ profile: null, path: null, op: 'new' }),
  },
  hole: {
    label: 'Bohrung', icon: 'hole', key: 'H',
    fields: [
      { key: 'face', kind: 'select', label: 'Fläche', filter: ['face'], multi: false, ref: 'face', planar: true },
      { key: 'points', kind: 'points', label: 'Positionen (auf Fläche klicken)' },
      { key: 'kind', kind: 'choice', label: 'Bohrungstyp', options: [['simple', 'Einfach'], ['cbore', 'Senkung (zylindrisch)'], ['csink', 'Senkung (kegelig)']] },
      { key: 'diameter', kind: 'expr', label: 'Durchmesser', unit: 'mm' },
      { key: 'through', kind: 'check', label: 'Durchgehend' },
      { key: 'depth', kind: 'expr', label: 'Tiefe', unit: 'mm', show: (p) => !p.through },
      { key: 'tipAngle', kind: 'expr', label: 'Spitzenwinkel', unit: '°', show: (p) => !p.through },
      { key: 'cbDiameter', kind: 'expr', label: 'Senkungs-Ø', unit: 'mm', show: (p) => p.kind !== 'simple' },
      { key: 'cbDepth', kind: 'expr', label: 'Senkungstiefe', unit: 'mm', show: (p) => p.kind === 'cbore' },
      { key: 'csAngle', kind: 'expr', label: 'Senkwinkel', unit: '°', show: (p) => p.kind === 'csink' },
    ],
    defaults: () => ({ face: null, points: [], kind: 'simple', diameter: '5', through: false, depth: '10', tipAngle: '118', cbDiameter: '9', cbDepth: '3', csAngle: '90' }),
  },
  box: {
    label: 'Quader', icon: 'box',
    fields: [
      { key: 'w', kind: 'expr', label: 'Breite (X)', unit: 'mm' }, { key: 'd', kind: 'expr', label: 'Tiefe (Y)', unit: 'mm' }, { key: 'h', kind: 'expr', label: 'Höhe', unit: 'mm' },
      ...pos3('Basis-Mitte'), { key: 'axis', kind: 'choice', label: 'Richtung', options: AXES }, { key: 'op', kind: 'choice', label: 'Vorgang', options: OPS },
    ],
    defaults: () => ({ w: '40', d: '30', h: '20', x: '0', y: '0', z: '0', axis: 'Z', op: 'new' }),
  },
  cylinder: {
    label: 'Zylinder', icon: 'cylinder',
    fields: [
      { key: 'r', kind: 'expr', label: 'Radius', unit: 'mm' }, { key: 'h', kind: 'expr', label: 'Höhe', unit: 'mm' },
      ...pos3('Basis-Mitte'), { key: 'axis', kind: 'choice', label: 'Achse', options: AXES }, { key: 'op', kind: 'choice', label: 'Vorgang', options: OPS },
    ],
    defaults: () => ({ r: '10', h: '25', x: '0', y: '0', z: '0', axis: 'Z', op: 'new' }),
  },
  sphere: {
    label: 'Kugel', icon: 'sphere',
    fields: [{ key: 'r', kind: 'expr', label: 'Radius', unit: 'mm' }, ...pos3('Mittelpunkt'), { key: 'op', kind: 'choice', label: 'Vorgang', options: OPS }],
    defaults: () => ({ r: '15', x: '0', y: '0', z: '0', op: 'new' }),
  },
  torus: {
    label: 'Torus', icon: 'torus',
    fields: [
      { key: 'R', kind: 'expr', label: 'Hauptradius', unit: 'mm' }, { key: 'r', kind: 'expr', label: 'Rohrradius', unit: 'mm' },
      ...pos3('Mittelpunkt'), { key: 'axis', kind: 'choice', label: 'Achse', options: AXES }, { key: 'op', kind: 'choice', label: 'Vorgang', options: OPS },
    ],
    defaults: () => ({ R: '20', r: '5', x: '0', y: '0', z: '0', axis: 'Z', op: 'new' }),
  },
  cone: {
    label: 'Kegel', icon: 'cone',
    fields: [
      { key: 'r', kind: 'expr', label: 'Grundradius', unit: 'mm' }, { key: 'r2', kind: 'expr', label: 'Spitzenradius', unit: 'mm' }, { key: 'h', kind: 'expr', label: 'Höhe', unit: 'mm' },
      ...pos3('Basis-Mitte'), { key: 'axis', kind: 'choice', label: 'Achse', options: AXES }, { key: 'op', kind: 'choice', label: 'Vorgang', options: OPS },
    ],
    defaults: () => ({ r: '15', r2: '0', h: '30', x: '0', y: '0', z: '0', axis: 'Z', op: 'new' }),
  },
  coil: {
    label: 'Feder/Spirale', short: 'Feder', icon: 'coil',
    fields: [
      { key: 'R', kind: 'expr', label: 'Radius', unit: 'mm' }, { key: 'pitch', kind: 'expr', label: 'Steigung', unit: 'mm' },
      { key: 'turns', kind: 'expr', label: 'Windungen', unit: '' }, { key: 'r', kind: 'expr', label: 'Drahtradius', unit: 'mm' },
      ...pos3('Basis-Mitte'), { key: 'axis', kind: 'choice', label: 'Achse', options: AXES }, { key: 'op', kind: 'choice', label: 'Vorgang', options: OPS },
    ],
    defaults: () => ({ R: '10', pitch: '5', turns: '5', r: '1', x: '0', y: '0', z: '0', axis: 'Z', op: 'new' }),
  },
  pushpull: {
    label: 'Drücken/Ziehen', short: 'Drücken/ Ziehen', icon: 'pushpull', key: 'Q',
    fields: [
      { key: 'face', kind: 'select', label: 'Fläche', filter: ['face'], multi: false, ref: 'face', planar: true },
      { key: 'distance', kind: 'expr', label: 'Abstand (negativ = abtragen)', unit: 'mm' },
    ],
    defaults: () => ({ face: null, distance: '5' }),
  },
  fillet: {
    label: 'Abrunden', icon: 'fillet', key: 'F',
    fields: [
      { key: 'edges', kind: 'select', label: 'Kanten', filter: ['edge'], multi: true, ref: 'edge' },
      { key: 'radius', kind: 'expr', label: 'Radius', unit: 'mm' },
    ],
    defaults: () => ({ edges: [], radius: '2' }),
  },
  chamfer: {
    label: 'Fase', icon: 'chamfer',
    fields: [
      { key: 'edges', kind: 'select', label: 'Kanten', filter: ['edge'], multi: true, ref: 'edge' },
      { key: 'radius', kind: 'expr', label: 'Abstand', unit: 'mm' },
    ],
    defaults: () => ({ edges: [], radius: '1' }),
  },
  shell: {
    label: 'Wandstärke (Schale)', short: 'Schale', icon: 'shell',
    fields: [
      { key: 'faces', kind: 'select', label: 'Zu entfernende Flächen', filter: ['face'], multi: true, ref: 'face' },
      { key: 'thickness', kind: 'expr', label: 'Wandstärke', unit: 'mm' },
      { key: 'outside', kind: 'check', label: 'Nach außen' },
    ],
    defaults: () => ({ faces: [], thickness: '2', outside: false }),
  },
  pattern: {
    label: 'Muster', icon: 'pattern',
    fields: [
      { key: 'bodies', kind: 'select', label: 'Körper', filter: ['body'], multi: true, ref: 'body' },
      { key: 'kind', kind: 'choice', label: 'Art', options: [['rect', 'Rechteckig'], ['circ', 'Kreisförmig']] },
      { key: 'dir1', kind: 'choice', label: 'Richtung 1', options: AXES, show: (p) => p.kind === 'rect' },
      { key: 'n1', kind: 'expr', label: 'Anzahl 1', unit: '', show: (p) => p.kind === 'rect' },
      { key: 's1', kind: 'expr', label: 'Abstand 1', unit: 'mm', show: (p) => p.kind === 'rect' },
      { key: 'dir2', kind: 'choice', label: 'Richtung 2', options: AXES, show: (p) => p.kind === 'rect' },
      { key: 'n2', kind: 'expr', label: 'Anzahl 2', unit: '', show: (p) => p.kind === 'rect' },
      { key: 's2', kind: 'expr', label: 'Abstand 2', unit: 'mm', show: (p) => p.kind === 'rect' },
      { key: 'axis', kind: 'choice', label: 'Drehachse', options: AXES, show: (p) => p.kind === 'circ' },
      { key: 'cx', kind: 'expr', label: 'Achspunkt X', unit: 'mm', show: (p) => p.kind === 'circ' },
      { key: 'cy', kind: 'expr', label: 'Achspunkt Y', unit: 'mm', show: (p) => p.kind === 'circ' },
      { key: 'cz', kind: 'expr', label: 'Achspunkt Z', unit: 'mm', show: (p) => p.kind === 'circ' },
      { key: 'count', kind: 'expr', label: 'Anzahl', unit: '', show: (p) => p.kind === 'circ' },
      { key: 'angle', kind: 'expr', label: 'Gesamtwinkel', unit: '°', show: (p) => p.kind === 'circ' },
      { key: 'merge', kind: 'check', label: 'Mit Original vereinigen' },
    ],
    defaults: () => ({ bodies: [], kind: 'rect', dir1: 'X', n1: '3', s1: '20', dir2: 'Y', n2: '1', s2: '20', axis: 'Z', cx: '0', cy: '0', cz: '0', count: '6', angle: '360', merge: false }),
  },
  mirror: {
    label: 'Spiegeln', icon: 'mirror',
    fields: [
      { key: 'bodies', kind: 'select', label: 'Körper', filter: ['body'], multi: true, ref: 'body' },
      { key: 'plane', kind: 'plane', label: 'Spiegelebene' },
      { key: 'merge', kind: 'check', label: 'Mit Original vereinigen' },
    ],
    defaults: () => ({ bodies: [], plane: { kind: 'std', name: 'YZ' }, merge: false }),
  },
  move: {
    label: 'Verschieben/Kopieren', short: 'Verschieben', icon: 'move', key: 'M',
    fields: [
      { key: 'bodies', kind: 'select', label: 'Körper', filter: ['body'], multi: true, ref: 'body' },
      { key: 'tx', kind: 'expr', label: 'Verschiebung X', unit: 'mm', drag: true },
      { key: 'ty', kind: 'expr', label: 'Verschiebung Y', unit: 'mm', drag: true },
      { key: 'tz', kind: 'expr', label: 'Verschiebung Z', unit: 'mm', drag: true },
      { key: 'axis', kind: 'choice', label: 'Drehachse', options: AXES },
      { key: 'angle', kind: 'expr', label: 'Drehwinkel', unit: '°' },
      { key: 'cx', kind: 'expr', label: 'Drehpunkt X', unit: 'mm' },
      { key: 'cy', kind: 'expr', label: 'Drehpunkt Y', unit: 'mm' },
      { key: 'cz', kind: 'expr', label: 'Drehpunkt Z', unit: 'mm' },
      { key: 'copy', kind: 'check', label: 'Kopie erstellen' },
    ],
    defaults: () => ({ bodies: [], tx: '0', ty: '0', tz: '0', axis: 'Z', angle: '0', cx: '0', cy: '0', cz: '0', copy: false }),
  },
  scale: {
    label: 'Skalieren', icon: 'scale',
    fields: [
      { key: 'bodies', kind: 'select', label: 'Körper', filter: ['body'], multi: true, ref: 'body' },
      { key: 'factor', kind: 'expr', label: 'Faktor', unit: '' },
      { key: 'cx', kind: 'expr', label: 'Bezugspunkt X', unit: 'mm' },
      { key: 'cy', kind: 'expr', label: 'Bezugspunkt Y', unit: 'mm' },
      { key: 'cz', kind: 'expr', label: 'Bezugspunkt Z', unit: 'mm' },
    ],
    defaults: () => ({ bodies: [], factor: '2', cx: '0', cy: '0', cz: '0' }),
  },
  combine: {
    label: 'Kombinieren', icon: 'combine',
    fields: [
      { key: 'target', kind: 'select', label: 'Zielkörper', filter: ['body'], multi: false, ref: 'body' },
      { key: 'tools', kind: 'select', label: 'Werkzeugkörper', filter: ['body'], multi: true, ref: 'body' },
      { key: 'op', kind: 'choice', label: 'Vorgang', options: [['join', 'Verbinden'], ['cut', 'Ausschneiden'], ['intersect', 'Schnittmenge']] },
      { key: 'keep', kind: 'check', label: 'Werkzeuge behalten' },
    ],
    defaults: () => ({ target: null, tools: [], op: 'join', keep: false }),
  },
  split: {
    label: 'Körper teilen', short: 'Teilen', icon: 'split',
    fields: [
      { key: 'body', kind: 'select', label: 'Körper', filter: ['body'], multi: false, ref: 'body' },
      { key: 'plane', kind: 'plane', label: 'Trennebene' },
    ],
    defaults: () => ({ body: null, plane: { kind: 'std', name: 'XY' } }),
  },
  remove: {
    label: 'Entfernen', icon: 'remove',
    fields: [{ key: 'bodies', kind: 'select', label: 'Körper', filter: ['body'], multi: true, ref: 'body' }],
    defaults: () => ({ bodies: [] }),
  },
  cplane: {
    label: 'Versatzebene', short: 'Versatz- ebene', icon: 'plane',
    fields: [
      { key: 'base', kind: 'plane', label: 'Bezugsebene' },
      { key: 'offset', kind: 'expr', label: 'Abstand', unit: 'mm', drag: true },
      { key: 'angle', kind: 'expr', label: 'Neigung (um X der Ebene)', unit: '°' },
    ],
    defaults: () => ({ base: { kind: 'std', name: 'XY' }, offset: '20', angle: '0' }),
  },
};

export const STD_PLANE_OPTIONS = STD_PLANES;

export const MATERIALS = {
  steel: { name: 'Stahl', density: 7.85, color: '#9aa3ad' },
  stainless: { name: 'Edelstahl', density: 8.0, color: '#c3c9cf' },
  aluminium: { name: 'Aluminium', density: 2.70, color: '#d4d8dd' },
  brass: { name: 'Messing', density: 8.5, color: '#d6b25e' },
  copper: { name: 'Kupfer', density: 8.96, color: '#c77b4f' },
  titanium: { name: 'Titan', density: 4.51, color: '#8d8f94' },
  abs: { name: 'ABS-Kunststoff', density: 1.04, color: '#e9e4d8' },
  pla: { name: 'PLA (3D-Druck)', density: 1.24, color: '#5b9bd5' },
  petg: { name: 'PETG', density: 1.27, color: '#7fc8a9' },
  nylon: { name: 'Nylon (PA)', density: 1.14, color: '#f1efe8' },
  oak: { name: 'Holz (Eiche)', density: 0.75, color: '#b08850' },
  glass: { name: 'Glas', density: 2.5, color: '#bfe3f0' },
  rubber: { name: 'Gummi', density: 1.1, color: '#2e3135' },
  concrete: { name: 'Beton', density: 2.4, color: '#a5a29b' },
};

export const FEATURE_LABELS = {
  sketch: 'Skizze', import: 'Import', ...Object.fromEntries(Object.entries(COMMANDS).map(([k, v]) => [k, v.label])),
};
