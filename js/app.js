// Formwerk CAD – Hauptanwendung: Dokumentmodell, Zeitleiste, Browser, Befehle, Dateien.

import { Viewport, THREE } from './viewport.js';
import { Kernel } from './kernel.js';
import { Sketcher, SKETCH_TOOLS } from './sketcher.js';
import { COMMANDS, toRef, MATERIALS, FEATURE_LABELS, STD_PLANE_OPTIONS } from './commands.js';
import { newSketchData, pointInPoly } from './sketch-core.js';
import { evaluateParams, tryEvaluate, isValidName, fmt } from './expr.js';
import { icon } from './icons.js';
import { demoDocument } from './demo.js';

const STORE_KEY = 'formwerk-cad-doc';
const $ = (sel, root = document) => root.querySelector(sel);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
};
const clone = (o) => JSON.parse(JSON.stringify(o));
const STD_FRAMES = {
  XY: { o: [0, 0, 0], x: [1, 0, 0], n: [0, 0, 1] },
  XZ: { o: [0, 0, 0], x: [1, 0, 0], n: [0, -1, 0] },
  YZ: { o: [0, 0, 0], x: [0, 1, 0], n: [1, 0, 0] },
};

export function newDocument() {
  return { version: 1, name: 'Unbenannt', params: [], features: [], rollIndex: null, bodyMeta: {}, nextFid: 1, bodyCounter: 0 };
}

class App {
  constructor() {
    this.doc = this.loadStored() || newDocument();
    this.history = [];
    this.future = [];
    this.result = null;
    this.mode = 'model';
    this.cmd = null;
    this.selection = [];
    this.hover = null;
    this.selFilter = 'geom';
    this.showOrigin = false;
    this.dirty = false;
    this.buildUI();
    this.viewport = new Viewport($('#viewport'));
    this.sketcher = new Sketcher(this);
    this.wireViewport();
    this.kernel = new Kernel();
    this.setBusy(true, 'Geometrie-Kernel wird geladen …');
    this.kernel.ready.then(() => {
      this.setBusy(false);
      this.status('Bereit. Tipp: „Skizze erstellen“ (S) oder ein Grundkörper zum Starten.');
      this.requestBuild().then(() => this.viewport.fitAll(new THREE.Vector3(0.75, -1, 0.7)));
    }).catch((e) => {
      this.setBusy(false);
      this.status('Kernel konnte nicht geladen werden: ' + e.message, 'error');
      this.toast('OpenCascade-Kernel konnte nicht geladen werden. Bitte über einen Webserver öffnen.', 'error', 8000);
    });
    this.renderAll();
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('beforeunload', () => this.saveStored());
  }

