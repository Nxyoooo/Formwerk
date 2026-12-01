// Ausdrucks-Auswertung für Parameter und Bemaßungen.
// Unterstützt + - * / ^ %, Klammern, Funktionen, Konstanten und Einheiten (mm, cm, m, in, ft, deg, rad).
// Längen werden intern in mm, Winkel in Grad geführt.

const UNITS = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8, deg: 1, rad: 180 / Math.PI, '°': 1 };
const FUNCS = {
  sin: (x) => Math.sin((x * Math.PI) / 180),
  cos: (x) => Math.cos((x * Math.PI) / 180),
  tan: (x) => Math.tan((x * Math.PI) / 180),
  asin: (x) => (Math.asin(x) * 180) / Math.PI,
  acos: (x) => (Math.acos(x) * 180) / Math.PI,
  atan: (x) => (Math.atan(x) * 180) / Math.PI,
  sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
  min: Math.min, max: Math.max, log: Math.log10, ln: Math.log, exp: Math.exp, pow: Math.pow,
};
const CONSTS = { PI: Math.PI, pi: Math.PI, E: Math.E };

function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      if (src[j] === 'e' || src[j] === 'E') {
        let k = j + 1;
        if (src[k] === '+' || src[k] === '-') k++;
        if (/[0-9]/.test(src[k] || '')) { j = k; while (j < src.length && /[0-9]/.test(src[j])) j++; }
      }
      out.push({ t: 'num', v: parseFloat(src.slice(i, j).replace(',', '.')) });
      i = j; continue;
    }
    if (c === ',' && /[0-9]/.test(src[i + 1] || '') && out.length && out[out.length - 1].t === 'num' && !/\s/.test(src[i - 1])) {
      // deutsches Dezimalkomma direkt nach einer Zahl: "12,5"
      let j = i + 1;
      while (j < src.length && /[0-9]/.test(src[j])) j++;
      const prev = out.pop();
      out.push({ t: 'num', v: parseFloat(String(prev.v) + '.' + src.slice(i + 1, j)) });
      i = j; continue;
    }
    if (/[A-Za-z_°äöüÄÖÜß]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_°äöüÄÖÜß]/.test(src[j])) j++;
      out.push({ t: 'id', v: src.slice(i, j) });
      i = j; continue;
    }
    if ('+-*/^%(),'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    throw new Error(`Unerwartetes Zeichen „${c}“`);
  }
  return out;
}

function parse(tokens, scope) {
  let p = 0;
  const peek = () => tokens[p];
  const eat = (v) => {
    const t = tokens[p];
    if (!t || t.v !== v) throw new Error(`„${v}“ erwartet`);
    p++;
  };
  function expr() {
    let v = term();
    while (peek() && (peek().v === '+' || peek().v === '-')) {
      const op = tokens[p++].v;
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  function term() {
    let v = unary();
    while (peek() && (peek().v === '*' || peek().v === '/' || peek().v === '%')) {
      const op = tokens[p++].v;
      const r = unary();
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  }
  function unary() {
    if (peek() && peek().v === '-') { p++; return -unary(); }
    if (peek() && peek().v === '+') { p++; return unary(); }
    return power();
  }
  function power() {
    const b = postfix();
    if (peek() && peek().v === '^') { p++; return Math.pow(b, unary()); }
    return b;
  }
  function postfix() {
    let v = atom();
    // Einheit direkt nach einem Wert: "10 mm", "2in", "45deg"
    const t = peek();
    if (t && t.t === 'id' && UNITS[t.v] !== undefined && !(t.v in scope)) { p++; v *= UNITS[t.v]; }
    return v;
  }
  function atom() {
    const t = tokens[p++];
    if (!t) throw new Error('Unvollständiger Ausdruck');
    if (t.t === 'num') return t.v;
    if (t.v === '(') { const v = expr(); eat(')'); return v; }
    if (t.t === 'id') {
      if (peek() && peek().v === '(' && FUNCS[t.v]) {
        p++;
        const args = [];
        if (peek() && peek().v !== ')') {
          args.push(expr());
          while (peek() && peek().v === ',') { p++; args.push(expr()); }
        }
        eat(')');
        return FUNCS[t.v](...args);
      }
      if (t.v in scope) return scope[t.v];
      if (t.v in CONSTS) return CONSTS[t.v];
      throw new Error(`Unbekannter Name „${t.v}“`);
    }
    throw new Error(`Unerwartetes „${t.v}“`);
  }
  const v = expr();
  if (p < tokens.length) throw new Error(`Unerwartetes „${tokens[p].v}“`);
  return v;
}

export function evaluate(src, scope = {}) {
  if (typeof src === 'number') return src;
  const s = String(src ?? '').trim();
  if (!s) throw new Error('Leerer Ausdruck');
  const v = parse(tokenize(s), scope);
  if (!Number.isFinite(v)) throw new Error('Ergebnis ist keine Zahl');
  return v;
}

export function tryEvaluate(src, scope, fallback = NaN) {
  try { return evaluate(src, scope); } catch { return fallback; }
}

export function referencedNames(src) {
  try {
    return tokenize(String(src)).filter((t) => t.t === 'id' && !FUNCS[t.v] && !CONSTS[t.v] && UNITS[t.v] === undefined).map((t) => t.v);
  } catch { return []; }
}

export const isValidName = (n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) && !FUNCS[n] && !CONSTS[n] && UNITS[n] === undefined;

// Benutzerparameter in Abhängigkeitsreihenfolge auswerten.
export function evaluateParams(params) {
  const scope = {};
  const errors = {};
  let pending = params.slice();
  for (let guard = 0; guard < params.length + 1 && pending.length; guard++) {
    const next = [];
    for (const prm of pending) {
      const refs = referencedNames(prm.expr);
      if (refs.some((r) => !(r in scope) && pending.some((q) => q.name === r && q !== prm))) { next.push(prm); continue; }
      try { scope[prm.name] = evaluate(prm.expr, scope); } catch (e) { errors[prm.name] = e.message; scope[prm.name] = NaN; }
    }
    if (next.length === pending.length) {
      for (const prm of next) { errors[prm.name] = 'Zirkulärer Bezug'; scope[prm.name] = NaN; }
      break;
    }
    pending = next;
  }
  return { scope, errors };
}

export function fmt(v, digits = 2) {
  if (!Number.isFinite(v)) return '–';
  const r = Math.round(v * 10 ** digits) / 10 ** digits;
  return String(Object.is(r, -0) ? 0 : r);
}