  // ---------- Persistenz ----------
  loadStored() {
    try { const s = localStorage.getItem(STORE_KEY); return s ? JSON.parse(s) : null; } catch { return null; }
  }
  saveStored() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.doc)); } catch { /* Speicher voll */ }
  }

  pushHistory(label) {
    this.history.push({ label, doc: this.lastSnapshot ?? JSON.stringify(this.doc) });
    if (this.history.length > 200) this.history.shift();
    this.future = [];
    this.lastSnapshot = JSON.stringify(this.doc);
    this.dirty = true;
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => this.saveStored(), 400);
    this.renderTopbar();
  }

  snapshotBase() { this.lastSnapshot = JSON.stringify(this.doc); }

  undo() {
    const h1 = this.history.pop();
    if (!h1) return this.toast('Nichts rückgängig zu machen');
    this.future.push({ label: h1.label, doc: JSON.stringify(this.doc) });
    this.restore(h1.doc);
    this.toast(`Rückgängig: ${h1.label}`);
  }

  redo() {
    const f = this.future.pop();
    if (!f) return this.toast('Nichts wiederherzustellen');
    this.history.push({ label: f.label, doc: JSON.stringify(this.doc) });
    this.restore(f.doc);
    this.toast(`Wiederhergestellt: ${f.label}`);
  }

  restore(json) {
    this.doc = JSON.parse(json);
    this.lastSnapshot = json;
    if (this.mode === 'sketch') {
      const f = this.feature(this.sketchFid);
      if (f) this.sketcher.reload(f.p.data);
      else this.finishSketch(true);
    }
    if (this.cmd) this.closeCommand(false);
    this.saveStored();
    this.renderAll();
    this.requestBuild();
  }

  // ---------- Dokument-Helfer ----------
  feature(id) { return this.doc.features.find((f) => f.id === id); }
  featureIndex(id) { return this.doc.features.findIndex((f) => f.id === id); }
  activeCount() { return this.doc.rollIndex == null ? this.doc.features.length : Math.min(this.doc.rollIndex, this.doc.features.length); }
  paramScope() {
    const key = JSON.stringify(this.doc.params);
    if (key !== this._scopeKey) { this._scopeKey = key; this._scope = evaluateParams(this.doc.params).scope; }
    return this._scope;
  }

  newFeatureId() { return `f${this.doc.nextFid++}`; }

  defaultName(type) {
    const n = this.doc.features.filter((f) => f.type === type).length + 1;
    return `${FEATURE_LABELS[type] || type} ${n}`;
  }

  insertFeature(f) {
    const at = this.activeCount();
    this.doc.features.splice(at, 0, f);
    if (this.doc.rollIndex != null) this.doc.rollIndex = at + 1;
    return at;
  }

  bodyMeta(id) {
    if (!this.doc.bodyMeta[id]) {
      this.doc.bodyCounter = (this.doc.bodyCounter || 0) + 1;
      this.doc.bodyMeta[id] = { name: `Körper ${this.doc.bodyCounter}`, material: 'steel', visible: true };
    }
    return this.doc.bodyMeta[id];
  }

  bodyColor(id) {
    const m = this.bodyMeta(id);
    return m.color || MATERIALS[m.material]?.color || '#b9c1cc';
  }

  // ---------- Kernel-Aufbau ----------
  buildRequest() {
    const n = this.activeCount();
    if (this.mode === 'sketch') return { upto: this.featureIndex(this.sketchFid) + 1, excludeSketch: this.sketchFid };
    if (this.cmd && this.cmd.type !== 'sketchPick' && !this.cmd.inspect) {
      const idx = this.cmd.editId ? this.featureIndex(this.cmd.editId) : n;
      return { upto: idx, preview: this.previewFeature() };
    }
    return { upto: n };
  }

  previewFeature() {
    const c = this.cmd;
    if (!c || !c.def) return null;
    const p = c.def.toFeature ? c.def.toFeature(clone(c.params)) : clone(c.params);
    return { id: c.editId || '__preview', type: c.type, p };
  }

  requestBuild() {
    this.buildWanted = true;
    if (this.buildPromise) return this.buildPromise;
    this.buildPromise = (async () => {
      try {
        await this.kernel.ready;
        while (this.buildWanted) {
          this.buildWanted = false;
          const req = this.buildRequest();
          this.setBusy(true);
          try {
            const res = await this.kernel.call('build', { doc: { params: this.doc.params, features: this.doc.features }, upto: req.upto, preview: req.preview });
            if (!this.buildWanted) this.applyResult(res, req);
          } catch (e) {
            this.status('Fehler beim Aufbau: ' + e.message, 'error');
          }
        }
      } finally {
        this.setBusy(false);
        this.buildPromise = null;
      }
    })();
    return this.buildPromise;
  }

  applyResult(res, req) {
    this.result = res;
    this.lastReq = req;
    // Körper
    const meta = {};
    for (const b of res.bodies) {
      const m = this.bodyMeta(b.id);
      meta[b.id] = { color: this.bodyColor(b.id), visible: m.visible !== false && !(this.isolated && this.isolated !== b.id), opacity: this.mode === 'sketch' ? 0.55 : 1 };
    }
    this.viewport.setBodies(res.bodies, meta);
    // Skizzen
    const list = [];
    for (const [id, s] of Object.entries(res.sketches)) {
      if (id === req.excludeSketch) continue;
      const f = this.feature(id);
      list.push({ id, ...s, visible: f ? !f.hidden : true });
    }
    this.viewport.setSketches(list);
    this.updatePlanes();
    // Vorschau
    if (this.cmd && !this.cmd.inspect) {
      this.viewport.setPreview(res.preview && !res.preview.error ? res.preview : null);
      this.cmd.error = res.preview?.error || null;
      this.updateDialogError();
      if (this.cmd.needItems) { this.cmd.needItems = false; this.rebuildCmdItems(); }
    } else this.viewport.setPreview(null);
    // Skizziermodus starten
    if (this.mode === 'sketch' && !this.sketcher.active) {
      const s = res.sketches[this.sketchFid];
      const err = res.errors[this.sketchFid];
      if (!s) {
        this.toast('Skizzenebene nicht verfügbar: ' + (err || 'unbekannt'), 'error');
        this.finishSketch(true);
        return;
      }
      this.sketcher.start(this.sketchFid, this.feature(this.sketchFid).p.data, s.frame);
      this.viewport.lookAtFrame(s.frame);
    } else if (this.mode === 'sketch' && res.sketches[this.sketchFid]) {
      this.sketcher.setFrame(res.sketches[this.sketchFid].frame);
    }
    this.refreshProfilesVisibility();
    this.updateHighlight();
    this.renderBrowser();
    this.renderTimeline();
    const errs = Object.keys(res.errors || {}).filter((id) => this.feature(id));
    if (errs.length && this.mode === 'model' && !this.cmd) this.status(`${errs.length} Feature(s) mit Fehlern – rot markiert in der Zeitleiste.`, 'warn');
  }

  refreshProfilesVisibility() {
    const want = !!(this.cmd && this.cmd.activeField && this.cmd.def?.fields?.find((f) => f.key === this.cmd.activeField)?.filter?.includes('profile'));
    this.viewport.showProfiles(want);
  }

  updatePlanes() {
    const planes = [];
    const pickPlane = this.cmd && (this.cmd.type === 'sketchPick' || this.cmd.planeField);
    if (this.showOrigin || pickPlane) {
      const size = Math.max(40, this.viewport.camDistance() * 0.25);
      for (const [name, fr] of Object.entries(STD_FRAMES)) planes.push({ frame: fr, ref: { kind: 'std', name }, label: name + '-Ebene', std: true, size });
    }
    if (this.result) {
      for (const [id, fr] of Object.entries(this.result.cplanes || {})) {
        const f = this.feature(id);
        if (f && f.hidden && !pickPlane) continue;
        planes.push({ frame: fr, ref: { kind: 'cplane', id }, label: f?.name || id, size: 50 });
      }
    }
    this.viewport.setPlanes(planes);
  }

  // ---------- UI-Aufbau ----------
  buildUI() {
    const root = $('#app');
    root.innerHTML = '';
    this.el = {};
    const top = h('header', { class: 'topbar' });
    this.el.top = top;
    const ribbon = h('nav', { class: 'ribbon' });
    this.el.ribbon = ribbon;
    const main = h('main', { class: 'workspace' });
    const browser = h('aside', { class: 'browser' });
    this.el.browser = browser;
    const vpWrap = h('section', { class: 'vp-wrap' });
    const vp = h('div', { id: 'viewport', class: 'viewport' });
    vpWrap.append(vp);
    this.el.navbar = h('div', { class: 'navbar' });
    vpWrap.append(this.el.navbar);
    this.el.dialog = h('div', { class: 'dialog-host' });
    vpWrap.append(this.el.dialog);
    this.el.palette = h('div', { class: 'sk-palette', style: { display: 'none' } });
    vpWrap.append(this.el.palette);
    this.el.empty = h('div', { class: 'empty-hint' });
    vpWrap.append(this.el.empty);
    main.append(browser, vpWrap);
    const timeline = h('footer', { class: 'timeline' });
    this.el.timeline = timeline;
    const statusbar = h('div', { class: 'statusbar' });
    this.el.status = h('span', { class: 'st-msg' });
    this.el.busy = h('span', { class: 'st-busy' });
    this.el.dof = h('span', { class: 'st-dof' });
    statusbar.append(this.el.status, this.el.dof, this.el.busy);
    this.el.toasts = h('div', { class: 'toasts' });
    this.el.menu = h('div', { class: 'ctx-menu', style: { display: 'none' } });
    root.append(top, ribbon, main, timeline, statusbar, this.el.toasts, this.el.menu);
    document.addEventListener('pointerdown', (e) => { if (!this.el.menu.contains(e.target)) this.hideMenu(); });
    this.el.fileInput = h('input', { type: 'file', style: { display: 'none' } });
    root.append(this.el.fileInput);
  }

  renderAll() {
    this.renderTopbar();
    this.renderRibbon();
    this.renderNavbar();
    this.renderBrowser();
    this.renderTimeline();
  }

  renderTopbar() {
    const t = this.el.top;
    t.innerHTML = '';
    const brand = h('div', { class: 'brand', html: `${icon('cube', 18)}<b>Formwerk</b><span>CAD</span>` });
    const file = h('button', { class: 'tb-btn', onclick: (e) => this.fileMenu(e.currentTarget) }, 'Datei ▾');
    const undo = h('button', { class: 'tb-icon', title: 'Rückgängig (Strg+Z)', html: icon('undo', 18), onclick: () => this.undo(), disabled: !this.history.length });
    const redo = h('button', { class: 'tb-icon', title: 'Wiederholen (Strg+Y)', html: icon('redo', 18), onclick: () => this.redo(), disabled: !this.future.length });
    const save = h('button', { class: 'tb-icon', title: 'Projekt speichern (Strg+S)', html: icon('save', 18), onclick: () => this.saveFile() });
    const name = h('input', { class: 'doc-name', value: this.doc.name, title: 'Dokumentname', onchange: (e) => { this.doc.name = e.target.value || 'Unbenannt'; this.pushHistory('Umbenennen'); } });
    const help = h('button', { class: 'tb-icon', title: 'Hilfe & Tastenkürzel', html: icon('help', 18), onclick: () => this.showHelp() });
    t.append(brand, file, undo, redo, save, h('div', { class: 'tb-sep' }), name, h('div', { class: 'tb-flex' }), help);
  }

  rbtn(id, label, ic, onclick, opts = {}) {
    const b = h('button', { class: 'rb' + (opts.big ? ' big' : '') + (opts.active ? ' active' : '') + (opts.accent ? ' accent' : ''), title: (opts.title || label) + (opts.key ? ` (${opts.key})` : ''), onclick, 'data-id': id },
      h('span', { class: 'rb-ic', html: opts.glyph ? `<span class="glyph">${opts.glyph}</span>` : icon(ic, opts.big ? 26 : 20) }),
      h('span', { class: 'rb-lbl' }, label));
    return b;
  }

  rgroupGrid(title, btns) {
    return h('div', { class: 'rgroup' }, h('div', { class: 'rg-grid' }, ...btns), h('div', { class: 'rg-title' }, title));
  }

  rgroup(title, ...btns) {
    return h('div', { class: 'rgroup' }, h('div', { class: 'rg-btns' }, ...btns), h('div', { class: 'rg-title' }, title));
  }

  renderRibbon() {
    const r = this.el.ribbon;
    r.innerHTML = '';
    if (this.mode === 'sketch') {
      const sk = this.sketcher;
      const SHORT = { rect2: 'Rechteck 2P', rectc: 'Rechteck Mitte', circle: 'Kreis', circle3: 'Kreis 3P', arc3: 'Bogen 3P', arcc: 'Bogen Mitte', fillet: 'Abrunden', dim: 'Maß', project: 'Projizieren' };
      const t = (id, ic, key, glyph) => this.rbtn(id, SHORT[id] || SKETCH_TOOLS[id], ic, () => { sk.setTool(id); this.renderRibbon(); }, { active: sk.tool === id, key, glyph, title: SKETCH_TOOLS[id] });
      r.append(
        h('div', { class: 'tab-label sketch' }, 'SKIZZE'),
        this.rgroup('Erstellen', t('line', 'line', 'L'), t('rect2', 'rect2', 'R'), t('rectc', 'rectc'), t('circle', 'circle', 'C'), t('circle3', 'circle3'), t('arc3', 'arc3', 'A'), t('arcc', 'arcc'), t('polygon', 'polygon', 'P'), t('slot', 'slot'), t('point', 'point')),
        this.rgroup('Ändern', t('fillet', 'sfillet'), t('trim', 'trim', 'T'), t('offset', 'offset', 'O'), t('mirror', 'smirror'), t('project', 'project'),
          this.rbtn('cons', 'Konstruk- tion', 'construction', () => sk.toggleConstruction(), { key: 'X', title: 'Konstruktionslinie umschalten' })),
        this.rgroupGrid('Abhängigkeiten', [['coincident', '•'], ['horizontal', 'H'], ['vertical', 'V'], ['parallel', '∥'], ['perpendicular', '⊥'], ['tangent', 'T'],
          ['equal', '='], ['concentric', '◎'], ['midpoint', 'M'], ['collinear', '≡'], ['symmetric', '⋈'], ['fix', '⚓']].map(([id, g]) =>
          h('button', { class: 'rb-mini' + (sk.tool === id ? ' active' : ''), title: SKETCH_TOOLS[id], onclick: () => { sk.setTool(id); this.renderRibbon(); } }, g))),
        this.rgroup('Bemaßung', t('dim', 'dim', 'D')),
        this.rgroup('', this.rbtn('finish', 'Skizze beenden', 'finish', () => this.finishSketch(), { big: true, accent: true })),
      );
      return;
    }
    const c = (type, opts = {}) => {
      const def = COMMANDS[type];
      return this.rbtn(type, def.short || def.label, def.icon, () => this.startCommand(type), { key: def.key, ...opts, title: def.label, active: this.cmd?.type === type });
    };
    const prim = this.rbtn('prims', 'Grund- körper ▾', 'box', (e) => this.menuAt(e.currentTarget, ['box', 'cylinder', 'sphere', 'torus', 'cone', 'coil'].map((t) => ({ label: COMMANDS[t].label, icon: COMMANDS[t].icon, run: () => this.startCommand(t) }))));
    r.append(
      h('div', { class: 'tab-label' }, 'KONSTRUKTION'),
      this.rgroup('Erstellen',
        this.rbtn('sketch', 'Skizze erstellen', 'sketch', () => this.startSketchPick(), { big: true, key: 'S', active: this.cmd?.type === 'sketchPick' }),
        c('extrude'), c('revolve'), c('loft'), c('sweep'), c('hole'), prim, c('pattern'), c('mirror')),
      this.rgroup('Ändern', c('pushpull'), c('fillet'), c('chamfer'), c('shell'), c('combine'), c('split'), c('move'), c('scale'), c('remove'),
        this.rbtn('params', 'Parameter', 'params', () => this.showParams())),
      this.rgroup('Konstruktion', c('cplane')),
      this.rgroup('Prüfen',
        this.rbtn('measure', 'Messen', 'measure', () => this.startMeasure(), { key: 'I', active: this.cmd?.type === 'measure' }),
        this.rbtn('section', 'Querschnitt', 'section', () => this.startSection(), { active: this.cmd?.type === 'section' }),
        this.rbtn('propsb', 'Eigen- schaften', 'props', () => this.startProps(), { active: this.cmd?.type === 'props' })),
      this.rgroup('Einfügen', this.rbtn('import', 'Impor- tieren', 'import', () => this.importFile())),
    );
  }

  renderNavbar() {
    const n = this.el.navbar;
    n.innerHTML = '';
    const vp = this.viewport;
    const b = (ic, title, fn, active) => h('button', { class: 'nv' + (active ? ' active' : ''), title, html: icon(ic, 18), onclick: fn });
    n.append(
      b('home', 'Startansicht', () => vp?.setView('home')),
      b('fit', 'Alles einpassen (F6)', () => vp?.fitAll()),
      b('orbit', 'Orbit (Rechte Maustaste / Umschalt+Mitte)', () => { vp.navMode = vp.navMode === 'orbit' ? null : 'orbit'; this.renderNavbar(); }, vp?.navMode === 'orbit'),
      b('pan', 'Schwenken (Mittlere Maustaste)', () => { vp.navMode = vp.navMode === 'pan' ? null : 'pan'; this.renderNavbar(); }, vp?.navMode === 'pan'),
      h('span', { class: 'nv-sep' }),
      b(vp?.useOrtho ? 'ortho' : 'persp', vp?.useOrtho ? 'Orthografisch (umschalten)' : 'Perspektive (umschalten)', () => { vp.setProjection(!vp.useOrtho); this.renderNavbar(); }),
      b('display', 'Darstellung', (e) => this.menuAt(e.currentTarget, [
        ['shadedEdges', 'Schattiert mit Kanten'], ['shaded', 'Schattiert'], ['wireframe', 'Drahtmodell'], ['xray', 'Röntgen (transparent)'],
      ].map(([m, l]) => ({ label: l, checked: vp.displayMode === m, run: () => vp.setDisplayMode(m) })), 'up')),
      b('grid', 'Raster ein/aus', () => { vp.gGrid.visible = !vp.gGrid.visible; vp.redraw(); this.renderNavbar(); }, vp?.gGrid.visible),
      b('plane', 'Ursprungsebenen anzeigen', () => { this.showOrigin = !this.showOrigin; this.updatePlanes(); this.renderNavbar(); }, this.showOrigin),
      b('camera', 'Bildschirmfoto speichern (PNG)', () => this.screenshot()),
      h('span', { class: 'nv-sep' }),
      b(this.selFilter === 'body' ? 'body' : 'cube', this.selFilter === 'body' ? 'Auswahlfilter: ganze Körper (klicken für Flächen/Kanten)' : 'Auswahlfilter: Flächen & Kanten (klicken für ganze Körper)', () => { this.selFilter = this.selFilter === 'body' ? 'geom' : 'body'; this.selection = []; this.updateHighlight(); this.renderNavbar(); }, this.selFilter === 'body'),
    );
  }

  // ---------- Browser ----------
  renderBrowser() {
    const b = this.el.browser;
    if (!b) return;
    b.innerHTML = '';
    b.append(h('div', { class: 'br-head' }, 'BROWSER'));
    const tree = h('div', { class: 'tree' });
    const folder = (label, ic, kids, open = true, extra) => {
      const d = h('details', { class: 'br-folder', open });
      d.append(h('summary', {}, h('span', { html: icon(ic, 15) }), h('span', { class: 'br-label' }, label), extra || ''));
      d.append(h('div', { class: 'br-kids' }, ...kids));
      return d;
    };
    const eye = (vis, fn) => h('button', { class: 'br-eye' + (vis ? '' : ' off'), title: vis ? 'Ausblenden' : 'Einblenden', html: icon(vis ? 'eye' : 'eyeoff', 14), onclick: (e) => { e.stopPropagation(); e.preventDefault(); fn(); } });
    // Ursprung
    tree.append(folder('Ursprung', 'folder', [
      h('div', { class: 'br-item' }, h('span', { html: icon('plane', 14) }), h('span', { class: 'br-label' }, 'XY / XZ / YZ'), eye(this.showOrigin, () => { this.showOrigin = !this.showOrigin; this.updatePlanes(); this.renderBrowser(); this.renderNavbar(); })),
    ], false));
    // Konstruktion
    const cps = this.doc.features.filter((f) => f.type === 'cplane');
    if (cps.length) tree.append(folder('Konstruktion', 'folder', cps.map((f) => this.featureRow(f, 'plane', eye))));
    // Skizzen
    const sks = this.doc.features.filter((f) => f.type === 'sketch');
    tree.append(folder(`Skizzen (${sks.length})`, 'folder', sks.map((f) => this.featureRow(f, 'sketch', eye))));
    // Körper
    const bodies = this.result?.bodies || [];
    tree.append(folder(`Körper (${bodies.length})`, 'folder', bodies.map((bd) => {
      const m = this.bodyMeta(bd.id);
      const sel = this.selection.some((s) => s.kind === 'body' && s.body === bd.id);
      const row = h('div', { class: 'br-item' + (sel ? ' sel' : ''), onclick: (e) => this.selectBody(bd.id, e.shiftKey || e.ctrlKey), oncontextmenu: (e) => { e.preventDefault(); this.bodyMenu(bd.id, e); }, ondblclick: () => this.renameBody(bd.id) },
        h('span', { class: 'swatch', style: { background: this.bodyColor(bd.id) } }),
        h('span', { class: 'br-label' }, m.name),
        h('span', { class: 'br-sub' }, MATERIALS[m.material]?.name || ''),
        eye(m.visible !== false, () => { m.visible = m.visible === false; this.pushHistory('Sichtbarkeit'); this.requestBuild(); }));
      return row;
    })));
    // Parameter
    tree.append(folder(`Parameter (${this.doc.params.length})`, 'params', [
      ...this.doc.params.map((p) => h('div', { class: 'br-item', ondblclick: () => this.showParams() }, h('span', { class: 'br-label mono' }, p.name), h('span', { class: 'br-sub mono' }, `${fmt(this.paramScope()[p.name], 3)}`))),
      h('button', { class: 'br-link', onclick: () => this.showParams() }, 'Parameter bearbeiten …'),
    ], false));
    b.append(tree);
  }

  featureRow(f, ic, eye) {
    const err = this.result?.errors?.[f.id];
    const row = h('div', { class: 'br-item' + (err ? ' err' : '') + (this.mode === 'sketch' && this.sketchFid === f.id ? ' sel' : ''), title: err || '', ondblclick: () => this.editFeature(f.id), oncontextmenu: (e) => { e.preventDefault(); this.featureMenu(f.id, e); } },
      h('span', { html: icon(ic, 14) }), h('span', { class: 'br-label' }, f.name),
      eye(!f.hidden, () => { f.hidden = !f.hidden; this.pushHistory('Sichtbarkeit'); this.requestBuild(); }));
    return row;
  }

  // ---------- Zeitleiste ----------
  renderTimeline() {
    const t = this.el.timeline;
    if (!t) return;
    t.innerHTML = '';
    const ctrls = h('div', { class: 'tl-ctrls' },
      h('button', { class: 'tl-btn', title: 'Zum Anfang', onclick: () => this.setRoll(0) }, '⏮'),
      h('button', { class: 'tl-btn', title: 'Schritt zurück', onclick: () => this.setRoll(Math.max(0, this.activeCount() - 1)) }, '◀'),
      h('button', { class: 'tl-btn', title: 'Schritt vor', onclick: () => this.setRoll(this.activeCount() + 1) }, '▶'),
      h('button', { class: 'tl-btn', title: 'Zum Ende', onclick: () => this.setRoll(null) }, '⏭'));
    const track = h('div', { class: 'tl-track' });
    const n = this.activeCount();
    this.doc.features.forEach((f, i) => {
      if (i === n) track.append(this.markerEl());
      const err = this.result?.errors?.[f.id];
      const def = COMMANDS[f.type];
      const ic = f.type === 'sketch' ? 'sketch' : f.type === 'import' ? 'import' : def?.icon || 'cube';
      const editing = (this.cmd?.editId === f.id) || (this.mode === 'sketch' && this.sketchFid === f.id);
      const it = h('div', {
        class: 'tl-item' + (i >= n ? ' rolled' : '') + (f.suppressed ? ' supp' : '') + (err ? ' err' : '') + (editing ? ' editing' : ''),
        title: `${f.name}${err ? '\n⚠ ' + err : ''}${f.suppressed ? '\n(unterdrückt)' : ''}\nDoppelklick: bearbeiten · Rechtsklick: Optionen`,
        ondblclick: () => this.editFeature(f.id),
        oncontextmenu: (e) => { e.preventDefault(); this.featureMenu(f.id, e); },
        'data-idx': i,
      }, h('span', { html: icon(ic, 20) }), err ? h('span', { class: 'tl-warn', html: icon('warn', 11) }) : '');
      track.append(it);
    });
    if (n >= this.doc.features.length) track.append(this.markerEl());
    const info = h('div', { class: 'tl-info' }, `${this.doc.features.length} Features`);
    t.append(ctrls, track, info);
    track.scrollLeft = track.scrollWidth;
  }

  markerEl() {
    const m = h('div', { class: 'tl-marker', title: 'Zeitleisten-Markierung – ziehen, um zurückzurollen' });
    m.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const track = m.parentElement;
      m.setPointerCapture(e.pointerId);
      m.classList.add('drag');
      const move = (ev) => { m.style.transform = `translateX(${ev.clientX - e.clientX}px)`; };
      const up = (ev) => {
        m.removeEventListener('pointermove', move);
        m.removeEventListener('pointerup', up);
        const items = [...track.querySelectorAll('.tl-item')];
        let idx = items.length;
        for (let i = 0; i < items.length; i++) {
          const r = items[i].getBoundingClientRect();
          if (ev.clientX < r.left + r.width / 2) { idx = i; break; }
        }
        this.setRoll(idx >= this.doc.features.length ? null : idx);
      };
      m.addEventListener('pointermove', move);
      m.addEventListener('pointerup', up);
    });
    return m;
  }

  setRoll(idx) {
    if (this.mode === 'sketch') this.finishSketch();
    if (this.cmd) this.closeCommand(false);
    if (idx != null && idx >= this.doc.features.length) idx = null;
    this.doc.rollIndex = idx;
    this.pushHistory('Zeitleiste');
    this.renderTimeline();
    this.requestBuild();
  }

  // ---------- Feature-Aktionen ----------
  editFeature(id) {
    const f = this.feature(id);
    if (!f) return;
    if (this.mode === 'sketch') this.finishSketch();
    if (f.type === 'sketch') return this.enterSketch(id);
    if (f.type === 'import') return this.renameFeature(id);
    this.startCommand(f.type, { editId: id });
  }

  featureMenu(id, e) {
    const f = this.feature(id);
    const idx = this.featureIndex(id);
    this.menuAt({ x: e.clientX, y: e.clientY }, [
      { label: 'Bearbeiten', icon: 'edit', run: () => this.editFeature(id) },
      { label: 'Umbenennen', run: () => this.renameFeature(id) },
      { label: f.suppressed ? 'Aktivieren' : 'Unterdrücken', run: () => { f.suppressed = !f.suppressed; this.pushHistory('Unterdrücken'); this.requestBuild(); this.renderTimeline(); } },
      ...(f.type === 'sketch' || f.type === 'cplane' ? [{ label: f.hidden ? 'Einblenden' : 'Ausblenden', run: () => { f.hidden = !f.hidden; this.pushHistory('Sichtbarkeit'); this.requestBuild(); } }] : []),
      { label: 'Markierung hierher (zurückrollen)', run: () => this.setRoll(idx + 1) },
      ...(f.type === 'sketch' ? [{ label: 'Skizze als DXF exportieren', icon: 'export', run: () => this.exportSketchDXF(id) }] : []),
      '-',
      { label: 'Löschen', icon: 'remove', danger: true, run: () => this.deleteFeature(id) },
    ]);
  }

  renameFeature(id) {
    const f = this.feature(id);
    this.prompt('Neuer Name', f.name, (v) => { if (v.trim()) { f.name = v.trim(); this.pushHistory('Umbenennen'); this.renderAll(); } });
  }

  deleteFeature(id) {
    const idx = this.featureIndex(id);
    if (idx < 0) return;
    const f = this.doc.features[idx];
    const users = this.doc.features.filter((g) => JSON.stringify(g.p || {}).includes(`"${id}"`) && g.id !== id);
    this.doc.features.splice(idx, 1);
    if (this.doc.rollIndex != null && idx < this.doc.rollIndex) this.doc.rollIndex--;
    this.pushHistory(`${f.name} löschen`);
    if (users.length) this.toast(`${f.name} gelöscht – ${users.length} abhängige(s) Feature(s) betroffen. Strg+Z macht es rückgängig.`, 'warn', 5000);
    else this.toast(`${f.name} gelöscht`);
    this.renderAll();
    this.requestBuild();
  }

  // ---------- Körper-Aktionen ----------
  selectBody(id, add) {
    const it = { kind: 'body', body: id };
    if (this.cmd) return this.cmdPick(it);
    if (add) {
      const i = this.selection.findIndex((s) => s.kind === 'body' && s.body === id);
      if (i >= 0) this.selection.splice(i, 1); else this.selection.push(it);
    } else this.selection = [it];
    this.updateHighlight();
    this.renderBrowser();
  }

  renameBody(id) {
    const m = this.bodyMeta(id);
    this.prompt('Körpername', m.name, (v) => { if (v.trim()) { m.name = v.trim(); this.pushHistory('Körper umbenennen'); this.renderBrowser(); } });
  }

  bodyMenu(id, e) {
    const m = this.bodyMeta(id);
    this.menuAt({ x: e.clientX, y: e.clientY }, [
      { label: 'Umbenennen', run: () => this.renameBody(id) },
      { label: m.visible === false ? 'Einblenden' : 'Ausblenden', run: () => { m.visible = m.visible === false; this.pushHistory('Sichtbarkeit'); this.requestBuild(); } },
      { label: this.isolated === id ? 'Isolieren beenden' : 'Isolieren', run: () => { this.isolated = this.isolated === id ? null : id; this.requestBuild(); } },
      { label: 'Material …', icon: 'material', run: () => this.materialDialog(id) },
      { label: 'Eigenschaften', icon: 'props', run: () => this.startProps(id) },
      { label: 'Als STL exportieren', icon: 'export', run: () => this.exportKernel('stl', [id]) },
      { label: 'Als STEP exportieren', icon: 'export', run: () => this.exportKernel('step', [id]) },
      '-',
      { label: 'Entfernen (Feature)', icon: 'remove', danger: true, run: () => { this.selection = [{ kind: 'body', body: id }]; this.startCommand('remove'); } },
    ]);
  }

  materialDialog(id) {
    const m = this.bodyMeta(id);
    const list = h('div', { class: 'mat-grid' }, ...Object.entries(MATERIALS).map(([k, v]) => h('button', {
      class: 'mat' + (m.material === k ? ' sel' : ''),
      onclick: () => { m.material = k; delete m.color; this.pushHistory('Material'); this.requestBuild(); close(); },
    }, h('span', { class: 'swatch big', style: { background: v.color } }), h('span', {}, v.name), h('small', {}, `${v.density} g/cm³`))));
    const color = h('input', { type: 'color', value: this.bodyColor(id), oninput: (e) => { m.color = e.target.value; this.requestBuild(); }, onchange: () => this.pushHistory('Farbe') });
    const close = this.modal(`Material – ${m.name}`, h('div', {}, list, h('label', { class: 'row' }, 'Eigene Farbe: ', color)), [{ label: 'Schließen' }]);
  }

  // ---------- Viewport-Interaktion ----------
  wireViewport() {
    const vp = this.viewport;
    vp.on('pointerdown', (e) => {
      if (this.mode === 'sketch' && this.sketcher.active) { this.sketcher.onPointerDown(e); return; }
      const it = this.pickAt(e);
      if (this.cmd) { if (it) this.cmdPick(it, e); return; }
      if (!it) { this.selection = []; } else {
        const same = (s) => JSON.stringify(this.itemKey(s)) === JSON.stringify(this.itemKey(it));
        const i = this.selection.findIndex(same);
        if (e.shiftKey || e.ctrlKey) { if (i >= 0) this.selection.splice(i, 1); else this.selection.push(it); }
        else this.selection = i >= 0 && this.selection.length === 1 ? [] : [it];
      }
      this.updateHighlight();
      this.renderBrowser();
      this.describeSelection();
    });
    vp.on('pointermove', (e) => {
      if (this.mode === 'sketch' && this.sketcher.active) { this.sketcher.onPointerMove(e); return; }
      clearTimeout(this._hoverT);
      const ev = { clientX: e.clientX, clientY: e.clientY };
      this._hoverT = setTimeout(() => {
        const it = this.pickAt(ev);
        if (JSON.stringify(it && this.itemKey(it)) !== JSON.stringify(this.hover && this.itemKey(this.hover))) {
          this.hover = it;
          this.updateHighlight();
        }
      }, 12);
    });
    vp.on('pointerup', (e) => { if (this.mode === 'sketch') this.sketcher.onPointerUp(e); });
    vp.on('dblclick', (e) => {
      if (this.mode === 'sketch') return this.sketcher.onDblClick(e);
      const it = this.viewport.pick(e, new Set(['sketchEnt', 'profile', 'body']));
      if (!this.cmd && it && (it.kind === 'sketchEnt' || it.kind === 'profile')) this.enterSketch(it.sketch);
    });
    vp.on('pointerleave', () => { this.hover = null; this.updateHighlight(); });
    vp.on('contextmenu', (e) => {
      if (this.mode === 'sketch') {
        if (this.sketcher.onContext()) return;
        this.menuAt({ x: e.clientX, y: e.clientY }, [
          { label: 'Linie', icon: 'line', run: () => this.sketchTool('line') },
          { label: 'Rechteck', icon: 'rect2', run: () => this.sketchTool('rect2') },
          { label: 'Kreis', icon: 'circle', run: () => this.sketchTool('circle') },
          { label: 'Bemaßung', icon: 'dim', run: () => this.sketchTool('dim') },
          { label: 'Trimmen', icon: 'trim', run: () => this.sketchTool('trim') },
          '-',
          { label: 'Ansicht ausrichten', icon: 'lookat', run: () => this.viewport.lookAtFrame(this.sketcher.frame) },
          { label: 'Skizze beenden', icon: 'finish', run: () => this.finishSketch() },
        ]);
        return;
      }
      if (this.cmd) { this.menuAt({ x: e.clientX, y: e.clientY }, [{ label: 'OK', run: () => this.commitCommand() }, { label: 'Abbrechen', run: () => this.closeCommand(true) }]); return; }
      const it = this.viewport.pick(e, new Set(['face', 'edge', 'body']));
      const items = [];
      if (it && it.kind === 'face' && it.type === 'PLANE') items.push({ label: 'Skizze auf Fläche erstellen', icon: 'sketch', run: () => this.createSketchOn({ kind: 'face', body: it.body, center: it.center, normal: it.normal, type: it.type }) });
      if (it && it.kind === 'face' && it.type === 'PLANE') items.push({ label: 'Drücken/Ziehen', icon: 'pushpull', run: () => { this.selection = [it]; this.startCommand('pushpull'); } });
      if (it && it.kind === 'face' && it.type === 'PLANE') items.push({ label: 'Bohrung hier', icon: 'hole', run: () => { this.selection = [it]; this.startCommand('hole', { point: it.point }); } });
      if (it && it.kind === 'edge') items.push({ label: 'Abrunden', icon: 'fillet', run: () => { if (!this.selection.some((s) => s.kind === 'edge')) this.selection = [it]; this.startCommand('fillet'); } });
      if (it && it.kind === 'edge') items.push({ label: 'Fase', icon: 'chamfer', run: () => { if (!this.selection.some((s) => s.kind === 'edge')) this.selection = [it]; this.startCommand('chamfer'); } });
      if (it) {
        items.push('-');
        items.push({ label: 'Körper: Material …', icon: 'material', run: () => this.materialDialog(it.body) });
        items.push({ label: 'Körper: Eigenschaften', icon: 'props', run: () => this.startProps(it.body) });
        items.push({ label: 'Körper ausblenden', icon: 'eyeoff', run: () => { this.bodyMeta(it.body).visible = false; this.pushHistory('Sichtbarkeit'); this.requestBuild(); } });
      }
      items.push('-');
      items.push({ label: 'Skizze erstellen', icon: 'sketch', run: () => this.startSketchPick() });
      items.push({ label: 'Extrusion', icon: 'extrude', run: () => this.startCommand('extrude') });
      items.push({ label: 'Messen', icon: 'measure', run: () => this.startMeasure() });
      items.push({ label: 'Alles einpassen', icon: 'fit', run: () => this.viewport.fitAll() });
      if (this.history.length) items.push({ label: `Rückgängig: ${this.history[this.history.length - 1].label}`, icon: 'undo', run: () => this.undo() });
      this.menuAt({ x: e.clientX, y: e.clientY }, items);
    });
  }

  sketchTool(t) { this.sketcher.setTool(t); this.renderRibbon(); }
  onSketchToolChanged() { this.renderRibbon(); }

  currentFilter() {
    if (this.cmd) {
      if (this.cmd.type === 'sketchPick') return new Set(['plane', 'face']);
      if (this.cmd.filter) return new Set(this.cmd.filter);
      const fd = this.cmd.def?.fields?.find((f) => f.key === this.cmd.activeField);
      if (fd?.kind === 'points') return new Set(['face']);
      if (fd?.kind === 'plane') return new Set(['plane', 'face']);
      if (fd?.filter) return new Set(fd.filter);
      return new Set();
    }
    return this.selFilter === 'body' ? new Set(['body', 'profile', 'sketchEnt']) : new Set(['face', 'edge', 'profile', 'sketchEnt']);
  }

  pickAt(e) {
    if (!this.result) return null;
    const it = this.viewport.pick(e, this.currentFilter());
    if (!it) return null;
    // ebene Flächen erzwingen, wo nötig
    const needPlanar = this.cmd && (this.cmd.type === 'sketchPick' || this.activeFieldDef()?.planar || this.activeFieldDef()?.kind === 'plane');
    if (needPlanar && it.kind === 'face' && it.type !== 'PLANE') return null;
    return it;
  }

  activeFieldDef() { return this.cmd?.def?.fields?.find((f) => f.key === this.cmd.activeField); }

  itemKey(it) {
    if (!it) return null;
    switch (it.kind) {
      case 'face': case 'edge': return [it.kind, it.body, it.index];
      case 'body': return ['body', it.body];
      case 'profile': return ['profile', it.sketch, it.index];
      case 'sketchEnt': return ['sketchEnt', it.sketch, it.entity];
      case 'plane': return ['plane', JSON.stringify(it.ref)];
      case 'vertex': return ['vertex', it.point.map((v) => v.toFixed(4)).join(',')];
      default: return [it.kind];
    }
  }

  updateHighlight() {
    let sel = this.selection;
    if (this.cmd) {
      sel = [];
      for (const [k, arr] of Object.entries(this.cmd.items || {})) {
        void k;
        sel.push(...arr);
      }
    }
    this.viewport.setHighlight(this.hover, sel);
  }

  describeSelection() {
    const s = this.selection;
    if (!s.length) return this.status('');
    const it = s[s.length - 1];
    const names = { face: 'Fläche', edge: 'Kante', body: 'Körper', profile: 'Profil', sketchEnt: 'Skizzenelement' };
    let extra = '';
    if (it.kind === 'edge') extra = ` · Länge ${fmt(it.length, 3)} mm · Typ ${it.type}`;
    if (it.kind === 'face') extra = ` · Typ ${it.type}`;
    if (it.kind === 'body' || it.kind === 'face' || it.kind === 'edge') extra = ` · ${this.bodyMeta(it.body).name}` + extra;
    this.status(`${s.length} ausgewählt: ${names[it.kind] || it.kind}${extra}`);
  }

  // ---------- Skizzen ----------
  startSketchPick() {
    if (this.mode === 'sketch') return;
    // Vorauswahl: ebene Fläche
    const pre = this.selection.find((s) => s.kind === 'face' && s.type === 'PLANE');
    if (pre) return this.createSketchOn(toRef.face(pre));
    this.closeCommand(false);
    this.cmd = { type: 'sketchPick', items: {} };
    this.showDialog(h('div', { class: 'dlg' },
      h('div', { class: 'dlg-head', html: `${icon('sketch', 18)}<span>Skizze erstellen</span>` }),
      h('div', { class: 'dlg-body' },
        h('p', { class: 'muted' }, 'Ursprungsebene, Konstruktionsebene oder ebene Fläche im Ansichtsfenster anklicken – oder hier wählen:'),
        h('div', { class: 'btn-row' }, ...STD_PLANE_OPTIONS.map(([k, l]) => h('button', { class: 'btn', onclick: () => this.createSketchOn({ kind: 'std', name: k }) }, l)))),
      h('div', { class: 'dlg-foot' }, h('button', { class: 'btn', onclick: () => this.closeCommand(true) }, 'Abbrechen'))));
    this.updatePlanes();
    this.renderRibbon();
    this.status('Ebene für die Skizze wählen.');
  }

  createSketchOn(planeRef) {
    this.closeCommand(false);
    const f = { id: this.newFeatureId(), type: 'sketch', name: this.defaultName('sketch'), p: { plane: planeRef, data: newSketchData() } };
    this.insertFeature(f);
    this.pushHistory('Skizze erstellen');
    this.enterSketch(f.id);
  }

  enterSketch(id) {
    if (this.cmd) this.closeCommand(false);
    if (this.mode === 'sketch') this.finishSketch();
    this.mode = 'sketch';
    this.sketchFid = id;
    this.selection = [];
    this.hover = null;
    this.updateHighlight();
    this.el.palette.style.display = '';
    this.renderPalette();
    this.renderAll();
    this.status('Skizziermodus – Werkzeug wählen. Skizze beenden mit dem grünen Haken.');
    this.requestBuild();
  }

  finishSketch(silent) {
    if (this.mode !== 'sketch') return;
    const data = this.sketcher.active ? this.sketcher.stop() : null;
    const f = this.feature(this.sketchFid);
    if (f && data) f.p.data = clone(data);
    this.mode = 'model';
    this.sketchFid = null;
    this.el.palette.style.display = 'none';
    this.el.dof.textContent = '';
    this.renderAll();
    this.requestBuild();
    // zurück in eine räumliche Ansicht, falls senkrecht auf die Skizze geschaut wird
    const vp = this.viewport;
    const dir = vp.persp.position.clone().sub(vp.target).normalize();
    if (Math.max(Math.abs(dir.x), Math.abs(dir.y), Math.abs(dir.z)) > 0.98) vp.viewFromDir(new THREE.Vector3(0.75, -1, 0.7));
    if (!silent) this.status('Skizze beendet. Profile können jetzt extrudiert werden (E).');
  }

  onSketchChanged(fid, data, label) {
    const f = this.feature(fid);
    if (!f) return;
    f.p.data = clone(data);
    this.pushHistory(label || 'Skizze');
  }

  onSketchStatus(info) {
    if (!info) return;
    const d = info.dof;
    this.el.dof.textContent = !info.ok ? '⚠ Skizze nicht lösbar (widersprüchlich)' : d === 0 ? '● Vollständig bestimmt' : `○ ${d} Freiheitsgrad${d === 1 ? '' : 'e'} offen`;
    this.el.dof.className = 'st-dof ' + (!info.ok ? 'bad' : d === 0 ? 'ok' : '');
  }

  renderPalette() {
    const p = this.el.palette;
    const sk = this.sketcher;
    p.innerHTML = '';
    p.append(
      h('div', { class: 'pal-head' }, 'SKIZZENPALETTE'),
      h('label', { class: 'pal-row' }, h('input', { type: 'checkbox', checked: sk.gridSnap, onchange: (e) => { sk.gridSnap = e.target.checked; } }), 'Rasterfang'),
      h('label', { class: 'pal-row' }, h('input', { type: 'checkbox', checked: sk.showConstraints, onchange: (e) => { sk.showConstraints = e.target.checked; sk.rebuild(); } }), 'Abhängigkeiten anzeigen'),
      h('label', { class: 'pal-row' }, 'Polygon-Seiten ', h('input', { type: 'number', min: 3, max: 64, value: sk.polySides, class: 'num', onchange: (e) => { sk.polySides = Math.max(3, +e.target.value || 6); } })),
      h('button', { class: 'btn block', onclick: () => this.viewport.lookAtFrame(sk.frame) }, 'Ansicht ausrichten'),
      h('button', { class: 'btn block accent', onclick: () => this.finishSketch() }, 'Skizze beenden'),
    );
  }

  // ---------- Befehle ----------
  startCommand(type, opts = {}) {
    if (this.mode === 'sketch') this.finishSketch(true);
    this.closeCommand(false);
    const def = COMMANDS[type];
    if (!def) return;
    const editing = opts.editId ? this.feature(opts.editId) : null;
    const params = editing ? { ...def.defaults(), ...clone(editing.p) } : def.defaults();
    const cmd = { type, def, params, items: {}, editId: opts.editId || null, activeField: null, error: null };
    for (const f of def.fields) cmd.items[f.key] = [];
    this.cmd = cmd;
    if (editing) cmd.needItems = true;
    else {
      // Vorauswahl übernehmen
      for (const f of def.fields.filter((x) => x.kind === 'select')) {
        let pre = this.selection.filter((s) => f.filter.includes(s.kind));
        if (!pre.length && f.filter.includes('body')) {
          const ids = [...new Set(this.selection.filter((s) => s.body).map((s) => s.body))];
          pre = ids.map((id) => ({ kind: 'body', body: id }));
        }
        if (f.planar) pre = pre.filter((s) => s.type === 'PLANE');
        if (!pre.length) continue;
        cmd.items[f.key] = f.multi ? pre : [pre[0]];
        params[f.key] = f.multi ? pre.map(toRef[f.ref]) : toRef[f.ref](pre[0]);
        // nur das erste passende Feld vorbelegen
        if (f.filter.includes('body') && def.fields.filter((x) => x.kind === 'select' && x.filter.includes('body')).length > 1) break;
      }
      if (type === 'hole' && opts.point) params.points = [opts.point];
    }
    cmd.activeField = (def.fields.find((f) => (f.kind === 'select' || f.kind === 'points') && !(cmd.items[f.key]?.length) && !(f.kind === 'points' && params.points?.length)) || def.fields.find((f) => f.kind === 'select'))?.key || null;
    this.selection = [];
    this.renderCommandDialog();
    this.renderRibbon();
    this.renderTimeline();
    this.refreshProfilesVisibility();
    this.updateHighlight();
    this.requestBuild();
  }

  // gespeicherte Referenzen beim Bearbeiten in Auswahl-Objekte zurückführen
  rebuildCmdItems() {
    const c = this.cmd;
    if (!c || !this.result) return;
    for (const f of c.def.fields) {
      if (f.kind !== 'select') continue;
      const v = c.params[f.key];
      const refs = v == null ? [] : f.multi ? v : [v];
      c.items[f.key] = refs.map((r) => this.refToItem(f.ref, r)).filter(Boolean);
    }
    this.renderCommandDialog();
    this.updateHighlight();
  }

  refToItem(kind, ref) {
    const res = this.result;
    if (kind === 'body') return res.bodies.some((b) => b.id === ref) ? { kind: 'body', body: ref } : null;
    if (kind === 'sketchEnt') return { kind: 'sketchEnt', sketch: ref.sketch, entity: ref.entity };
    if (kind === 'profile') {
      const s = res.sketches[ref.sketch];
      if (!s) return null;
      let best = -1, bestA = Infinity;
      s.regions.forEach((r, i) => {
        if (pointInPoly(ref.pt, r.poly) && !r.holePolys.some((hp) => pointInPoly(ref.pt, hp)) && r.area < bestA) { best = i; bestA = r.area; }
      });
      return best >= 0 ? { kind: 'profile', sketch: ref.sketch, index: best, sample: ref.pt } : null;
    }
    const b = res.bodies.find((x) => x.id === ref.body);
    if (!b) return null;
    const d3 = (a, c) => Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]);
    if (kind === 'face') {
      let bi = -1, bs = Infinity;
      b.mesh.faces.forEach((fc, i) => {
        let s = d3(fc.center, ref.center);
        if (ref.normal && (!fc.normal || fc.normal[0] * ref.normal[0] + fc.normal[1] * ref.normal[1] + fc.normal[2] * ref.normal[2] < 0.99)) s += 1e5;
        if (s < bs) { bs = s; bi = i; }
      });
      if (bi < 0) return null;
      const fc = b.mesh.faces[bi];
      return { kind: 'face', body: ref.body, index: bi, center: ref.center, normal: fc.normal, type: fc.type };
    }
    if (kind === 'edge') {
      let bi = -1, bs = Infinity;
      b.mesh.edges.forEach((ed, i) => { const s = d3(ed.mid, ref.mid); if (s < bs) { bs = s; bi = i; } });
      if (bi < 0) return null;
      const ed = b.mesh.edges[bi];
      return { kind: 'edge', body: ref.body, index: bi, mid: ref.mid, type: ed.type, length: ed.length };
    }
    return null;
  }

  cmdPick(it, e) {
    const c = this.cmd;
    if (!c) return;
    if (c.type === 'sketchPick') {
      if (it.kind === 'plane') this.createSketchOn(it.ref);
      else if (it.kind === 'face') this.createSketchOn(toRef.face(it));
      return;
    }
    if (c.onPick) { c.onPick(it, e); return; }
    const fd = this.activeFieldDef();
    if (!fd) return;
    if (fd.kind === 'points') {
      if (it.kind !== 'face' || it.type !== 'PLANE') return;
      if (!c.params.face) { c.items.face = [it]; c.params.face = toRef.face(it); }
      else if (c.params.face.body !== it.body || it.index !== c.items.face?.[0]?.index) {
        // andere Fläche: neue Bezugsfläche
        c.items.face = [it]; c.params.face = toRef.face(it); c.params.points = [];
      }
      c.params.points = [...(c.params.points || []), it.point.map((v) => +v.toFixed(4))];
    } else if (fd.kind === 'plane') {
      c.params[fd.key] = it.kind === 'plane' ? it.ref : toRef.face(it);
      c.items[fd.key] = [it];
      c.planeField = null;
      this.nextField();
    } else {
      const list = c.items[fd.key] || [];
      const k = JSON.stringify(this.itemKey(it));
      const i = list.findIndex((x) => JSON.stringify(this.itemKey(x)) === k);
      if (fd.multi) { if (i >= 0) list.splice(i, 1); else list.push(it); }
      else { list.splice(0, list.length, it); }
      c.items[fd.key] = list;
      c.params[fd.key] = fd.multi ? list.map(toRef[fd.ref]) : list[0] ? toRef[fd.ref](list[0]) : null;
      if (fd.key === 'face' && c.type === 'hole' && it.point) {
        c.params.points = [it.point.map((v) => +v.toFixed(4))];
      }
      if (!fd.multi) this.nextField();
    }
    this.renderCommandDialog();
    this.updateHighlight();
    this.requestBuild();
  }

  nextField() {
    const c = this.cmd;
    const fields = c.def.fields.filter((f) => (f.kind === 'select' || f.kind === 'points') && (!f.show || f.show(c.params)));
    const idx = fields.findIndex((f) => f.key === c.activeField);
    const nx = fields.slice(idx + 1).find((f) => (f.kind === 'points' ? !(c.params.points || []).length : !(c.items[f.key] || []).length));
    if (nx) c.activeField = nx.key;
    this.refreshProfilesVisibility();
  }

  renderCommandDialog() {
    const c = this.cmd;
    if (!c || !c.def) return;
    const def = c.def;
    const scope = this.paramScope();
    const body = h('div', { class: 'dlg-body' });
    for (const f of def.fields) {
      if (f.show && !f.show(c.params)) continue;
      const row = h('div', { class: 'fld' });
      row.append(h('label', {}, f.label));
      if (f.kind === 'select' || f.kind === 'points') {
        const n = f.kind === 'points' ? (c.params.points || []).length : (c.items[f.key] || []).length;
        const active = c.activeField === f.key;
        const txt = n ? `${n} ausgewählt` : (f.kind === 'points' ? 'Auf Fläche klicken' : 'Auswählen');
        const btn = h('button', { class: 'sel-btn' + (active ? ' active' : '') + (n ? ' has' : ''), onclick: () => { c.activeField = f.key; this.refreshProfilesVisibility(); this.renderCommandDialog(); this.updatePlanes(); } }, h('span', { class: 'sel-arrow' }, '➤'), txt);
        const clr = n ? h('button', { class: 'sel-clr', title: 'Auswahl leeren', onclick: () => { if (f.kind === 'points') c.params.points = []; else { c.items[f.key] = []; c.params[f.key] = f.multi ? [] : null; } this.renderCommandDialog(); this.updateHighlight(); this.requestBuild(); } }, '×') : '';
        row.append(h('div', { class: 'sel-wrap' }, btn, clr));
      } else if (f.kind === 'expr') {
        const v = c.params[f.key] ?? '';
        const val = tryEvaluate(v, scope);
        const inp = h('input', { class: 'expr' + (Number.isFinite(val) ? '' : ' bad'), value: v, spellcheck: 'false' });
        const hint = h('span', { class: 'unit' }, f.unit || '');
        const evalHint = h('span', { class: 'eval' }, /[A-Za-z(]/.test(String(v)) && Number.isFinite(val) ? `= ${fmt(val, 3)}` : '');
        inp.addEventListener('input', () => {
          c.params[f.key] = inp.value;
          const vv = tryEvaluate(inp.value, scope);
          inp.classList.toggle('bad', !Number.isFinite(vv));
          evalHint.textContent = /[A-Za-z(]/.test(inp.value) && Number.isFinite(vv) ? `= ${fmt(vv, 3)}` : '';
          clearTimeout(this._dlgT);
          this._dlgT = setTimeout(() => this.requestBuild(), 140);
        });
        inp.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') this.commitCommand();
          if (e.key === 'Escape') this.closeCommand(true);
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            const cur = tryEvaluate(inp.value, scope);
            if (!Number.isFinite(cur) || /[A-Za-z(]/.test(inp.value)) return;
            e.preventDefault();
            const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
            inp.value = fmt(cur + (e.key === 'ArrowUp' ? step : -step), 4);
            inp.dispatchEvent(new Event('input'));
          }
        });
        row.append(h('div', { class: 'expr-wrap' }, inp, hint, evalHint));
      } else if (f.kind === 'choice') {
        const sel = h('select', { onchange: (e) => { c.params[f.key] = e.target.value; this.renderCommandDialog(); this.refreshProfilesVisibility(); this.requestBuild(); } },
          ...f.options.map(([k, l]) => h('option', { value: k, selected: c.params[f.key] === k }, l)));
        row.append(sel);
      } else if (f.kind === 'check') {
        row.classList.add('chk');
        row.innerHTML = '';
        row.append(h('label', {}, h('input', { type: 'checkbox', checked: !!c.params[f.key], onchange: (e) => { c.params[f.key] = e.target.checked; this.renderCommandDialog(); this.requestBuild(); } }), ' ', f.label));
      } else if (f.kind === 'plane') {
        const cur = c.params[f.key];
        const idx = c.editId ? this.featureIndex(c.editId) : this.activeCount();
        const cps = this.doc.features.slice(0, idx).filter((x) => x.type === 'cplane');
        const opts = [...STD_PLANE_OPTIONS.map(([k, l]) => [JSON.stringify({ kind: 'std', name: k }), l]), ...cps.map((x) => [JSON.stringify({ kind: 'cplane', id: x.id }), x.name])];
        const curKey = JSON.stringify(cur);
        const isFace = cur?.kind === 'face';
        const sel = h('select', { onchange: (e) => {
          if (e.target.value === '__pick') { c.activeField = f.key; c.planeField = f.key; this.updatePlanes(); this.status('Ebene oder ebene Fläche im Ansichtsfenster anklicken.'); return; }
          c.params[f.key] = JSON.parse(e.target.value); c.items[f.key] = []; this.requestBuild(); this.updateHighlight();
        } }, ...opts.map(([k, l]) => h('option', { value: k, selected: k === curKey }, l)),
        h('option', { value: isFace ? curKey : '__face', selected: isFace, disabled: !isFace }, 'Gewählte Fläche'),
        h('option', { value: '__pick' }, 'Im Ansichtsfenster wählen …'));
        row.append(sel);
      }
      body.append(row);
    }
    const err = h('div', { class: 'dlg-err' });
    this.el.dlgErr = err;
    const dlg = h('div', { class: 'dlg' },
      h('div', { class: 'dlg-head', html: `${icon(def.icon, 18)}<span>${c.editId ? 'Bearbeiten: ' : ''}${def.label}</span>` }),
      body, err,
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => this.closeCommand(true) }, 'Abbrechen'),
        h('button', { class: 'btn accent', onclick: () => this.commitCommand() }, 'OK')));
    this.showDialog(dlg);
    this.updateDialogError();
  }

  updateDialogError() {
    const el = this.el.dlgErr;
    if (!el || !this.cmd) return;
    el.textContent = this.cmd.error ? '⚠ ' + this.cmd.error : '';
    el.style.display = this.cmd.error ? '' : 'none';
  }

  showDialog(node) {
    const host = this.el.dialog;
    host.innerHTML = '';
    host.append(node);
    host.style.display = 'block';
    // Dialog am Kopf verschiebbar
    const head = node.querySelector('.dlg-head');
    if (head) {
      head.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const r = host.getBoundingClientRect(), pr = host.parentElement.getBoundingClientRect();
        const ox = e.clientX - r.left, oy = e.clientY - r.top;
        head.setPointerCapture(e.pointerId);
        const move = (ev) => {
          const x = Math.max(0, Math.min(pr.width - r.width, ev.clientX - pr.left - ox));
          const y = Math.max(0, Math.min(pr.height - 40, ev.clientY - pr.top - oy));
          this.dialogPos = { x, y };
          Object.assign(host.style, { left: x + 'px', top: y + 'px', right: 'auto' });
        };
        const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); };
        head.addEventListener('pointermove', move);
        head.addEventListener('pointerup', up);
      });
    }
    if (this.dialogPos) Object.assign(host.style, { left: this.dialogPos.x + 'px', top: this.dialogPos.y + 'px', right: 'auto' });
  }

  closeCommand(rebuild = true) {
    if (!this.cmd) return;
    const was = this.cmd;
    if (was.onClose) was.onClose();
    this.cmd = null;
    this.el.dialog.innerHTML = '';
    this.el.dialog.style.display = 'none';
    this.viewport.setPreview(null);
    this.viewport.gOverlay.children.filter((c) => c.userData.measure).forEach((c) => this.viewport.gOverlay.remove(c));
    this.refreshProfilesVisibility();
    this.updatePlanes();
    this.renderRibbon();
    this.renderTimeline();
    this.updateHighlight();
    if (rebuild && !was.inspect) this.requestBuild();
  }

  async commitCommand() {
    const c = this.cmd;
    if (!c || !c.def || c.inspect) return this.closeCommand(true);
    // Vorschau abwarten, Fehler prüfen
    await this.requestBuild();
    if (this.cmd !== c) return;
    if (c.error) { this.toast(c.error, 'error'); return; }
    const p = c.def.toFeature ? c.def.toFeature(clone(c.params)) : clone(c.params);
    if (c.editId) {
      const f = this.feature(c.editId);
      f.p = p;
      this.pushHistory(`${f.name} bearbeiten`);
    } else {
      const f = { id: this.newFeatureId(), type: c.type, name: this.defaultName(c.type), p };
      this.insertFeature(f);
      // verbrauchte Skizzen ausblenden (wie bei Fusion)
      for (const key of ['profiles', 'sections']) for (const pr of p[key] || []) { const s = this.feature(pr.sketch); if (s) s.hidden = true; }
      if (p.profile) { const s = this.feature(p.profile.sketch); if (s) s.hidden = true; }
      if (p.path) { const s = this.feature(p.path.sketch); if (s) s.hidden = true; }
      this.pushHistory(f.name);
    }
    this.closeCommand(true);
  }

  // ---------- Prüfen ----------
  startMeasure() {
    this.closeCommand(false);
    if (this.mode === 'sketch') this.finishSketch(true);
    const c = { type: 'measure', inspect: true, items: { a: [], b: [] }, filter: ['vertex', 'edge', 'face', 'body'] };
    this.cmd = c;
    const out = h('div', { class: 'measure-out' });
    const render = async () => {
      const [a] = c.items.a, [b] = c.items.b;
      out.innerHTML = '';
      const row = (k, v) => out.append(h('div', { class: 'kv' }, h('span', {}, k), h('b', {}, v)));
      if (!a) { out.append(h('p', { class: 'muted' }, 'Erstes Element anklicken (Punkt, Kante, Fläche oder Körper).')); return; }
      const desc = (it) => ({ vertex: 'Punkt', edge: 'Kante', face: 'Fläche', body: 'Körper' }[it.kind]);
      row('Auswahl 1', desc(a) + (a.kind === 'vertex' ? ` (${a.point.map((v) => fmt(v, 2)).join(', ')})` : ''));
      if (b) row('Auswahl 2', desc(b) + (b.kind === 'vertex' ? ` (${b.point.map((v) => fmt(v, 2)).join(', ')})` : ''));
      const ref = (it) => (it.kind === 'face' ? { kind: 'face', ...toRef.face(it) } : it.kind === 'edge' ? { kind: 'edge', ...toRef.edge(it) } : it.kind === 'vertex' ? { kind: 'point', point: it.point } : { kind: 'body', body: it.body });
      try {
        if (a.kind === 'vertex' && b?.kind === 'vertex') {
          const d = [0, 1, 2].map((i) => b.point[i] - a.point[i]);
          row('Abstand', `${fmt(Math.hypot(...d), 3)} mm`);
          row('ΔX / ΔY / ΔZ', d.map((v) => fmt(v, 3)).join(' / '));
          this.drawMeasureLine(a.point, b.point);
          return;
        }
        if (a.kind === 'vertex' && !b) return;
        const res = await this.kernel.call('measure', { doc: { params: this.doc.params, features: this.doc.features }, upto: this.activeCount(), a: ref(a), b: b ? ref(b) : null });
        if (res.length != null) row('Kantenlänge', `${fmt(res.length, 3)} mm`);
        if (res.area != null) row('Flächeninhalt', `${fmt(res.area, 3)} mm²`);
        if (res.distance != null) row('Minimaler Abstand', `${fmt(res.distance, 3)} mm`);
        if (a.kind === 'face' && b?.kind === 'face' && a.normal && b.normal) {
          const dt = Math.max(-1, Math.min(1, a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2]));
          row('Winkel zwischen Flächen', `${fmt(Math.acos(dt) * 180 / Math.PI, 2)}°`);
        }
        if (a.kind === 'edge' && b?.kind === 'edge' && a.type === 'LINE' && b.type === 'LINE' && a.a && b.a) {
          const u = [0, 1, 2].map((i) => a.b[i] - a.a[i]), v = [0, 1, 2].map((i) => b.b[i] - b.a[i]);
          const dt = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v));
          row('Winkel zwischen Kanten', `${fmt(Math.acos(Math.max(-1, Math.min(1, Math.abs(dt)))) * 180 / Math.PI, 2)}°`);
        }
      } catch (e) { row('Fehler', e.message); }
    };
    c.onPick = (it) => {
      if (!c.items.a.length || c.items.b.length) { c.items.a = [it]; c.items.b = []; }
      else c.items.b = [it];
      this.viewport.gOverlay.children.filter((x) => x.userData.measure).forEach((x) => this.viewport.gOverlay.remove(x));
      this.updateHighlight();
      render();
    };
    this.showDialog(h('div', { class: 'dlg' },
      h('div', { class: 'dlg-head', html: `${icon('measure', 18)}<span>Messen</span>` }),
      h('div', { class: 'dlg-body' }, out),
      h('div', { class: 'dlg-foot' }, h('button', { class: 'btn', onclick: () => { c.items = { a: [], b: [] }; this.updateHighlight(); render(); } }, 'Zurücksetzen'), h('button', { class: 'btn accent', onclick: () => this.closeCommand(false) }, 'Schließen'))));
    render();
    this.renderRibbon();
  }

  drawMeasureLine(a, b) {
    const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xff8c1a, depthTest: false }));
    l.renderOrder = 50;
    l.userData.measure = true;
    this.viewport.gOverlay.add(l);
    this.viewport.redraw();
  }

  startSection() {
    this.closeCommand(false);
    if (this.mode === 'sketch') this.finishSketch(true);
    const box = this.viewport.bounds();
    const st = this.sectionState || { plane: 'XZ', offset: 0, flip: false };
    this.sectionState = st;
    // Standard: die vom Betrachter abgewandte Hälfte behalten, damit die Schnittfläche sichtbar ist
    const autoFlip = () => {
      const n = { XY: [0, 0, 1], XZ: [0, 1, 0], YZ: [1, 0, 0] }[st.plane];
      const cd = this.viewport.persp.position.clone().sub(this.viewport.target);
      st.flip = cd.dot(new THREE.Vector3(...n)) < 0;
    };
    if (!this.sectionActive) autoFlip();
    const c = { type: 'section', inspect: true, items: {}, filter: [] };
    this.cmd = c;
    const apply = () => {
      const n = { XY: [0, 0, 1], XZ: [0, 1, 0], YZ: [1, 0, 0] }[st.plane];
      const v = new THREE.Vector3(...n).multiplyScalar(st.flip ? 1 : -1);
      this.viewport.setSection(new THREE.Plane(v, st.flip ? -st.offset : st.offset));
      this.sectionActive = true;
    };
    const axis = { XY: 'z', XZ: 'y', YZ: 'x' };
    const range = () => box.isEmpty() ? [-100, 100] : [box.min[axis[st.plane]] - 1, box.max[axis[st.plane]] + 1];
    const slider = h('input', { type: 'range', step: 0.1 });
    const flipBox = h('input', { type: 'checkbox', checked: st.flip, onchange: (e) => { st.flip = e.target.checked; apply(); } });
    const num = h('input', { class: 'expr', value: fmt(st.offset, 2) });
    const sync = () => { const [lo, hi] = range(); slider.min = lo; slider.max = hi; slider.value = st.offset; num.value = fmt(st.offset, 2); };
    slider.oninput = () => { st.offset = +slider.value; num.value = fmt(st.offset, 2); apply(); };
    num.onchange = () => { st.offset = tryEvaluate(num.value, this.paramScope(), st.offset); sync(); apply(); };
    num.onkeydown = (e) => e.stopPropagation();
    c.onClose = () => {};
    this.showDialog(h('div', { class: 'dlg' },
      h('div', { class: 'dlg-head', html: `${icon('section', 18)}<span>Querschnittsanalyse</span>` }),
      h('div', { class: 'dlg-body' },
        h('div', { class: 'fld' }, h('label', {}, 'Ebene'), h('select', { onchange: (e) => { st.plane = e.target.value; st.offset = 0; autoFlip(); flipBox.checked = st.flip; sync(); apply(); } }, ...['XY', 'XZ', 'YZ'].map((k) => h('option', { value: k, selected: st.plane === k }, k + '-Ebene')))),
        h('div', { class: 'fld' }, h('label', {}, 'Versatz'), h('div', { class: 'expr-wrap' }, num, h('span', { class: 'unit' }, 'mm'))),
        slider,
        h('div', { class: 'fld chk' }, h('label', {}, flipBox, ' Seite umkehren'))),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => { this.viewport.setSection(null); this.sectionActive = false; this.closeCommand(false); } }, 'Schnitt entfernen'),
        h('button', { class: 'btn accent', onclick: () => this.closeCommand(false) }, 'OK'))));
    sync();
    apply();
    this.renderRibbon();
  }

  async startProps(bodyId) {
    this.closeCommand(false);
    if (this.mode === 'sketch') this.finishSketch(true);
    const c = { type: 'props', inspect: true, items: { b: [] }, filter: ['body'] };
    this.cmd = c;
    const out = h('div', { class: 'measure-out' });
    const show = async (id) => {
      c.items.b = [{ kind: 'body', body: id }];
      this.updateHighlight();
      out.innerHTML = '<p class="muted">Berechne …</p>';
      try {
        const r = await this.kernel.call('props', { doc: { params: this.doc.params, features: this.doc.features }, upto: this.activeCount(), body: id });
        const m = this.bodyMeta(id);
        const mat = MATERIALS[m.material] || MATERIALS.steel;
        const mass = (r.volume / 1000) * mat.density; // g
        const [lo, hi] = r.bbox;
        out.innerHTML = '';
        const row = (k, v) => out.append(h('div', { class: 'kv' }, h('span', {}, k), h('b', {}, v)));
        row('Körper', m.name);
        row('Material', `${mat.name} (${mat.density} g/cm³)`);
        row('Masse', mass >= 1000 ? `${fmt(mass / 1000, 3)} kg` : `${fmt(mass, 2)} g`);
        row('Volumen', `${fmt(r.volume / 1000, 3)} cm³`);
        row('Oberfläche', `${fmt(r.area / 100, 3)} cm²`);
        row('Schwerpunkt', r.center.map((v) => fmt(v, 2)).join(' / ') + ' mm');
        row('Abmessungen', [0, 1, 2].map((i) => fmt(hi[i] - lo[i], 2)).join(' × ') + ' mm');
        row('Topologie', `${r.faces} Flächen · ${r.edges} Kanten`);
      } catch (e) { out.textContent = e.message; }
    };
    c.onPick = (it) => show(it.body);
    this.showDialog(h('div', { class: 'dlg' },
      h('div', { class: 'dlg-head', html: `${icon('props', 18)}<span>Physikalische Eigenschaften</span>` }),
      h('div', { class: 'dlg-body' }, out),
      h('div', { class: 'dlg-foot' }, h('button', { class: 'btn accent', onclick: () => this.closeCommand(false) }, 'Schließen'))));
    const first = bodyId || this.selection.find((s) => s.body)?.body || this.result?.bodies[0]?.id;
    if (first) show(first); else out.innerHTML = '<p class="muted">Keine Körper vorhanden.</p>';
    this.renderRibbon();
  }

  // ---------- Parameter ----------
  showParams() {
    const params = clone(this.doc.params);
    const tbody = h('tbody');
    const render = () => {
      const { scope, errors } = evaluateParams(params);
      tbody.innerHTML = '';
      params.forEach((p, i) => {
        const nameOk = isValidName(p.name) && params.filter((q) => q.name === p.name).length === 1;
        tbody.append(h('tr', {},
          h('td', {}, h('input', { class: 'mono' + (nameOk ? '' : ' bad'), value: p.name, onchange: (e) => { p.name = e.target.value.trim(); render(); }, onkeydown: (e) => e.stopPropagation() })),
          h('td', {}, h('input', { class: 'mono' + (errors[p.name] ? ' bad' : ''), value: p.expr, title: errors[p.name] || '', onchange: (e) => { p.expr = e.target.value; render(); }, onkeydown: (e) => e.stopPropagation() })),
          h('td', { class: 'mono val' }, errors[p.name] ? '⚠' : fmt(scope[p.name], 4)),
          h('td', {}, h('input', { value: p.comment || '', placeholder: 'Kommentar', onchange: (e) => { p.comment = e.target.value; }, onkeydown: (e) => e.stopPropagation() })),
          h('td', {}, h('button', { class: 'icon-btn', title: 'Löschen', html: icon('remove', 15), onclick: () => { params.splice(i, 1); render(); } }))));
      });
    };
    render();
    const add = h('button', { class: 'btn', onclick: () => { let k = params.length + 1; while (params.some((p) => p.name === `p${k}`)) k++; params.push({ name: `p${k}`, expr: '10 mm', comment: '' }); render(); } }, '+ Parameter');
    this.modal('Parameter', h('div', {},
      h('p', { class: 'muted' }, 'Benutzerparameter können in allen Maßen und Feature-Feldern verwendet werden, z. B. „breite * 2 + 5“. Einheiten: mm, cm, m, in, deg.'),
      h('table', { class: 'ptable' }, h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Ausdruck'), h('th', {}, 'Wert'), h('th', {}, 'Kommentar'), h('th'))), tbody),
      add), [
      { label: 'Abbrechen' },
      { label: 'Übernehmen', accent: true, run: () => {
        const bad = params.some((p) => !isValidName(p.name) || params.filter((q) => q.name === p.name).length > 1);
        if (bad) { this.toast('Ungültige oder doppelte Parameternamen', 'error'); return false; }
        this.doc.params = params;
        this.pushHistory('Parameter');
        this.renderBrowser();
        if (this.mode === 'sketch') this.sketcher.reload(this.feature(this.sketchFid).p.data);
        this.requestBuild();
        return true;
      } },
    ], 'wide');
  }

  // ---------- Dateien ----------
  fileMenu(anchor) {
    this.menuAt(anchor, [
      { label: 'Neu', icon: 'newdoc', run: () => this.newDoc() },
      { label: 'Öffnen …', icon: 'open', run: () => this.openFile() },
      { label: 'Speichern (.formwerk.json)', icon: 'save', run: () => this.saveFile() },
      '-',
      { label: 'Importieren (STEP/STL) …', icon: 'import', run: () => this.importFile() },
      { label: 'Exportieren: STEP', icon: 'export', run: () => this.exportKernel('step') },
      { label: 'Exportieren: STL', icon: 'export', run: () => this.exportKernel('stl') },
      { label: 'Exportieren: OBJ', icon: 'export', run: () => this.exportOBJ() },
      { label: 'Bildschirmfoto (PNG)', icon: 'camera', run: () => this.screenshot() },
      '-',
      { label: 'Beispielmodell laden', icon: 'cube', run: () => this.loadDemo() },
    ], 'down');
  }

  confirmDiscard(fn) {
    if (!this.doc.features.length) return fn();
    this.modal('Aktuelles Modell verwerfen?', h('p', {}, 'Nicht gespeicherte Änderungen gehen verloren (das Modell ist nur lokal im Browser zwischengespeichert).'), [
      { label: 'Abbrechen' },
      { label: 'Speichern', run: () => { this.saveFile(); fn(); return true; } },
      { label: 'Verwerfen', danger: true, run: () => { fn(); return true; } },
    ]);
  }

  newDoc() { this.confirmDiscard(() => this.loadDoc(newDocument(), 'Neues Dokument')); }

  loadDemo() { this.confirmDiscard(() => { this.loadDoc(demoDocument(), 'Beispielmodell'); }); }

  loadDoc(doc, label) {
    if (this.mode === 'sketch') this.finishSketch(true);
    this.closeCommand(false);
    this.doc = doc;
    this.history = [];
    this.future = [];
    this.selection = [];
    this.isolated = null;
    this.snapshotBase();
    this.saveStored();
    this.kernel.call('reset').catch(() => {});
    this.renderAll();
    this.requestBuild().then(() => this.viewport.fitAll(new THREE.Vector3(0.75, -1, 0.7)));
    this.toast(label + ' geladen');
  }

  download(blob, name) {
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  safeName() { return (this.doc.name || 'modell').replace(/[^\wäöüÄÖÜß.-]+/g, '_'); }

  saveFile() {
    this.download(new Blob([JSON.stringify(this.doc, null, 1)], { type: 'application/json' }), `${this.safeName()}.formwerk.json`);
    this.dirty = false;
    this.toast('Projekt gespeichert');
  }

  pickFile(accept, cb) {
    const inp = this.el.fileInput;
    inp.accept = accept;
    inp.value = '';
    inp.onchange = () => { const f = inp.files[0]; if (f) cb(f); };
    inp.click();
  }

  openFile() {
    this.pickFile('.json,.formwerk.json,application/json', async (file) => {
      try {
        const doc = JSON.parse(await file.text());
        if (!doc || !Array.isArray(doc.features)) throw new Error('Kein Formwerk-Projekt');
        this.confirmDiscard(() => this.loadDoc({ ...newDocument(), ...doc }, file.name));
      } catch (e) { this.toast('Datei konnte nicht geöffnet werden: ' + e.message, 'error'); }
    });
  }

  importFile() {
    this.pickFile('.step,.stp,.stl', async (file) => {
      const isStl = /\.stl$/i.test(file.name);
      let data;
      if (isStl) {
        const buf = new Uint8Array(await file.arrayBuffer());
        // binäre STL als Latin-1-Zeichenkette speichern (verlustfrei)
        let s = '';
        for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        data = s;
      } else data = await file.text();
      let hsh = 0;
      for (let i = 0; i < data.length; i += Math.max(1, Math.floor(data.length / 5000))) hsh = (hsh * 31 + data.charCodeAt(i)) | 0;
      const f = { id: this.newFeatureId(), type: 'import', name: file.name, p: { format: isStl ? 'stl' : 'step', data, hash: `${file.name}-${data.length}-${hsh}`, latin1: isStl } };
      this.insertFeature(f);
      this.pushHistory('Import');
      this.renderAll();
      await this.requestBuild();
      this.viewport.fitAll();
      if (this.result?.errors?.[f.id]) this.toast('Import fehlgeschlagen: ' + this.result.errors[f.id], 'error');
      else this.toast(`${file.name} importiert`);
    });
  }

  visibleBodyIds() {
    return (this.result?.bodies || []).map((b) => b.id).filter((id) => this.bodyMeta(id).visible !== false);
  }

  async exportKernel(format, ids) {
    try {
      this.setBusy(true, 'Exportiere …');
      const bodies = ids || this.visibleBodyIds();
      const names = Object.fromEntries(bodies.map((id) => [id, this.bodyMeta(id).name]));
      const colors = Object.fromEntries(bodies.map((id) => [id, this.bodyColor(id)]));
      const r = await this.kernel.call('export', { doc: { params: this.doc.params, features: this.doc.features }, upto: this.activeCount(), format, bodies, names, colors });
      this.download(r.blob, `${this.safeName()}.${format === 'step' ? 'step' : 'stl'}`);
      this.toast(`${format.toUpperCase()} exportiert`);
    } catch (e) { this.toast('Export fehlgeschlagen: ' + e.message, 'error'); } finally { this.setBusy(false); }
  }

  exportSketchDXF(id) {
    const f = this.feature(id);
    const solved = this.result?.sketches?.[id]?.sk || f.p.data;
    this.download(new Blob([Sketcher.toDXF(solved)], { type: 'application/dxf' }), `${f.name.replace(/[^\wäöüÄÖÜß.-]+/g, '_')}.dxf`);
    this.toast('DXF exportiert');
  }

  exportOBJ() {
    const lines = [`# Formwerk CAD – ${this.doc.name}`];
    let off = 1;
    for (const b of this.result?.bodies || []) {
      if (this.bodyMeta(b.id).visible === false) continue;
      const m = b.mesh;
      lines.push(`o ${this.bodyMeta(b.id).name.replace(/\s+/g, '_')}`);
      for (let i = 0; i < m.vertices.length; i += 3) lines.push(`v ${m.vertices[i]} ${m.vertices[i + 1]} ${m.vertices[i + 2]}`);
      for (let i = 0; i < m.normals.length; i += 3) lines.push(`vn ${m.normals[i]} ${m.normals[i + 1]} ${m.normals[i + 2]}`);
      for (let i = 0; i < m.triangles.length; i += 3) {
        const [a, b2, c] = [m.triangles[i] + off, m.triangles[i + 1] + off, m.triangles[i + 2] + off];
        lines.push(`f ${a}//${a} ${b2}//${b2} ${c}//${c}`);
      }
      off += m.vertices.length / 3;
    }
    this.download(new Blob([lines.join('\n')], { type: 'text/plain' }), `${this.safeName()}.obj`);
    this.toast('OBJ exportiert');
  }

  screenshot() {
    const url = this.viewport.snapshot();
    fetch(url).then((r) => r.blob()).then((b) => this.download(b, `${this.safeName()}.png`));
  }

  // ---------- Tastatur ----------
  onKey(e) {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    const k = e.key;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (k === 'z' || k === 'Z')) { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
    if (ctrl && (k === 'y' || k === 'Y')) { e.preventDefault(); this.redo(); return; }
    if (ctrl && (k === 's' || k === 'S')) { e.preventDefault(); this.saveFile(); return; }
    if (ctrl && (k === 'o' || k === 'O')) { e.preventDefault(); this.openFile(); return; }
    if (k === 'F6') { e.preventDefault(); this.viewport.fitAll(); return; }
    if (this.modalOpen) return;
    if (this.mode === 'sketch') {
      if (this.sketcher.onKey(e)) { e.preventDefault(); this.renderRibbon(); return; }
      const map = { l: 'line', r: 'rect2', c: 'circle', a: 'arc3', p: 'polygon', d: 'dim', t: 'trim', o: 'offset', j: 'project' };
      if (!ctrl && map[k.toLowerCase()]) { this.sketchTool(map[k.toLowerCase()]); return; }
      if (k === 'Enter') this.finishSketch();
      return;
    }
    if (k === 'Escape') {
      if (this.cmd) this.closeCommand(true);
      else { this.selection = []; this.updateHighlight(); this.renderBrowser(); }
      return;
    }
    if (k === 'Enter' && this.cmd) { this.commitCommand(); return; }
    if ((k === 'Delete' || k === 'Backspace') && !this.cmd) {
      const bodies = this.selection.filter((s) => s.kind === 'body');
      if (bodies.length) { this.startCommand('remove'); this.commitCommand(); }
      return;
    }
    if (ctrl || e.altKey) return;
    const keys = { s: () => this.startSketchPick(), e: () => this.startCommand('extrude'), h: () => this.startCommand('hole'), f: () => this.startCommand('fillet'), q: () => this.startCommand('pushpull'), m: () => this.startCommand('move'), i: () => this.startMeasure() };
    const fn = keys[k.toLowerCase()];
    if (fn) { e.preventDefault(); fn(); }
  }

  // ---------- Kleinkram: Status, Toasts, Menüs, Modale ----------
  status(msg, level = '') {
    this.el.status.textContent = msg || '';
    this.el.status.className = 'st-msg ' + level;
  }

  setBusy(on, text) {
    this.el.busy.innerHTML = on ? `<span class="spin"></span>${text || 'Berechne …'}` : '<span class="ok-dot"></span>Kernel bereit';
  }

  toast(msg, level = 'info', ms = 2800) {
    const t = h('div', { class: 'toast ' + level }, msg);
    this.el.toasts.append(t);
    setTimeout(() => t.classList.add('out'), ms);
    setTimeout(() => t.remove(), ms + 400);
  }

  menuAt(anchor, items, dir = 'down') {
    const m = this.el.menu;
    m.innerHTML = '';
    for (const it of items) {
      if (it === '-') { m.append(h('div', { class: 'mi-sep' })); continue; }
      m.append(h('button', { class: 'mi' + (it.danger ? ' danger' : ''), onclick: () => { this.hideMenu(); it.run(); } },
        h('span', { class: 'mi-ic', html: it.checked ? '✓' : it.icon ? icon(it.icon, 15) : '' }), it.label));
    }
    m.style.display = '';
    let x, y;
    if (anchor.getBoundingClientRect) {
      const r = anchor.getBoundingClientRect();
      x = r.left; y = dir === 'up' ? r.top - m.offsetHeight - 4 : r.bottom + 4;
    } else { x = anchor.x; y = anchor.y; }
    x = Math.min(x, window.innerWidth - m.offsetWidth - 8);
    y = Math.max(8, Math.min(y, window.innerHeight - m.offsetHeight - 8));
    m.style.left = x + 'px';
    m.style.top = y + 'px';
  }

  hideMenu() { this.el.menu.style.display = 'none'; }

  modal(title, content, buttons = [{ label: 'OK' }], cls = '') {
    const back = h('div', { class: 'modal-back' });
    const close = () => { back.remove(); this.modalOpen = false; };
    const box = h('div', { class: 'modal ' + cls },
      h('div', { class: 'modal-head' }, title, h('button', { class: 'icon-btn', onclick: close, title: 'Schließen' }, '×')),
      h('div', { class: 'modal-body' }, content),
      h('div', { class: 'modal-foot' }, ...buttons.map((b) => h('button', { class: 'btn' + (b.accent ? ' accent' : '') + (b.danger ? ' danger' : ''), onclick: () => { if (!b.run || b.run() !== false) close(); } }, b.label))));
    back.append(box);
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
    document.body.append(back);
    this.modalOpen = true;
    return close;
  }

  prompt(label, value, cb) {
    const inp = h('input', { class: 'expr wide', value });
    const close = this.modal(label, inp, [{ label: 'Abbrechen' }, { label: 'OK', accent: true, run: () => cb(inp.value) }]);
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { cb(inp.value); close(); } if (e.key === 'Escape') close(); });
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
  }

  showHelp() {
    const sec = (t, rows) => h('div', { class: 'help-sec' }, h('h4', {}, t), h('table', {}, ...rows.map(([k, v]) => h('tr', {}, h('td', { class: 'kbd' }, k), h('td', {}, v)))));
    this.modal('Hilfe & Tastenkürzel', h('div', { class: 'help' },
      sec('Navigation', [['Rechte Maustaste ziehen', 'Orbit'], ['Umschalt + Mitte ziehen', 'Orbit'], ['Mittlere Maustaste ziehen', 'Schwenken'], ['Mausrad', 'Zoom zum Cursor'], ['ViewCube-Fläche klicken', 'Standardansicht'], ['F6', 'Alles einpassen']]),
      sec('Modellieren', [['S', 'Skizze erstellen'], ['E', 'Extrusion'], ['H', 'Bohrung'], ['F', 'Abrunden'], ['Q', 'Drücken/Ziehen'], ['M', 'Verschieben'], ['I', 'Messen'], ['Entf', 'Ausgewählte Körper entfernen'], ['Enter / Esc', 'Befehl bestätigen / abbrechen']]),
      sec('Skizze', [['L / R / C / A / P', 'Linie / Rechteck / Kreis / Bogen / Polygon'], ['D', 'Bemaßung'], ['T', 'Trimmen'], ['O', 'Versatz'], ['X', 'Konstruktionslinie umschalten'], ['Doppelklick auf Maß', 'Wert/Ausdruck ändern'], ['Esc', 'Werkzeug beenden']]),
      sec('Allgemein', [['Strg+Z / Strg+Y', 'Rückgängig / Wiederholen'], ['Strg+S', 'Projekt speichern'], ['Strg+O', 'Projekt öffnen'], ['Zeitleiste', 'Doppelklick bearbeitet, Markierung ziehen rollt zurück']]),
    ), [{ label: 'Schließen', accent: true }], 'wide');
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.formwerk = new App();
});
