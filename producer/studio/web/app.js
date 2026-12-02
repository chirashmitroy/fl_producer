/* ---- js/core/utils.js ---- */
/**
 * Small shared helpers
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_TRACKS = 10;

/* ---- js/core/files.js ---- */
/**
 * Saving files. On claude.ai the page uses the "downloads" capability (asks the viewer to confirm);
 * everywhere else (local server, double-clicked file) it falls back to a normal browser download.
 * Returns true when a file was handed to the browser, false if the viewer declined or it failed.
 */
async function saveFile(filename, data, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime || 'application/json' });
  try {
    const d = window.claude && window.claude.use ? await window.claude.use('downloads') : null;
    if (d) { await d.save({ filename, data: data instanceof Blob ? data : String(data) }); return true; }
  } catch (e) { if (e && e.code === 'declined') return false; }
  try {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.append(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); return true;
  } catch (e) { return false; }
}

/* ---- js/core/formula-engine.js ---- */
/**
 * Formula engine: tokenizer, parser and the built-in functions (sin, pick, euclid, rnd, ...)
 */
const TAU = Math.PI * 2;
const CONSTS = { pi: Math.PI, tau: TAU, e: Math.E, phi: (1 + Math.sqrt(5)) / 2 };
const VARS = new Set(['x', 'i', 'bar', 'beat', 'step', 'y', 'loop', 'prog']);
const RESERVED = new Set(['x', 'i', 'e', 'y']);
const mod = (a, b) => (b === 0 ? 0 : a - b * Math.floor(a / b));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const hash = (n) => {
  let h = (Math.imul(n | 0, 374761393) + 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};
const FUNCS = {
  sin: [1, Math.sin], cos: [1, Math.cos], tan: [1, Math.tan], asin: [1, Math.asin], acos: [1, Math.acos], atan: [1, Math.atan],
  atan2: [2, Math.atan2], sinh: [1, Math.sinh], cosh: [1, Math.cosh], tanh: [1, Math.tanh],
  exp: [1, Math.exp], ln: [1, Math.log], log: [1, Math.log10], log2: [1, Math.log2], sqrt: [1, Math.sqrt], cbrt: [1, Math.cbrt],
  abs: [1, Math.abs], floor: [1, Math.floor], ceil: [1, Math.ceil], round: [1, Math.round], trunc: [1, Math.trunc],
  sign: [1, Math.sign], fract: [1, (v) => v - Math.floor(v)], pow: [2, Math.pow], mod: [2, mod],
  clamp: [3, clamp], mix: [3, (a, b, t) => a + (b - a) * t], lerp: [3, (a, b, t) => a + (b - a) * t],
  step: [2, (e, v) => (v >= e ? 1 : 0)],
  smooth: [1, (v) => { const t = clamp(v, 0, 1); return t * t * (3 - 2 * t); }],
  saw: [1, (v) => 2 * (v - Math.floor(v)) - 1],
  tri: [1, (v) => 4 * Math.abs(v - Math.floor(v + 0.5)) - 1],
  sq: [1, (v) => (v - Math.floor(v) < 0.5 ? 1 : -1)],
  pulse: [2, (v, w) => (v - Math.floor(v) < w ? 1 : 0)],
  gauss: [3, (v, m, s) => Math.exp(-(((v - m) / (s || 1e-9)) ** 2))],
  rnd: [1, (n) => hash(Math.floor(n))],
  noise: [1, (v) => { const i0 = Math.floor(v), f = v - i0, u = f * f * (3 - 2 * f); return hash(i0) * (1 - u) + hash(i0 + 1) * u; }],
  euclid: [3, (i, k, n) => { n = Math.max(1, Math.floor(n)); k = clamp(Math.floor(k), 0, n); const j = mod(Math.floor(i), n); return (j * k) % n < k ? 1 : 0; }],
  mandel: [2, (cr, ci) => { let zr = 0, zi = 0, n = 0; while (n < 48 && zr * zr + zi * zi <= 4) { const t = zr * zr - zi * zi + cr; zi = 2 * zr * zi + ci; zr = t; n++; } return n; }],
  not: [1, (v) => (v ? 0 : 1)],
  and: [2, (a, b) => (a && b ? 1 : 0)],
  or: [2, (a, b) => (a || b ? 1 : 0)],
  if: [3, (c, a, b) => (c ? a : b)],
};
const VARIADIC = {
  min: (...a) => Math.min(...a), max: (...a) => Math.max(...a),
  pick: (i, ...v) => (v.length ? v[mod(Math.floor(i), v.length)] : NaN),
};
const FUNC_NAMES = new Set([...Object.keys(FUNCS), ...Object.keys(VARIADIC), 'sum']);

function normalizeSrc(s) {
  return String(s).replace(/[×·]/g, '*').replace(/÷/g, '/').replace(/[−–]/g, '-').replace(/²/g, '^2').replace(/³/g, '^3').replace(/π/g, ' pi ').replace(/\*\*/g, '^');
}
function tokenize(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i));
      if (!m) throw new Error('Cannot read a number near "' + src.slice(i, i + 4) + '"');
      toks.push({ t: 'num', v: parseFloat(m[0]) }); i += m[0].length; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      toks.push({ t: 'id', v: m[0] }); i += m[0].length; continue;
    }
    const two = src.substr(i, 2);
    if (['<=', '>=', '==', '!='].includes(two)) { toks.push({ t: 'op', v: two }); i += 2; continue; }
    if ('+-*/^%(),<>|='.includes(c)) { toks.push({ t: 'op', v: c === '=' ? '==' : c }); i++; continue; }
    throw new Error('Unexpected character "' + c + '"');
  }
  return toks;
}
function compileFormula(source) {
  const src = normalizeSrc(source || '');
  if (!src.trim()) return { empty: true, params: [] };
  try {
    const toks = tokenize(src);
    let p = 0;
    const used = new Set(), bound = new Set();
    const show = (t) => (t ? String(t.v) : 'the end');
    const isOp = (v) => toks[p] && toks[p].t === 'op' && toks[p].v === v;
    const expect = (v) => { if (!isOp(v)) throw new Error('Expected "' + v + '" but found ' + (toks[p] ? '"' + show(toks[p]) + '"' : 'the end of the formula')); p++; };
    const CMP = ['<', '>', '<=', '>=', '==', '!='];
    function cmp() {
      let l = add();
      while (toks[p] && toks[p].t === 'op' && CMP.includes(toks[p].v)) {
        const op = toks[p++].v, a = l, b = add();
        l = op === '<' ? (e) => (a(e) < b(e) ? 1 : 0) : op === '>' ? (e) => (a(e) > b(e) ? 1 : 0) : op === '<=' ? (e) => (a(e) <= b(e) + 1e-9 ? 1 : 0)
          : op === '>=' ? (e) => (a(e) >= b(e) - 1e-9 ? 1 : 0) : op === '==' ? (e) => (Math.abs(a(e) - b(e)) < 1e-9 ? 1 : 0) : (e) => (Math.abs(a(e) - b(e)) < 1e-9 ? 0 : 1);
      }
      return l;
    }
    function add() {
      let l = term();
      while (isOp('+') || isOp('-')) { const op = toks[p++].v, a = l, b = term(); l = op === '+' ? (e) => a(e) + b(e) : (e) => a(e) - b(e); }
      return l;
    }
    function term() {
      let l = unary();
      for (;;) {
        const t = toks[p];
        if (!t) break;
        if (t.t === 'op' && t.v === '*') { p++; const a = l, b = unary(); l = (e) => a(e) * b(e); }
        else if (t.t === 'op' && t.v === '/') { p++; const a = l, b = unary(); l = (e) => a(e) / b(e); }
        else if ((t.t === 'op' && t.v === '%') || (t.t === 'id' && t.v === 'mod')) { p++; const a = l, b = unary(); l = (e) => mod(a(e), b(e)); }
        else if ((t.t === 'id' && t.v !== 'mod') || (t.t === 'op' && t.v === '(') || t.t === 'num') {
          if (t.t === 'num' && toks[p - 1] && toks[p - 1].t === 'num') break;
          const a = l, b = unary(); l = (e) => a(e) * b(e);
        } else break;
      }
      return l;
    }
    function unary() {
      if (isOp('-')) { p++; const a = unary(); return (e) => -a(e); }
      if (isOp('+')) { p++; return unary(); }
      return power();
    }
    function power() {
      const base = primary();
      if (isOp('^')) { p++; const ex = unary(); return (e) => Math.pow(base(e), ex(e)); }
      return base;
    }
    function primary() {
      const t = toks[p];
      if (!t) throw new Error('The formula ends too early');
      if (t.t === 'num') { p++; const v = t.v; return () => v; }
      if (t.t === 'op' && t.v === '(') { p++; const v = cmp(); expect(')'); return v; }
      if (t.t === 'op' && t.v === '|') { p++; const v = cmp(); expect('|'); return (e) => Math.abs(v(e)); }
      if (t.t === 'id') {
        p++;
        const name = t.v;
        const call = isOp('(');
        if (call && FUNC_NAMES.has(name)) {
          p++;
          if (name === 'sum') {
            const v = toks[p];
            if (!v || v.t !== 'id') throw new Error('sum needs a counter name first, like sum(k,0,3,0.5^k)');
            p++; bound.add(v.v); expect(',');
            const lo = cmp(); expect(','); const hi = cmp(); expect(','); const body = cmp(); expect(')');
            const nm = v.v;
            return (e) => { const a = Math.round(lo(e)), b = Math.min(Math.round(hi(e)), a + 200), old = e[nm]; let s = 0; for (let k = a; k <= b; k++) { e[nm] = k; s += body(e); } e[nm] = old; return s; };
          }
          const args = [];
          if (!isOp(')')) { args.push(cmp()); while (isOp(',')) { p++; args.push(cmp()); } }
          expect(')');
          if (VARIADIC[name]) {
            const f = VARIADIC[name];
            if (!args.length) throw new Error(name + ' needs at least one value');
            return (e) => f(...args.map((a) => a(e)));
          }
          const [ar, f] = FUNCS[name];
          if (args.length !== ar) throw new Error(name + ' takes ' + ar + ' value' + (ar > 1 ? 's' : '') + ' but got ' + args.length);
          if (ar === 1) { const a0 = args[0]; return (e) => f(a0(e)); }
          if (ar === 2) { const [a0, a1] = args; return (e) => f(a0(e), a1(e)); }
          const [a0, a1, a2] = args; return (e) => f(a0(e), a1(e), a2(e));
        }
        if (bound.has(name)) return (e) => e[name];
        if (name in CONSTS && !VARS.has(name)) { const v = CONSTS[name]; return () => v; }
        if (VARS.has(name)) return (e) => e[name];
        if (name.length === 1) { used.add(name); return (e) => e[name]; }
        if (call) throw new Error('Unknown function "' + name + '"');
        throw new Error('Unknown name "' + name + '". Single letters like a, b, c become sliders.');
      }
      throw new Error('Unexpected "' + show(t) + '"');
    }
    const fn = cmp();
    if (p < toks.length) throw new Error('Unexpected "' + show(toks[p]) + '"');
    const params = [...used].filter((n) => !bound.has(n) && !RESERVED.has(n));
    return { fn, params };
  } catch (err) {
    return { error: err.message, params: [] };
  }
}

/* ---- js/core/music-theory.js ---- */
/**
 * Music theory: scales, chords, key names
 */
const SCALES = {
  minor: { n: 'Minor', s: [0, 2, 3, 5, 7, 8, 10] }, major: { n: 'Major', s: [0, 2, 4, 5, 7, 9, 11] },
  dorian: { n: 'Dorian', s: [0, 2, 3, 5, 7, 9, 10] }, phrygian: { n: 'Phrygian', s: [0, 1, 3, 5, 7, 8, 10] },
  lydian: { n: 'Lydian', s: [0, 2, 4, 6, 7, 9, 11] }, mixo: { n: 'Mixolydian', s: [0, 2, 4, 5, 7, 9, 10] },
  harm: { n: 'Harmonic minor', s: [0, 2, 3, 5, 7, 8, 11] }, pmin: { n: 'Minor pentatonic', s: [0, 3, 5, 7, 10] },
  pmaj: { n: 'Major pentatonic', s: [0, 2, 4, 7, 9] }, blues: { n: 'Blues', s: [0, 3, 5, 6, 7, 10] },
  whole: { n: 'Whole tone', s: [0, 2, 4, 6, 8, 10] }, hira: { n: 'Hirajoshi', s: [0, 2, 3, 7, 8] },
  arab: { n: 'Arabic', s: [0, 1, 4, 5, 7, 8, 11] }, chrom: { n: 'Chromatic (all notes)', s: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
};
const KEYS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const CHORDS = {
  single: { n: 'Single note', d: () => [0] }, octave: { n: 'Octave', d: (n) => [0, n] }, power: { n: 'Power (root + 5th)', d: () => [0, 4] },
  triad: { n: 'Triad', d: () => [0, 2, 4] }, seventh: { n: '7th chord', d: () => [0, 2, 4, 6] }, sus: { n: 'Suspended', d: () => [0, 3, 4] },
  open: { n: 'Open voicing', d: (n) => [0, 4, n + 2] },
};
const RES_OPTS = [[0.25, 'once per bar'], [0.5, 'every 2 beats'], [1, 'every beat'], [2, '8th notes'], [3, '8th triplets'], [4, '16th notes'], [6, '16th triplets'], [8, '32nd notes'], [12, '32nd triplets'], [16, '64th notes']];

/* ---- js/audio/instruments.js ---- */
/**
 * Instrument and drum definitions (parameters and schemas for the Sound panel)
 */
const TONAL_BASE = { wave: 'sawtooth', voices: 1, detune: 8, sub: 0, noise: 0, cutoff: 4000, res: 1, fenv: 0, fdecay: 0.2, attack: 0.005, decay: 0.3, sustain: 0.6, release: 0.2, fmRatio: 0, fmIndex: 0, fmDecay: 0.3, vib: 0, vibRate: 5, grit: 0, crush: 0, form: 0, vowel: 0, vrate: 0, lvl: 0.5 };
const S = (k, label, min, max, step, extra) => Object.assign({ k, label, min, max, step }, extra || {});
const TONAL_SCHEMA = [
  { g: 'Oscillator', items: [
    { k: 'wave', label: 'Wave', sel: ['sine', 'triangle', 'sawtooth', 'square'] },
    S('voices', 'Unison voices', 1, 7, 1), S('detune', 'Unison detune (cents)', 0, 60, 1),
    S('sub', 'Sub oscillator', 0, 1, 0.01), S('noise', 'Breath / noise', 0, 1, 0.01)] },
  { g: 'Filter', items: [
    S('cutoff', 'Cutoff (Hz)', 80, 16000, 1, { log: true }), S('res', 'Resonance', 0.1, 20, 0.1),
    S('fenv', 'Filter envelope (octaves)', 0, 6, 0.1), S('fdecay', 'Filter envelope decay (s)', 0.02, 2, 0.01)] },
  { g: 'Envelope', items: [
    S('attack', 'Attack (s)', 0.001, 2, 0.001, { log: true }), S('decay', 'Decay (s)', 0.01, 3, 0.01, { log: true }),
    S('sustain', 'Sustain', 0, 1, 0.01), S('release', 'Release (s)', 0.01, 4, 0.01, { log: true })] },
  { g: 'FM (bells, e-piano)', items: [
    S('fmRatio', 'FM ratio (0 = off)', 0, 12, 0.01), S('fmIndex', 'FM amount', 0, 8, 0.01), S('fmDecay', 'FM decay (s)', 0.02, 3, 0.01)] },
  { g: 'Vibrato', items: [S('vib', 'Depth (cents)', 0, 60, 1), S('vibRate', 'Rate (Hz)', 0.5, 12, 0.1)] },
  { g: 'Grit', items: [S('grit', 'Drive', 0, 1, 0.01), S('crush', 'Bit crush', 0, 1, 0.01)] },
];
const VOICE_SCHEMA = TONAL_SCHEMA.concat([{ g: 'Vocal formants', items: [S('form', 'Vowel amount', 0, 1, 0.01), S('vowel', 'Start vowel (a e i o u)', 0, 4, 0.01), S('vrate', 'Vowel changes per second', 0, 12, 0.1)] }]);
const T = (p, o) => ({ kind: 'tonal', oct: 0, schema: TONAL_SCHEMA, p: Object.assign({}, TONAL_BASE, p), ...o });
const FOLLOW = S('follow', 'Follow pitch', 0, 1, 0.01);
const INST = {
  /* drums */
  kick: { name: 'Kick', cat: 'Drums', kind: 'drum', oct: 0, p: { tune: 50, punch: 2.6, pdec: 0.05, decay: 0.5, click: 0.35, drive: 0.25, follow: 0, lvl: 1 },
    schema: [{ g: 'Kick', items: [S('tune', 'Tune (Hz)', 30, 120, 1), S('punch', 'Pitch drop (octaves)', 0, 4, 0.05), S('pdec', 'Drop time (s)', 0.01, 0.3, 0.005), S('decay', 'Length (s)', 0.1, 1.6, 0.01), S('click', 'Click', 0, 1, 0.01), S('drive', 'Drive', 0, 1, 0.01), FOLLOW] }] },
  snare: { name: 'Snare', cat: 'Drums', kind: 'drum', oct: 0, p: { tune: 190, noise: 0.7, decay: 0.22, snap: 1800, follow: 0, lvl: 1 },
    schema: [{ g: 'Snare', items: [S('tune', 'Body tune (Hz)', 100, 400, 1), S('noise', 'Noise amount', 0, 1, 0.01), S('decay', 'Length (s)', 0.05, 0.8, 0.01), S('snap', 'Snap brightness (Hz)', 500, 6000, 10), FOLLOW] }] },
  clap: { name: 'Clap', cat: 'Drums', kind: 'drum', oct: 0, p: { decay: 0.28, tone: 1500, spread: 0.012, lvl: 1 },
    schema: [{ g: 'Clap', items: [S('decay', 'Length (s)', 0.05, 0.8, 0.01), S('tone', 'Tone (Hz)', 600, 4000, 10), S('spread', 'Hand spread (s)', 0.002, 0.03, 0.001)] }] },
  hat: { name: 'Closed Hat', cat: 'Drums', kind: 'drum', oct: 0, p: { decay: 0.06, hp: 7500, metal: 0.5, lvl: 1 },
    schema: [{ g: 'Hat', items: [S('decay', 'Length (s)', 0.01, 0.4, 0.005), S('hp', 'Brightness (Hz)', 3000, 12000, 50), S('metal', 'Metallic', 0, 1, 0.01)] }] },
  ohat: { name: 'Open Hat', cat: 'Drums', kind: 'drum', oct: 0, p: { decay: 0.35, hp: 7000, metal: 0.55, lvl: 1 },
    schema: [{ g: 'Hat', items: [S('decay', 'Length (s)', 0.05, 1.2, 0.01), S('hp', 'Brightness (Hz)', 3000, 12000, 50), S('metal', 'Metallic', 0, 1, 0.01)] }] },
  tom: { name: 'Tom', cat: 'Drums', kind: 'drum', oct: 0, p: { tune: 110, punch: 1, decay: 0.38, follow: 0.8, lvl: 1 },
    schema: [{ g: 'Tom', items: [S('tune', 'Tune (Hz)', 60, 300, 1), S('punch', 'Pitch drop (octaves)', 0, 2, 0.05), S('decay', 'Length (s)', 0.1, 1, 0.01), FOLLOW] }] },
  rim: { name: 'Rimshot', cat: 'Drums', kind: 'drum', oct: 0, p: { tune: 1600, decay: 0.04, lvl: 1 },
    schema: [{ g: 'Rimshot', items: [S('tune', 'Tune (Hz)', 600, 3000, 10), S('decay', 'Length (s)', 0.01, 0.2, 0.005)] }] },
  cowbell: { name: 'Cowbell', cat: 'Drums', kind: 'drum', oct: 0, p: { tune: 540, decay: 0.3, follow: 0.5, lvl: 1 },
    schema: [{ g: 'Cowbell', items: [S('tune', 'Tune (Hz)', 300, 900, 1), S('decay', 'Length (s)', 0.05, 1, 0.01), FOLLOW] }] },
  crash: { name: 'Crash', cat: 'Drums', kind: 'drum', oct: 0, p: { decay: 1.6, hp: 3500, lvl: 1 },
    schema: [{ g: 'Crash', items: [S('decay', 'Length (s)', 0.3, 4, 0.05), S('hp', 'Brightness (Hz)', 1500, 9000, 50)] }] },
  shaker: { name: 'Shaker', cat: 'Drums', kind: 'drum', oct: 0, p: { decay: 0.07, tone: 5500, lvl: 1 },
    schema: [{ g: 'Shaker', items: [S('decay', 'Length (s)', 0.02, 0.4, 0.005), S('tone', 'Tone (Hz)', 2000, 10000, 50)] }] },
  /* bass */
  sub: T({ wave: 'sine', sub: 0.4, cutoff: 900, attack: 0.005, decay: 0.2, sustain: 0.9, release: 0.12, lvl: 0.6 }, { name: 'Sub Bass', cat: 'Bass', oct: -2 }),
  sbass: T({ wave: 'sawtooth', voices: 2, detune: 8, sub: 0.3, cutoff: 700, res: 4, fenv: 2.5, fdecay: 0.2, attack: 0.004, decay: 0.25, sustain: 0.7, release: 0.1, lvl: 0.5 }, { name: 'Synth Bass', cat: 'Bass', oct: -2 }),
  acid: T({ wave: 'sawtooth', cutoff: 500, res: 12, fenv: 3.5, fdecay: 0.18, attack: 0.003, decay: 0.2, sustain: 0.4, release: 0.08, lvl: 0.45 }, { name: 'Acid Bass', cat: 'Bass', oct: -2 }),
  reese: T({ wave: 'sawtooth', voices: 3, detune: 30, sub: 0.5, cutoff: 700, res: 2, attack: 0.02, decay: 0.3, sustain: 0.9, release: 0.2, grit: 0.45, lvl: 0.4 }, { name: 'Reese Bass', cat: 'Bass', oct: -2 }),
  /* keys */
  epiano: T({ wave: 'sine', fmRatio: 1, fmIndex: 1.6, fmDecay: 0.6, cutoff: 6000, attack: 0.002, decay: 1.0, sustain: 0.15, release: 0.4, lvl: 0.6 }, { name: 'Electric Piano', cat: 'Keys' }),
  piano: T({ wave: 'triangle', voices: 3, detune: 4, fmRatio: 2, fmIndex: 0.7, fmDecay: 0.25, cutoff: 5000, attack: 0.002, decay: 0.9, sustain: 0.1, release: 0.35, lvl: 0.5 }, { name: 'Soft Piano', cat: 'Keys' }),
  organ: T({ wave: 'sawtooth', sub: 0.6, cutoff: 1800, attack: 0.01, decay: 0.05, sustain: 1, release: 0.06, vib: 5, vibRate: 6, lvl: 0.4 }, { name: 'Organ', cat: 'Keys' }),
  clav: T({ wave: 'square', cutoff: 1800, res: 2, fenv: 2, fdecay: 0.08, attack: 0.001, decay: 0.15, sustain: 0, release: 0.08, lvl: 0.4 }, { name: 'Clavinet', cat: 'Keys' }),
  /* plucks and mallets */
  pluck: T({ wave: 'sawtooth', voices: 2, detune: 6, cutoff: 1200, res: 2, fenv: 3, fdecay: 0.15, attack: 0.001, decay: 0.35, sustain: 0, release: 0.15, lvl: 0.5 }, { name: 'Pluck', cat: 'Plucks & Bells' }),
  kalimba: T({ wave: 'sine', fmRatio: 3.5, fmIndex: 1.4, fmDecay: 0.15, cutoff: 8000, attack: 0.001, decay: 0.8, sustain: 0, release: 0.3, lvl: 0.7 }, { name: 'Kalimba', cat: 'Plucks & Bells' }),
  marimba: T({ wave: 'sine', fmRatio: 4, fmIndex: 0.8, fmDecay: 0.08, cutoff: 7000, attack: 0.001, decay: 0.5, sustain: 0, release: 0.2, lvl: 0.75 }, { name: 'Marimba', cat: 'Plucks & Bells' }),
  bell: T({ wave: 'sine', fmRatio: 3.01, fmIndex: 3, fmDecay: 1.5, cutoff: 10000, attack: 0.001, decay: 2.5, sustain: 0, release: 1.5, lvl: 0.5 }, { name: 'Bell', cat: 'Plucks & Bells', oct: 1 }),
  /* leads */
  saw: T({ wave: 'sawtooth', voices: 3, detune: 12, cutoff: 3000, res: 2, fenv: 1.5, fdecay: 0.3, attack: 0.01, decay: 0.2, sustain: 0.7, release: 0.2, vib: 8, vibRate: 5, lvl: 0.4 }, { name: 'Saw Lead', cat: 'Leads' }),
  sqlead: T({ wave: 'square', voices: 2, detune: 6, cutoff: 2500, res: 1.5, fenv: 1, fdecay: 0.2, attack: 0.005, decay: 0.15, sustain: 0.7, release: 0.15, vib: 6, vibRate: 5.5, lvl: 0.35 }, { name: 'Square Lead', cat: 'Leads' }),
  gritty: T({ wave: 'sawtooth', voices: 3, detune: 18, cutoff: 2200, res: 4, fenv: 2.5, fdecay: 0.2, attack: 0.005, decay: 0.2, sustain: 0.7, release: 0.15, vib: 5, vibRate: 5, grit: 0.6, crush: 0.15, lvl: 0.3 }, { name: 'Gritty Synth', cat: 'Leads' }),
  chip: T({ wave: 'square', cutoff: 12000, attack: 0.001, decay: 0.05, sustain: 0.8, release: 0.04, lvl: 0.3 }, { name: 'Chip Lead', cat: 'Leads' }),
  supersaw: T({ wave: 'sawtooth', voices: 7, detune: 25, cutoff: 5000, res: 1, attack: 0.01, decay: 0.3, sustain: 0.8, release: 0.3, lvl: 0.35 }, { name: 'Supersaw', cat: 'Leads' }),
  /* pads, strings, winds */
  pad: T({ wave: 'sawtooth', voices: 5, detune: 14, cutoff: 1400, res: 1, attack: 0.6, decay: 0.5, sustain: 0.8, release: 1.2, lvl: 0.28 }, { name: 'Warm Pad', cat: 'Pads & Strings' }),
  glass: T({ wave: 'triangle', voices: 3, detune: 10, fmRatio: 2, fmIndex: 0.5, fmDecay: 1.5, cutoff: 7000, attack: 0.4, decay: 0.6, sustain: 0.8, release: 1.5, lvl: 0.35 }, { name: 'Glass Pad', cat: 'Pads & Strings' }),
  strings: T({ wave: 'sawtooth', voices: 5, detune: 10, cutoff: 2200, attack: 0.3, decay: 0.4, sustain: 0.9, release: 0.6, vib: 6, vibRate: 5.2, lvl: 0.28 }, { name: 'Strings', cat: 'Pads & Strings' }),
  aah: T({ wave: 'sawtooth', voices: 3, detune: 8, cutoff: 1400, res: 2, noise: 0.08, attack: 0.4, decay: 0.4, sustain: 0.85, release: 0.8, vib: 10, vibRate: 5, form: 0.7, vowel: 0, vrate: 0, lvl: 0.62 }, { name: 'Choir Aah', cat: 'Voices', schema: VOICE_SCHEMA }),
  ooh: T({ wave: 'sawtooth', voices: 3, detune: 6, cutoff: 1200, res: 2, noise: 0.05, attack: 0.5, decay: 0.4, sustain: 0.85, release: 0.9, vib: 8, vibRate: 4.8, form: 0.75, vowel: 4, vrate: 0, lvl: 0.62 }, { name: 'Choir Ooh', cat: 'Voices', schema: VOICE_SCHEMA }),
  vocoder: T({ wave: 'sawtooth', voices: 2, detune: 5, cutoff: 6000, attack: 0.01, decay: 0.2, sustain: 0.9, release: 0.12, form: 1, vowel: 0, vrate: 5, lvl: 0.5 }, { name: 'Vocoder Voice', cat: 'Voices', schema: VOICE_SCHEMA }),
  brass: T({ wave: 'sawtooth', voices: 3, detune: 6, cutoff: 800, res: 1.5, fenv: 2, fdecay: 0.25, attack: 0.06, decay: 0.2, sustain: 0.7, release: 0.15, lvl: 0.4 }, { name: 'Brass', cat: 'Brass & Winds' }),
  brassstab: T({ wave: 'sawtooth', voices: 4, detune: 9, cutoff: 700, res: 1.5, fenv: 3, fdecay: 0.18, attack: 0.03, decay: 0.25, sustain: 0.5, release: 0.12, grit: 0.15, lvl: 0.4 }, { name: 'Brass Stab', cat: 'Brass & Winds' }),
  synthbrass: T({ wave: 'sawtooth', voices: 5, detune: 12, cutoff: 1100, res: 2, fenv: 2, fdecay: 0.3, attack: 0.05, decay: 0.3, sustain: 0.8, release: 0.2, vib: 5, vibRate: 5, lvl: 0.35 }, { name: 'Synth Brass', cat: 'Brass & Winds' }),
  flute: T({ wave: 'sine', noise: 0.12, cutoff: 4000, attack: 0.08, decay: 0.1, sustain: 0.9, release: 0.12, vib: 14, vibRate: 5.5, lvl: 0.4 }, { name: 'Flute', cat: 'Brass & Winds', oct: 1 }),
};
const INST_CATS = ['Drums', 'Bass', 'Keys', 'Plucks & Bells', 'Leads', 'Voices', 'Brass & Winds', 'Pads & Strings'];

/* ---- js/audio/engine.js ---- */
/**
 * Audio engine: Web Audio graph, mixer strips, master chain, bus effects
 */
const A = { ctx: null, vq: [], playing: false, t0: 0, rec: null, lv: {}, pk: 0, live: [], light: false };
const satCache = {};
function satCurve(amt) {
  const key = Math.round(amt * 20);
  if (satCache[key]) return satCache[key];
  const k = 1 + key * 0.6, n = 1024, c = new Float32Array(n), d = Math.tanh(k);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(k * x) / d; }
  return (satCache[key] = c);
}
const gritCache = {};
function gritCurve(grit, crush) {
  const key = Math.round(grit * 20) + ':' + Math.round(crush * 20);
  if (gritCache[key]) return gritCache[key];
  const k = 1 + grit * 14, lv = crush > 0 ? Math.pow(2, Math.max(2, 12 - crush * 10)) / 2 : 0, n = 2048, c = new Float32Array(n), d = Math.tanh(k);
  for (let i = 0; i < n; i++) { let x = (i / (n - 1)) * 2 - 1; if (grit > 0) x = Math.tanh(k * x) / d; if (lv) x = Math.round(x * lv) / lv; c[i] = x; }
  return (gritCache[key] = c);
}
function makeIR(c, decay, tone, size) {
  const sr = c.sampleRate, len = Math.max(0.2, decay) * sr | 0, buf = c.createBuffer(2, len, sr), pre = Math.floor(size * 0.02 * sr);
  const a0 = 0.08 + 0.9 * tone;
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch); let lp = 0;
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / (len - pre), env = Math.pow(1 - t, 2.2);
      const a = Math.max(0.03, a0 * (1 - 0.8 * t));
      lp += ((Math.random() * 2 - 1) * env - lp) * a; d[i] = lp * 1.6;
    }
  }
  return buf;
}
function ensureAudio() {
  if (A.ctx) { if (A.ctx.state === 'suspended') A.ctx.resume(); return true; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return false;
  const c = (A.ctx = new AC({ latencyHint: 'interactive' }));
  const nb = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), nd = nb.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  A.noise = nb;
  A.sum = c.createGain();
  A.comp = c.createDynamicsCompressor();
  A.comp.threshold.value = -14; A.comp.knee.value = 10; A.comp.ratio.value = 4; A.comp.attack.value = 0.005; A.comp.release.value = 0.18;
  A.limit = c.createDynamicsCompressor();
  A.limit.threshold.value = -2; A.limit.knee.value = 0; A.limit.ratio.value = 20; A.limit.attack.value = 0.001; A.limit.release.value = 0.05;
  A.mute = c.createGain(); A.out = c.createGain();
  A.analyser = c.createAnalyser(); A.analyser.fftSize = 1024;
  A.eqL = c.createBiquadFilter(); A.eqL.type = 'lowshelf'; A.eqL.frequency.value = 110;
  A.eqM = c.createBiquadFilter(); A.eqM.type = 'peaking'; A.eqM.frequency.value = 1400; A.eqM.Q.value = 0.8;
  A.eqH = c.createBiquadFilter(); A.eqH.type = 'highshelf'; A.eqH.frequency.value = 6500;
  A.hpf = c.createBiquadFilter(); A.hpf.type = 'highpass'; A.hpf.frequency.value = 20; A.hpf.Q.value = 0.7;
  A.lpf = c.createBiquadFilter(); A.lpf.type = 'lowpass'; A.lpf.frequency.value = 20000; A.lpf.Q.value = 0.7;
  A.fxIn = c.createGain(); A.fxOut = c.createGain(); A.sum.connect(A.fxIn); A.fxIn.connect(A.fxOut); A.fxOut.connect(A.eqL); A.eqL.connect(A.eqM); A.eqM.connect(A.eqH); A.eqH.connect(A.hpf); A.hpf.connect(A.lpf); A.lpf.connect(A.comp); A.comp.connect(A.limit); A.limit.connect(A.mute); A.mute.connect(A.out); A.out.connect(c.destination); A.out.connect(A.analyser);
  try { A.recDest = c.createMediaStreamDestination(); A.out.connect(A.recDest); } catch (e) { A.recDest = null; }
  A.dry = c.createGain(); A.dry.connect(A.sum);
  // reverb
  A.revIn = c.createGain(); A.conv = c.createConvolver(); A.revOut = c.createGain();
  A.revIn.connect(A.conv); A.conv.connect(A.revOut); A.revOut.connect(A.sum);
  // ping-pong delay
  A.dlyIn = c.createGain(); A.dL = c.createDelay(2); A.dR = c.createDelay(2); A.dFb = c.createGain(); A.dTone = c.createBiquadFilter(); A.dTone.type = 'lowpass';
  A.dOut = c.createGain(); const pl = c.createStereoPanner(), pr = c.createStereoPanner(); pl.pan.value = -0.7; pr.pan.value = 0.7;
  A.dlyIn.connect(A.dL); A.dL.connect(A.dTone); A.dTone.connect(A.dFb); A.dFb.connect(A.dR); A.dR.connect(A.dL);
  A.dL.connect(pl); A.dR.connect(pr); pl.connect(A.dOut); pr.connect(A.dOut); A.dOut.connect(A.sum);
  buildBusFx(c);
  A.strips = new Map();
  applyFx(); applyMaster();
  return true;
}
/* chorus, phaser and bitcrusher sit in parallel on the master bus */
const crushCache = {};
function crushCurve(bits) {
  if (crushCache[bits]) return crushCache[bits];
  const lv = Math.pow(2, bits) / 2, n = 4096, c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.round(x * lv) / lv; }
  return (crushCache[bits] = c);
}
function buildBusFx(c) {
  A.chG = c.createGain(); A.chG.connect(A.fxOut); A.chD = []; A.chL = [];
  for (let k = 0; k < 2; k++) {
    const d = c.createDelay(0.1), lfo = c.createOscillator(), lg = c.createGain(), pn = c.createStereoPanner();
    d.delayTime.value = 0.02 + k * 0.009; lfo.type = 'sine'; lfo.frequency.value = 0.8 * (1 + k * 0.17); pn.pan.value = k ? 0.65 : -0.65;
    lfo.connect(lg); lg.connect(d.delayTime); A.fxIn.connect(d); d.connect(pn); pn.connect(A.chG); lfo.start(); A.chD.push(lg); A.chL.push(lfo);
  }
  A.phG = c.createGain(); A.phG.connect(A.fxOut); A.phLfo = c.createOscillator(); A.phLfo.frequency.value = 0.35; A.phLfo.start(); A.phA = []; A.phB = [];
  let prev = null; const fbD = c.createDelay(0.05); fbD.delayTime.value = 0.004; A.phFbG = c.createGain(); A.phFbG.gain.value = 0;
  for (let j = 0; j < 4; j++) {
    const ap = c.createBiquadFilter(), base = 400 * Math.pow(1.7, j), lg = c.createGain(); ap.type = 'allpass'; ap.Q.value = 0.9; ap.frequency.value = base;
    lg.gain.value = base * 0.5; A.phLfo.connect(lg); lg.connect(ap.frequency); A.phA.push(ap); A.phB.push([lg, base]);
    if (prev) prev.connect(ap); else { A.fxIn.connect(ap); fbD.connect(ap); }
    prev = ap;
  }
  prev.connect(A.phG); prev.connect(A.phFbG); A.phFbG.connect(fbD);
  A.bcWs = c.createWaveShaper(); A.bcG = c.createGain(); A.bcG.gain.value = 0; A.fxIn.connect(A.bcWs); A.bcWs.connect(A.bcG); A.bcG.connect(A.fxOut); A.bcBits = 0;
}
const fxv = (k) => (A.auto && k in A.auto ? A.auto[k] : k === 'master' ? S_.master : S_.fx[k]);
function applyFx() {
  if (!A.ctx) return;
  const f = S_.fx, c = A.ctx;
  clearTimeout(A._irT);
  A._irT = setTimeout(() => { A.conv.buffer = makeIR(c, A.light ? Math.min(f.revDecay, 3.2) : f.revDecay, f.revTone, f.revSize); }, 120);
  applyFxLive();
}
function applyFxLive() {
  if (!A.ctx) return;
  const f = S_.fx, now = A.ctx.currentTime, v = fxv, T = (p, val, tc) => p.setTargetAtTime(val, now, tc || 0.03);
  T(A.revOut.gain, f.revOn ? v('revLevel') : 0);
  const spb = 60 / S_.bpm;
  T(A.dL.delayTime, Math.max(0.01, spb * f.dlyDiv), 0.05); T(A.dR.delayTime, Math.max(0.01, spb * f.dlyDiv), 0.05);
  T(A.dFb.gain, clamp(f.dlyFb, 0, 0.92)); T(A.dTone.frequency, 500 * Math.pow(30, f.dlyTone));
  T(A.dOut.gain, f.dlyOn ? v('dlyLevel') : 0);
  T(A.comp.threshold, f.compOn ? -4 - f.glue * 26 : 0); T(A.comp.ratio, f.compOn ? 2 + f.glue * 8 : 1);
  T(A.limit.threshold, f.limOn ? -2 : 0); T(A.limit.ratio, f.limOn ? 20 : 1);
  T(A.eqL.gain, v('eqLo')); T(A.eqM.gain, v('eqMid')); T(A.eqH.gain, v('eqHi'));
  T(A.hpf.frequency, v('hp')); T(A.lpf.frequency, v('lp'));
  // bus effects
  T(A.chG.gain, f.chOn ? v('chMix') : 0);
  const cr = v('chRate'); A.chL.forEach((o, k) => T(o.frequency, cr * (1 + k * 0.17))); A.chD.forEach((g) => T(g.gain, 0.0012 + v('chDepth') * 0.0055));
  T(A.phG.gain, f.phOn ? v('phMix') : 0); T(A.phLfo.frequency, v('phRate'));
  A.phB.forEach(([g, base]) => T(g.gain, base * 0.85 * v('phDepth'))); T(A.phFbG.gain, clamp(v('phFb'), 0, 0.85) * 0.8);
  T(A.bcG.gain, f.bcOn ? v('bcMix') : 0);
  const bits = Math.round(clamp(v('bcBits'), 2, 12)); if (bits !== A.bcBits) { A.bcBits = bits; A.bcWs.curve = crushCurve(bits); }
}
function applyMaster() { if (A.ctx) A.out.gain.setTargetAtTime(fxv('master') * 1.1, A.ctx.currentTime, 0.02); }
function audible(track) { const any = S_.tracks.some((t) => t.solo); return !track.mute && (!any || track.solo); }
function stripFor(layer) {
  let s = A.strips.get(layer.id);
  if (s) return s;
  const c = A.ctx;
  s = { input: c.createGain(), ws: c.createWaveShaper(), pan: c.createStereoPanner(), out: c.createGain(), rs: c.createGain(), ds: c.createGain() };
  s.input.connect(s.ws); s.ws.connect(s.pan); s.pan.connect(s.out);
  s.out.connect(A.dry); s.out.connect(s.rs); s.rs.connect(A.revIn); s.out.connect(s.ds); s.ds.connect(A.dlyIn);
  A.strips.set(layer.id, s);
  return s;
}
function applyStrips() {
  if (V.ok) V.force = 2;
  if (!A.ctx) return;
  const now = A.ctx.currentTime, live = new Set();
  for (const t of S_.tracks) for (const l of t.layers) {
    live.add(l.id);
    const s = stripFor(l);
    const at = A.autoT && A.autoT[t.id], tv = at && at.vol != null ? at.vol : t.vol, tp = at && at.pan != null ? at.pan : t.pan || 0;
    const g = (audible(t) && !l.mute ? 1 : 0) * Math.pow(l.vol, 1.8) * 1.3 * Math.pow(tv, 1.8) * 1.2;
    s.out.gain.setTargetAtTime(g, now, 0.02);
    s.pan.pan.setTargetAtTime(clamp(l.pan + tp, -1, 1), now, 0.02);
    s.rs.gain.setTargetAtTime(l.rev, now, 0.03);
    s.ds.gain.setTargetAtTime(l.dly, now, 0.03);
    const cur = l.drive > 0.01 ? satCurve(l.drive) : null;
    if (s._curve !== cur) { s.ws.curve = cur; s._curve = cur; }
  }
  for (const [id, s] of A.strips) if (!live.has(id)) { s.out.disconnect(); s.input.disconnect(); A.strips.delete(id); }
}

/* ---- js/audio/voices.js ---- */
/**
 * Voices: how each note and drum hit is synthesised
 */
const VOWELS = [[800, 1150, 2900], [400, 1600, 2700], [350, 1700, 2700], [450, 800, 2830], [325, 700, 2530]];
function noiseSrc(c, t, dur) {
  const s = c.createBufferSource(); s.buffer = A.noise; s.loop = true;
  s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.02); return s;
}
function expEnv(param, t, peak, dur, attack) {
  param.setValueAtTime(0.0001, t); param.linearRampToValueAtTime(Math.max(0.0002, peak), t + (attack || 0.001));
  param.exponentialRampToValueAtTime(0.0001, t + (attack || 0.001) + Math.max(0.01, dur));
}
function metalBuf(c) {
  if (A.metal && A.metal.sampleRate === c.sampleRate) return A.metal;
  const sr = c.sampleRate, b = c.createBuffer(1, sr * 3, sr), d = b.getChannelData(0);
  [205.3, 304.4, 369.6, 522.7, 540, 800].forEach((f) => { const fr = (f * 2.6) / sr; for (let i = 0; i < d.length; i++) d[i] += (i * fr) % 1 < 0.5 ? 1 : -1; });
  return (A.metal = b);
}
const DRUMS = {
  kick(c, t, v, p, mul, out) {
    const o = c.createOscillator(), g = c.createGain(), ws = c.createWaveShaper(), f1 = p.tune * mul, f0 = Math.min(f1 * Math.pow(2, p.punch), 1200);
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + p.pdec);
    ws.curve = satCurve(p.drive); expEnv(g.gain, t, v * 0.95, p.decay, 0.002);
    o.connect(ws); ws.connect(g); g.connect(out); o.start(t); o.stop(t + p.decay + 0.1);
    if (p.click > 0.01) { const n = noiseSrc(c, t, 0.02), hp = c.createBiquadFilter(), ng = c.createGain(); hp.type = 'highpass'; hp.frequency.value = 1800; expEnv(ng.gain, t, v * p.click * 0.6, 0.012, 0.0005); n.connect(hp); hp.connect(ng); ng.connect(out); }
  },
  snare(c, t, v, p, mul, out) {
    const o = c.createOscillator(), og = c.createGain(); o.type = 'triangle'; o.frequency.setValueAtTime(p.tune * mul * 1.3, t); o.frequency.exponentialRampToValueAtTime(p.tune * mul, t + 0.03);
    expEnv(og.gain, t, v * 0.55 * (1 - 0.5 * p.noise), Math.min(0.14, p.decay * 0.6), 0.001); o.connect(og); og.connect(out); o.start(t); o.stop(t + 0.3);
    const n = noiseSrc(c, t, p.decay), hp = c.createBiquadFilter(), ng = c.createGain(); hp.type = 'highpass'; hp.frequency.value = p.snap;
    expEnv(ng.gain, t, v * (0.25 + 0.6 * p.noise), p.decay, 0.001); n.connect(hp); hp.connect(ng); ng.connect(out);
  },
  clap(c, t, v, p, mul, out) {
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = p.tone; bp.Q.value = 1.4; bp.connect(out);
    for (let k = 0; k < 4; k++) {
      const tt = t + k * p.spread, last = k === 3, n = noiseSrc(c, tt, last ? p.decay : 0.03), g = c.createGain();
      expEnv(g.gain, tt, v * 1.5 * (last ? 1 : 0.7), last ? p.decay : 0.012, 0.001); n.connect(g); g.connect(bp);
    }
  },
  hat(c, t, v, p, mul, out) {
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = p.hp; const g = c.createGain(); expEnv(g.gain, t, v * 0.9, p.decay, 0.001); hp.connect(g); g.connect(out);
    const n = noiseSrc(c, t, p.decay + 0.05), ng = c.createGain(); ng.gain.value = 1 - p.metal * 0.6; n.connect(ng); ng.connect(hp);
    if (p.metal > 0.01) {
      const mg = c.createGain(); mg.gain.value = p.metal * 0.18; mg.connect(hp);
      const ms = c.createBufferSource(); ms.buffer = metalBuf(c); ms.connect(mg); ms.start(t, Math.random() * 1.5); ms.stop(t + p.decay + 0.06);
    }
  },
  tom(c, t, v, p, mul, out) {
    const o = c.createOscillator(), g = c.createGain(), f1 = p.tune * mul; o.frequency.setValueAtTime(f1 * Math.pow(2, p.punch), t); o.frequency.exponentialRampToValueAtTime(f1, t + 0.07);
    expEnv(g.gain, t, v * 0.9, p.decay, 0.002); o.connect(g); g.connect(out); o.start(t); o.stop(t + p.decay + 0.1);
  },
  rim(c, t, v, p, mul, out) {
    const o = c.createOscillator(), g = c.createGain(); o.frequency.value = p.tune; expEnv(g.gain, t, v * 0.6, p.decay, 0.0005); o.connect(g); g.connect(out); o.start(t); o.stop(t + p.decay + 0.05);
    const n = noiseSrc(c, t, 0.03), hp = c.createBiquadFilter(), ng = c.createGain(); hp.type = 'highpass'; hp.frequency.value = 3000; expEnv(ng.gain, t, v * 0.5, 0.02, 0.0005); n.connect(hp); hp.connect(ng); ng.connect(out);
  },
  cowbell(c, t, v, p, mul, out) {
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = p.tune * 4.9 * mul; bp.Q.value = 2.5; const g = c.createGain(); expEnv(g.gain, t, v * 0.75, p.decay, 0.001); bp.connect(g); g.connect(out);
    [1, 1.48].forEach((r) => { const o = c.createOscillator(); o.type = 'square'; o.frequency.value = p.tune * r * mul; o.connect(bp); o.start(t); o.stop(t + p.decay + 0.1); });
  },
  crash(c, t, v, p, mul, out) {
    const n = noiseSrc(c, t, p.decay), hp = c.createBiquadFilter(), g = c.createGain(); hp.type = 'highpass'; hp.frequency.value = p.hp; expEnv(g.gain, t, v * 0.55, p.decay, 0.002); n.connect(hp); hp.connect(g); g.connect(out);
  },
  shaker(c, t, v, p, mul, out) {
    const n = noiseSrc(c, t, p.decay + 0.03), bp = c.createBiquadFilter(), g = c.createGain(); bp.type = 'bandpass'; bp.frequency.value = p.tone; bp.Q.value = 0.9; expEnv(g.gain, t, v * 1.0, p.decay, 0.012); n.connect(bp); bp.connect(g); g.connect(out);
  },
};
DRUMS.ohat = DRUMS.hat;
function playTonal(c, out, p, midi, vel, t, dur, filtMul, pan) {
  const f = 440 * Math.pow(2, (midi - 69) / 12), at = Math.max(0.001, p.attack), tEnd = t + Math.max(dur, at + 0.01), rel = Math.max(0.01, p.release);
  const amp = c.createGain(), peak = Math.max(0.0003, vel * p.lvl);
  amp.gain.setValueAtTime(0.0001, t); amp.gain.linearRampToValueAtTime(peak, t + at);
  amp.gain.setTargetAtTime(Math.max(0.0003, peak * p.sustain), t + at, Math.max(0.005, p.decay / 3));
  amp.gain.cancelScheduledValues(tEnd); amp.gain.setTargetAtTime(0.0001, tEnd, rel / 3);
  const stop = tEnd + rel * 2 + 0.05;
  const flt = c.createBiquadFilter(); flt.type = 'lowpass'; flt.Q.value = p.res;
  const base = clamp(p.cutoff * filtMul, 60, 18000);
  if (p.fenv > 0) { flt.frequency.setValueAtTime(clamp(base * Math.pow(2, p.fenv), 60, 18000), t); flt.frequency.setTargetAtTime(base, t, Math.max(0.01, p.fdecay / 3)); } else flt.frequency.value = base;
  if (p._cutCents) { flt.detune.setValueAtTime(0, t); flt.detune.linearRampToValueAtTime(p._cutCents, tEnd); }
  let dest = out;
  if (pan !== null && Math.abs(pan) > 0.001) { const pn = c.createStereoPanner(); pn.pan.value = clamp(pan, -1, 1); pn.connect(out); dest = pn; }
  const mix = c.createGain(), V = Math.max(1, Math.min(Math.round(p.voices), A.light ? 3 : 7)); mix.gain.value = 1 / Math.sqrt(V);
  let post = amp;
  if (p.grit > 0 || p.crush > 0) { const ws = c.createWaveShaper(); ws.curve = gritCurve(p.grit, p.crush); ws.connect(amp); post = ws; }
  amp.connect(dest);
  if (p.form > 0) {
    const dry = c.createGain(); dry.gain.value = 1 - p.form; mix.connect(flt); flt.connect(dry); dry.connect(post);
    const fo = c.createGain(); fo.gain.value = p.form * 3.2; fo.connect(post);
    const v0 = Math.round(clamp(p.vowel, 0, 4)), nS = p.vrate > 0 ? Math.min(40, Math.ceil((tEnd - t) * p.vrate)) : 0;
    for (let k = 0; k < 3; k++) {
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 7 + k * 2; bp.frequency.setValueAtTime(VOWELS[v0][k], t);
      for (let q = 1; q <= nS; q++) bp.frequency.setTargetAtTime(VOWELS[(v0 + q) % 5][k], t + q / p.vrate, 0.035);
      const bg = c.createGain(); bg.gain.value = [1, 0.75, 0.45][k]; mix.connect(bp); bp.connect(bg); bg.connect(fo);
    }
  } else { mix.connect(flt); flt.connect(post); }
  let lfoG = null;
  if (p.vib > 0) { const lfo = c.createOscillator(); lfo.frequency.value = p.vibRate; lfoG = c.createGain(); lfoG.gain.value = p.vib; lfo.connect(lfoG); lfo.start(t); lfo.stop(stop); }
  let mg = null;
  if (p.fmRatio > 0 && p.fmIndex > 0) {
    const mod = c.createOscillator(); mod.frequency.value = f * p.fmRatio; mg = c.createGain();
    mg.gain.setValueAtTime(p.fmIndex * f, t); mg.gain.setTargetAtTime(p.fmIndex * f * 0.04, t, Math.max(0.01, p.fmDecay / 3)); mod.connect(mg); mod.start(t); mod.stop(stop);
  }
  for (let j = 0; j < V; j++) {
    const o = c.createOscillator(); o.type = p.wave; o.frequency.value = f;
    if (V > 1) o.detune.value = (j / (V - 1) - 0.5) * 2 * p.detune;
    if (lfoG) lfoG.connect(o.detune);
    if (mg) mg.connect(o.frequency);
    o.connect(mix); o.start(t); o.stop(stop);
  }
  if (p.sub > 0) { const s = c.createOscillator(), sg = c.createGain(); s.frequency.value = f / 2; sg.gain.value = p.sub; s.connect(sg); sg.connect(mix); s.start(t); s.stop(stop); }
  if (p.noise > 0) { const n = noiseSrc(c, t, stop - t), bp = c.createBiquadFilter(), ng = c.createGain(); bp.type = 'bandpass'; bp.frequency.value = Math.min(f * 2, 12000); bp.Q.value = 2; ng.gain.value = p.noise * 0.7; n.connect(bp); bp.connect(ng); ng.connect(mix); }
}

/* ---- js/audio/sequencer.js ---- */
/**
 * Sequencer: turns equations into scheduled notes, the transport and lookahead scheduler
 */
const loopBeats = () => S_.bars * 4;
const rootMidi = () => 60 + (S_.key > 6 ? S_.key - 12 : S_.key);
function degToSemis(d) {
  const sc = SCALES[S_.scale].s, n = sc.length, o = Math.floor(d / n);
  return o * 12 + sc[mod(d, n)];
}
function ev(track, key, x, ii) {
  const c = track._c[key];
  if (!c || c.empty || c.error) return NaN;
  const env = track._env;
  env.x = x; env.i = ii; env.step = ii; env.bar = Math.floor(x / 4); env.beat = x - 4 * env.bar; env.loop = S_.bars * 4; env.prog = x / env.loop;
  try { const v = c.fn(env); return typeof v === 'number' ? v : NaN; } catch (e) { return NaN; }
}
/* what the track does at loop step ii: returns null or {y, vel, degs[], filt, pan} */
function terrainInfo(track, ii, x) {
  const c = track._c.eq; if (!c || c.empty || c.error) return null;
  const g = ev(track, 'gate', x, ii); if (Number.isFinite(g) && g < 0.5) return null;
  const lanes = clamp(Math.round(track.lanes || 12), 1, 24), env = track._env, hit = [];
  for (let d = 0; d < lanes; d++) { env.y = d; const hh = ev(track, 'eq', x, ii); if (hh >= track.thr) hit.push([d, hh]); }
  env.y = 0;
  if (!hit.length) return null;
  hit.sort((p, q) => q[1] - p[1]); const top = hit.slice(0, 5).sort((p, q) => p[0] - q[0]);
  const mx = Math.max(...top.map((p) => p[1])); let vel = clamp(mx, 0.35, 1);
  const vq = ev(track, 'volq', x, ii); if (Number.isFinite(vq)) vel = clamp(vq, 0, 1.2);
  const fq = ev(track, 'filtq', x, ii), pq = ev(track, 'panq', x, ii);
  return { y: mx, vel, deg: top[0][0], degs: top.map((p) => p[0]), vels: top.map((p) => (Number.isFinite(vq) ? vel : clamp(p[1], 0.3, 1))), filt: Number.isFinite(fq) ? Math.pow(2, (clamp(fq, 0, 1) - 0.5) * 6) : 1, pan: Number.isFinite(pq) ? clamp(pq, -1, 1) : null };
}
function stepInfo(track, ii, total) {
  const res = track.res, x = ii / res;
  if (track.mode === 'terrain') return terrainInfo(track, ii, x);
  const y = ev(track, 'eq', x, ii);
  if (!Number.isFinite(y)) return null;
  const g = ev(track, 'gate', x, ii);
  if (Number.isFinite(g) && g < 0.5) return null;
  let vel, deg;
  if (track.mode === 'hits') {
    if (!(y >= track.thr)) return null;
    vel = clamp(y, 0.35, 1); deg = track.hitDeg;
  } else { vel = 0.85; deg = clamp(Math.round(y), -60, 60); }
  const vq = ev(track, 'volq', x, ii); if (Number.isFinite(vq)) vel = clamp(vq, 0, 1.2);
  const fq = ev(track, 'filtq', x, ii), pq = ev(track, 'panq', x, ii);
  const info = { y, vel, deg, filt: Number.isFinite(fq) ? Math.pow(2, (clamp(fq, 0, 1) - 0.5) * 6) : 1, pan: Number.isFinite(pq) ? clamp(pq, -1, 1) : null };
  if (track.mode === 'curve') { const zv = ev(track, 'zq', x, ii); info.pos = Number.isFinite(zv) ? clamp(zv, 0, 0.9999) : 0; }
  return info;
}
function reserve(cost, end) {
  const now = A.ctx.currentTime, L = A.live; let sum = cost, w = 0;
  for (let i = 0; i < L.length; i++) if (L[i].e > now) { L[w++] = L[i]; sum += L[i].c; }
  L.length = w; if (sum > (A.light ? 170 : 280)) return false;
  L.push({ c: cost, e: end }); return true;
}
function fireLayer(track, layer, info, time, dur) {
  const def = INST[layer.inst]; if (!def) return;
  const s = stripFor(layer), c = A.ctx, sc = SCALES[S_.scale].s.length;
  const offs = track.mode === 'terrain' ? [0] : CHORDS[track.chord] ? CHORDS[track.chord].d(sc) : [0], ov = instAuto(track, layer), q = ov ? Object.assign({}, layer.p, ov) : layer.p, degs = info.degs || [info.deg];
  if (ov && 'cutoff' in ov && def.kind !== 'drum') { const oe = instAuto(track, layer, dur / (60 / S_.bpm)); if (oe && oe.cutoff > 0 && ov.cutoff > 0 && Math.abs(oe.cutoff / ov.cutoff - 1) > 0.01) { q._cutCents = 1200 * Math.log2(oe.cutoff / ov.cutoff); } }
  const cost = def.kind === 'drum' ? (layer.inst === 'hat' || layer.inst === 'ohat' ? 4 : 3) : (Math.min(Math.round(q.voices || 1), A.light ? 3 : 7) + 2 + (q.sub > 0 ? 1 : 0) + (q.fmRatio > 0 && q.fmIndex > 0 ? 2 : 0) + (q.vib > 0 ? 2 : 0) + (q.noise > 0 ? 1 : 0) + (q.form > 0 ? 3 : 0)) * offs.length * degs.length;
  if (!reserve(cost, time + (def.kind === 'drum' ? 0.5 : dur + (q.release || 0.2) * 2))) return;
  if (def.kind === 'drum') {
    const midi = rootMidi() + 12 * layer.oct + degToSemis(info.deg), mul = Math.pow(2, ((q.follow || 0) * (midi - rootMidi())) / 12);
    let dest = s.input;
    if (info.pan !== null) { const pn = c.createStereoPanner(); pn.pan.value = info.pan; pn.connect(s.input); dest = pn; }
    DRUMS[layer.inst](c, time, info.vel, q, mul, dest);
  } else {
    degs.forEach((d, k) => { for (const o of offs) playTonal(c, s.input, q, rootMidi() + 12 * layer.oct + degToSemis(d + o), info.vels ? info.vels[k] : info.vel, time, dur, info.filt, info.pan); });
  }
}
function trackTbl(track) {
  const total = Math.max(1, Math.round(loopBeats() * track.res)), key = total + ':' + track.res;
  if (track._tbl && track._tblKey === key) return track._tbl;
  const t = new Array(total); for (let i = 0; i < total; i++) t[i] = stepInfo(track, i, total);
  track._tblKey = key; return (track._tbl = t);
}
function playStep(track, n, time) {
  const total = Math.max(1, Math.round(loopBeats() * track.res)), ii = ((n % total) + total) % total;
  const info = trackTbl(track)[ii];
  if (!info) return;
  const sd = 60 / S_.bpm / track.res, dur = Math.max(0.03, sd * track.len); A.curX = ii / track.res;
  if (track.mode === 'curve' && track.layers.length > 1) { const l = track.layers[Math.min(track.layers.length - 1, Math.floor(info.pos * track.layers.length))]; if (!l.mute) fireLayer(track, l, info, time, dur); }
  else for (const l of track.layers) if (!l.mute) fireLayer(track, l, info, time, dur);
  A.vq.push({ t: time, id: track.id, vel: info.vel });
  if (A.vq.length > 400) A.vq.splice(0, 200);
}
function schedTick() {
  if (!A.playing) return;
  const c = A.ctx, now = c.currentTime, horizon = now + 0.22, spb = 60 / S_.bpm;
  autoTick();
  for (const tr of S_.tracks) {
    if (tr._lastRes !== tr.res) { tr._next = tr._lastRes ? Math.ceil((tr._next / tr._lastRes) * tr.res - 1e-6) : 0; tr._lastRes = tr.res; }
    if (!audible(tr)) { /* keep position moving without sound */ }
    let guard = 0;
    while (guard++ < 400) {
      const n = tr._next, beat = n / tr.res;
      let time = A.t0 + beat * spb;
      if (S_.swing > 0 && tr.res >= 2 && n % 2 === 1) time += S_.swing * 0.5 * (spb / tr.res);
      if (time >= horizon) break;
      if (time >= now - 0.05 && audible(tr)) playStep(tr, n, time);
      tr._next = n + 1;
    }
  }
}
function startTicker() {
  stopTicker();
  try { A.wurl = URL.createObjectURL(new Blob(['setInterval(function(){postMessage(0)},40)'], { type: 'text/javascript' })); A.worker = new Worker(A.wurl); A.worker.onmessage = schedTick; } catch (e) { A.worker = null; A.timer = setInterval(schedTick, 40); }
}
function stopTicker() { if (A.worker) { A.worker.terminate(); A.worker = null; } if (A.wurl) { URL.revokeObjectURL(A.wurl); A.wurl = null; } clearInterval(A.timer); A.timer = null; }
function transportPlay() {
  if (!ensureAudio()) { toast('This browser cannot play Web Audio.'); return; }
  applyStrips();
  A.mute.gain.cancelScheduledValues(0); A.mute.gain.value = 1;
  A.t0 = A.ctx.currentTime + 0.08; A.playing = true; A.vq = [];
  for (const t of S_.tracks) { t._next = 0; t._lastRes = t.res; }
  startTicker(); schedTick();
}
function transportStop() {
  A.playing = false; stopTicker(); autoReset();
  if (A.ctx) { const g = A.mute.gain, n = A.ctx.currentTime; g.cancelScheduledValues(n); g.setValueAtTime(g.value, n); g.linearRampToValueAtTime(0, n + 0.04); g.setValueAtTime(1, n + 0.6); }
  A.vq = [];
}
function playheadBeat() {
  if (!A.ctx || !A.playing) return -1;
  const b = (A.ctx.currentTime - A.t0) / (60 / S_.bpm);
  return b < 0 ? 0 : mod(b, loopBeats());
}
function changeBpm(newBpm) {
  if (A.playing) {
    let pivot = 0; for (const t of S_.tracks) pivot = Math.max(pivot, t._next / t.res);
    const T = A.t0 + pivot * (60 / S_.bpm); S_.bpm = newBpm; A.t0 = T - pivot * (60 / S_.bpm);
  } else S_.bpm = newBpm;
  applyFx();
}
function previewLayer(track, layer) {
  if (!ensureAudio()) return;
  applyStrips();
  const info = { y: 0, vel: 0.9, deg: layer.inst && INST[layer.inst].kind === 'drum' ? 0 : 0, filt: 1, pan: null };
  fireLayer(track, layer, info, A.ctx.currentTime + 0.02, 0.5);
}

/* ---- js/state/state.js ---- */
/**
 * Project state: tracks, layers, the S_ object, serialisation, selection
 */
const HUES = [338, 48, 190, 140, 268, 18, 212, 84, 305, 170];
let S_ = null, uidN = 0;
const uid = () => 'i' + Date.now().toString(36) + (uidN++).toString(36) + Math.floor(Math.random() * 1e4).toString(36);
const defaultFx = () => ({ revSize: 0.5, revDecay: 2.4, revTone: 0.55, revLevel: 0.35, dlyDiv: 0.75, dlyFb: 0.38, dlyTone: 0.6, dlyLevel: 0.28, glue: 0.4, revOn: true, dlyOn: true, compOn: true, limOn: true, eqLo: 0, eqMid: 0, eqHi: 0, hp: 20, lp: 20000, chOn: false, chRate: 0.8, chDepth: 0.5, chMix: 0.45, phOn: false, phRate: 0.35, phDepth: 0.6, phFb: 0.45, phMix: 0.55, bcOn: false, bcBits: 6, bcMix: 0.5 });
function newLayer(inst, over) {
  const d = INST[inst];
  return Object.assign({ id: uid(), inst, p: Object.assign({}, d.p), vol: 0.8, pan: 0, oct: d.oct || 0, rev: 0.12, dly: 0, drive: 0, mute: false }, over || {});
}
function newTrack(o) {
  return Object.assign({ id: uid(), name: 'Track', hue: HUES[S_.tracks.length % HUES.length], eq: '0', gate: '', volq: '', filtq: '', panq: '', mode: 'notes', zq: '', lanes: 12, res: 4, chord: 'single', len: 0.9, thr: 0.5, hitDeg: 0, vol: 0.85, pan: 0, mute: false, solo: false, params: {}, layers: [] }, o || {});
}
function recompile(track) {
  const keys = ['eq', 'gate', 'volq', 'filtq', 'panq', 'zq'];
  track._c = {}; const names = new Set();
  for (const k of keys) { track._c[k] = compileFormula(track[k]); track._c[k].params.forEach((n) => names.add(n)); }
  const old = track.params || {}, np = {};
  [...names].sort().forEach((n) => { np[n] = typeof old[n] === 'number' ? old[n] : 1; });
  const changed = Object.keys(np).join() !== Object.keys(old).join();
  track.params = np;
  track._env = Object.assign({ x: 0, i: 0, bar: 0, beat: 0, step: 0, y: 0 }, np);
  track._dirty = true; track._tbl = null;
  return changed;
}
function hydrate(proj) {
  const st = { bpm: 96, key: 0, scale: 'minor', bars: 2, swing: 0, master: 0.8, fx: defaultFx(), tracks: [] };
  Object.assign(st, JSON.parse(JSON.stringify(proj)));
  st.fx = Object.assign(defaultFx(), st.fx || {});
  st.autos = Array.isArray(st.autos) ? st.autos : [];
  S_ = st;
  const spec = st.tracks; st.tracks = [];
  spec.forEach((t, i) => {
    const tr = newTrack(Object.assign({}, t, { layers: [], hue: t.hue != null ? t.hue : HUES[i % HUES.length] }));
    tr.layers = (t.layers || []).map((l) => (Array.isArray(l) ? newLayer(l[0], Object.assign({}, l[1], { p: Object.assign({}, INST[l[0]].p, (l[1] && l[1].p) || {}) })) : Object.assign(newLayer(l.inst), l, { p: Object.assign({}, INST[l.inst].p, l.p || {}), id: l.id || uid() })));
    st.tracks.push(tr); recompile(tr);
  });
  st.autos.forEach((a) => { if (a.tname) { const m = st.tracks.find((t) => t.name === a.tname); a.tid = m ? m.id : null; delete a.tname; } a.id = a.id || uid(); compileAuto(a); });
  sel.t = st.tracks[0] ? st.tracks[0].id : null; sel.l = st.tracks[0] && st.tracks[0].layers[0] ? st.tracks[0].layers[0].id : null;
}
function serialize() { return JSON.stringify(S_, (k, v) => (k[0] === '_' ? undefined : v)); }
const sel = { t: null, l: null, tab: 'sound', picker: false };
const curTrack = () => S_.tracks.find((t) => t.id === sel.t) || null;
const curLayer = () => { const t = curTrack(); return t ? t.layers.find((l) => l.id === sel.l) || null : null; };

/* ---- js/state/presets.js ---- */
/**
 * Starter songs
 */
const PRESETS = [
  { name: 'Minor Groove', desc: 'Drums, bass, pads and an arpeggio, all from formulas.', bpm: 100, key: 9, scale: 'minor', bars: 4, tracks: [
    { name: 'Kick', eq: '(x mod 1) < 0.1', mode: 'hits', res: 4, layers: [['kick', { vol: 0.95, rev: 0 }]] },
    { name: 'Backbeat', eq: '(x mod 2) == 1', mode: 'hits', res: 4, layers: [['clap', { vol: 0.7, rev: 0.2 }], ['snare', { vol: 0.5, rev: 0.12 }]] },
    { name: 'Hats', eq: '(0.5 + 0.45*((x mod 0.5)==0)) * (rnd(i) < 0.85)', mode: 'hits', thr: 0.3, res: 4, layers: [['hat', { vol: 0.5, rev: 0.05 }]] },
    { name: 'Bass', eq: 'pick(bar, 0, 5, 2, 6)', gate: 'euclid(i, 5, 8)', res: 2, len: 0.8, layers: [['sbass', { vol: 0.8, rev: 0 }], ['sub', { vol: 0.7, rev: 0 }]] },
    { name: 'Chords', eq: 'pick(bar, 0, 5, 2, 6)', res: 0.25, len: 0.98, chord: 'triad', layers: [['pad', { vol: 0.65, rev: 0.4 }], ['strings', { vol: 0.35, rev: 0.4 }]] },
    { name: 'Arp', eq: 'abs(8*fract(x/2) - 4) + pick(bar, 0, 5, 2, 6)', gate: 'rnd(i) < 0.85', res: 4, len: 0.8, layers: [['pluck', { vol: 0.6, rev: 0.2, dly: 0.3 }]] },
  ] },
  { name: 'Automation Lab', desc: 'Knobs move by themselves: a filter sweep, a phaser swell and a drifting pan.', bpm: 100, key: 9, scale: 'minor', bars: 4, fx: { phOn: true, chOn: true, phMix: 0, chMix: 0.35, revLevel: 0.4 }, autos: [
    { kind: 'fx', key: 'lp', eq: 'prog', lo: 300, hi: 20000, log: 1, on: true },
    { kind: 'fx', key: 'phMix', eq: '0.5 + 0.5*sin(x*pi/8)', lo: 0, hi: 0.9, log: 0, on: true },
    { kind: 'track', tname: 'Arp', key: 'pan', eq: 'sin(x*pi/4)*0.5+0.5', lo: -0.9, hi: 0.9, log: 0, on: true },
  ], tracks: [
    { name: 'Kick', eq: '(x mod 1) < 0.1', mode: 'hits', res: 4, layers: [['kick', { vol: 0.95, rev: 0 }]] },
    { name: 'Hats', eq: '(0.5 + 0.45*((x mod 0.5)==0)) * (rnd(i) < 0.85)', mode: 'hits', thr: 0.3, res: 4, layers: [['hat', { vol: 0.5, rev: 0.05 }]] },
    { name: 'Bass', eq: 'pick(bar, 0, 5, 2, 6)', gate: 'euclid(i, 5, 8)', res: 2, len: 0.8, layers: [['sbass', { vol: 0.8, rev: 0 }]] },
    { name: 'Chords', eq: 'pick(bar, 0, 5, 2, 6)', res: 0.25, len: 0.98, chord: 'triad', layers: [['pad', { vol: 0.65, rev: 0.4 }]] },
    { name: 'Arp', eq: 'abs(8*fract(x/2) - 4) + pick(bar, 0, 5, 2, 6)', gate: 'rnd(i) < 0.85', res: 4, len: 0.8, layers: [['pluck', { vol: 0.6, rev: 0.2, dly: 0.3 }]] },
  ] },
  { name: 'Staircase Arp', desc: 'A floor() and abs() staircase that climbs and falls, from the video.', bpm: 112, key: 2, scale: 'minor', bars: 2, tracks: [
    { name: 'Staircase', eq: 'abs(8*fract(x/2) - 4) + c*(floor(x/4) mod 2)', params: { c: 3 }, res: 4, len: 0.85, layers: [['pluck', { vol: 0.7, dly: 0.35, rev: 0.2 }], ['bell', { vol: 0.25, rev: 0.4 }]] },
    { name: 'Kick', eq: '(x mod 1) < 0.1', mode: 'hits', res: 4, layers: [['kick', { rev: 0 }]] },
    { name: 'Off-beat hat', eq: '(x mod 1) == 0.5', mode: 'hits', res: 4, layers: [['hat', { vol: 0.5 }]] },
    { name: 'Low pulse', eq: '0', gate: '(x mod 2) == 0', res: 1, len: 1.8, layers: [['sub', { vol: 0.8, rev: 0 }]] },
  ] },
  { name: 'Fractal Pad', desc: 'A sum of cosines, each 3x faster than the last. Change a and b.', bpm: 84, key: 0, scale: 'pmin', bars: 4, tracks: [
    { name: 'Fractal', eq: 'a*sum(k, 0, 3, 0.55^k * cos(3^k * pi * x / b))', params: { a: 3, b: 4 }, res: 4, len: 0.9, layers: [['kalimba', { vol: 0.8, rev: 0.35, dly: 0.35 }], ['marimba', { vol: 0.4, rev: 0.2 }]] },
    { name: 'Drone', eq: 'pick(bar, 0, 3)', res: 0.25, len: 0.99, chord: 'open', layers: [['glass', { vol: 0.7, rev: 0.6 }], ['pad', { vol: 0.35, oct: -1, rev: 0.5 }]] },
    { name: 'Shaker', eq: '(0.4 + 0.5*(x mod 1 == 0)) * (rnd(i) < 0.9)', mode: 'hits', thr: 0.3, res: 4, layers: [['shaker', { vol: 0.5 }]] },
  ] },
  { name: 'Euclid Groove', desc: 'Rhythms spread out evenly by Euclid\'s algorithm, as in reggaeton and phonk.', bpm: 128, key: 7, scale: 'phrygian', bars: 2, tracks: [
    { name: 'Kick 4 of 16', eq: 'euclid(i, 4, 16)', mode: 'hits', res: 4, layers: [['kick', { vol: 0.95, rev: 0 }]] },
    { name: 'Snare 2 of 16', eq: 'euclid(i + 4, 2, 16)', mode: 'hits', res: 4, layers: [['snare', { vol: 0.7 }], ['clap', { vol: 0.4 }]] },
    { name: 'Hat 11 of 16', eq: '0.7 * euclid(i, 11, 16)', mode: 'hits', thr: 0.3, res: 4, layers: [['hat', { vol: 0.5 }]] },
    { name: 'Rim 7 of 16', eq: 'euclid(i + 1, 7, 16)', mode: 'hits', res: 4, layers: [['rim', { vol: 0.5, rev: 0.2 }]] },
    { name: 'Cowbell', eq: 'pick(floor(i/4), 0, 3, 2, 5)', gate: 'euclid(i, 3, 8)', mode: 'notes', res: 4, len: 0.5, layers: [['cowbell', { vol: 0.5, dly: 0.2 }]] },
    { name: 'Bass', eq: 'pick(floor(x/2), 0, 0, 3, 1)', gate: 'euclid(i, 5, 8)', res: 2, len: 0.7, layers: [['acid', { vol: 0.65, rev: 0 }]] },
  ] },
  { name: '808 Slide', desc: 'A kick whose pitch keeps falling, with a hat roll every bar.', bpm: 140, key: 5, scale: 'minor', bars: 2, tracks: [
    { name: 'Falling 808', eq: '-floor(mod(x, 8) * 1.5)', gate: 'euclid(i, 5, 16)', res: 4, len: 0.9, layers: [['kick', { vol: 1, rev: 0, p: { tune: 80, follow: 0.5, decay: 0.9, punch: 1.2, drive: 0.5 } }]] },
    { name: 'Snare', eq: '(x mod 4) == 2', mode: 'hits', res: 4, layers: [['snare', { vol: 0.75 }], ['clap', { vol: 0.5 }]] },
    { name: 'Hat roll', eq: '(beat < 3) * (x mod 1 == 0.5) + (beat >= 3)', mode: 'hits', res: 8, layers: [['hat', { vol: 0.45 }]] },
    { name: 'Dark bells', eq: 'pick(floor(x*2), 4, 2, 0, -1)', gate: 'euclid(i, 3, 8)', res: 2, len: 1, layers: [['bell', { vol: 0.55, rev: 0.5, dly: 0.4 }]] },
  ] },
  { name: 'Heartbeat', desc: 'Gaussian bumps shaped like an ECG trace. Lub-dub plus a bell melody.', bpm: 72, key: 3, scale: 'hira', bars: 2, tracks: [
    { name: 'Lub-dub', eq: 'gauss(x mod 2, 0, 0.07) + 0.7*gauss(x mod 2, 0.5, 0.07)', mode: 'hits', res: 8, layers: [['kick', { vol: 0.95, rev: 0.1, p: { tune: 55, decay: 0.45, punch: 1.6 } }], ['tom', { vol: 0.35, rev: 0.2 }]] },
    { name: 'ECG melody', eq: '3*gauss(x mod 2, 0.35, 0.12) - 4*gauss(x mod 2, 0.6, 0.05) + 12*gauss(x mod 2, 0.7, 0.05) - 3*gauss(x mod 2, 0.82, 0.05) + 5*gauss(x mod 2, 1.3, 0.2)', gate: 'rnd(i) < 0.6', res: 8, len: 1.5, layers: [['bell', { vol: 0.6, rev: 0.5, dly: 0.3 }]] },
    { name: 'Breath', eq: 'pick(bar, 0, 2)', res: 0.25, len: 0.99, chord: 'power', layers: [['aah', { vol: 0.5, rev: 0.6 }]] },
  ] },
  { name: 'Mandelbrot Melody', desc: 'The melody is how fast each point escapes the Mandelbrot set. Move c to explore.', bpm: 92, key: 2, scale: 'dorian', bars: 4, tracks: [
    { name: 'Mandelbrot', eq: 'round(2.2*log2(mandel(-1.45 + mod(x, 8)*0.09, c) + 1)) - 8', params: { c: 0.3 }, gate: 'euclid(i, 11, 16)', res: 4, len: 0.8, layers: [['pluck', { vol: 0.65, dly: 0.3, rev: 0.25 }], ['marimba', { vol: 0.35 }]] },
    { name: 'Drone', eq: 'pick(bar, 0, 4, 3, 4)', res: 0.25, len: 0.99, chord: 'triad', layers: [['strings', { vol: 0.5, oct: -1, rev: 0.5 }]] },
    { name: 'Kick', eq: '(x mod 2) < 0.1', mode: 'hits', res: 4, layers: [['kick', { rev: 0, p: { decay: 0.6 } }]] },
    { name: 'Hat', eq: '0.5*(rnd(i) < 0.7)', mode: 'hits', thr: 0.3, res: 4, layers: [['hat', { vol: 0.4 }]] },
  ] },
  { name: 'Terrain Garden', desc: 'A bumpy surface plays chords: where the hills rise above the plane, those pitches sound together.', bpm: 88, key: 2, scale: 'dorian', bars: 4, tracks: [
    { name: 'Terrain', mode: 'terrain', eq: '0.5 + 0.5*sin(x*a + y*b)*cos(y*c - x*d)', params: { a: 1.1, b: 0.8, c: 0.6, d: 0.35 }, thr: 0.78, lanes: 12, res: 2, len: 0.95, layers: [['pad', { vol: 0.6, rev: 0.45 }], ['pluck', { vol: 0.35, rev: 0.3, dly: 0.3 }]] },
    { name: 'Kick', mode: 'hits', eq: '(x mod 2) < 0.1', res: 4, layers: [['kick', { vol: 0.85 }]] },
    { name: 'Hats', mode: 'hits', eq: '0.5 + 0.4*((x mod 1) == 0.5)', thr: 0.55, res: 4, layers: [['hat', { vol: 0.4 }]] },
    { name: 'Bass', eq: 'pick(bar, 0, 4, 5, 3)', gate: 'euclid(i, 5, 8)', res: 2, len: 0.8, layers: [['sbass', { vol: 0.75, rev: 0 }]] },
  ] },
  { name: 'Flying Curve', desc: 'One line twisting through space: its height is the pitch, its depth picks which instrument plays.', bpm: 104, key: 4, scale: 'pmin', bars: 4, tracks: [
    { name: 'Flyer', mode: 'curve', eq: 'round(3.5 + 3.5*sin(x*pi/2))', zq: '0.5 + 0.5*sin(x*pi/8)', res: 4, len: 0.8, layers: [['pluck', { vol: 0.65, rev: 0.25, dly: 0.2 }], ['marimba', { vol: 0.7, rev: 0.25 }], ['bell', { vol: 0.5, rev: 0.45, dly: 0.35 }], ['epiano', { vol: 0.6, rev: 0.3 }]] },
    { name: 'Kick', mode: 'hits', eq: '(x mod 1) < 0.1', res: 4, layers: [['kick', { vol: 0.85 }]] },
    { name: 'Snare', mode: 'hits', eq: '(x mod 2) == 1', res: 4, layers: [['snare', { vol: 0.7 }]] },
    { name: 'Pad', eq: 'pick(bar, 0, 5, 2, 4)', res: 0.25, len: 0.98, chord: 'triad', layers: [['pad', { vol: 0.5, rev: 0.5 }]] },
  ] },
  { name: 'Blank page', desc: 'One empty melody track. Start typing.', bpm: 100, key: 0, scale: 'minor', bars: 2, tracks: [
    { name: 'Melody', eq: 'floor(3*sin(x*pi/2)) + 2', res: 2, len: 0.9, layers: [['pluck', { vol: 0.8, rev: 0.2 }]] },
  ] },
];
const rint = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const rpick = (a) => a[Math.floor(Math.random() * a.length)];
function surpriseEq() {
  return rpick([
    () => `floor(${rint(2, 6)}*abs(sin(x*pi/${rpick([2, 3, 4])}))) + ${rint(0, 2)}`,
    () => `abs(8*fract(x/${rpick([1, 2, 4])}) - 4)`,
    () => `pick(floor(x), ${Array.from({ length: 4 }, () => rint(-3, 7)).join(', ')})`,
    () => `floor(${rint(4, 9)}*noise(x*${rint(1, 3)}))`,
    () => `${rint(2, 5)}*sum(k, 0, 3, 0.55^k*cos(3^k*pi*x/${rpick([2, 4, 8])}))`,
    () => `round(2.2*log2(mandel(-2 + x*0.${rint(2, 4)}, 0.65) + 1))`,
    () => `${rint(2, 4)}*sin(x*${rint(1, 3)}) + ${rint(1, 3)}*saw(x*${rint(1, 3)})`,
    () => `mod(floor(x*${rpick([2, 3, 4])})*${rpick([2, 3, 5])}, 7)`,
  ])();
}

/* ---- js/ui/dom-helpers.js ---- */
/**
 * DOM helpers: h(), toast, sliders, selects, autosave
 */
const $ = (s, r) => (r || document).querySelector(s);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v; else if (k === 'value') el.value = v; else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
let toastT;
function toast(msg, act) {
  const t = $('#toast'); t.textContent = msg; t.classList.toggle('act', !!act);
  if (act) t.append(h('button', { class: 'toastbtn', type: 'button', onclick: () => { t.hidden = true; act.fn(); } }, act.label));
  t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, act ? 8000 : 2600);
}
const fmtNum = (v) => (Math.abs(v) >= 100 ? String(Math.round(v)) : String(+v.toPrecision(3)));
function slider({ label, min, max, step, value, onInput, fmt, log }) {
  const f = fmt || fmtNum, vl = h('span', { class: 'vl', text: f(value) });
  const toPos = (v) => (log ? Math.round((Math.log(clamp(v, min, max) / min) / Math.log(max / min)) * 1000) : v);
  const fromPos = (p) => (log ? min * Math.pow(max / min, p / 1000) : p);
  const inp = h('input', { type: 'range', min: log ? 0 : min, max: log ? 1000 : max, step: log ? 1 : step, 'aria-label': label });
  inp.value = toPos(value);
  inp.addEventListener('input', () => {
    let v = fromPos(parseFloat(inp.value));
    v = log ? +v.toPrecision(3) : +(Math.round(v / step) * step).toFixed(4);
    vl.textContent = f(v); onInput(v);
  });
  return h('div', { class: 'sl' }, h('span', { class: 'lb', text: label }), vl, inp);
}
function selectEl(opts, value, onChange, id) {
  const s = h('select', { id });
  for (const [v, l] of opts) s.append(h('option', { value: v, text: l }));
  s.value = String(value); s.addEventListener('change', () => onChange(s.value)); return s;
}
let saveT;
function autosave() { if (typeof histNote === 'function') histNote(); clearTimeout(saveT); saveT = setTimeout(() => { try { localStorage.setItem('eqstudio.v1', serialize()); } catch (e) { /* storage unavailable */ } }, 600); }
const trackColor = (t, l, a) => `hsl(${t.hue} 85% ${l || 62}%${a != null ? ' / ' + a : ''})`;

/* ---- js/scene/scene3d.js ---- */
/**
 * 3D scene: three.js setup, sheets, axes, camera, render loop, HUD
 */
const V = { ok: false, tracks: new Map(), rings: [], ringI: 0, userMoved: false, W: 18, H: 2.6, ZS: 1.9, N: 480, lines: 2, fps: 60, fx: true, force: 2, visible: true, bid: 0 };
function glowTex() {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c);
}
function dotTex() {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  g.beginPath(); g.arc(32, 32, 26, 0, TAU); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 6; g.strokeStyle = 'rgba(255,255,255,.35)'; g.stroke();
  return new THREE.CanvasTexture(c);
}
function labelSprite(text, color, big) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 96; const g = c.getContext('2d');
  g.font = '600 ' + (big ? 44 : 40) + 'px "Figtree", system-ui, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillStyle = color; g.fillText(text.slice(0, 22), 500, 48);
  const tex = new THREE.CanvasTexture(c), sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sp.scale.set(5, 0.94, 1); sp.center.set(1, 0.5); return sp;
}
function initScene() {
  const canvas = $('#gl');
  try {
    V.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'low-power' });
  } catch (e) { $('#nogl').style.display = 'grid'; return; }
  V.ok = true;
  V.renderer.setClearColor(0x090b11, 1); V.white = new THREE.Color(0xffffff);
  V.scene = new THREE.Scene(); V.scene.fog = new THREE.Fog(0x090b11, 28, 70);
  V.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
  V.controls = new THREE.OrbitControls(V.camera, canvas);
  V.controls.enableDamping = true; V.controls.dampingFactor = 0.09; V.controls.minDistance = 6; V.controls.maxDistance = 60; V.controls.maxPolarAngle = Math.PI * 0.52; V.controls.autoRotateSpeed = 0.7;
  V.controls.addEventListener('start', () => { V.userMoved = true; }); V.controls.addEventListener('change', () => { V.force = 2; });
  try { new IntersectionObserver((es) => { V.visible = es[0].isIntersecting; if (V.visible) V.force = 2; }).observe($('#stage')); } catch (e) { /* always visible */ }
  V.glow = glowTex(); V.dot = dotTex();
  V.root = new THREE.Group(); V.scene.add(V.root); V.fgroup = new THREE.Group(); V.fgroup.visible = false; V.scene.add(V.fgroup); V.ruler = new THREE.Group(); V.scene.add(V.ruler); V.gray = new THREE.Color(0x5b6384);
  V.floor = new THREE.Group(); V.scene.add(V.floor);
  // playhead
  V.ph = new THREE.Group(); V.scene.add(V.ph);
  V.phMat = new THREE.MeshBasicMaterial({ color: 0x4de3ff, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  V.phPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), V.phMat); V.phPlane.rotation.y = Math.PI / 2; V.ph.add(V.phPlane);
  V.phEdge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)), new THREE.LineBasicMaterial({ color: 0x9bf0ff, transparent: true, opacity: 0.7 })); V.phEdge.rotation.y = Math.PI / 2; V.ph.add(V.phEdge);
  for (let i = 0; i < 48; i++) {
    const m = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.23, 40), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    m.rotation.y = Math.PI / 2; m.visible = false; V.scene.add(m); V.rings.push({ m, life: 0 });
  }
  const ro = new ResizeObserver(() => { cancelAnimationFrame(V.rz); V.rz = requestAnimationFrame(resizeScene); }); ro.observe($('#stage')); resizeScene();
  // click to select a sheet
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || V.kind !== 'layers' || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
    const r = canvas.getBoundingClientRect(), ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster(); rc.setFromCamera(ndc, V.camera);
    const meshes = [...V.tracks.values()].map((o) => o.sheet).filter(Boolean), hit = rc.intersectObjects(meshes, false)[0];
    if (hit) { const id = hit.object.userData.tid; if (id !== sel.t) selectTrack(id); }
  });
  initGizmo(); buildFloor(); resetCamera();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { V.sig = null; S_.tracks.forEach((t) => { t._dirty = true; }); V.rulerKey = null; syncScene(); V.force = 2; });
}
function resizeScene() {
  if (!V.ok) return; const el = $('#stage'), w = el.clientWidth, hh = el.clientHeight; if (!w || !hh) return;
  V.renderer.setSize(w, hh, false); V.camera.aspect = w / hh; V.camera.updateProjectionMatrix(); V.force = 2;
}
const zOf = (i) => (i - (S_.tracks.length - 1) / 2) * V.ZS;
const xw = (beat) => -V.W / 2 + (V.W * beat) / loopBeats();
function resetCamera() {
  if (!V.ok) return;
  if (V.kind !== 'layers') { const nb = Math.max(1, (curTrack() || { layers: [] }).layers.length); const wd = clamp(1.7 / (V.camera.aspect || 1.6), 1, 2.6); if (V.kind === 'terrain') V.camera.position.set(-12.5 * wd, 11.5 * wd, 19.5 * wd); else V.camera.position.set(-13 * wd, (8.5 + nb * 0.5) * wd, (13 + nb * 1.8) * wd); V.controls.target.set(-1.2, 0.4, 0); V.controls.update(); V.userMoved = false; return; } const n = Math.max(1, S_.tracks.length), k = 1 + Math.max(0, n - 3) * 0.09, aspect = V.camera.aspect || 1.5, wide = clamp(1.7 / aspect, 1, 2.6);
  V.camera.position.set(-9.4 * k * wide, 6.9 * k * wide, (9.6 + n * 0.5) * k * wide); V.camera.position.multiplyScalar(1.15); V.controls.target.set(-2.0, 1.0, 0.2); V.controls.update(); V.userMoved = false;
}
function textSprite(text, color, o) {
  o = o || {}; const px = o.px || 46, wt = o.weight || 700, font = wt + ' ' + px + 'px "Figtree", system-ui, sans-serif';
  const c = document.createElement('canvas'), g = c.getContext('2d'); g.font = font;
  c.width = Math.ceil(g.measureText(text).width) + 24; c.height = Math.ceil(px * 1.5);
  g.font = font; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillStyle = color; g.fillText(text, 12, c.height / 2 + 1);
  const tex = new THREE.CanvasTexture(c), sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  const hh = o.h || 0.5; sp.scale.set((hh * c.width) / c.height, hh, 1); sp.center.set(o.cx != null ? o.cx : 0, 0.5); sp.renderOrder = 5; return sp;
}
function axisArrow(g, a, b, color) {
  const A0 = new THREE.Vector3(a[0], a[1], a[2]), B0 = new THREE.Vector3(b[0], b[1], b[2]), d = B0.clone().sub(A0), len = d.length(), dir = d.clone().normalize();
  const mat = new THREE.MeshBasicMaterial({ color }), q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, len - 0.4, 8), mat); shaft.position.copy(A0).addScaledVector(dir, (len - 0.4) / 2); shaft.quaternion.copy(q);
  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.4, 14), mat); cone.position.copy(B0).addScaledVector(dir, -0.2); cone.quaternion.copy(q);
  g.add(shaft, cone);
}
function buildFloor() {
  if (!V.ok) return; const g = V.floor; while (g.children.length) disposeObj(g.children.pop());
  if (V.kind !== 'layers') { buildFloorFocus(g); return; }
  const L = loopBeats(), n = Math.max(1, S_.tracks.length), z0 = zOf(0) - 1.2, z1 = zOf(n - 1) + 1.2, W = V.W, H = V.H, X0 = -W / 2, X1 = W / 2;
  const pts = [], pts2 = [];
  for (let b = 0; b <= L; b++) { const x = xw(b); (b % 4 === 0 ? pts2 : pts).push(x, -0.02, z0, x, -0.02, z1); }
  const mk = (arr, col, op) => { const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: op })); };
  g.add(mk(pts, 0x2a3047, 0.55), mk(pts2, 0x4d5880, 0.95));
  const edge = [X0, -0.02, z0, X1, -0.02, z0, X0, -0.02, z1, X1, -0.02, z1]; g.add(mk(edge, 0x3a4262, 0.9));
  /* all three axes start from one corner (front-left), like a chart origin */
  const ox = X0 - 0.5, oz = z1 + 0.8;
  /* X: time, along the front */
  const xt = []; for (let k = 0; k <= L; k += 1) xt.push(xw(k), 0, oz - 0.08, xw(k), 0, oz + 0.08);
  g.add(mk(xt, 0xffd84a, 0.7)); axisArrow(g, [ox, 0, oz], [X1 + 0.7, 0, oz], 0xffd84a);
  for (let k = 0; k < S_.bars; k++) { const bs = textSprite(String(k + 1), '#ffd84a', { h: 0.42, weight: 800, cx: 0 }); bs.position.set(xw(k * 4) + 0.08, 0, oz + 0.55); g.add(bs); }
  const xl = textSprite('X  TIME (bars)', '#ffd84a', { h: 0.55, weight: 800, cx: 0 }); xl.position.set(ox + 0.1, 0, oz + 1.3); g.add(xl);
  /* Y: sound, up from the corner */
  axisArrow(g, [ox, 0, oz], [ox, H + 1.0, oz], 0x4de3ff);
  const yl = textSprite('Y  SOUND', '#4de3ff', { h: 0.55, weight: 800, cx: 1 }); yl.position.set(ox - 0.25, H + 1.0, oz); g.add(yl);
  /* Z: instrument, from the corner toward the back; one tick per track, names sit on it */
  axisArrow(g, [ox, 0, oz], [ox, 0, z0 - 1.2], 0xff3d77);
  const zl = textSprite('Z  INSTRUMENT', '#ff3d77', { h: 0.55, weight: 800, cx: 0 }); zl.position.set(ox - 0.3, 0, z0 - 2.1); g.add(zl);
  S_.tracks.forEach((t, i) => g.add(mk([ox - 0.14, 0, zOf(i), ox + 0.14, 0, zOf(i)], 0xff3d77, 0.95)));
  V.phPlane.scale.set(z1 - z0, V.H + 0.8, 1); V.phEdge.scale.copy(V.phPlane.scale); V.ph.position.set(0, (V.H + 0.8) / 2 - 0.02, (z0 + z1) / 2);
  V.floor.userData.z0 = z0; V.floor.userData.z1 = z1;
}
/* numbers for the selected track's own y scale, drawn at its right end */
function buildRuler(o, t) {
  while (V.ruler.children.length) disposeObj(V.ruler.children.pop());
  V.rulerKey = t.id + ':' + o.bid;
  const x = V.W / 2 + 0.3, H = V.H, z = o.z, col = '#' + o.col.getHexString(), pts = [x, 0, z, x, H, z];
  for (const f of [0, 0.25, 0.5, 0.75, 1]) pts.push(x - 0.1, f * H, z, x + 0.1, f * H, z);
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); V.ruler.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: o.col })));
  for (const f of [0, 0.5, 1]) { const v = o.lo + f * (o.hi - o.lo), sp = textSprite(fmtNum(+v.toFixed(2)), col, { h: 0.38, weight: 700 }); sp.position.set(x + 0.2, f * H, z); V.ruler.add(sp); }
  const ti = textSprite(t.name + ': ' + (t.mode === 'hits' ? 'hit strength' : 'scale step'), col, { h: 0.4, weight: 800 }); ti.position.set(x - 0.1, H + 0.4, z); V.ruler.add(ti);
  if (t.mode === 'hits') { const ty = clamp((t.thr - o.lo) / (o.hi - o.lo), -0.25, 1.25) * H, sp = textSprite('hit line ' + fmtNum(t.thr), '#ffffff', { h: 0.34, weight: 600 }); sp.position.set(x + 0.2, ty + 0.28, z); V.ruler.add(sp); }
}
/* little X/Y/Z compass in the corner that follows the camera */
function initGizmo() {
  const sc = (V.gscene = new THREE.Scene()); V.gcam = new THREE.OrthographicCamera(-2.1, 2.1, 2.1, -2.1, 0.1, 30);
  const bgc = document.createElement('canvas'); bgc.width = bgc.height = 64; const bg = bgc.getContext('2d'), gr = bg.createRadialGradient(32, 32, 4, 32, 32, 31);
  gr.addColorStop(0, 'rgba(14,18,30,.78)'); gr.addColorStop(1, 'rgba(14,18,30,.5)'); bg.fillStyle = gr; bg.beginPath(); bg.arc(32, 32, 31, 0, TAU); bg.fill();
  const disc = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(bgc), transparent: true, depthTest: false })); disc.scale.set(4.2, 4.2, 1); disc.renderOrder = -1; sc.add(disc);
  [['X', 0xffd84a, [0, 0, -Math.PI / 2]], ['Y', 0x4de3ff, [0, 0, 0]], ['Z', 0xff3d77, [Math.PI / 2, 0, 0]]].forEach(([l, c, rot]) => {
    const grp = new THREE.Group(), mat = new THREE.MeshBasicMaterial({ color: c });
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1, 8), mat); shaft.position.y = 0.5; const cone = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.4, 12), mat); cone.position.y = 1.2; grp.add(shaft, cone);
    grp.rotation.set(rot[0], rot[1], rot[2]); sc.add(grp);
    const lc = document.createElement('canvas'); lc.width = lc.height = 64; const lg = lc.getContext('2d'); lg.fillStyle = '#' + c.toString(16).padStart(6, '0'); lg.beginPath(); lg.arc(32, 32, 28, 0, TAU); lg.fill();
    lg.fillStyle = '#10131c'; lg.font = '800 38px "Figtree", system-ui, sans-serif'; lg.textAlign = 'center'; lg.textBaseline = 'middle'; lg.fillText(l, 32, 35);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(lc), transparent: true, depthTest: false })); sp.scale.set(0.7, 0.7, 1);
    const p = new THREE.Vector3(0, 1.75, 0).applyEuler(grp.rotation); sp.position.copy(p); sc.add(sp);
  });
}
function renderGizmo() {
  if (!V.gscene) return; const r = V.renderer, w = $('#stage').clientWidth, hh = $('#stage').clientHeight, s = w < 560 ? 76 : 104, m = 12;
  V.gcam.position.copy(V.camera.position).sub(V.controls.target).normalize().multiplyScalar(10); V.gcam.up.copy(V.camera.up); V.gcam.lookAt(0, 0, 0);
  r.autoClear = false; r.clearDepth(); r.setScissorTest(true); r.setViewport(m, m, s, s); r.setScissor(m, m, s, s); r.render(V.gscene, V.gcam);
  r.setScissorTest(false); r.setViewport(0, 0, w, hh); r.autoClear = true;
}
function trackLabel(tr, col, st) {
  const c = document.createElement('canvas'); c.width = 640; c.height = 96; const g = c.getContext('2d'), off = st === 'muted' || st === 'silenced';
  g.textAlign = 'right'; g.textBaseline = 'middle'; g.font = '700 42px "Figtree", system-ui, sans-serif'; g.fillStyle = off ? '#6b7494' : '#' + col.getHexString();
  const nm = tr.name.slice(0, 18); g.fillText(nm, 628, 48);
  if (st) {
    const w = g.measureText(nm).width, txt = st === 'solo' ? 'SOLO' : st === 'muted' ? 'MUTED' : 'SILENT';
    g.font = '800 30px "Figtree", system-ui, sans-serif'; const tw = g.measureText(txt).width + 26, x1 = 628 - w - 14, x0 = x1 - tw;
    g.fillStyle = st === 'solo' ? '#ffd84a' : st === 'muted' ? '#ff3d77' : '#3a4162'; g.beginPath(); if (g.roundRect) g.roundRect(x0, 22, tw, 52, 10); else g.rect(x0, 22, tw, 52); g.fill();
    g.fillStyle = st === 'solo' ? '#17130a' : '#ffffff'; g.textAlign = 'center'; g.fillText(txt, x0 + tw / 2, 49);
  }
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthTest: false })); sp.scale.set(6.25, 0.94, 1); sp.center.set(1, 0.5); sp.renderOrder = 5; return sp;
}
function setTrackLook(t, o, st) {
  o.st = st; if (o.lab) { o.group.remove(o.lab); disposeObj(o.lab); }
  o.lab = trackLabel(t, o.col, st); o.lab.position.set(-V.W / 2 - 0.85, 0.15, o.z); o.group.add(o.lab);
  const off = st === 'muted' || st === 'silenced';
  if (o.hitMat) o.hitMat.color.copy(off ? V.gray : o.col);
  if (o.ptMat) o.ptMat.opacity = off ? 0.25 : 1;
}
function sampleCurve(tr) {
  const L = loopBeats(), res = tr.res, total = Math.max(1, Math.round(L * res)), N = V.N, ys = new Float32Array(N), fin = [];
  for (let k = 0; k < N; k++) { const x = (L * k) / (N - 1), ii = Math.min(total - 1, Math.floor(x * res + 1e-6)); let y = ev(tr, 'eq', x, ii);
    if (tr.mode === 'terrain') { y = -Infinity; const env = tr._env; for (let d = 0; d < tr.lanes; d++) { env.y = d; const q = ev(tr, 'eq', x, ii); if (q > y) y = q; } env.y = 0; if (y === -Infinity) y = NaN; } ys[k] = y; if (Number.isFinite(y)) fin.push(y); }
  let lo = 0, hi = 1;
  if (fin.length) { fin.sort((a, b) => a - b); lo = fin[Math.floor(fin.length * 0.02)]; hi = fin[Math.ceil(fin.length * 0.98) - 1]; }
  if (hi - lo < 1e-6) { lo -= 0.5; hi += 0.5; }
  const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
  return { ys, lo, hi, total };
}
function disposeObj(o) { o.traverse((c) => { if (c.geometry) c.geometry.dispose(); if (c.material) { if (c.material.map && c.material.map !== V.glow && c.material.map !== V.dot) c.material.map.dispose(); c.material.dispose(); } }); }
function buildTrackVis(tr, idx) {
  let o = V.tracks.get(tr.id);
  if (o) { V.root.remove(o.group); disposeObj(o.group); }
  o = { group: new THREE.Group(), flash: 0 }; V.tracks.set(tr.id, o); V.root.add(o.group);
  const z = zOf(idx), col = new THREE.Color().setHSL(tr.hue / 360, 0.85, 0.62), H = V.H, N = V.N;
  const sm = sampleCurve(tr), map = (y) => clamp((y - sm.lo) / (sm.hi - sm.lo), -0.25, 1.25) * H;
  o.z = z; o.N = N; o.col = col; o.bid = ++V.bid; o.lo = sm.lo; o.hi = sm.hi; o.yw = new Float32Array(N); o.vis = new Float32Array(N);
  const pos = [], colr = [], idxs = [], line = [];
  let seg = [];
  const flush = () => { if (seg.length > 3) line.push(seg); seg = []; };
  for (let k = 0; k < N; k++) {
    const y = sm.ys[k], x = xw((loopBeats() * k) / (N - 1)); o.vis[k] = Number.isFinite(y) ? 1 : 0;
    if (!Number.isFinite(y)) { o.yw[k] = 0; flush(); continue; }
    const yy = map(y); o.yw[k] = yy; seg.push(x, yy, z);
  }
  flush();
  for (let k = 0; k < N; k++) {
    const x = xw((loopBeats() * k) / (N - 1)); pos.push(x, 0, z, x, o.vis[k] ? o.yw[k] : 0, z);
    const a = o.vis[k] ? 1 : 0; colr.push(col.r, col.g, col.b, 0, col.r, col.g, col.b, 0.55 * a);
    if (k < N - 1) { const b = k * 2; idxs.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
  }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); sg.setAttribute('color', new THREE.Float32BufferAttribute(colr, 4)); sg.setIndex(idxs);
  o.sheetMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false, opacity: 0.5 });
  o.sheet = new THREE.Mesh(sg, o.sheetMat); o.sheet.userData.tid = tr.id; o.group.add(o.sheet);
  o.lineMat = new THREE.LineBasicMaterial({ color: col });
  for (const s of line) for (const d of V.lines === 2 ? [0, 0.014] : [0]) {
    const lg = new THREE.BufferGeometry(); const arr = s.slice(); for (let q = 1; q < arr.length; q += 3) arr[q] += d; lg.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); o.group.add(new THREE.Line(lg, o.lineMat));
  }
  // baseline
  const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.Float32BufferAttribute([-V.W / 2, 0, z, V.W / 2, 0, z], 3)); o.group.add(new THREE.Line(bg, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.35 })));
  // notes / hits at grid steps
  const total = sm.total, res = tr.res, dp = [], pl = [];
  const tbl = trackTbl(tr);
  for (let ii = 0; ii < total; ii++) {
    const info = tbl[ii]; if (!info) continue;
    const x = xw(ii / res), yy = map(info.y);
    if (tr.mode === 'hits') { pl.push(x, 0, z, x, clamp(yy, 0.15, H * 1.25), z); dp.push(x, clamp(yy, 0.15, H * 1.25), z); } else dp.push(x, map(info.deg), z);
  }
  if (dp.length) { const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(dp, 3)); o.ptMat = new THREE.PointsMaterial({ color: 0xffffff, size: tr.mode === 'hits' ? 0.34 : 0.3, map: V.dot, transparent: true, alphaTest: 0.05, depthWrite: false, sizeAttenuation: true }); o.group.add(new THREE.Points(pg, o.ptMat)); }
  if (pl.length) { const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pl, 3)); o.hitMat = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.85 }); o.group.add(new THREE.LineSegments(lg, o.hitMat)); }
  if (tr.mode === 'hits') {
    const ty = map(tr.thr), tg = new THREE.BufferGeometry(); tg.setAttribute('position', new THREE.Float32BufferAttribute([-V.W / 2, ty, z, V.W / 2, ty, z], 3));
    const tl = new THREE.Line(tg, new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.25, gapSize: 0.18, transparent: true, opacity: 0.4 })); tl.computeLineDistances(); o.group.add(tl);
  }
  o.marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: V.glow, color: col, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); o.marker.scale.set(0.7, 0.7, 1); o.group.add(o.marker);
  o.id = tr.id; o.sel = tr.id === sel.t; tr._dirty = false;
}
function syncScene() {
  if (!V.ok) return;
  const ids = new Set(S_.tracks.map((t) => t.id));
  for (const [id, o] of V.tracks) if (!ids.has(id)) { V.root.remove(o.group); disposeObj(o.group); V.tracks.delete(id); }
  const sig = S_.tracks.length + ':' + S_.bars;
  if (sig !== V.sig) { V.sig = sig; buildFloor(); S_.tracks.forEach((t) => { t._dirty = true; t._tbl = null; }); if (!V.userMoved) resetCamera(); }
  $('#emptyHint').style.display = S_.tracks.length ? 'none' : 'grid';
}
function animateScene(now) {
  requestAnimationFrame(animateScene);
  if (!V.ok || document.hidden || V.visible === false) return;
  if (now - (V.lastT || 0) < 1000 / V.fps - 3) return;
  const dt = Math.min(0.06, (now - (V.lastT || now)) / 1000); V.lastT = now;
  if (viewKind() !== V.kind || (V.kind !== 'layers' && V.fsig !== focusSig(curTrack()))) { applyKind(); if (V.kind !== 'layers') { V.fsig = focusSig(curTrack()); buildFloor(); const ct = curTrack(); if (ct) ct._dirty = true; } }
  let built = 0;
  if (V.kind === 'layers') S_.tracks.forEach((t, i) => { if ((t._dirty || !V.tracks.has(t.id)) && built < 1 && now - (t._bt || 0) > 60) { buildTrackVis(t, i); t._bt = now; built++; } });
  else { const ft = curTrack(); if (ft && (ft._dirty || !V.focus || V.focus.tid !== ft.id) && now - (ft._bt || 0) > 60) { buildFocusVis(ft); ft._bt = now; built++; } }
  const beat = playheadBeat(), ctxT = A.ctx ? A.ctx.currentTime : 0, showHead = beat >= 0, L = loopBeats();
  let active = showHead || built > 0 || V.force > 0;
  if (A.vq.length) {
    const rest = [];
    for (const e of A.vq) {
      if (e.t <= ctxT) { A.lv[e.id] = Math.max(A.lv[e.id] || 0, e.vel); const o = V.kind === 'layers' ? V.tracks.get(e.id) : null; if (V.focus && V.focus.tid === e.id) V.focus.flash = Math.max(V.focus.flash, 0.5 + 0.5 * e.vel); if (o && o.marker) { o.flash = Math.max(o.flash, 0.5 + 0.5 * e.vel); if (V.fx) spawnRing(o, beat); } } else rest.push(e);
    }
    A.vq = rest; active = true;
  }
  if (V.controls.update()) active = true;
  for (const o of V.tracks.values()) if (o.flash > 0.01) { active = true; break; }
  if (V.kind !== 'layers' && V.focus && V.focus.flash > 0.01) active = true;
  for (const r of V.rings) if (r.life > 0) { active = true; break; }
  if (active) {
    V.ph.position.x = xw(showHead ? beat : 0); V.phMat.opacity = showHead ? 0.09 : 0.04;
    if (V.kind !== 'layers') updateFocus(beat, showHead, dt);
    else S_.tracks.forEach((t) => {
      const o = V.tracks.get(t.id); if (!o || !o.marker) return;
      o.flash = o.flash > 0.01 ? o.flash * Math.pow(0.0005, dt) : 0; const f = o.flash;
      const k = showHead ? clamp(Math.round((beat / L) * (o.N - 1)), 0, o.N - 1) : 0;
      o.marker.position.set(xw(showHead ? beat : 0), o.vis[k] ? o.yw[k] : 0, o.z);
      const sc = 0.55 + f * 1.2; o.marker.scale.set(sc, sc, 1);
      const st = trackState(t); if (o.st !== st) setTrackLook(t, o, st);
      const off = st === 'muted' || st === 'silenced', selected = t.id === sel.t;
      o.marker.visible = showHead && !off;
      o.sheetMat.opacity = off ? 0.06 : st === 'solo' ? 0.85 : (selected ? 0.75 : 0.5) + f * 0.5;
      o.lineMat.color.copy(off ? V.gray : o.col).lerp(V.white, off ? 0 : st === 'solo' ? 0.3 + f * 0.5 : f * 0.7);
    });
    for (const r of V.rings) if (r.life > 0) { r.life -= dt * 2.2; r.m.scale.setScalar(1 + (1 - r.life) * 4); r.m.material.opacity = Math.max(0, r.life) * 0.8; if (r.life <= 0) r.m.visible = false; }
    const so = V.kind === 'layers' ? V.tracks.get(sel.t) : null;
    if (so && so.marker) { if (V.rulerKey !== sel.t + ':' + so.bid) { const tt = curTrack(); if (tt) buildRuler(so, tt); } } else if (V.ruler.children.length) { while (V.ruler.children.length) disposeObj(V.ruler.children.pop()); V.rulerKey = null; }
    V.renderer.render(V.scene, V.camera); renderGizmo();
    if (V.force > 0) V.force--;
  }
  if (now - (V.hudT || 0) > 90) {
    V.hudT = now; hudUpdate(beat);
    if (A.playing) V.meterHot = 14; else if (V.meterHot > 0) V.meterHot--;
    if (V.meterHot > 0 || A.pk > 0.002) { drawMeters(); updateMeters(); }
  }
}
function spawnRing(o, beat) {
  const r = V.rings[V.ringI++ % V.rings.length], L = loopBeats(), k = clamp(Math.round(((beat < 0 ? 0 : beat) / L) * (o.N - 1)), 0, o.N - 1);
  r.m.position.set(xw(beat < 0 ? 0 : beat), o.yw[k] || 0.1, o.z); r.m.material.color.copy(o.col); r.m.visible = true; r.life = 1; r.m.scale.setScalar(1);
}
function hudUpdate(beat) {
  const t = curTrack(), a = t ? t.name + ' · ' + ({ hits: 'hits', terrain: 'terrain', curve: 'flying curve' }[t.mode] || 'notes') : 'No track selected';
  const b = beat >= 0 ? 'bar ' + (Math.floor(beat / 4) + 1) + ' · beat ' + (Math.floor(beat % 4) + 1) : 'stopped · ' + S_.bars + ' bar loop';
  if (a !== V.hA) { V.hA = a; $('#hudTitle').textContent = a; }
  if (b !== V.hB) { V.hB = b; $('#hudPos').textContent = b; }
  if (sel.tab === 'auto') autoHead(beat);
}
function drawMeters() {
  if (!A.analyser) return;
  const buf = A.tbuf || (A.tbuf = new Float32Array(A.analyser.fftSize)); A.analyser.getFloatTimeDomainData(buf);
  let pk = 0; for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > pk) pk = a; }
  A.pk = pk;
  const m = $('#meter'), g = m.getContext('2d'); g.clearRect(0, 0, m.width, m.height);
  const w = clamp(pk, 0, 1) * m.width; const gr = g.createLinearGradient(0, 0, m.width, 0); gr.addColorStop(0, '#4de3ff'); gr.addColorStop(0.7, '#ffd84a'); gr.addColorStop(1, '#ff3d77'); g.fillStyle = gr; g.fillRect(0, 0, w, m.height);
  const sc = $('#scope'); if (sc && sc.offsetParent) {
    const c2 = sc.getContext('2d'), W = sc.width, Hh = sc.height; c2.clearRect(0, 0, W, Hh); c2.strokeStyle = '#4de3ff'; c2.lineWidth = 1.5; c2.beginPath();
    for (let i = 0; i < W; i++) { const v = buf[Math.floor((i / W) * buf.length)]; const y = Hh / 2 - v * Hh * 0.45; i ? c2.lineTo(i, y) : c2.moveTo(i, y); } c2.stroke();
  }
}

/* ---- js/ui/panels.js ---- */
/**
 * Left and bottom panels: tracks list, equation editor, instrument chips, tabs
 */
function selectTrack(id) {
  V.force = 2; sel.t = id; const t = curTrack(); sel.l = t && t.layers[0] ? t.layers[0].id : null; sel.picker = false;
  renderTracks(); renderEq(); renderLayers(); renderSound();
}
function touchTrack(t) { t._dirty = true; t._tbl = null; autosave(); }
function phead(box, key, title, ...extra) {
  box.classList.toggle('col', !!UI.col[key]);
  const chev = h('button', { class: 'chev', type: 'button', 'aria-expanded': !UI.col[key], 'aria-label': 'Collapse or expand ' + title, onclick: () => { const c = box.classList.toggle('col'); UI.col[key] = c; chev.setAttribute('aria-expanded', !c); saveUI(); } });
  return h('h2', {}, h('span', { class: 'ph' }, chev, title), ...extra);
}
function trackState(t) { if (t.mute) return 'muted'; if (S_.tracks.some((x) => x.solo)) return t.solo ? 'solo' : 'silenced'; return ''; }
function toggleMute(t) { t.mute = !t.mute; applyStrips(); renderTracks(); renderMixFaders(); autosave(); }
function toggleSolo(t) { t.solo = !t.solo; applyStrips(); renderTracks(); renderMixFaders(); autosave(); }
function moveTrack(t, d) {
  const i = S_.tracks.indexOf(t), j = i + d; if (i < 0 || j < 0 || j >= S_.tracks.length) return;
  S_.tracks.splice(i, 1); S_.tracks.splice(j, 0, t); S_.tracks.forEach((x) => { x._dirty = true; }); renderTracks(); renderMixFaders(); autosave();
}
function renderTracks() {
  const box = $('#pTracks'); box.innerHTML = '';
  box.append(phead(box, 'tracks', 'Tracks', h('span', { class: 'hint', text: S_.tracks.length + ' of 10' })));
  const list = h('div', { class: 'tracks' });
  if (!S_.tracks.length) list.append(h('p', { class: 'hint', text: 'No tracks yet. Add one with the buttons below.' }));
  S_.tracks.forEach((t, i) => {
    const names = t.layers.map((l) => INST[l.inst].name).join(' + ') || 'no instrument', st = trackState(t);
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    const row = h('div', { class: 'trk' + (t.id === sel.t ? ' sel' : '') + (st ? ' ' + st : ''), style: '--h:' + t.hue, role: 'button', tabindex: '0', 'aria-label': 'Select ' + t.name, onclick: () => selectTrack(t.id), onkeydown: (e) => { if (e.key === 'Enter' && e.target === row) selectTrack(t.id); } },
      h('div', { class: 'bar' }),
      h('div', { class: 'tb' },
        h('div', { class: 'tn' }, h('span', { class: 'nm', text: t.name }), st ? h('span', { class: 'badge ' + st, text: st === 'silenced' ? 'silent' : st }) : null, h('span', { class: 'gap' }),
          h('button', { class: 'mini ic', type: 'button', title: 'Move up the list (further back in 3D)', 'aria-label': 'Move ' + t.name + ' up', disabled: i === 0, onclick: stop(() => moveTrack(t, -1)) }, '↑'),
          h('button', { class: 'mini ic', type: 'button', title: 'Move down the list (closer to you in 3D)', 'aria-label': 'Move ' + t.name + ' down', disabled: i === S_.tracks.length - 1, onclick: stop(() => moveTrack(t, 1)) }, '↓'),
          h('button', { class: 'mini ic del', type: 'button', title: 'Delete this track', 'aria-label': 'Delete ' + t.name, onclick: stop(() => removeTrack(t)) }, '×')),
        h('div', { class: 'eqs', text: (t.mode === 'terrain' ? 'h = ' : 'y = ') + (t.eq || '…') }),
        h('div', { class: 'trow' }, h('span', { class: 'ins', text: names }),
          h('div', { class: 'btns' },
            ledBtn({ label: 'Mute', kind: 'm', on: t.mute, title: 'Mute: silence this track', aria: 'Mute ' + t.name, onClick: (b, e) => { e.stopPropagation(); toggleMute(t); } }),
            ledBtn({ label: 'Solo', kind: 's', on: t.solo, title: 'Solo: hear only this track', aria: 'Solo ' + t.name, onClick: (b, e) => { e.stopPropagation(); toggleSolo(t); } })))));
    list.append(row);
  });
  box.append(list);
  const solo = S_.tracks.filter((x) => x.solo), muted = S_.tracks.filter((x) => x.mute);
  if (solo.length || muted.length) {
    box.append(h('div', { class: 'stat' },
      h('span', { text: (solo.length ? 'Solo is on, so only ' + solo.map((x) => x.name).join(' and ') + ' can be heard. ' : '') + (muted.length ? muted.length + ' muted.' : '') }),
      h('button', { class: 'btn small', type: 'button', onclick: () => { S_.tracks.forEach((x) => { x.mute = false; x.solo = false; }); applyStrips(); renderTracks(); renderMixFaders(); autosave(); } }, 'Hear everything')));
  } else if (S_.tracks.length) box.append(h('p', { class: 'hint', text: 'Mute silences a track. Solo plays only that track so you can hear it alone.' }));
  const addMel = () => addTrack({ name: 'Melody ' + (S_.tracks.length + 1), eq: 'abs(8*fract(x/2) - 4)', res: 4, len: 0.85, layers: [newLayer('pluck', { vol: 0.75 })] });
  const addDrum = () => addTrack({ name: 'Drums ' + (S_.tracks.length + 1), eq: '(x mod 1) < 0.1', mode: 'hits', res: 4, layers: [newLayer('kick', { vol: 0.9, rev: 0 })] });
  const addSur = () => { const inst = rpick(['pluck', 'kalimba', 'marimba', 'saw', 'bell', 'epiano', 'chip', 'sbass']); addTrack({ name: 'Random ' + (S_.tracks.length + 1), eq: surpriseEq(), res: rpick([2, 4, 4, 8]), len: 0.8, layers: [newLayer(inst, { vol: 0.7, dly: 0.2 })] }); };
  box.append(h('div', { class: 'addrow' }, h('button', { class: 'btn small', type: 'button', onclick: addMel }, '+ Melody track'), h('button', { class: 'btn small', type: 'button', onclick: addDrum }, '+ Drum track'), h('button', { class: 'btn small', type: 'button', onclick: addSur }, '+ Random track')));
}
function addTrack(o) {
  if (S_.tracks.length >= 10) { toast('Ten tracks is the limit for now.'); return; }
  const t = newTrack(o); recompile(t); S_.tracks.push(t); applyStrips(); sel.t = t.id; sel.l = t.layers[0] ? t.layers[0].id : null;
  renderTracks(); renderEq(); renderLayers(); renderSound(); renderMixFaders(); syncScene(); autosave();
}
function removeTrack(t) {
  const idx = S_.tracks.indexOf(t); if (idx < 0) return;
  S_.tracks.splice(idx, 1);
  const n = S_.tracks[Math.min(idx, S_.tracks.length - 1)]; sel.t = n ? n.id : null; sel.l = n && n.layers[0] ? n.layers[0].id : null;
  applyStrips(); renderAllPanels(); syncScene(); autosave();
  toast('Deleted "' + t.name + '"', { label: 'Undo', fn: () => {
    S_.tracks.splice(Math.min(idx, S_.tracks.length), 0, t); t._dirty = true; t._tbl = null; sel.t = t.id; sel.l = t.layers[0] ? t.layers[0].id : null;
    applyStrips(); renderAllPanels(); syncScene(); autosave();
  } });
}
const CHIPS = ['sin()', 'cos()', 'floor()', 'abs()', 'fract()', 'x mod 1', 'pick()', 'euclid(i,5,8)', 'rnd(i)', 'gauss()', 'noise()', 'exp()', 'saw()', 'sum(k,0,3,)', 'if(,,)', 'pi'];
function renderEq() {
  const box = $('#pEq'); box.innerHTML = ''; const t = curTrack();
  if (!t) { box.append(phead(box, 'eq', 'Equation'), h('p', { class: 'hint', text: 'Add a track to start writing an equation.' })); return; }
  box.append(phead(box, 'eq', 'Equation'));
  box.append(h('div', { class: 'row' },
    h('input', { class: 'txtin grow', id: 'trkName', value: t.name, maxlength: 22, 'aria-label': 'Track name', oninput: (e) => { t.name = e.target.value; t._dirty = true; $('#pTracks .trk.sel .nm').textContent = t.name; autosave(); } }),
    h('button', { class: 'btn small', type: 'button', title: 'Duplicate this track', onclick: () => { const c = JSON.parse(JSON.stringify(t, (k, v) => (k[0] === '_' ? undefined : v))); c.id = uid(); c.name = t.name + ' copy'; c.layers = c.layers.map((l) => Object.assign(l, { id: uid() })); addTrack(c); } }, 'Duplicate'),
    h('button', { class: 'btn small danger', type: 'button', onclick: () => removeTrack(t) }, 'Delete')));
  const ta = h('textarea', { class: 'eq', id: 'eqIn', rows: 3, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'Equation, y as a function of x' });
  ta.value = t.eq;
  const err = h('p', { class: 'err', id: 'eqErr' });
  const pbox = h('div', { id: 'pbox', style: 'display:flex;flex-direction:column;gap:6px' });
  const onEq = () => { t.eq = ta.value; const ch = recompile(t); const e = t._c.eq.error; ta.classList.toggle('bad', !!e); err.textContent = e || ''; if (ch) renderParams(t, pbox); const row = $('#pTracks .trk.sel .eqs'); if (row) row.textContent = (t.mode === 'terrain' ? 'h = ' : 'y = ') + (t.eq || '…'); autosave(); };
  ta.addEventListener('input', onEq);
  box.append(h('div', { class: 'row', style: 'flex-wrap:wrap' }, h('button', { class: 'btn small primary', type: 'button', title: 'Click notes or drum steps on a grid and the equation is written for you', onclick: openStepEditor }, 'Step editor'), h('button', { class: 'btn small', type: 'button', title: 'Ready-made patterns: four on the floor, arpeggios, random melodies and more', onclick: openIdeas }, 'Ideas'), h('span', { class: 'hint', text: 'or type your own below' })));
  box.append(h('div', { class: 'eqwrap' }, h('span', { class: 'yl', text: t.mode === 'terrain' ? 'h(x,y) =' : 'y(x) =' }), ta), err);
  err.textContent = t._c.eq.error || ''; ta.classList.toggle('bad', !!t._c.eq.error);
  box.append(h('details', { class: 'fnbox' }, h('summary', { text: 'Insert a function' }), h('div', { class: 'in chips' }, CHIPS.map((c) => h('button', { class: 'chip', type: 'button', text: c, onclick: () => { const s = ta.selectionStart, e = ta.selectionEnd, txt = c; ta.setRangeText(txt, s, e, 'end'); const q = txt.indexOf(')'); if (txt.endsWith(')') && txt.includes('(')) { const p = s + txt.indexOf('(') + 1; ta.setSelectionRange(p, p); } ta.focus(); onEq(); } })))));
  box.append(pbox); renderParams(t, pbox);
  // mode
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'How the equation makes sound' },
    [['notes', 'Notes', 'y is the pitch of one note'], ['hits', 'Hits', 'a hit plays where y is above a line'], ['terrain', 'Terrain', 'a surface h(x,y): where it is high, those pitches play together'], ['curve', 'Curve', 'a flying line: height is pitch, depth picks the instrument']].map(([k, l, tip]) => h('button', { type: 'button', title: tip, class: t.mode === k ? 'on' : '', onclick: () => setTrackMode(t, k) }, l)));
  box.append(seg);
  const sc = SCALES[S_.scale].n;
  box.append(h('p', { class: 'hint', text: {
    notes: 'Each step plays the scale note nearest y. 0 is the root, 1 the next note of ' + KEYS[S_.key] + ' ' + sc.toLowerCase() + '.',
    hits: 'Every step where y is at or above the threshold plays a hit. Higher y hits harder.',
    terrain: 'Write the height h of a surface over time x and pitch lane y (0 is the root). At every step, each lane where the surface is above the cyan plane plays, so bumps become chords.',
    curve: 'y is the pitch, like Notes. The depth equation below picks the instrument: 0 is the first one in the list, 1 is the last.' }[t.mode] }));
  const grid = h('div', { class: 'two' },
    h('label', { class: 'sm' }, 'Grid', selectEl(RES_OPTS.map(([v, l]) => [v, l]), t.res, (v) => { t.res = parseFloat(v); touchTrack(t); autosave(); })),
    (t.mode === 'notes' || t.mode === 'curve') ? h('label', { class: 'sm' }, 'Chord', selectEl(Object.entries(CHORDS).map(([k, c]) => [k, c.n]), t.chord, (v) => { t.chord = v; touchTrack(t); })) : t.mode === 'terrain' ? h('label', { class: 'sm' }, 'Pitch lanes (y from 0)', h('input', { type: 'number', value: t.lanes, step: 1, min: 2, max: 24, onchange: (e) => { t.lanes = clamp(parseInt(e.target.value, 10) || 12, 2, 24); touchTrack(t); } })) : h('label', { class: 'sm' }, 'Note played (scale step)', h('input', { type: 'number', value: t.hitDeg, step: 1, min: -14, max: 14, onchange: (e) => { t.hitDeg = parseInt(e.target.value, 10) || 0; touchTrack(t); } })));
  box.append(grid);
  box.append(slider({ label: 'Note length (steps)', min: 0.1, max: 8, step: 0.05, value: t.len, onInput: (v) => { t.len = v; autosave(); } }));
  if (t.mode === 'hits' || t.mode === 'terrain') box.append(slider({ label: t.mode === 'terrain' ? 'Plays above this height (cyan plane)' : 'Threshold (dashed line)', min: -2, max: 2, step: 0.01, value: t.thr, onInput: (v) => { t.thr = v; touchTrack(t); } }));
  // extra equations
  const extra = (key, label, ph) => h('label', { class: 'sm' }, label, h('input', { value: t[key], placeholder: ph, spellcheck: 'false', autocomplete: 'off', oninput: (e) => { t[key] = e.target.value; recompile(t); const er = t._c[key].error; e.target.style.borderColor = er ? 'var(--err)' : ''; e.target.title = er || ''; renderParams(t, pbox); touchTrack(t); } }));
  if (t.mode === 'curve') box.append(extra('zq', 'Depth equation (0 to 1) picks the instrument', 'e.g. 0.5 + 0.5*sin(x*pi/8)'));
  box.append(h('details', { open: !!(t.gate || t.volq || t.filtq || t.panq) }, h('summary', { text: 'More equations: gate, loudness, brightness, pan' }), h('div', { class: 'in' },
    extra('gate', 'Gate: plays only when above 0.5', 'e.g. euclid(i,5,8)'), extra('volq', 'Loudness 0 to 1', 'e.g. 0.5 + 0.5*sin(x)'), extra('filtq', 'Brightness 0 to 1', 'e.g. 0.5 + 0.5*sin(x*pi/4)'), extra('panq', 'Pan -1 (left) to 1 (right)', 'e.g. sin(x*pi/2)'))));
  box.append(h('details', {}, h('summary', { text: 'Formula cheat sheet' }), h('div', { class: 'in' }, h('div', { class: 'cheat' },
    ...[['x', 'time in beats; a bar is 4 beats'], ['i', 'step number in the loop'], ['bar, beat', 'bar number from 0; beat inside the bar'], ['loop, prog', 'loop length in beats; prog goes 0 to 1 across the loop'], ['a, b, c …', 'any single letter becomes a slider'],
      ['+ - * / ^', 'maths; 2x and 3sin(x) also work'], ['mod', 'x mod 4, the remainder'], ['< > == >=', 'give 1 for true, 0 for false'], ['floor ceil round', 'snap to whole numbers'],
      ['abs fract sign', 'size, fractional part, direction'], ['sin cos tan exp ln', 'the usual'], ['saw tri sq pulse', 'waves from -1 to 1 per unit'], ['pick(n,a,b,c)', 'the n-th value, looping'],
      ['euclid(i,k,n)', 'k evenly spread hits in n steps'], ['rnd(n) noise(x)', 'repeatable random 0 to 1'], ['gauss(x,m,s)', 'bump centred on m'], ['mandel(a,b)', 'Mandelbrot escape count'],
      ['sum(k,0,3,expr)', 'add expr for k = 0 to 3'], ['if(c,a,b)', 'a when c is true, else b'], ['min max clamp mix', 'combine values']].flatMap(([a, b]) => [h('code', { text: a }), h('span', { text: b })])))));
}
function renderParams(t, pbox) {
  pbox.innerHTML = ''; const names = Object.keys(t.params);
  if (!names.length) return;
  pbox.append(h('div', { class: 'grp', text: 'Your sliders' }));
  names.forEach((n) => {
    const v = t.params[n], m = Math.max(10, Math.ceil(Math.abs(v) * 2));
    const lb = h('span', { class: 'lb' }, h('code', { style: 'font-family:var(--f-mono);color:var(--accent)', text: n }), ' =');
    const num = h('input', { type: 'number', step: 'any', value: v, 'aria-label': 'Value of ' + n });
    const rg = h('input', { type: 'range', min: -m, max: m, step: 0.01, 'aria-label': 'Slider for ' + n }); rg.value = v;
    const set = (val) => { if (!Number.isFinite(val)) return; t.params[n] = val; t._env[n] = val; touchTrack(t); };
    rg.addEventListener('input', () => { num.value = parseFloat(rg.value); set(parseFloat(rg.value)); });
    num.addEventListener('input', () => { const val = parseFloat(num.value); if (Number.isFinite(val)) { if (Math.abs(val) > parseFloat(rg.max)) { rg.max = Math.ceil(Math.abs(val) * 2); rg.min = -rg.max; } rg.value = val; set(val); } });
    pbox.append(h('div', { class: 'sl' }, lb, num, rg));
  });
}
function renderLayers() {
  const box = $('#pLayers'); box.innerHTML = ''; const t = curTrack(); if (!t) return;
  box.append(phead(box, 'layers', 'Instruments on this equation', h('button', { class: 'btn small', type: 'button', onclick: () => { sel.picker = !sel.picker; renderLayers(); } }, sel.picker ? 'Close' : '+ Add')));
  const chips = h('div', { class: 'chips', style: '--h:' + t.hue });
  t.layers.forEach((l) => chips.append(h('span', { class: 'chip lay' + (l.id === sel.l ? ' sel' : ''), style: '--h:' + t.hue, role: 'button', tabindex: '0', onclick: () => { sel.l = l.id; renderLayers(); renderSound(); setTab('sound'); }, onkeydown: (e) => { if (e.key === 'Enter') { sel.l = l.id; renderLayers(); renderSound(); } } }, INST[l.inst].name,
    h('button', { class: 'x', type: 'button', 'aria-label': 'Remove ' + INST[l.inst].name, onclick: (e) => { e.stopPropagation(); t.layers = t.layers.filter((x) => x !== l); if (sel.l === l.id) sel.l = t.layers[0] ? t.layers[0].id : null; applyStrips(); renderLayers(); renderSound(); renderTracks(); autosave(); } }, '×'))));
  if (!t.layers.length) chips.append(h('span', { class: 'hint', text: 'Silent. Add an instrument.' }));
  box.append(chips);
  if (sel.picker) {
    const pk = h('div', { class: 'picker' });
    INST_CATS.forEach((cat) => { pk.append(h('h4', { text: cat }), h('div', { class: 'chips' }, Object.entries(INST).filter(([, d]) => d.cat === cat).map(([id, d]) => h('button', { class: 'chip', type: 'button', style: 'font-family:var(--f-body)', onclick: () => { const l = newLayer(id); t.layers.push(l); sel.l = l.id; applyStrips(); renderLayers(); renderSound(); renderTracks(); autosave(); previewLayer(t, l); } }, d.name)))); });
    box.append(pk);
  } else box.append(h('p', { class: 'hint', text: 'Stack several instruments on one formula, like a bass plus a sub. Pick one to shape its sound in the Sound panel.' }));
}
function setTab(tab) {
  sel.tab = tab; if (tab === 'mix') renderMix(); else if (tab === 'lib') renderLib(); else if (tab === 'auto') renderAuto(); document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  ['sound', 'mix', 'auto', 'lib'].forEach((k) => { $('#tab-' + k).hidden = k !== tab; });
}

/* ---- js/ui/controls.js ---- */
/**
 * Hardware-style controls (knobs, faders, switches) and the Sound / Mix / Library panels
 */
const pct = (v) => Math.round(v * 100) + '%';
const panFmt = (v) => (Math.abs(v) < 0.02 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100));
const polar = (r, deg) => { const a = ((deg - 90) * Math.PI) / 180; return [48 + r * Math.cos(a), 48 + r * Math.sin(a)]; };
function arcD(r, a0, a1) {
  if (Math.abs(a1 - a0) < 0.6) return '';
  const [x0, y0] = polar(r, a0), [x1, y1] = polar(r, a1);
  return 'M' + x0.toFixed(2) + ' ' + y0.toFixed(2) + ' A' + r + ' ' + r + ' 0 ' + (Math.abs(a1 - a0) > 180 ? 1 : 0) + ' ' + (a1 > a0 ? 1 : 0) + ' ' + x1.toFixed(2) + ' ' + y1.toFixed(2);
}
const UNITS = { Hz: 'Hz', s: 's', cents: '¢', octaves: 'oct' };
function splitLabel(label) {
  const m = /\s*\(([^)]*)\)\s*$/.exec(label);
  if (m && UNITS[m[1]]) return [label.slice(0, m.index), UNITS[m[1]]];
  return [label.replace(/\s*\([^)]*\)\s*$/, ''), ''];
}
/* rotary knob: drag up/down, mouse wheel while focused, arrow keys, double-click to reset */
function knob(o) {
  const size = o.size || 56, unit = o.unit || '', f = o.fmt || fmtNum, min = o.min, max = o.max, step = o.step || 0.01;
  const toN = (v) => clamp(o.log ? Math.log(clamp(v, min, max) / min) / Math.log(max / min) : (v - min) / (max - min), 0, 1);
  const fromN = (x) => { x = clamp(x, 0, 1); let v = o.log ? min * Math.pow(max / min, x) : min + x * (max - min); v = o.log ? +v.toPrecision(3) : +(Math.round(v / step) * step).toFixed(4); return clamp(v, min, max); };
  let val = o.value, n = toN(val);
  const def = o.def !== undefined ? o.def : o.value;
  const nt = o.detents || 11;
  let svg = '<svg viewBox="0 0 96 96" aria-hidden="true">';
  let td = '';
  for (let i = 0; i < nt; i++) { const a = -135 + (270 * i) / (nt - 1), p0 = polar(44, a), p1 = polar(47.5, a); td += 'M' + p0[0].toFixed(1) + ' ' + p0[1].toFixed(1) + 'L' + p1[0].toFixed(1) + ' ' + p1[1].toFixed(1); }
  svg += '<path class="tk" d="' + td + '"/><path class="kt" d="' + arcD(39, -135, 135) + '"/><path class="kv"/></svg>';
  const wrap = h('div', { class: 'kb', tabindex: '0', role: 'slider', 'aria-label': o.label, 'aria-valuemin': min, 'aria-valuemax': max, style: 'width:' + size + 'px;height:' + size + 'px' });
  wrap.innerHTML = svg + '<div class="cap"></div>';
  const cap = wrap.querySelector('.cap'), kv = wrap.querySelector('.kv');
  const read = h('div', { class: 'kr' });
  const paint = () => {
    const ang = -135 + n * 270, a0 = o.bipolar ? 0 : -135;
    cap.style.transform = 'rotate(' + ang + 'deg)'; kv.setAttribute('d', arcD(39, Math.min(a0, ang), Math.max(a0, ang)));
    read.textContent = f(val) + unit; wrap.setAttribute('aria-valuenow', val); wrap.setAttribute('aria-valuetext', f(val) + unit);
  };
  const set = (nn, fire) => {
    const v = fromN(nn); n = toN(v);
    if (v !== val) { val = v; paint(); if (fire && o.onInput) o.onInput(v); } else paint();
  };
  paint();
  let drag = null;
  wrap.addEventListener('pointerdown', (e) => { wrap.setPointerCapture(e.pointerId); drag = { y: e.clientY, n }; wrap.classList.add('act'); e.preventDefault(); wrap.focus({ preventScroll: true }); });
  wrap.addEventListener('pointermove', (e) => { if (!drag) return; set(drag.n + (drag.y - e.clientY) / (e.shiftKey ? 700 : 190), true); });
  const end = () => { drag = null; wrap.classList.remove('act'); };
  wrap.addEventListener('pointerup', end); wrap.addEventListener('pointercancel', end);
  wrap.addEventListener('wheel', (e) => { if (document.activeElement !== wrap) return; e.preventDefault(); set(n - Math.sign(e.deltaY) * (e.shiftKey ? 0.01 : 0.04), true); }, { passive: false });
  wrap.addEventListener('dblclick', () => set(toN(def), true));
  wrap.addEventListener('keydown', (e) => {
    const big = e.shiftKey ? 5 : 1, st = o.detents ? 1 / (o.detents - 1) : (o.log ? 0.02 : Math.max(step / (max - min), 0.01));
    const k = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (k) { e.preventDefault(); set(n + k * st * big, true); } else if (e.key === 'Home') { e.preventDefault(); set(0, true); } else if (e.key === 'End') { e.preventDefault(); set(1, true); }
  });
  const root = h('div', { class: 'kn' }, wrap, h('div', { class: 'kl', text: o.label }), o.noread ? null : read);
  root.setValue = (v) => { val = clamp(v, min, max); n = toN(val); paint(); };
  return root;
}
/* knob that clicks between named positions, like a rotary switch */
function selKnob(o) {
  const idx = Math.max(0, o.opts.findIndex((p) => p[0] === o.value));
  return knob({ label: o.label, min: 0, max: o.opts.length - 1, step: 1, value: idx, def: idx, detents: o.opts.length, size: o.size || 56, fmt: (i) => o.opts[Math.round(i)][1], onInput: (i) => o.onChange(o.opts[Math.round(i)][0]) });
}
/* lever switch with a status LED */
function toggle(o) {
  let on = !!o.on;
  const b = h('button', { class: 'tg', type: 'button', role: 'switch', 'aria-label': o.label }, h('span', { class: 'led' }), h('span', { class: 'hous' }, h('span', { class: 'lev' })), h('span', { class: 'tl', text: o.label }));
  const paint = () => { b.classList.toggle('on', on); b.setAttribute('aria-checked', on); };
  paint(); b.addEventListener('click', () => { on = !on; paint(); o.onChange(on); });
  return b;
}
/* push button with an LED (mute, solo, bypass, wave pick) */
function ledBtn(o) {
  const b = h('button', { class: 'lbtn' + (o.kind ? ' ' + o.kind : '') + (o.on ? ' on' : ''), type: 'button', 'aria-pressed': !!o.on, 'aria-label': o.aria || o.label, title: o.title || '' }, h('i'), h('span', { text: o.label }));
  b.addEventListener('click', (e) => o.onClick(b, e)); return b;
}
/* vertical fader */
function fader(o) {
  let n = Math.round(clamp(o.value, 0, 1) * 100) / 100; const def = o.def != null ? o.def : o.value;
  const el = h('div', { class: 'fd', tabindex: '0', role: 'slider', 'aria-label': o.label || 'Level', 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('div', { class: 'tks' }), h('div', { class: 'gr' }), h('div', { class: 'fc' }));
  const paint = () => { el.style.setProperty('--n', n); el.setAttribute('aria-valuenow', Math.round(n * 100)); };
  const set = (v, fire) => { const nv = Math.round(clamp(v, 0, 1) * 100) / 100; if (nv === n && fire) return; n = nv; paint(); if (fire && o.onInput) o.onInput(n); };
  const fromY = (y) => { const r = el.getBoundingClientRect(); return 1 - (y - r.top - 21) / (r.height - 42); };
  let down = false;
  el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); down = true; set(fromY(e.clientY), true); e.preventDefault(); el.focus({ preventScroll: true }); });
  el.addEventListener('pointermove', (e) => { if (down) set(fromY(e.clientY), true); });
  el.addEventListener('pointerup', () => { down = false; }); el.addEventListener('pointercancel', () => { down = false; });
  el.addEventListener('dblclick', () => set(def, true));
  el.addEventListener('keydown', (e) => { const k = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key]; if (k) { e.preventDefault(); set(n + k * 0.02, true); } });
  paint(); return { el, set: (v) => set(v, false) };
}
const meterEl = (id) => h('div', { class: 'mt', 'data-tid': id }, Array.from({ length: 10 }, () => h('i')));
function updateMeters() {
  document.querySelectorAll('.mt').forEach((m) => {
    const id = m.dataset.tid; let v;
    if (id === 'master') v = (A.pk || 0) * 1.5; else { v = A.lv[id] || 0; A.lv[id] = v * 0.7; }
    const k = Math.round(clamp(v, 0, 1) * 10), ch = m.children;
    for (let i = 0; i < ch.length; i++) { const on = i < k; if (ch[i].classList.contains('on') !== on) ch[i].classList.toggle('on', on); }
  });
}
let masterFd = null;
function setMaster(v, fromBar) { S_.master = v; applyMaster(); if (!fromBar) $('#mvol').value = v; else if (masterFd) masterFd.set(v); autosave(); }
function unit(title, kids, o) {
  o = o || {}; const key = 'u:' + (o.key || title);
  const u = h('section', { class: 'unit' + (o.cls ? ' ' + o.cls : '') + (UI.col[key] ? ' col' : '') });
  const hd = h('button', { class: 'uth', type: 'button', 'aria-expanded': !UI.col[key], title: 'Click to collapse or expand' }, h('i', { class: 'chev' }), h('span', { class: 'utt', text: title }));
  hd.addEventListener('click', () => { const c = u.classList.toggle('col'); UI.col[key] = c; hd.setAttribute('aria-expanded', !c); saveUI(); });
  u.append(h('div', { class: 'ut' }, hd, o.right || null), h('div', { class: 'ub' }, kids));
  return u;
}

function envSvg(p) {
  const a = p.attack, d = p.decay, r = p.release, hold = 0.35, tot = a + d + hold + r, X = (s) => (s / tot) * 296 + 2, Y = (v) => 50 - v * 44;
  const pts = [[0, 0], [a, 1], [a + d * 0.8, p.sustain + (1 - p.sustain) * 0.2], [a + d + hold, p.sustain], [tot, 0]].map(([s, v]) => X(s).toFixed(1) + ',' + Y(v).toFixed(1)).join(' ');
  return '<svg class="env" viewBox="0 0 300 54" preserveAspectRatio="none" role="img" aria-label="Envelope shape"><polyline points="' + pts + '" fill="rgba(255,216,74,.12)" stroke="#ffd84a" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>';
}
function renderSound() {
  const box = $('#tab-sound'); box.innerHTML = ''; const t = curTrack(), l = curLayer();
  if (!t || !l) { box.append(h('div', { class: 'panel' }, h('h2', {}, 'Sound'), h('p', { class: 'hint', text: t ? 'Add an instrument to this equation, then shape it here.' : 'Add a track first.' }))); return; }
  const d = INST[l.inst], rack = h('div', { class: 'rack', style: '--kc:' + trackColor(t, 62) }), upd = () => { applyStrips(); autosave(); };
  const instSel = h('select', { id: 'instSel', 'aria-label': 'Instrument', class: 'txtin' });
  INST_CATS.forEach((cat) => { const og = h('optgroup', { label: cat }); Object.entries(INST).filter(([, dd]) => dd.cat === cat).forEach(([id, dd]) => og.append(h('option', { value: id, text: dd.name }))); instSel.append(og); });
  instSel.value = l.inst;
  instSel.addEventListener('change', () => { const nl = newLayer(instSel.value, { id: l.id, vol: l.vol, pan: l.pan, mute: l.mute }); Object.assign(l, nl); applyStrips(); renderSound(); renderLayers(); renderTracks(); autosave(); previewLayer(t, l); });
  rack.append(unit(t.name + ' · ' + d.name, [
    h('div', { class: 'row' }, instSel, h('button', { class: 'btn small primary', type: 'button', onclick: () => previewLayer(t, l) }, 'Hear it')),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', type: 'button', onclick: () => { l.p = Object.assign({}, d.p); renderSound(); autosave(); previewLayer(t, l); } }, 'Reset sound'),
      h('button', { class: 'btn small', type: 'button', onclick: () => { d.schema.forEach((g) => g.items.forEach((it) => { if (it.sel) { if (Math.random() < 0.4) l.p[it.k] = rpick(it.sel); return; } if (Math.random() < 0.6) { const span = it.max - it.min; l.p[it.k] = +clamp(l.p[it.k] + (Math.random() - 0.5) * span * 0.5, it.min, it.max).toFixed(3); } })); renderSound(); autosave(); previewLayer(t, l); } }, 'Randomise tone'),
      h('span', { class: 'hint', text: 'Double-click a knob to reset it.' })),
  ], { key: 'inst' }));
  rack.append(unit('Output', h('div', { class: 'knobs' },
    knob({ label: 'Volume', min: 0, max: 1, step: 0.01, value: l.vol, def: 0.8, fmt: pct, onInput: (v) => { l.vol = v; upd(); } }),
    knob({ label: 'Pan', min: -1, max: 1, step: 0.01, value: l.pan, def: 0, bipolar: true, fmt: panFmt, onInput: (v) => { l.pan = v; upd(); } }),
    knob({ label: 'Octave', min: -3, max: 3, step: 1, value: l.oct, def: d.oct || 0, bipolar: true, detents: 7, fmt: (v) => (v > 0 ? '+' : '') + v, onInput: (v) => { l.oct = v; autosave(); } }),
    knob({ label: 'Reverb', min: 0, max: 1, step: 0.01, value: l.rev, def: 0.12, fmt: pct, onInput: (v) => { l.rev = v; upd(); } }),
    knob({ label: 'Echo', min: 0, max: 1, step: 0.01, value: l.dly, def: 0, fmt: pct, onInput: (v) => { l.dly = v; upd(); } }),
    knob({ label: 'Drive', min: 0, max: 1, step: 0.01, value: l.drive, def: 0, fmt: pct, onInput: (v) => { l.drive = v; upd(); } }))));
  d.schema.forEach((grp) => {
    const kids = []; let lcd = null; const knobs = [];
    grp.items.forEach((it) => {
      if (it.sel) {
        const g = h('div', { class: 'leds', role: 'group', 'aria-label': it.label });
        it.sel.forEach((s) => { const b = ledBtn({ label: s === 'sawtooth' ? 'saw' : s === 'triangle' ? 'tri' : s, aria: it.label + ' ' + s, on: l.p[it.k] === s, onClick: () => { l.p[it.k] = s; [...g.children].forEach((c) => { const on = c.dataset.v === s; c.classList.toggle('on', on); c.setAttribute('aria-pressed', on); }); autosave(); } }); b.dataset.v = s; g.append(b); });
        kids.push(g); return;
      }
      const [lab, un] = splitLabel(it.label);
      knobs.push(knob({ label: lab, unit: un, min: it.min, max: it.max, step: it.step, log: it.log, value: l.p[it.k], def: d.p[it.k], onInput: (v) => { l.p[it.k] = v; if (lcd) lcd.innerHTML = envSvg(l.p); autosave(); } }));
    });
    if (grp.g === 'Envelope') { lcd = h('div', { class: 'lcd' }); lcd.innerHTML = envSvg(l.p); kids.push(lcd); }
    kids.push(h('div', { class: 'knobs' }, knobs));
    rack.append(unit(grp.g, kids));
  });
  box.append(rack);
}
const FX_ECHO = [[0.25, '1/16'], [0.5, '1/8'], [0.75, '1/8 dot'], [1, '1/4'], [1.5, '1/4 dot'], [2, '1/2']];
function renderMix() {
  const box = $('#tab-mix'); box.innerHTML = ''; const f = S_.fx, fx = () => { applyFx(); autosave(); }, db = (v) => (v > 0 ? '+' : '') + v.toFixed(1) + 'dB';
  const hz = (v) => (v >= 1000 ? +(v / 1000).toFixed(1) + 'k' : Math.round(v)) + 'Hz';
  const rack = h('div', { class: 'rack' });
  rack.append(unit('Mixer', h('div', { id: 'mixFaders' })));
  rack.append(unit('Master', [
    h('div', { class: 'knobs' },
      knob({ label: 'Low', min: -12, max: 12, step: 0.5, value: f.eqLo, def: 0, bipolar: true, fmt: db, onInput: (v) => { f.eqLo = v; fx(); } }),
      knob({ label: 'Mid', min: -12, max: 12, step: 0.5, value: f.eqMid, def: 0, bipolar: true, fmt: db, onInput: (v) => { f.eqMid = v; fx(); } }),
      knob({ label: 'High', min: -12, max: 12, step: 0.5, value: f.eqHi, def: 0, bipolar: true, fmt: db, onInput: (v) => { f.eqHi = v; fx(); } }),
      knob({ label: 'Low cut', min: 20, max: 2000, log: true, step: 1, value: f.hp, def: 20, fmt: hz, onInput: (v) => { f.hp = v; fx(); } }),
      knob({ label: 'High cut', min: 1000, max: 20000, log: true, step: 1, value: f.lp, def: 20000, fmt: hz, onInput: (v) => { f.lp = v; fx(); } }),
      knob({ label: 'Glue', min: 0, max: 1, step: 0.01, value: f.glue, def: 0.4, fmt: pct, onInput: (v) => { f.glue = v; fx(); } }),
      knob({ label: 'Swing', min: 0, max: 0.7, step: 0.01, value: S_.swing, def: 0, fmt: pct, onInput: (v) => { S_.swing = v; autosave(); } })),
    h('div', { class: 'sws' }, toggle({ label: 'Compressor', on: f.compOn, onChange: (v) => { f.compOn = v; fx(); } }), toggle({ label: 'Limiter', on: f.limOn, onChange: (v) => { f.limOn = v; fx(); } })),
  ]));
  const power = (key) => ledBtn({ label: 'On', kind: 'pw', on: f[key], aria: 'Effect on', onClick: (b) => { f[key] = !f[key]; b.classList.toggle('on', f[key]); b.setAttribute('aria-pressed', f[key]); fx(); } });
  rack.append(unit('Reverb', h('div', { class: 'knobs' },
    knob({ label: 'Level', min: 0, max: 1, step: 0.01, value: f.revLevel, def: 0.35, fmt: pct, onInput: (v) => { f.revLevel = v; fx(); } }),
    knob({ label: 'Decay', unit: 's', min: 0.3, max: 6, step: 0.1, value: f.revDecay, def: 2.4, onInput: (v) => { f.revDecay = v; fx(); } }),
    knob({ label: 'Bright', min: 0, max: 1, step: 0.01, value: f.revTone, def: 0.55, fmt: pct, onInput: (v) => { f.revTone = v; fx(); } }),
    knob({ label: 'Pre-delay', min: 0, max: 1, step: 0.01, value: f.revSize, def: 0.5, fmt: pct, onInput: (v) => { f.revSize = v; fx(); } })), { right: power('revOn') }));
  rack.append(unit('Echo', h('div', { class: 'knobs' },
    selKnob({ label: 'Time', opts: FX_ECHO, value: f.dlyDiv, onChange: (v) => { f.dlyDiv = v; fx(); } }),
    knob({ label: 'Level', min: 0, max: 1, step: 0.01, value: f.dlyLevel, def: 0.28, fmt: pct, onInput: (v) => { f.dlyLevel = v; fx(); } }),
    knob({ label: 'Repeats', min: 0, max: 0.9, step: 0.01, value: f.dlyFb, def: 0.38, fmt: pct, onInput: (v) => { f.dlyFb = v; fx(); } }),
    knob({ label: 'Bright', min: 0, max: 1, step: 0.01, value: f.dlyTone, def: 0.6, fmt: pct, onInput: (v) => { f.dlyTone = v; fx(); } })), { right: power('dlyOn') }));
  rack.append(unit('Chorus', h('div', { class: 'knobs' },
    knob({ label: 'Rate', unit: 'Hz', min: 0.1, max: 5, log: true, step: 0.01, value: f.chRate, def: 0.8, onInput: (v) => { f.chRate = v; fx(); } }),
    knob({ label: 'Depth', min: 0, max: 1, step: 0.01, value: f.chDepth, def: 0.5, fmt: pct, onInput: (v) => { f.chDepth = v; fx(); } }),
    knob({ label: 'Mix', min: 0, max: 1, step: 0.01, value: f.chMix, def: 0.45, fmt: pct, onInput: (v) => { f.chMix = v; fx(); } })), { right: power('chOn') }));
  rack.append(unit('Phaser', h('div', { class: 'knobs' },
    knob({ label: 'Rate', unit: 'Hz', min: 0.05, max: 4, log: true, step: 0.01, value: f.phRate, def: 0.35, onInput: (v) => { f.phRate = v; fx(); } }),
    knob({ label: 'Depth', min: 0, max: 1, step: 0.01, value: f.phDepth, def: 0.6, fmt: pct, onInput: (v) => { f.phDepth = v; fx(); } }),
    knob({ label: 'Feedback', min: 0, max: 0.85, step: 0.01, value: f.phFb, def: 0.45, fmt: pct, onInput: (v) => { f.phFb = v; fx(); } }),
    knob({ label: 'Mix', min: 0, max: 1, step: 0.01, value: f.phMix, def: 0.55, fmt: pct, onInput: (v) => { f.phMix = v; fx(); } })), { right: power('phOn') }));
  rack.append(unit('Bitcrusher', h('div', { class: 'knobs' },
    knob({ label: 'Bits', min: 2, max: 12, step: 0.1, value: f.bcBits, def: 6, fmt: (v) => v.toFixed(1), onInput: (v) => { f.bcBits = v; fx(); } }),
    knob({ label: 'Mix', min: 0, max: 1, step: 0.01, value: f.bcMix, def: 0.5, fmt: pct, onInput: (v) => { f.bcMix = v; fx(); } })), { right: power('bcOn') }));
  rack.append(unit('Scope', h('div', { class: 'bezel' }, h('canvas', { id: 'scope', width: 600, height: 140 }))));
  box.append(rack); renderMixFaders();
}
function renderMixFaders() {
  const p = $('#mixFaders'); if (!p) return; p.innerHTML = ''; masterFd = null;
  const chs = h('div', { class: 'chs' });
  S_.tracks.forEach((t) => {
    const vr = h('div', { class: 'cv', text: pct(t.vol) });
    const fd = fader({ label: t.name + ' level', value: t.vol, def: 0.85, onInput: (v) => { t.vol = v; vr.textContent = pct(v); applyStrips(); autosave(); } });
    chs.append(h('div', { class: 'ch', style: '--h:' + t.hue },
      h('div', { class: 'cn', title: t.name, text: t.name }),
      knob({ label: 'Pan', size: 38, noread: true, min: -1, max: 1, step: 0.01, value: t.pan || 0, def: 0, bipolar: true, fmt: panFmt, onInput: (v) => { t.pan = v; applyStrips(); autosave(); } }),
      h('div', { class: 'mso' },
        ledBtn({ label: 'Mute', kind: 'm sm', title: 'Mute: silence this track', on: t.mute, aria: 'Mute ' + t.name, onClick: () => { t.mute = !t.mute; applyStrips(); renderTracks(); renderMixFaders(); autosave(); } }),
        ledBtn({ label: 'Solo', kind: 's sm', title: 'Solo: hear only this track', on: t.solo, aria: 'Solo ' + t.name, onClick: () => { t.solo = !t.solo; applyStrips(); renderTracks(); renderMixFaders(); autosave(); } })),
      h('div', { class: 'fm' }, fd.el, meterEl(t.id)), vr));
  });
  const mv = h('div', { class: 'cv', text: pct(S_.master) });
  masterFd = fader({ label: 'Master level', value: S_.master, def: 0.8, onInput: (v) => { setMaster(v, false); mv.textContent = pct(v); } });
  const origSet = masterFd.set; masterFd.set = (v) => { origSet(v); mv.textContent = pct(v); };
  chs.append(h('div', { class: 'ch master' }, h('div', { class: 'cn', text: 'Master' }), h('div', { class: 'mspace' }), h('div', { class: 'fm' }, masterFd.el, meterEl('master')), mv));
  if (!S_.tracks.length) p.append(h('p', { class: 'hint', text: 'Add a track to get a channel strip.' }));
  p.append(chs);
}

function renderAllPanels() { renderTracks(); renderEq(); renderLayers(); renderSound(); if (sel.tab === 'mix') renderMix(); else if (sel.tab === 'lib') renderLib(); else if (sel.tab === 'auto') renderAuto(); syncHeader(); }
function syncHeader() {
  $('#bpm').value = S_.bpm; $('#key').value = S_.key; $('#scale').value = S_.scale; $('#bars').value = S_.bars; $('#mvol').value = S_.master;
}
function loadProject(p) {
  const was = A.playing; if (was) transportStop();
  hydrate(p); V.sig = null; if (V.ok) { for (const [, o] of V.tracks) { V.root.remove(o.group); disposeObj(o.group); } V.tracks.clear(); }
  if (A.ctx) { for (const [, s] of A.strips) { s.out.disconnect(); s.input.disconnect(); } A.strips.clear(); applyFx(); applyMaster(); applyStrips(); }
  renderAllPanels(); syncScene(); autosave(); setPlayLabel(); if (V.ok) resetCamera();
  toast((p.name ? p.name : 'Project') + ' loaded');
}
async function saveProject() {
  if (await saveFile('equation-studio-project.json', serialize(), 'application/json')) toast('Project saved'); else toast('Project was not saved.');
}

/* ---- js/app/transport.js ---- */
/**
 * Transport and header wiring: play, tempo, key, scale, record
 */
function setPlayLabel() { ['#btnPlay', '#btnPlay2'].forEach((q) => { const b = $(q); b.textContent = A.playing ? 'Stop' : 'Play'; b.classList.toggle('primary', !A.playing); }); }
function togglePlay() { if (A.playing) transportStop(); else transportPlay(); setPlayLabel(); }
function initHeader() {
  const k = $('#key'); KEYS.forEach((n, i) => k.append(h('option', { value: i, text: n })));
  const sc = $('#scale'); Object.entries(SCALES).forEach(([id, s]) => sc.append(h('option', { value: id, text: s.n })));
  const br = $('#bars'); [1, 2, 4, 8].forEach((n) => br.append(h('option', { value: n, text: n + (n === 1 ? ' bar' : ' bars') })));
  $('#btnPlay').addEventListener('click', togglePlay); $('#btnPlay2').addEventListener('click', togglePlay);
  $('#bpm').addEventListener('input', (e) => { const v = clamp(parseInt(e.target.value, 10) || 100, 40, 220); changeBpm(v); autosave(); });
  k.addEventListener('change', () => { S_.key = parseInt(k.value, 10); S_.tracks.forEach((t) => { t._dirty = true; t._tbl = null; }); renderEq(); autosave(); });
  sc.addEventListener('change', () => { S_.scale = sc.value; S_.tracks.forEach((t) => { t._dirty = true; t._tbl = null; }); renderEq(); autosave(); });
  br.addEventListener('change', () => { S_.bars = parseInt(br.value, 10); S_.tracks.forEach((t) => { t._dirty = true; t._tbl = null; }); syncScene(); autosave(); });
  $('#mvol').addEventListener('input', (e) => setMaster(parseFloat(e.target.value), true));
  $('#btnView').addEventListener('click', resetCamera);
  $('#qsel').addEventListener('change', (e) => { Q.mode = e.target.value; try { localStorage.setItem('eqstudio.q', Q.mode); } catch (err) { /* storage unavailable */ } applyQuality(); toast(isLight() ? 'Light mode: smoother on slower devices' : 'High quality'); });
  $('#btnRot').addEventListener('click', (e) => { if (!V.ok) return; V.controls.autoRotate = !V.controls.autoRotate; e.target.classList.toggle('primary', V.controls.autoRotate); });
  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  document.addEventListener('keydown', (e) => { if (e.code === 'Space' && !document.querySelector('#tour, .dlgback') && !/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test((e.target.tagName || ''))) { e.preventDefault(); togglePlay(); } });
  $('#fileIn').addEventListener('change', async (e) => { const f = e.target.files[0]; if (!f) return; try { const p = JSON.parse(await f.text()); if (!Array.isArray(p.tracks)) throw new Error('bad'); p.tracks.forEach((t) => (t.layers || []).forEach((l) => { if (!Array.isArray(l) && !INST[l.inst]) l.inst = 'pluck'; })); loadProject(Object.assign(p, { name: f.name })); } catch (err) { toast('That file is not an Equation Studio project.'); } e.target.value = ''; });
  // recording
  if (window.MediaRecorder) {
    const rb = $('#btnRec'); rb.hidden = false; let mr = null, chunks = [], t0 = 0, tm = null;
    rb.addEventListener('click', async () => {
      if (mr) { mr.stop(); return; }
      if (!ensureAudio() || !A.recDest) return; if (!A.playing) { transportPlay(); setPlayLabel(); }
      const mime = ['audio/webm;codecs=opus', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported(m));
      try { mr = new MediaRecorder(A.recDest.stream, mime ? { mimeType: mime } : undefined); } catch (e) { toast('Recording is not supported here.'); return; }
      chunks = []; mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      mr.onstop = async () => { clearInterval(tm); rb.classList.remove('on'); rb.textContent = 'Record'; const blob = new Blob(chunks, { type: 'audio/webm' }); mr = null;
        (await saveFile('equation-studio-take.webm', blob, 'audio/webm')) ? toast('Recording saved') : toast('Recording was not saved.'); };
      mr.start(); t0 = Date.now(); rb.classList.add('on'); rb.textContent = 'Stop 0:00'; tm = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); rb.textContent = 'Stop ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }, 500);
    });
  }
}

/* ---- js/ui/layout.js ---- */
/**
 * Resizable panel layout: split bars, collapse, saved sizes
 */
const UI = { lw: 372, dh: 340, lc: false, rc: false, sh: 0, col: {} };
function loadUI() {
  try {
    const o = JSON.parse(localStorage.getItem('eqstudio.ui') || 'null');
    if (o && typeof o === 'object') { ['lw', 'dh', 'sh'].forEach((k) => { if (Number.isFinite(o[k])) UI[k] = o[k]; }); UI.lc = !!o.lc; UI.rc = !!o.rc; if (o.col && typeof o.col === 'object') UI.col = o.col; }
  } catch (e) { /* storage unavailable */ }
}
function saveUI() { try { localStorage.setItem('eqstudio.ui', JSON.stringify(UI)); } catch (e) { /* storage unavailable */ } }
function applyLayout() {
  const L = $('#layout'), maxW = Math.max(280, Math.floor(L.clientWidth * 0.4));
  UI.lw = clamp(UI.lw, 240, maxW); UI.dh = clamp(UI.dh, 160, Math.max(200, Math.floor(L.clientHeight * 0.75)));
  L.style.setProperty('--lw', UI.lc ? '0px' : UI.lw + 'px'); L.style.setProperty('--dh', UI.rc ? '0px' : UI.dh + 'px');
  L.classList.toggle('lc', UI.lc); L.classList.toggle('rc', UI.rc);
  const l = $('#spL'), r = $('#spB');
  l.textContent = UI.lc ? '›' : '‹'; l.setAttribute('aria-label', UI.lc ? 'Show tracks panel' : 'Hide tracks panel');
  r.textContent = UI.rc ? '\u25B4' : '\u25BE'; r.setAttribute('aria-label', UI.rc ? 'Show sound panel' : 'Hide sound panel');
  if (UI.sh) document.documentElement.style.setProperty('--sh', clamp(UI.sh, 160, Math.floor(window.innerHeight * 0.8)) + 'px');
  if (V.ok) V.force = 2;
}
function initSplits() {
  const L = $('#layout');
  const setup = (id, side) => {
    const el = $('#' + id); let drag = false;
    el.addEventListener('pointerdown', (e) => { if (e.target.closest('.sp-btn')) return; drag = true; el.setPointerCapture(e.pointerId); el.classList.add('drag'); e.preventDefault(); });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return; const r = L.getBoundingClientRect();
      if (side === 'l') { const w = e.clientX - r.left - 4; UI.lc = w < 140; if (!UI.lc) UI.lw = w; } else { const w = r.bottom - e.clientY - 4; UI.rc = w < 90; if (!UI.rc) UI.dh = w; }
      applyLayout();
    });
    const end = () => { if (drag) { drag = false; el.classList.remove('drag'); saveUI(); } };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('dblclick', (e) => { if (e.target.closest('.sp-btn')) return; if (side === 'l') { UI.lw = 372; UI.lc = false; } else { UI.dh = 340; UI.rc = false; } applyLayout(); saveUI(); });
    el.addEventListener('keydown', (e) => {
      const d = side === 'l' ? (e.key === 'ArrowLeft' ? -24 : e.key === 'ArrowRight' ? 24 : 0) : (e.key === 'ArrowUp' ? 24 : e.key === 'ArrowDown' ? -24 : 0); if (!d) return; e.preventDefault();
      if (side === 'l') { UI.lc = false; UI.lw += d; } else { UI.rc = false; UI.dh += d; } applyLayout(); saveUI();
    });
  };
  setup('splitL', 'l'); setup('splitB', 'b');
  $('#spL').addEventListener('click', () => { UI.lc = !UI.lc; applyLayout(); saveUI(); });
  $('#spB').addEventListener('click', () => { UI.rc = !UI.rc; applyLayout(); saveUI(); });
  const hs = $('#splitH'); let hd = false;
  hs.addEventListener('pointerdown', (e) => { hd = true; hs.setPointerCapture(e.pointerId); hs.classList.add('drag'); e.preventDefault(); });
  hs.addEventListener('pointermove', (e) => { if (!hd) return; UI.sh = e.clientY - $('#stage').getBoundingClientRect().top; applyLayout(); });
  const hend = () => { if (hd) { hd = false; hs.classList.remove('drag'); saveUI(); } };
  hs.addEventListener('pointerup', hend); hs.addEventListener('pointercancel', hend);
  hs.addEventListener('dblclick', () => { UI.sh = 0; document.documentElement.style.removeProperty('--sh'); saveUI(); if (V.ok) V.force = 2; });
  hs.addEventListener('keydown', (e) => { const d = e.key === 'ArrowUp' ? -30 : e.key === 'ArrowDown' ? 30 : 0; if (!d) return; e.preventDefault(); UI.sh = ($('#stage').offsetHeight || 300) + d; applyLayout(); saveUI(); });
  window.addEventListener('resize', applyLayout);
}

/* ---- js/app/quality.js ---- */
/**
 * Graphics quality: Auto / Light / High
 */
const Q = { mode: 'auto' };
function loadQuality() { try { const m = localStorage.getItem('eqstudio.q'); if (m === 'light' || m === 'high' || m === 'auto') Q.mode = m; } catch (e) { /* storage unavailable */ } }
function isLight() {
  if (Q.mode === 'light') return true; if (Q.mode === 'high') return false;
  const coarse = window.matchMedia && matchMedia('(pointer: coarse)').matches;
  return !!coarse || (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4;
}
function applyQuality() {
  const light = isLight(); A.light = light; V.N = light ? 240 : 480; V.lines = light ? 1 : 2; V.fps = light ? 30 : 60; V.fx = !light;
  if (V.ok) {
    const dpr = window.devicePixelRatio || 1;
    V.renderer.setPixelRatio(light ? Math.min(dpr, 1) : Math.min(Math.max(dpr, 1.5), 2));
    resizeScene(); S_.tracks.forEach((t) => { t._dirty = true; }); V.force = 2;
  }
  if (A.ctx) applyFx();
  const q = $('#qsel'); if (q) q.value = Q.mode;
}

/* ---- js/app/boot.js ---- */
/**
 * Boot: start-up sequence and recovery if saved data is broken
 */
function bootFailed(err) {
  try { console.error(err); } catch (e) { /* ignore */ }
  let tried = false; try { tried = sessionStorage.getItem('eqstudio.reset') === '1'; } catch (e) { tried = true; }
  if (!tried) { try { sessionStorage.setItem('eqstudio.reset', '1'); localStorage.removeItem('eqstudio.v1'); localStorage.removeItem('eqstudio.ui'); location.reload(); return; } catch (e) { /* fall through to the message */ } }
  const d = document.createElement('div'); d.setAttribute('role', 'alert');
  d.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:999;background:#3a1020;color:#fff;border:1px solid #ff3d77;border-radius:10px;padding:12px 14px;font:13px/1.5 system-ui,sans-serif';
  d.textContent = 'Equation Studio could not start: ' + (err && err.message ? err.message : String(err)) + '. Open the browser console (F12) and send the red error to fix it.';
  document.body.append(d);
}
function boot() {
  initHeader();
  let proj = null, firstRun = false;
  try { const raw = localStorage.getItem('eqstudio.v1'); if (raw) { proj = JSON.parse(raw); if (!proj || !Array.isArray(proj.tracks)) proj = null; } } catch (e) { proj = null; }
  if (!proj) { proj = PRESETS[0]; try { firstRun = !localStorage.getItem('eqstudio.tour'); } catch (e) { firstRun = false; } }
  try { hydrate(proj); } catch (e) { hydrate(PRESETS[0]); }
  try {
    loadUI(); initSplits(); applyLayout(); loadQuality(); initScene(); applyQuality(); renderAllPanels(); syncScene(); setTab('sound'); setPlayLabel();
    requestAnimationFrame(animateScene);
    initExtras(firstRun); openFromHash();
  } catch (err) { bootFailed(err); return; }
  window.__es = { get S() { return S_; }, A, V, compileFormula, stepInfo, ev, loadProject, PRESETS, INST, DRUMS, playTonal, transportPlay, ensureAudio, applyStrips, exportAudio, encodeSong, decodeSong, histGo, H, startTour, setPerf, GAL, openShare };
}


/* ---- js/scene/focus-views.js ---- */
/**
 * Focus views for Terrain and Flying-curve tracks
 */
V.kind = 'layers'; V.overview = false; V.focus = null; V.fsig = '';
const LEGEND = {
  layers: null,
  terrain: '<span class="ax" style="background:#ffd84a">X</span>time, left to right<br><span class="ax" style="background:#4de3ff">Y</span>height of the surface = how hard a note plays<br><span class="ax" style="background:#ff3d77">Z</span>pitch lane y, low at the front, high at the back<br>surface above the cyan plane plays as a chord<br>drag to orbit · scroll to zoom',
  curve: '<span class="ax" style="background:#ffd84a">X</span>time, left to right<br><span class="ax" style="background:#4de3ff">Y</span>height of the line = pitch of the note<br><span class="ax" style="background:#ff3d77">Z</span>depth picks the instrument, one coloured band each<br>drag to orbit · scroll to zoom',
};
function viewKind() { const t = curTrack(); if (!t || V.overview) return 'layers'; return t.mode === 'terrain' || t.mode === 'curve' ? t.mode : 'layers'; }
function applyKind() {
  if (!V.ok) return; const k = viewKind(), t = curTrack(), special = !!t && (t.mode === 'terrain' || t.mode === 'curve'), bt = $('#btnOv');
  if (bt) { bt.hidden = !special; bt.textContent = V.overview ? 'Show this track' : 'Show all tracks'; }
  if (k === V.kind) return;
  V.kind = k; V.root.visible = k === 'layers'; V.fgroup.visible = k !== 'layers'; V.ruler.visible = k === 'layers'; V.sig = null; V.fsig = '';
  S_.tracks.forEach((x) => { x._dirty = true; });
  const lg = $('.hud.br'); if (V.legend0 == null) V.legend0 = lg.innerHTML; lg.innerHTML = LEGEND[k] || V.legend0;
  buildFloor(); resetCamera(); V.force = 2;
}
function focusSig(t) {
  if (!t) return '';
  const base = S_.bars + ':' + S_.key + ':' + S_.scale + ':';
  return base + (t.mode === 'terrain' ? 'T' + t.id + ':' + Math.round(t.lanes || 12) : 'C' + t.id + ':' + t.layers.map((l) => l.inst).join(','));
}
$('#btnOv').addEventListener('click', () => { V.overview = !V.overview; applyKind(); V.force = 2; });

function mkSeg(arr, col, op) { const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: op })); }
const hmapT = (h) => clamp(h, -0.6, 2.2) * V.H * 0.9;
const laneGeo = (t) => { const lanes = clamp(Math.round(t.lanes || 12), 2, 24), dz = Math.min(0.95, 9 / lanes); return { lanes, dz, zl: (d) => ((lanes - 1) / 2 - d) * dz }; };
function buildFloorFocus(g) {
  const t = curTrack(); if (!t) return;
  const L = loopBeats(), W = V.W, H = V.H, X0 = -W / 2, X1 = W / 2, isT = t.mode === 'terrain';
  let z0, z1, lg = null, nb = 1, dzb = 2;
  if (isT) { lg = laneGeo(t); z0 = lg.zl(lg.lanes - 1) - lg.dz * 0.7; z1 = lg.zl(0) + lg.dz * 0.7; } else { nb = Math.max(1, t.layers.length); z0 = (-nb / 2) * dzb; z1 = (nb / 2) * dzb; }
  const pts = [], pts2 = [];
  for (let b = 0; b <= L; b++) { const x = xw(b); (b % 4 === 0 ? pts2 : pts).push(x, -0.02, z0, x, -0.02, z1); }
  g.add(mkSeg(pts, 0x2a3047, 0.55), mkSeg(pts2, 0x4d5880, 0.95), mkSeg([X0, -0.02, z0, X1, -0.02, z0, X0, -0.02, z1, X1, -0.02, z1, X0, -0.02, z0, X0, -0.02, z1, X1, -0.02, z0, X1, -0.02, z1], 0x3a4262, 0.9));
  const ox = X0 - 0.5, oz = z1 + 0.8, xt = []; for (let b = 0; b <= L; b++) xt.push(xw(b), 0, oz - 0.08, xw(b), 0, oz + 0.08);
  g.add(mkSeg(xt, 0xffd84a, 0.7)); axisArrow(g, [ox, 0, oz], [X1 + 0.7, 0, oz], 0xffd84a);
  for (let k = 0; k < S_.bars; k++) { const bs = textSprite(String(k + 1), '#ffd84a', { h: 0.42, weight: 800, cx: 0 }); bs.position.set(xw(k * 4) + 0.08, 0, oz + 0.55); g.add(bs); }
  const xl = textSprite('X  TIME (bars)', '#ffd84a', { h: 0.55, weight: 800, cx: 0 }); xl.position.set(ox + 0.1, 0, oz + 1.3); g.add(xl);
  axisArrow(g, [ox, 0, oz], [ox, H + 1.0, oz], 0x4de3ff);
  const yl = textSprite(isT ? 'Y  HEIGHT = f(x, y)' : 'Y  PITCH', '#4de3ff', { h: 0.6, weight: 800, cx: 1 }); yl.position.set(ox - 0.3, H + 1.7, oz); g.add(yl);
  axisArrow(g, [ox, 0, oz], [ox, 0, z0 - 1.2], 0xff3d77);
  const zl = textSprite(isT ? 'Z  PITCH LANE (y)' : 'Z  DEPTH = INSTRUMENT', '#ff3d77', { h: 0.6, weight: 800, cx: 1 }); zl.position.set(ox - 0.3, 0, z0 - 1.3); g.add(zl);
  if (isT) {
    const scn = SCALES[S_.scale].s.length, tk = [];
    for (let d = 0; d < lg.lanes; d++) { const root = mod(d, scn) === 0, nm = textSprite(noteName(d), root ? '#ffd84a' : '#8e97b8', { h: 0.5, weight: 700, cx: 1 }); nm.position.set(ox - 0.3, 0.02, lg.zl(d)); g.add(nm); tk.push(ox - 0.12, 0, lg.zl(d), ox + 0.12, 0, lg.zl(d)); }
    g.add(mkSeg(tk, 0xff3d77, 0.9));
    const yt = [ox, 0, oz, ox, 0, oz];
    for (const v of [0, 0.5, 1]) { const y = hmapT(v), sp = textSprite(String(v), '#4de3ff', { h: 0.36, weight: 700, cx: 1 }); sp.position.set(ox - 0.2, y, oz); g.add(sp); g.add(mkSeg([ox - 0.1, y, oz, ox + 0.1, y, oz], 0x4de3ff, 0.9)); }
  } else {
    const bands = [], tk = [];
    for (let k = 0; k < nb; k++) {
      const hue = (t.hue + k * 47) % 360, c = new THREE.Color().setHSL(hue / 360, 0.85, 0.62), zb0 = (-nb / 2 + k) * dzb, zb1 = zb0 + dzb;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(W, dzb), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide })); m.rotation.x = -Math.PI / 2; m.position.set(0, -0.01, (zb0 + zb1) / 2); g.add(m);
      g.add(mkSeg([X0, 0, zb0, X1, 0, zb0], c, 0.7));
      const l = t.layers[k], nm = textSprite(l ? INST[l.inst].name : 'no instrument', 'hsl(' + hue + ' 85% 66%)', { h: 0.44, weight: 800, cx: 1 }); nm.position.set(ox - 0.3, 0.1, (zb0 + zb1) / 2); g.add(nm); tk.push(ox - 0.12, 0, (zb0 + zb1) / 2, ox + 0.12, 0, (zb0 + zb1) / 2);
    }
    g.add(mkSeg([X0, 0, z1, X1, 0, z1], 0x3a4262, 0.9), mkSeg(tk, 0xff3d77, 0.9));
    if (nb < 2) { const hnt = textSprite('Add more instruments to this track, depth chooses which one plays', '#c46a86', { h: 0.38, weight: 600, cx: 0 }); hnt.position.set(X0 + 0.3, 0.05, z1 + 1.6); g.add(hnt); }
  }
  V.phPlane.scale.set(z1 - z0, V.H + 0.8, 1); V.phEdge.scale.copy(V.phPlane.scale); V.ph.position.set(0, (V.H + 0.8) / 2 - 0.02, (z0 + z1) / 2);
  V.floor.userData.z0 = z0; V.floor.userData.z1 = z1;
}

function buildFocusVis(t) {
  if (V.focus) { V.fgroup.remove(V.focus.group); disposeObj(V.focus.group); }
  const f = (V.focus = { tid: t.id, kind: t.mode, group: new THREE.Group(), flash: 0, step: -2 }); V.fgroup.add(f.group);
  if (t.mode === 'terrain') buildTerrain(t, f); else buildCurve(t, f);
  t._dirty = false;
}
function buildTerrain(t, f) {
  const L = loopBeats(), W = V.W, H = V.H, X0 = -W / 2, X1 = W / 2, lg = laneGeo(t), lanes = lg.lanes, res = t.res, total = Math.max(1, Math.round(L * res));
  const col = new THREE.Color().setHSL(t.hue / 360, 0.85, 0.62), dark = new THREE.Color().setHSL(t.hue / 360, 0.6, 0.14), tmp = new THREE.Color(), env = t._env;
  const k = Math.max(2, Math.round((V.N > 300 ? 144 : 84) / L)), Cx = L * k + 1, Ry = (lanes - 1) * 3 + 1;
  const pos = new Float32Array(Cx * Ry * 3), clr = new Float32Array(Cx * Ry * 3), hts = new Float32Array(Cx * Ry), zr = new Float32Array(Ry);
  for (let r = 0; r < Ry; r++) zr[r] = lg.zl((r / (Ry - 1)) * (lanes - 1));
  for (let ci = 0; ci < Cx; ci++) {
    const x = (L * ci) / (Cx - 1), ii = Math.min(total - 1, Math.floor(x * res + 1e-6)), px = xw(x);
    for (let r = 0; r < Ry; r++) {
      env.y = (r / (Ry - 1)) * (lanes - 1); let hh = ev(t, 'eq', x, ii); const ok = Number.isFinite(hh); if (!ok) hh = 0;
      const n = ci * Ry + r; hts[n] = hh; pos[n * 3] = px; pos[n * 3 + 1] = hmapT(hh); pos[n * 3 + 2] = zr[r];
      tmp.copy(dark).lerp(col, clamp((hh + 0.2) / 1.4, 0, 1)); if (ok && hh >= t.thr) tmp.lerp(V.white, 0.28);
      clr[n * 3] = tmp.r; clr[n * 3 + 1] = tmp.g; clr[n * 3 + 2] = tmp.b;
    }
  }
  env.y = 0;
  const idx = []; for (let ci = 0; ci < Cx - 1; ci++) for (let r = 0; r < Ry - 1; r++) { const a = ci * Ry + r, b = a + 1, c = a + Ry, d = c + 1; idx.push(a, b, c, b, d, c); }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); sg.setAttribute('color', new THREE.BufferAttribute(clr, 3)); sg.setIndex(idx);
  f.surf = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.92, side: THREE.DoubleSide }); f.mesh = new THREE.Mesh(sg, f.surf); f.group.add(f.mesh);
  // lines: one per pitch lane, and beat lines across
  const ln = [], bl = [], br = [];
  for (let d = 0; d < lanes; d++) { const r = d * 3; for (let ci = 0; ci < Cx - 1; ci++) { const a = ci * Ry + r, b = a + Ry; ln.push(pos[a * 3], pos[a * 3 + 1] + 0.012, pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1] + 0.012, pos[b * 3 + 2]); } }
  for (let ci = 0; ci < Cx; ci += k) { const arr = (ci / k) % 4 === 0 ? br : bl; for (let r = 0; r < Ry - 1; r++) { const a = ci * Ry + r, b = a + 1; arr.push(pos[a * 3], pos[a * 3 + 1] + 0.012, pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1] + 0.012, pos[b * 3 + 2]); } }
  f.lineMat = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.8 }); const ls = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(ln, 3)), f.lineMat); f.group.add(ls);
  f.group.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(bl, 3)), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.12 })));
  f.group.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(br, 3)), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3 })));
  // threshold plane
  const z0 = lg.zl(lanes - 1) - lg.dz * 0.7, z1 = lg.zl(0) + lg.dz * 0.7, ty = hmapT(t.thr);
  const pm = new THREE.Mesh(new THREE.PlaneGeometry(W, z1 - z0), new THREE.MeshBasicMaterial({ color: 0x4de3ff, transparent: true, opacity: 0.11, depthWrite: false, side: THREE.DoubleSide })); pm.rotation.x = -Math.PI / 2; pm.position.set(0, ty, (z0 + z1) / 2); f.group.add(pm);
  f.group.add(mkSeg([X0, ty, z0, X1, ty, z0, X1, ty, z0, X1, ty, z1, X1, ty, z1, X0, ty, z1, X0, ty, z1, X0, ty, z0], 0x4de3ff, 0.55));
  const tl = textSprite('plays above here: ' + fmtNum(+(+t.thr).toFixed(2)), '#4de3ff', { h: 0.36, weight: 700, cx: 0 }); tl.position.set(X1 + 0.3, ty, z1); f.group.add(tl);
  // note dots + the dots lit during the current step
  const tbl = trackTbl(t), dp = []; f.stepPts = new Array(total).fill(null);
  for (let ii = 0; ii < total; ii++) {
    const info = tbl[ii]; if (!info) continue; const x = ii / res, arr = [];
    for (const d of info.degs) { env.y = d; const hh = ev(t, 'eq', x, ii); const y = hmapT(Number.isFinite(hh) ? hh : 0) + 0.04; arr.push(xw(x), y, lg.zl(d)); dp.push(xw(x), y, lg.zl(d)); }
    f.stepPts[ii] = arr;
  }
  env.y = 0;
  if (dp.length) { const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(dp, 3)); f.ptMat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.26, map: V.dot, transparent: true, alphaTest: 0.05, depthWrite: false }); f.group.add(new THREE.Points(pg, f.ptMat)); }
  f.hotPos = new Float32Array(6 * 3); const hg = new THREE.BufferGeometry(); hg.setAttribute('position', new THREE.BufferAttribute(f.hotPos, 3)); hg.setDrawRange(0, 0);
  f.hotMat = new THREE.PointsMaterial({ color: col, size: 0.7, map: V.glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false }); f.hot = new THREE.Points(hg, f.hotMat); f.hot.frustumCulled = false; f.group.add(f.hot);
  f.col = col; f.total = total; f.res = res;
}
function buildCurve(t, f) {
  const L = loopBeats(), W = V.W, H = V.H, N = V.N, res = t.res, total = Math.max(1, Math.round(L * res)), nb = Math.max(1, t.layers.length), dzb = 2;
  const sm = sampleCurve(t), map = (y) => clamp((y - sm.lo) / (sm.hi - sm.lo), -0.25, 1.25) * H, zOfPos = (p) => (-nb / 2 + p * nb) * dzb;
  const bandCol = [], bc = (kk) => bandCol[kk] || (bandCol[kk] = new THREE.Color().setHSL(((t.hue + kk * 47) % 360) / 360, 0.85, 0.62));
  const yw = new Float32Array(N), zw = new Float32Array(N), bi = new Uint8Array(N), vis = new Uint8Array(N);
  const segs = []; let seg = [], cs = [];
  const flush = () => { if (seg.length > 5) segs.push([seg, cs]); seg = []; cs = []; };
  const sp = [], sc = [];
  for (let kk = 0; kk < N; kk++) {
    const x = (L * kk) / (N - 1), ii = Math.min(total - 1, Math.floor(x * res + 1e-6)), y = sm.ys[kk], zv = ev(t, 'zq', x, ii), p = Number.isFinite(zv) ? clamp(zv, 0, 0.9999) : 0;
    bi[kk] = Math.min(nb - 1, Math.floor(p * nb)); zw[kk] = zOfPos(p);
    if (!Number.isFinite(y)) { vis[kk] = 0; flush(); continue; }
    vis[kk] = 1; yw[kk] = map(y); const c = bc(bi[kk]), px = xw(x);
    seg.push(px, yw[kk], zw[kk]); cs.push(c.r, c.g, c.b);
    sp.push(px, yw[kk], zw[kk], px, 0, zw[kk]); sc.push(c.r, c.g, c.b, 0.55, c.r, c.g, c.b, 0);
  }
  flush();
  f.lineMat = new THREE.LineBasicMaterial({ vertexColors: true });
  for (const [s, c] of segs) for (const d of V.lines === 2 ? [0, 0.016] : [0]) { const a = s.slice(); for (let q = 1; q < a.length; q += 3) a[q] += d; const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(a, 3)); gg.setAttribute('color', new THREE.Float32BufferAttribute(c, 3)); f.group.add(new THREE.Line(gg, f.lineMat)); }
  // curtain under the curve, so its height is easy to read
  const cp = [], cc = [], ci = [];
  let vn = 0, open = false;
  for (let kk = 0; kk < N; kk++) {
    if (!vis[kk]) { open = false; continue; }
    const x = xw((L * kk) / (N - 1)), c = bc(bi[kk]); cp.push(x, yw[kk], zw[kk], x, 0, zw[kk]); cc.push(c.r, c.g, c.b, 0.4, c.r, c.g, c.b, 0);
    if (open) ci.push(vn - 2, vn - 1, vn, vn - 1, vn + 1, vn); open = true; vn += 2;
  }
  if (ci.length) { const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3)); cg.setAttribute('color', new THREE.Float32BufferAttribute(cc, 4)); cg.setIndex(ci); f.surf = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, side: THREE.DoubleSide, depthWrite: false, opacity: 1 }); f.group.add(new THREE.Mesh(cg, f.surf)); }
  // note dots with drop lines
  const tbl = trackTbl(t), dp = [], dc = [], dl = [], dlc = [];
  for (let ii = 0; ii < total; ii++) {
    const info = tbl[ii]; if (!info) continue; const x = xw(ii / res), y = map(info.y), z = zOfPos(info.pos), c = bc(Math.min(nb - 1, Math.floor(info.pos * nb)));
    dp.push(x, y, z); dc.push(c.r, c.g, c.b); dl.push(x, y, z, x, 0, z); dlc.push(c.r, c.g, c.b, c.r, c.g, c.b);
  }
  if (dp.length) {
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(dp, 3)); pg.setAttribute('color', new THREE.Float32BufferAttribute(dc, 3));
    f.ptMat = new THREE.PointsMaterial({ vertexColors: true, size: 0.36, map: V.dot, transparent: true, alphaTest: 0.05, depthWrite: false }); f.group.add(new THREE.Points(pg, f.ptMat));
    const lgm = new THREE.BufferGeometry(); lgm.setAttribute('position', new THREE.Float32BufferAttribute(dl, 3)); lgm.setAttribute('color', new THREE.Float32BufferAttribute(dlc, 3)); f.group.add(new THREE.LineSegments(lgm, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.35 })));
  }
  // pitch ruler
  const ox = -W / 2 - 0.5, oz = (nb / 2) * dzb + 0.8;
  for (const q of [0, 0.5, 1]) { const v = sm.lo + q * (sm.hi - sm.lo), sp2 = textSprite(noteName(Math.round(v)), '#4de3ff', { h: 0.36, weight: 700, cx: 1 }); sp2.position.set(ox - 0.2, q * H, oz); f.group.add(sp2); f.group.add(mkSeg([ox - 0.1, q * H, oz, ox + 0.1, q * H, oz], 0x4de3ff, 0.9)); }
  f.marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: V.glow, color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); f.marker.scale.set(0.8, 0.8, 1); f.group.add(f.marker);
  f.yw = yw; f.zw = zw; f.bi = bi; f.vis = vis; f.bandCol = bandCol; f.N = N; f.bc = bc;
}
function updateFocus(beat, showHead, dt) {
  const f = V.focus, t = curTrack(); if (!f || !t || f.tid !== t.id) return;
  f.flash = f.flash > 0.01 ? f.flash * Math.pow(0.0005, dt) : 0;
  const st = trackState(t), off = st === 'muted' || st === 'silenced', L = loopBeats();
  if (f.kind === 'terrain') {
    const ii = showHead ? Math.floor(beat * f.res + 1e-6) % f.total : -1;
    if (ii !== f.step) {
      f.step = ii; const a = ii >= 0 ? f.stepPts[ii] : null, g = f.hot.geometry;
      if (a) { for (let q = 0; q < a.length && q < f.hotPos.length; q++) f.hotPos[q] = a[q]; g.setDrawRange(0, Math.min(6, a.length / 3)); } else g.setDrawRange(0, 0);
      g.attributes.position.needsUpdate = true;
    }
    f.hotMat.size = 0.6 + f.flash * 0.9; f.hotMat.opacity = off ? 0 : 1; f.surf.opacity = off ? 0.16 : 0.92; f.lineMat.opacity = off ? 0.2 : 0.8;
    if (f.ptMat) f.ptMat.opacity = off ? 0.2 : 1;
  } else {
    const k = showHead ? clamp(Math.round((beat / L) * (f.N - 1)), 0, f.N - 1) : 0, c = f.bc(f.bi[k]);
    f.marker.visible = showHead && !off && f.vis[k] === 1; f.marker.position.set(xw(showHead ? beat : 0), f.yw[k], f.zw[k]); f.marker.material.color.copy(c);
    const sc = 0.7 + f.flash * 1.3; f.marker.scale.set(sc, sc, 1);
    f.lineMat.opacity = 1; f.lineMat.transparent = off; if (off) f.lineMat.opacity = 0.25;
    if (f.surf) f.surf.opacity = off ? 0.2 : 1; if (f.ptMat) f.ptMat.opacity = off ? 0.25 : 1;
  }
}

/* ---- js/ui/mode-switching.js ---- */
/**
 * Mode switching (Notes / Hits / Terrain / Curve) with per-mode equation memory
 */
function setTrackMode(t, k) {
  if (t.mode === k) return;
  const snap = { mode: t.mode, eq: t.eq, zq: t.zq, thr: t.thr, res: t.res, len: t.len, lanes: t.lanes, params: Object.assign({}, t.params) };
  t.alt = t.alt || {};
  t.alt[snap.mode] = { eq: t.eq, gate: t.gate, zq: t.zq, thr: t.thr, res: t.res, len: t.len, lanes: t.lanes, chord: t.chord, params: Object.assign({}, t.params) };
  t.mode = k;
  if (t.alt[k]) Object.assign(t, t.alt[k], { params: Object.assign({}, t.alt[k].params) });
  else if (k === 'terrain') {
    if (!/\by\b/.test(t.eq)) Object.assign(t, { eq: '0.5 + 0.5*sin(x*a + y*b)*cos(y*c - x*d)', params: { a: 1.1, b: 0.8, c: 0.6, d: 0.35 }, thr: 0.78, res: 2, len: 0.95, lanes: 12 });
  } else if (k === 'curve') {
    if (!t.zq) t.zq = '0.5 + 0.5*sin(x*pi/8)';
    if (t.layers.length < 2) toast('Tip: add 2 or more instruments. The curve\'s depth picks which one plays.');
  } else if (snap.mode === 'terrain') t.thr = 0.5;
  recompile(t); touchTrack(t); renderEq(); renderTracks(); renderLayers(); V.force = 2;
  if (k === 'terrain' || k === 'curve') toast('Switched to ' + (k === 'terrain' ? 'terrain' : 'flying curve') + ' mode', { label: 'Undo', fn: () => { Object.assign(t, snap); recompile(t); touchTrack(t); renderEq(); renderTracks(); renderLayers(); } });
}

/* ---- js/features/automation.js ---- */
/**
 * Automation: equations that move knobs over the loop (engine and Automate tab)
 */
const AUTO_FX = [
  ['lp', 'Master low-pass filter (Hz)', 200, 20000, 1], ['hp', 'Master high-pass filter (Hz)', 20, 2000, 1], ['master', 'Master volume', 0, 1, 0],
  ['revLevel', 'Reverb level', 0, 1, 0], ['dlyLevel', 'Echo level', 0, 1, 0],
  ['eqLo', 'Bass boost (dB)', -12, 12, 0], ['eqMid', 'Mid boost (dB)', -12, 12, 0], ['eqHi', 'Treble boost (dB)', -12, 12, 0],
  ['chMix', 'Chorus mix', 0, 1, 0], ['chRate', 'Chorus speed (Hz)', 0.1, 5, 1], ['chDepth', 'Chorus depth', 0, 1, 0],
  ['phMix', 'Phaser mix', 0, 1, 0], ['phRate', 'Phaser speed (Hz)', 0.05, 4, 1], ['phDepth', 'Phaser depth', 0, 1, 0], ['phFb', 'Phaser feedback', 0, 0.85, 0],
  ['bcMix', 'Bitcrusher mix', 0, 1, 0], ['bcBits', 'Bitcrusher bits', 2, 12, 0],
];
const AUTO_TRK = [['vol', 'Volume', 0, 1, 0], ['pan', 'Pan (left to right)', -1, 1, 0]];
const AUTO_KINDS = [['fx', 'Master & FX'], ['track', 'Track mixer'], ['inst', 'Instrument sound']];
const AUTO_TPL = [
  { n: 'Filter sweep up', d: 'The master filter slowly opens across the loop.', kind: 'fx', key: 'lp', eq: 'prog', lo: 300, hi: 20000, log: 1 },
  { n: 'Filter wobble', d: 'Filter opens and closes. Slider a sets the speed.', kind: 'fx', key: 'lp', eq: '0.5 + 0.5*sin(x*pi*a/2)', params: { a: 1 }, lo: 400, hi: 12000, log: 1 },
  { n: 'Reverb swell', d: 'The reverb grows towards the end of the loop.', kind: 'fx', key: 'revLevel', eq: 'prog^3', lo: 0.1, hi: 0.9 },
  { n: 'Phaser sweep', d: 'A slow phaser that swells in and out.', kind: 'fx', key: 'phMix', eq: '0.5 + 0.5*sin(x*pi/8)', lo: 0, hi: 0.9 },
  { n: 'Chorus bloom', d: 'Chorus fades in across the loop.', kind: 'fx', key: 'chMix', eq: 'prog', lo: 0, hi: 0.8 },
  { n: 'Bit-crush build-up', d: 'Starts crunchy and gets cleaner (or reverse the equation).', kind: 'fx', key: 'bcBits', eq: 'prog', lo: 3, hi: 12 },
  { n: 'Pan sweep', d: 'The selected track drifts left and right.', kind: 'track', key: 'pan', eq: '0.5 + 0.5*sin(x*pi/4)', lo: -1, hi: 1 },
  { n: 'Fade in', d: 'The selected track fades in over the loop.', kind: 'track', key: 'vol', eq: 'prog', lo: 0, hi: 0.9 },
  { n: 'Cutoff rise', d: 'The selected track\'s filter cutoff opens each loop.', kind: 'inst', key: 'cutoff', eq: 'prog', lo: 300, hi: 9000, log: 1 },
  { n: 'Wobbly cutoff', d: 'The selected track\'s cutoff wobbles. Slider a sets the speed.', kind: 'inst', key: 'cutoff', eq: '0.5 + 0.5*sin(x*pi*a)', params: { a: 1 }, lo: 300, hi: 6000, log: 1 },
];
function compileAuto(a) {
  a._c = compileFormula(a.eq || ''); const old = a.params || {}, np = {};
  a._c.params.slice().sort().forEach((n) => { np[n] = typeof old[n] === 'number' ? old[n] : 1; });
  a.params = np; a._env = Object.assign({ x: 0, i: 0, bar: 0, beat: 0, step: 0, y: 0, loop: 0, prog: 0 }, np);
}
function autoU(a, x) {
  const c = a._c; if (!c || c.error || c.empty) return null; const env = a._env, L = loopBeats();
  env.x = x; env.i = Math.floor(x * 4); env.step = env.i; env.bar = Math.floor(x / 4); env.beat = x - 4 * env.bar; env.loop = L; env.prog = x / L;
  try { const u = c.fn(env); return Number.isFinite(u) ? clamp(u, 0, 1) : null; } catch (e) { return null; }
}
function autoVal(a, x) {
  const u = autoU(a, x); if (u == null) return null;
  return a.log && a.lo > 0 && a.hi > 0 ? a.lo * Math.pow(a.hi / a.lo, u) : a.lo + (a.hi - a.lo) * u;
}
const autoTrack = (a) => S_.tracks.find((t) => t.id === a.tid) || null;
function autoTick() {
  if (!S_.autos || !S_.autos.length) { if (A._hadAuto) autoReset(); return; }
  const spb = 60 / S_.bpm, x = mod((A.ctx.currentTime + 0.06 - A.t0) / spb, loopBeats());
  const fx = {}, trk = {}; let nf = 0, nt = 0;
  for (const a of S_.autos) {
    if (!a.on) continue;
    if (a.kind === 'fx') { const v = autoVal(a, x); if (v != null) { fx[a.key] = v; nf++; } } else if (a.kind === 'track' && autoTrack(a)) { const v = autoVal(a, x); if (v != null) { (trk[a.tid] = trk[a.tid] || {})[a.key] = v; nt++; } }
  }
  if (!nf && !nt && !A._hadAuto) return;
  const sig = JSON.stringify([fx, trk]); if (sig === A._asig) return; A._asig = sig;
  A.auto = fx; A.autoT = trk; A._hadAuto = nf + nt > 0;
  if (nf || A._hadFx) { applyFxLive(); applyMaster(); } if (nt || A._hadTrk) applyStrips(); A._hadTrk = nt > 0; A._hadFx = nf > 0;
}
function autoReset() {
  A.auto = {}; A.autoT = {}; A._hadAuto = false; A._hadTrk = false; A._hadFx = false; A._asig = '';
  if (A.ctx) { applyFxLive(); applyMaster(); applyStrips(); }
}
function instAuto(track, layer, dBeats) {
  if (!S_.autos || !S_.autos.length) return null; let ov = null; const x = mod((A.curX || 0) + (dBeats || 0), loopBeats());
  for (const a of S_.autos) if (a.on && a.kind === 'inst' && a.tid === track.id && typeof layer.p[a.key] === 'number') { const v = autoVal(a, x); if (v != null) { ov = ov || {}; ov[a.key] = v; } }
  return ov;
}

/* ---- targets ---- */
function instParams(t) {
  const out = [], seen = new Set();
  for (const l of t.layers) for (const g of INST[l.inst].schema) for (const it of g.items) { if (it.sel || seen.has(it.k)) continue; seen.add(it.k); out.push([it.k, splitLabel(it.label)[0] + (splitLabel(it.label)[1] ? ' (' + splitLabel(it.label)[1] + ')' : ''), it.min, it.max, it.log ? 1 : 0]); }
  return out;
}
function targetList(a) { return a.kind === 'fx' ? AUTO_FX : a.kind === 'track' ? AUTO_TRK : (autoTrack(a) ? instParams(autoTrack(a)) : []); }
function setAutoTarget(a, key) {
  const t = targetList(a).find((x) => x[0] === key) || targetList(a)[0]; if (!t) return;
  a.key = t[0]; a.lo = t[2]; a.hi = t[3]; a.log = t[4] ? 1 : 0;
  const fxOn = { ch: 'chOn', ph: 'phOn', bc: 'bcOn' }[a.key.slice(0, 2)];
  if (a.kind === 'fx' && fxOn && !S_.fx[fxOn]) { S_.fx[fxOn] = true; if (A.ctx) applyFxLive(); if (sel.tab === 'mix') renderMix(); toast('Switched the effect on so you can hear it.'); }
}
function autoLabel(a) {
  const t = autoTrack(a), tl = targetList(a).find((x) => x[0] === a.key);
  if (a.kind === 'fx') return tl ? tl[1] : a.key; if (!t) return 'Track missing';
  return t.name + ': ' + (tl ? tl[1] : a.key);
}
function newAuto(o) {
  const a = Object.assign({ id: uid(), on: true, kind: 'fx', key: 'lp', tid: null, eq: 'prog', lo: 300, hi: 20000, log: 1, params: {} }, o || {});
  compileAuto(a); return a;
}
function addAutoFrom(tpl) {
  const t = curTrack(); if ((tpl.kind !== 'fx') && !t) { toast('Add a track first.'); return; }
  const a = newAuto({ kind: tpl.kind, key: tpl.key, tid: tpl.kind === 'fx' ? null : t.id, eq: tpl.eq, lo: tpl.lo, hi: tpl.hi, log: tpl.log || 0, params: Object.assign({}, tpl.params) });
  if (tpl.kind === 'inst' && !instParams(t).some((x) => x[0] === tpl.key)) { toast('This track\'s instrument has no "' + tpl.key + '" control. Pick another parameter below.'); a.key = (instParams(t)[0] || [''])[0]; const p = instParams(t)[0]; if (p) { a.lo = p[2]; a.hi = p[3]; a.log = p[4]; } }
  compileAuto(a); S_.autos.push(a);
  const fxOn = { ch: 'chOn', ph: 'phOn', bc: 'bcOn' }[a.key.slice(0, 2)]; if (a.kind === 'fx' && fxOn) S_.fx[fxOn] = true;
  if (A.ctx) applyFxLive(); autosave(); renderAuto(); if (sel.tab === 'mix') renderMix();
}

/* ---- UI ---- */
function drawAutoPrev(a, cv) {
  const g = cv.getContext('2d'), W = cv.width, H = cv.height, L = loopBeats();
  g.clearRect(0, 0, W, H); g.fillStyle = '#0b0e16'; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#1d2233'; g.lineWidth = 1; for (let b = 0; b <= L; b += 1) { g.strokeStyle = b % 4 === 0 ? '#3a4262' : '#1a1f30'; g.beginPath(); g.moveTo((b / L) * W + 0.5, 0); g.lineTo((b / L) * W + 0.5, H); g.stroke(); }
  g.strokeStyle = '#1d2233'; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
  g.strokeStyle = '#4de3ff'; g.lineWidth = 2.2; g.beginPath(); let open = false;
  for (let px = 0; px <= W; px += 2) { const u = autoU(a, (px / W) * L); if (u == null) { open = false; continue; } const y = H - 6 - u * (H - 12); if (open) g.lineTo(px, y); else { g.moveTo(px, y); open = true; } }
  g.stroke();
}
function renderAuto() {
  const box = $('#tab-auto'); if (!box) return; box.innerHTML = '';
  const wrap = h('div', { class: 'autowrap' });
  wrap.append(h('div', { class: 'autohead' },
    h('p', { class: 'hint', text: 'An automation lane moves one knob while the song plays. Write an equation that gives 0 to 1: 0 is the lowest setting, 1 the highest. Useful names: x (beats), prog (0 to 1 across the loop), bar, and any letter for a slider.' }),
    h('div', { class: 'row' }, h('span', { class: 'grp', text: 'Start from' }),
      AUTO_TPL.map((tp) => h('button', { class: 'chip', type: 'button', title: tp.d, style: 'font-family:var(--f-body)', onclick: () => addAutoFrom(tp) }, tp.n)),
      h('button', { class: 'chip', type: 'button', style: 'font-family:var(--f-body)', onclick: () => { S_.autos.push(newAuto({ eq: '0.5 + 0.5*sin(x*pi/4)', lo: 400, hi: 12000 })); autosave(); renderAuto(); } }, '+ Blank lane'))));
  if (!S_.autos.length) wrap.append(h('p', { class: 'hint', text: 'No automation yet. Pick a starter above, for example "Filter sweep up", then press Play.' }));
  const lanes = h('div', { class: 'lanes' });
  S_.autos.forEach((a) => {
    const card = h('div', { class: 'lane' + (a.on ? '' : ' off') }), prev = h('canvas', { width: 640, height: 88, class: 'aprev', 'aria-label': 'Automation shape over the loop' }), ph = h('div', { class: 'aph' });
    const err = h('p', { class: 'err' }), redraw = () => { drawAutoPrev(a, prev); err.textContent = (a._c && a._c.error) || (a.kind !== 'fx' && !autoTrack(a) ? 'The track for this lane was deleted. Pick another track.' : ''); autosave(); };
    const title = h('b', { class: 'ltitle', text: autoLabel(a) });
    const refreshTitle = () => { title.textContent = autoLabel(a); };
    const kindSel = selectEl(AUTO_KINDS, a.kind, (v) => { a.kind = v; if (v !== 'fx') a.tid = (curTrack() || S_.tracks[0] || {}).id || null; setAutoTarget(a, a.key); renderAuto(); autosave(); });
    const trkSel = a.kind === 'fx' ? null : selectEl(S_.tracks.map((t) => [t.id, t.name]).concat(autoTrack(a) ? [] : [['', '(deleted)']]), a.tid || '', (v) => { a.tid = v; if (a.kind === 'inst') setAutoTarget(a, a.key); renderAuto(); autosave(); });
    const parSel = selectEl(targetList(a).map((x) => [x[0], x[1]]), a.key, (v) => { setAutoTarget(a, v); renderAuto(); autosave(); });
    const eqIn = h('input', { class: 'txtin mono', value: a.eq, spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Automation equation, gives 0 to 1' });
    const pbox = h('div', { class: 'aparams' });
    const drawParams = () => {
      pbox.innerHTML = '';
      Object.keys(a.params).forEach((n) => {
        const v = a.params[n], m = Math.max(10, Math.ceil(Math.abs(v) * 2)), rg = h('input', { type: 'range', min: -m, max: m, step: 0.01, 'aria-label': 'Slider ' + n }), num = h('input', { type: 'number', step: 'any', value: v, 'aria-label': 'Value of ' + n }); rg.value = v;
        const set = (val) => { if (Number.isFinite(val)) { a.params[n] = val; a._env[n] = val; redraw(); } };
        rg.addEventListener('input', () => { num.value = parseFloat(rg.value); set(parseFloat(rg.value)); });
        num.addEventListener('input', () => { const val = parseFloat(num.value); if (Number.isFinite(val)) { if (Math.abs(val) > parseFloat(rg.max)) { rg.max = Math.ceil(Math.abs(val) * 2); rg.min = -rg.max; } rg.value = val; set(val); } });
        pbox.append(h('div', { class: 'aps' }, h('code', { text: n + ' =' }), rg, num));
      });
    };
    eqIn.addEventListener('input', () => { a.eq = eqIn.value; compileAuto(a); eqIn.classList.toggle('bad', !!a._c.error); drawParams(); redraw(); });
    const num = (k, label) => h('label', { class: 'sm inl' }, label, h('input', { type: 'number', step: 'any', value: +(+a[k]).toPrecision(5), onchange: (e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) { a[k] = v; if (a.log && (a.lo <= 0 || a.hi <= 0)) a.log = 0; redraw(); } } }));
    card.append(
      h('div', { class: 'lhead' },
        ledBtn({ label: 'On', kind: 'pw', on: a.on, aria: 'Automation on', onClick: (b) => { a.on = !a.on; b.classList.toggle('on', a.on); b.setAttribute('aria-pressed', a.on); card.classList.toggle('off', !a.on); autosave(); } }),
        title, h('span', { class: 'gap' }),
        h('button', { class: 'mini ic del', type: 'button', title: 'Delete this lane', 'aria-label': 'Delete lane', onclick: () => { S_.autos = S_.autos.filter((x) => x !== a); if (A.ctx && !S_.autos.length) autoReset(); autosave(); renderAuto(); } }, '×')),
      h('div', { class: 'lsel' }, h('label', { class: 'sm' }, 'Moves', kindSel), trkSel ? h('label', { class: 'sm' }, 'Track', trkSel) : null, h('label', { class: 'sm' }, 'Knob', parSel)),
      h('label', { class: 'sm' }, 'Equation (0 to 1)', eqIn), err, pbox,
      h('div', { class: 'row' }, num('lo', 'Low value'), num('hi', 'High value'), a.lo > 0 && a.hi > 0 ? h('label', { class: 'sm inl' }, 'Curve', selectEl([['1', 'Log (smooth for Hz)'], ['0', 'Linear']], a.log ? '1' : '0', (v) => { a.log = parseInt(v, 10); redraw(); })) : null),
      h('div', { class: 'arel' }, prev, ph));
    a._ph = ph; drawParams(); redraw(); refreshTitle(); lanes.append(card);
  });
  wrap.append(lanes); box.append(wrap);
}
function autoHead(beat) {
  if (!S_.autos) return; const p = beat >= 0 ? (beat / loopBeats()) * 100 + '%' : '0%';
  for (const a of S_.autos) if (a._ph && a._ph.isConnected) { a._ph.style.left = p; a._ph.style.opacity = beat >= 0 ? 1 : 0; }
}

/* ---- js/state/presets-more.js ---- */
/**
 * More starter songs and their tags (added to the list in presets.js)
 */
(function addPresets() {
  const extra = [
    { name: 'Lo-fi Keys', desc: 'Dusty electric piano chords, a lazy melody and a soft beat.', bpm: 78, key: 0, scale: 'dorian', bars: 4, fx: { revLevel: 0.4, lp: 7000 }, tracks: [
      { name: 'Kick', eq: 'euclid(i, 3, 8) + (x mod 4 == 2.5)', mode: 'hits', res: 2, layers: [['kick', { vol: 0.8, rev: 0 }]] },
      { name: 'Snare', eq: '(x mod 2) == 1', mode: 'hits', res: 4, layers: [['snare', { vol: 0.5, rev: 0.2 }]] },
      { name: 'Hats', eq: '(0.4 + 0.4*((x mod 1)==0)) * (rnd(i) < 0.8)', mode: 'hits', thr: 0.3, res: 2, layers: [['hat', { vol: 0.4, rev: 0.05 }]] },
      { name: 'Chords', eq: 'pick(bar, 0, 3, 4, 2)', res: 0.25, len: 0.95, chord: 'seventh', layers: [['epiano', { vol: 0.7, rev: 0.35 }]] },
      { name: 'Melody', eq: 'pick(i, 4, 2, 0, 2, 3, 1) + 4*(bar mod 2)', gate: 'rnd(i + bar) < 0.55', res: 2, len: 0.8, layers: [['piano', { vol: 0.55, rev: 0.4, dly: 0.25 }]] },
    ] },
    { name: 'Neon Night Drive', desc: 'Fast 80s synthwave: gated snare, driving bass, glittering arpeggio and a synth hook. Original tune in that style.', bpm: 171, key: 5, scale: 'minor', bars: 4, fx: { revLevel: 0.38, dlyLevel: 0.3, dlyDiv: 0.75, chOn: true, chMix: 0.4, chRate: 0.6 }, autos: [
      { kind: 'fx', key: 'lp', eq: '0.3 + 0.7*prog', lo: 1200, hi: 20000, log: 1, on: true },
      { kind: 'track', tname: 'Arp', key: 'pan', eq: '0.5 + 0.5*sin(x*pi/2)', lo: -0.6, hi: 0.6, log: 0, on: true },
    ], tracks: [
      { name: 'Kick', eq: '(x mod 1) < 0.1', mode: 'hits', res: 4, layers: [['kick', { vol: 0.95, rev: 0 }]] },
      { name: 'Snare', eq: '(x mod 2) == 1', mode: 'hits', res: 4, layers: [['snare', { vol: 0.75, rev: 0.45 }], ['clap', { vol: 0.5, rev: 0.4 }]] },
      { name: 'Hats', eq: '(0.45 + 0.4*((x mod 1)==0.5)) * (rnd(i) < 0.97)', mode: 'hits', thr: 0.3, res: 4, layers: [['hat', { vol: 0.45, rev: 0.05 }]] },
      { name: 'Bass', eq: 'pick(bar, 0, 5, 2, 6) - 7', res: 2, len: 0.6, layers: [['sbass', { vol: 0.8, rev: 0 }], ['sub', { vol: 0.5, rev: 0 }]] },
      { name: 'Pad', eq: 'pick(bar, 0, 5, 2, 6)', res: 0.25, len: 0.99, chord: 'triad', layers: [['pad', { vol: 0.55, rev: 0.5 }], ['strings', { vol: 0.35, rev: 0.5 }]] },
      { name: 'Arp', eq: 'pick(i mod 8, 0, 2, 4, 2, 4, 7, 4, 2) + pick(bar, 0, 5, 2, 6)', res: 4, len: 0.55, layers: [['pluck', { vol: 0.55, rev: 0.25, dly: 0.35 }], ['supersaw', { vol: 0.2, rev: 0.2 }]] },
      { name: 'Hook', eq: 'pick(i mod 16, 11, 11, 9, 7, 9, 7, 5, 7, 9, 9, 7, 4, 5, 7, 9, 11) + pick(bar, 0, 5, 2, 6)', gate: 'euclid(i, 9, 16)', res: 4, len: 0.7, layers: [['saw', { vol: 0.5, rev: 0.3, dly: 0.3 }], ['gritty', { vol: 0.25, rev: 0.2 }]] },
    ] },
    { name: 'Techno Pulse', desc: 'Four on the floor, an acid line and a gritty lead with a phaser.', bpm: 128, key: 6, scale: 'phrygian', bars: 4, fx: { phOn: true, phMix: 0.45, phRate: 0.2 }, tracks: [
      { name: 'Kick', eq: '(x mod 1) < 0.1', mode: 'hits', res: 4, layers: [['kick', { vol: 0.95, rev: 0 }]] },
      { name: 'Off hat', eq: '(x mod 1) == 0.5', mode: 'hits', res: 4, layers: [['ohat', { vol: 0.45, rev: 0.1 }]] },
      { name: 'Clap', eq: '(x mod 2) == 1', mode: 'hits', res: 4, layers: [['clap', { vol: 0.6, rev: 0.25 }]] },
      { name: 'Acid', eq: 'pick(i, 0, 0, 3, 0, 5, 0, 0, 7)', gate: 'euclid(i, 11, 16)', res: 4, len: 0.6, layers: [['acid', { vol: 0.7, rev: 0 }]] },
      { name: 'Lead', eq: 'pick(bar, 7, 8, 10, 8) + 3*(i mod 2)', gate: 'rnd(i*3) < 0.35', res: 4, len: 0.5, layers: [['gritty', { vol: 0.45, rev: 0.2, dly: 0.35 }]] },
    ] },
    { name: 'Choir Ambience', desc: 'Slow choir chords and a drifting bell. No drums, just space.', bpm: 66, key: 3, scale: 'lydian', bars: 4, fx: { revLevel: 0.6, revDecay: 4, chOn: true, chMix: 0.35 }, tracks: [
      { name: 'Choir', eq: 'pick(bar, 0, 4, 2, 5)', res: 0.25, len: 0.99, chord: 'open', layers: [['aah', { vol: 0.8, rev: 0.6 }], ['ooh', { vol: 0.5, oct: -1, rev: 0.6 }]] },
      { name: 'Bell', eq: '7 + 3*sin(x*a/3) + 2*cos(x*b/5)', params: { a: 1.3, b: 0.7 }, gate: 'rnd(i) < 0.3', res: 2, len: 1.5, layers: [['bell', { vol: 0.45, rev: 0.7, dly: 0.5 }]] },
      { name: 'Drone', eq: 'pick(bar, 0, 4, 2, 5) - 7', res: 0.25, len: 0.99, layers: [['glass', { vol: 0.5, rev: 0.6 }]] },
    ] },
    { name: 'Brass Funk', desc: 'Punchy brass stabs, a clav riff and a driving bass line.', bpm: 108, key: 7, scale: 'mixo', bars: 4, tracks: [
      { name: 'Kick', eq: 'euclid(i, 5, 16)', mode: 'hits', res: 4, layers: [['kick', { vol: 0.9, rev: 0 }]] },
      { name: 'Snare', eq: '(x mod 2) == 1', mode: 'hits', res: 4, layers: [['snare', { vol: 0.6, rev: 0.15 }], ['clap', { vol: 0.3 }]] },
      { name: 'Hats', eq: '(0.45 + 0.4*((x mod 1)==0)) * (rnd(i) < 0.9)', mode: 'hits', thr: 0.3, res: 4, layers: [['hat', { vol: 0.4 }]] },
      { name: 'Bass', eq: 'pick(i, 0, 0, 7, 0, 3, 0, 5, 0) + pick(bar, 0, 3, 4, 3)', gate: 'euclid(i, 9, 16)', res: 4, len: 0.7, layers: [['sbass', { vol: 0.8, rev: 0 }]] },
      { name: 'Clav', eq: 'pick(i, 7, 9, 7, 5, 4, 5, 7, 9) + pick(bar, 0, 3, 4, 3)', gate: 'euclid(i, 7, 16)', res: 4, len: 0.4, layers: [['clav', { vol: 0.5, rev: 0.1 }]] },
      { name: 'Brass', eq: 'pick(bar, 7, 10, 11, 10)', gate: '(i mod 8 == 3) + (i mod 8 == 6)', res: 4, len: 0.6, chord: 'triad', layers: [['brassstab', { vol: 0.6, rev: 0.2 }]] },
    ] },
    { name: 'Chip Quest', desc: 'An 8-bit adventure: square bass, chip arpeggios and a crunchy bit-crusher.', bpm: 140, key: 9, scale: 'harm', bars: 2, fx: { bcOn: true, bcBits: 7, bcMix: 0.45 }, tracks: [
      { name: 'Beat', eq: '(x mod 1) < 0.1', mode: 'hits', res: 4, layers: [['kick', { vol: 0.85, rev: 0 }]] },
      { name: 'Noise', eq: '(x mod 1) == 0.5', mode: 'hits', res: 4, layers: [['hat', { vol: 0.45 }], ['snare', { vol: 0.25 }]] },
      { name: 'Bass', eq: 'pick(i, 0, 0, 7, 0) - 7', res: 2, len: 0.7, layers: [['sqlead', { vol: 0.55, rev: 0 }]] },
      { name: 'Arp', eq: 'abs(8*fract(x/1.5) - 4) + pick(bar, 0, 5)', gate: 'rnd(i) < 0.9', res: 4, len: 0.6, layers: [['chip', { vol: 0.55, rev: 0.1 }]] },
    ] },
  ];
  const at = Math.max(0, PRESETS.length - 1);
  PRESETS.splice(at, 0, ...extra);
})();
const PRESET_TAG = { 'Minor Groove': 'Beats', 'Staircase Arp': 'Melody', 'Fractal Pad': 'Ambient', 'Euclid Groove': 'Beats', '808 Slide': 'Beats', Heartbeat: 'Experiments', 'Mandelbrot Melody': 'Experiments', 'Terrain Garden': '3D', 'Flying Curve': '3D', 'Automation Lab': 'Automation', 'Lo-fi Keys': 'Chill', 'Techno Pulse': 'Beats', 'Neon Night Drive': 'Beats', 'Choir Ambience': 'Ambient', 'Brass Funk': 'Beats', 'Chip Quest': 'Melody', 'Blank page': 'Start' };

/* ---- js/features/share-codes.js ---- */
/**
 * Song codes: compress a project into a short text code and back
 */
const b64u = {
  enc(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec(str) { const s = atob(str.replace(/-/g, '+').replace(/_/g, '/')); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; },
};
async function pipeBytes(bytes, stream) { const w = stream.writable.getWriter(); w.write(bytes); w.close(); return new Uint8Array(await new Response(stream.readable).arrayBuffer()); }
async function encodeSong(json) {
  const raw = new TextEncoder().encode(json || serialize());
  if (window.CompressionStream) { try { return 'ES1.' + b64u.enc(await pipeBytes(raw, new CompressionStream('deflate-raw'))); } catch (e) { /* fall back to plain */ } }
  return 'ES0.' + b64u.enc(raw);
}
function cleanProject(p) {
  if (!p || !Array.isArray(p.tracks)) throw new Error('bad');
  p.tracks = p.tracks.slice(0, MAX_TRACKS);
  p.tracks.forEach((t) => { t.layers = (t.layers || []).slice(0, 8); t.layers.forEach((l) => { if (!Array.isArray(l) && !INST[l.inst]) l.inst = 'pluck'; }); });
  if (p.autos) p.autos = (Array.isArray(p.autos) ? p.autos : []).slice(0, 24); return p;
}
async function decodeSong(code) {
  const m = /(ES[01])\.([A-Za-z0-9_-]+)/.exec(String(code || '').trim()); if (!m) throw new Error('bad');
  let bytes = b64u.dec(m[2]); if (m[1] === 'ES1') bytes = await pipeBytes(bytes, new DecompressionStream('deflate-raw'));
  return cleanProject(JSON.parse(new TextDecoder().decode(bytes)));
}
async function copyText(text, fallbackEl) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* try the old way */ }
  try { const el = fallbackEl || h('textarea', { style: 'position:fixed;opacity:0' }); if (!fallbackEl) { el.value = text; document.body.append(el); } el.focus(); el.select(); const ok = document.execCommand('copy'); if (!fallbackEl) el.remove(); return ok; } catch (e) { return false; }
}
async function openSongCode(code, label) {
  try { const p = await decodeSong(code); p.name = label || 'Shared song'; loadProject(p); return true; } catch (e) { toast('That code is not a valid song.'); return false; }
}

/* ---- js/features/undo-redo.js ---- */
/**
 * Undo and redo (history of project snapshots)
 */
const H = { a: [], i: -1, lock: false, t: 0 };
function histBtns() { const u = $('#btnUndo'), r = $('#btnRedo'); if (u) u.disabled = H.i <= 0; if (r) r.disabled = H.i >= H.a.length - 1; }
function histInit() { H.a = [serialize()]; H.i = 0; histBtns(); }
function histNote() {
  if (H.lock) return; clearTimeout(H.t);
  H.t = setTimeout(() => { const s = serialize(); if (s === H.a[H.i]) return; H.a.length = H.i + 1; H.a.push(s); if (H.a.length > 80) H.a.shift(); H.i = H.a.length - 1; histBtns(); }, 450);
}
function restoreSnap(json) {
  H.lock = true;
  try {
    const p = JSON.parse(json), old = new Map(S_.tracks.map((t) => [t.id, t])), st = sel.t, sl = sel.l;
    hydrate(p);
    const nowBeat = A.playing && A.ctx ? Math.max(0, (A.ctx.currentTime - A.t0) / (60 / S_.bpm)) : 0;
    S_.tracks.forEach((t) => { const o = old.get(t.id); t._next = o && Number.isFinite(o._next) ? o._next : Math.ceil(nowBeat * t.res); t._lastRes = o ? o._lastRes : t.res; });
    const ct = S_.tracks.find((t) => t.id === st); if (ct) { sel.t = st; sel.l = ct.layers.some((l) => l.id === sl) ? sl : (ct.layers[0] ? ct.layers[0].id : null); }
    V.sig = null; if (V.ok) { for (const [, o] of V.tracks) { V.root.remove(o.group); disposeObj(o.group); } V.tracks.clear(); }
    if (A.ctx) { for (const [, s] of A.strips) { s.out.disconnect(); s.input.disconnect(); } A.strips.clear(); applyFx(); applyMaster(); applyStrips(); }
    renderAllPanels(); syncScene(); syncHeader(); autosave();
  } finally { H.lock = false; }
}
function histGo(d) {
  clearTimeout(H.t); const s0 = serialize();
  if (s0 !== H.a[H.i]) { H.a.length = H.i + 1; H.a.push(s0); H.i = H.a.length - 1; }
  const j = H.i + d; if (j < 0 || j >= H.a.length) { histBtns(); return; }
  H.i = j; restoreSnap(H.a[j]); histBtns(); toast(d < 0 ? 'Undone' : 'Redone');
}

/* ---- js/features/export-audio.js ---- */
/**
 * Audio export: record the master output to WAV or MP3
 */
let expJob = null;
function wavBlob(L, R, sr) {
  const n = L.length, buf = new ArrayBuffer(44 + n * 4), v = new DataView(buf), w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 4, true);
  let o = 44; for (let i = 0; i < n; i++) { v.setInt16(o, Math.round(clamp(L[i], -1, 1) * 32767), true); v.setInt16(o + 2, Math.round(clamp(R[i], -1, 1) * 32767), true); o += 4; }
  return new Blob([buf], { type: 'audio/wav' });
}
function loadLame() {
  if (window.lamejs) return Promise.resolve(true);
  return new Promise((res) => { const s = document.createElement('script'); s.src = (window.EQ_CONFIG && window.EQ_CONFIG.lameUrl) || 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js'; s.onload = () => res(!!window.lamejs); s.onerror = () => res(false); document.head.append(s); setTimeout(() => res(!!window.lamejs), 15000); });
}
async function mp3Blob(L, R, sr, progress) {
  const enc = new window.lamejs.Mp3Encoder(2, sr, 160), toI = (f, a, b) => { const o = new Int16Array(b - a); for (let i = a; i < b; i++) o[i - a] = Math.round(clamp(f[i], -1, 1) * 32767); return o; }, out = [];
  for (let i = 0, k = 0; i < L.length; i += 1152, k++) {
    const e = enc.encodeBuffer(toI(L, i, Math.min(L.length, i + 1152)), toI(R, i, Math.min(L.length, i + 1152))); if (e.length) out.push(new Uint8Array(e));
    if (k % 40 === 0) { progress(i / L.length); await sleep(0); }
  }
  const f = enc.flush(); if (f.length) out.push(new Uint8Array(f)); return new Blob(out, { type: 'audio/mpeg' });
}
async function saveBlob(name, blob) {
  const ok = await saveFile(name, blob, blob.type); toast(ok ? 'Saved ' + name : 'Not saved.'); return ok;
}
async function exportAudio(fmt, loops, say) {
  if (expJob) return;
  if (!S_.tracks.length) { say('Add a track first.'); return; }
  if (!ensureAudio()) { say('This browser cannot play Web Audio.'); return; }
  const c = A.ctx; if (A.playing) { transportStop(); setPlayLabel(); await sleep(700); }
  if (c.state === 'suspended') { try { await c.resume(); } catch (e) { /* ignore */ } }
  const sr = c.sampleRate, secs = (loops * loopBeats() * 60) / S_.bpm, need = Math.ceil((secs + 2.2) * sr);
  const sp = c.createScriptProcessor(4096, 2, 2), zero = c.createGain(); zero.gain.value = 0;
  const L = [], R = []; let n = 0; const job = { cancel: false }; expJob = job;
  sp.onaudioprocess = (e) => { if (expJob !== job) return; L.push(new Float32Array(e.inputBuffer.getChannelData(0))); R.push(new Float32Array(e.inputBuffer.getChannelData(Math.min(1, e.inputBuffer.numberOfChannels - 1)))); n += 4096; };
  A.out.connect(sp); sp.connect(zero); zero.connect(c.destination);
  transportPlay(); setPlayLabel(); let stopped = false;
  while (n < need && !job.cancel) {
    await sleep(150); say('Recording ' + Math.min(100, Math.round((n / need) * 100)) + '%. Keep this tab open.');
    if (!stopped && n >= secs * sr + 0.1 * sr) { stopped = true; A.playing = false; stopTicker(); autoReset(); A.vq = []; setPlayLabel(); }
  }
  A.out.disconnect(sp); sp.disconnect(); zero.disconnect(); expJob = null;
  if (!stopped) { transportStop(); setPlayLabel(); }
  if (job.cancel) { say('Export cancelled.'); return; }
  const len = n, LL = new Float32Array(len), RR = new Float32Array(len); let o = 0; for (let i = 0; i < L.length; i++) { LL.set(L[i], o); RR.set(R[i], o); o += L[i].length; }
  let s0 = Math.round(0.1 * sr), lim = Math.min(len, Math.round(0.3 * sr)); for (let i = 0; i < lim; i++) if (Math.abs(LL[i]) > 0.002 || Math.abs(RR[i]) > 0.002) { s0 = Math.max(0, i - Math.round(0.005 * sr)); break; }
  const a = LL.subarray(s0), b = RR.subarray(s0); let pk = 0; for (let i = 0; i < a.length; i++) pk = Math.max(pk, Math.abs(a[i]), Math.abs(b[i]));
  if (pk > 0.0001 && pk < 0.97) { const g = 0.97 / pk; for (let i = 0; i < a.length; i++) { a[i] *= g; b[i] *= g; } }
  let blob, name = 'equation-studio-loop.' + fmt;
  if (fmt === 'mp3') { say('Loading the MP3 encoder...'); if (!(await loadLame())) { say('The MP3 encoder could not load (it needs internet). Exporting WAV instead.'); fmt = 'wav'; name = 'equation-studio-loop.wav'; } }
  if (fmt === 'mp3') blob = await mp3Blob(a, b, sr, (f) => say('Encoding MP3 ' + Math.round(f * 100) + '%')); else blob = wavBlob(a, b, sr);
  say('Saving...'); const ok = await saveBlob(name, blob); say(ok ? 'Saved ' + name + ' (' + (blob.size / 1048576).toFixed(1) + ' MB).' : 'Not saved.');
  return blob;
}

/* ---- js/features/share-dialog.js ---- */
/**
 * Share and export dialog
 */
async function openShare() {
  const code = await encodeSong(), link = location.href.split('#')[0] + '#song=' + code;
  const out = h('p', { class: 'hint', text: '' }), say = (m) => { out.textContent = m; };
  const codeBox = h('textarea', { class: 'txtin mono', readonly: 'readonly', rows: 3, 'aria-label': 'Song code', style: 'width:100%;resize:vertical' }); codeBox.value = code;
  const pasteBox = h('textarea', { class: 'txtin mono', rows: 2, placeholder: 'Paste a song code or link here', 'aria-label': 'Paste a song code', style: 'width:100%;resize:vertical' });
  const loops = selectEl([['1', '1 loop'], ['2', '2 loops'], ['4', '4 loops']], '1', () => {});
  const secsLabel = () => Math.round((parseInt(loops.value, 10) * loopBeats() * 60) / S_.bpm + 2);
  const row = (...k) => h('div', { class: 'row', style: 'flex-wrap:wrap' }, ...k);
  const body = h('div', { class: 'sharebody' },
    h('h3', { text: 'Share this song' }),
    h('p', { class: 'hint', text: 'The link and the code contain your whole song. Your friend needs access to this page to open it; the code works anywhere the page opens.' }),
    row(h('button', { class: 'btn small primary', type: 'button', onclick: async () => { say((await copyText(link)) ? 'Link copied.' : 'Could not copy. Select the code below and copy it.'); } }, 'Copy link'),
      h('button', { class: 'btn small', type: 'button', onclick: async () => { say((await copyText(code, codeBox)) ? 'Code copied.' : 'Select the code and copy it.'); } }, 'Copy code')),
    codeBox,
    h('h3', { text: 'Open a shared song' }), pasteBox,
    row(h('button', { class: 'btn small', type: 'button', onclick: async () => { if (await openSongCode(pasteBox.value)) closeDialog(); } }, 'Open song')),
    h('h3', { text: 'Export audio' }),
    h('p', { class: 'hint', text: 'Plays your song once through and records it, so it takes as long as the song and this tab must stay open. A short tail is added so the reverb can ring out.' }),
    row(h('label', { class: 'sm inl', style: 'display:flex;gap:6px;align-items:center' }, 'Length', loops),
      h('button', { class: 'btn small primary', type: 'button', onclick: () => exportAudio('wav', parseInt(loops.value, 10), say) }, 'Export WAV'),
      h('button', { class: 'btn small', type: 'button', onclick: () => exportAudio('mp3', parseInt(loops.value, 10), say) }, 'Export MP3'),
      h('button', { class: 'btn small', type: 'button', onclick: () => { if (expJob) expJob.cancel = true; } }, 'Cancel')),
    out,
    h('h3', { text: 'Project file' }),
    row(h('button', { class: 'btn small', type: 'button', onclick: saveProject }, 'Save to file'), h('button', { class: 'btn small', type: 'button', onclick: () => $('#fileIn').click() }, 'Open file')));
  openDialog('Share & export', body, () => { if (expJob) expJob.cancel = true; });
  void secsLabel;
}

/* ---- js/features/api-client.js ---- */
/**
 * Backend client. The app works without a server; when the Node server is running (npm run dev / npm start)
 * this lets songs be saved as files and the gallery be shared. Only used when the page was built for the server.
 */
const API = {
  ok: false,
  _probe: null,
  /** Resolves true when the Equation Studio server answers. Never throws. */
  probe() {
    if (!this._probe) {
      this._probe = (async () => {
        if (!(window.EQ_CONFIG && window.EQ_CONFIG.server) || location.protocol === 'file:') return false;
        try {
          const r = await fetch('api/health', { cache: 'no-store' }); if (!r.ok) return false;
          const j = await r.json(); return !!(j && j.ok === true && j.name === 'equation-studio');
        } catch (e) { return false; }
      })().then((v) => { this.ok = v; return v; });
    }
    return this._probe;
  },
  /** JSON request. Rejects with Error(message) using the server's own message when there is one. */
  async req(method, path, body, headers) {
    const r = await fetch('api/' + path, { method, headers: Object.assign(body !== undefined ? { 'Content-Type': 'application/json' } : {}, headers || {}), body: body !== undefined ? JSON.stringify(body) : undefined });
    if (!r.ok) { let m = ''; try { m = (await r.json()).error; } catch (e) { /* no body */ } throw new Error(m || 'Server error ' + r.status); }
    return r.status === 204 ? null : r.json();
  },
};
/** A random id for this browser, so the gallery can show "by you". It is not a login. */
function clientId() {
  try { let c = localStorage.getItem('eqstudio.cid'); if (!c) { c = 'c' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36); localStorage.setItem('eqstudio.cid', c); } return c; } catch (e) { return 'anon'; }
}

/* ---- js/features/song-store.js ---- */
/**
 * My songs: saved as files on the server when it is running, otherwise inside this browser.
 */
const MINE_KEY = 'eqstudio.mine';
function mineLoad() { try { const a = JSON.parse(localStorage.getItem(MINE_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function mineSave(a) { try { localStorage.setItem(MINE_KEY, JSON.stringify(a.slice(0, 40))); return true; } catch (e) { toast('Could not save in this browser.'); return false; } }
const slugify = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);

const SongStore = {
  items: null,
  where() { return API.ok ? 'server' : 'browser'; },
  /** Loads the list, then redraws the Library tab if it is open. */
  async refresh() {
    if (this._busy) return; this._busy = true;
    await API.probe();
    try {
      if (API.ok) this.items = (await API.req('GET', 'songs')).songs.map((s) => ({ id: s.id, name: s.name, at: Date.parse(s.updatedAt) || 0, tracks: s.tracks }));
      else this.items = mineLoad().map((m) => { let n = 0; try { n = (JSON.parse(m.json).tracks || []).length; } catch (e) { /* bad entry */ } return { id: m.id, name: m.name, at: m.at, tracks: n }; });
    } catch (e) { this.items = []; toast('Could not reach the songs folder: ' + e.message); }
    this._busy = false;
    if (libVisible()) renderLib();
  },
  async save(name) {
    const nm = (name || '').trim();
    try {
      if (API.ok) { const id = slugify(nm) || 'song-' + Date.now().toString(36); await API.req('PUT', 'songs/' + id, { name: nm || id, project: JSON.parse(serialize()) }); toast('Saved to the songs folder'); }
      else { const a = mineLoad(); a.unshift({ id: uid(), name: nm || 'My song ' + (a.length + 1), at: Date.now(), json: serialize() }); if (!mineSave(a)) return; toast('Saved in this browser'); }
    } catch (e) { toast('Could not save: ' + e.message); return; }
    await this.refresh();
  },
  async open(item) {
    try {
      let p;
      if (API.ok) p = (await API.req('GET', 'songs/' + item.id)).project; else { const m = mineLoad().find((x) => x.id === item.id); if (!m) throw new Error('not found'); p = JSON.parse(m.json); }
      p = cleanProject(p); p.name = item.name; loadProject(p);
    } catch (e) { toast('Could not open it: ' + e.message); }
  },
  async remove(item) {
    try { if (API.ok) await API.req('DELETE', 'songs/' + item.id); else mineSave(mineLoad().filter((x) => x.id !== item.id)); } catch (e) { toast('Could not delete: ' + e.message); }
    await this.refresh();
  },
};

/* ---- js/features/gallery.js ---- */
/**
 * Community gallery. Two providers behind one small interface (GAL):
 *   - "server": the Node server's /api/gallery (when you run the project yourself)
 *   - "db":     the claude.ai shared database (when published as an Artifact)
 * Rows look the same either way: { id, name, desc, by, bpm, tracks, code? }.
 */
const GAL = { status: 'idle', mode: null, db: null, uid: null, canWrite: null, rows: [], names: {}, last: 0 };
const TOKEN_KEY = 'eqstudio.gtok';
const tokens = () => { try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || '{}') || {}; } catch (e) { return {}; } };
function libVisible() { return sel.tab === 'lib' && $('#tab-lib') && !$('#tab-lib').hidden; }

async function galRefreshServer() {
  try {
    GAL.rows = (await API.req('GET', 'gallery')).items.map((e) => ({ id: e.id, name: e.name, desc: e.desc, by: e.authorId, bpm: e.bpm, tracks: e.tracks }));
    GAL.status = 'ready'; GAL.last = Date.now();
  } catch (e) { GAL.status = 'error'; }
  if (libVisible()) renderLib();
}
async function galInit() {
  if (GAL.status === 'ready' && GAL.mode === 'server' && Date.now() - GAL.last > 10000) { GAL.last = Date.now(); galRefreshServer(); return; }
  if (GAL.status !== 'idle') return; GAL.status = 'loading';
  try {
    if (await API.probe()) { GAL.mode = 'server'; GAL.uid = clientId(); GAL.canWrite = true; await galRefreshServer(); return; }
    if (!(window.claude && window.claude.use)) { GAL.status = 'none'; return; }
    const db = await window.claude.use('db'); if (!db) { GAL.status = 'none'; if (libVisible()) renderLib(); return; }
    GAL.mode = 'db';
    const user = await window.claude.use('user'); GAL.user = user; GAL.uid = user ? await user.id() : null; GAL.canWrite = user ? await user.can('data.write') : null; GAL.db = db;
    db.collection('gallery').orderBy('at', 'desc').limit(60).onSnapshot(async (snap) => {
      GAL.rows = snap.docs.map((d) => Object.assign({ id: d.id }, d.data())); GAL.status = 'ready';
      if (user) { try { const ps = await user.profiles(GAL.rows.map((r) => r.by).filter(Boolean)); GAL.names = {}; for (const k of Object.keys(ps)) GAL.names[k] = ps[k].name || ''; } catch (e) { /* names are optional */ } }
      if (libVisible()) renderLib();
    }, () => { GAL.status = 'error'; if (libVisible()) renderLib(); });
  } catch (e) { GAL.status = 'none'; if (libVisible()) renderLib(); }
}
async function galPublish(name, desc) {
  if (!GAL.uid) { toast('Sign in to share songs.'); return; }
  try {
    if (GAL.mode === 'server') {
      const r = await API.req('POST', 'gallery', { name, desc, authorId: GAL.uid, project: JSON.parse(serialize()) });
      const t = tokens(); t[r.id] = r.deleteToken; try { localStorage.setItem(TOKEN_KEY, JSON.stringify(t)); } catch (e) { /* storage unavailable */ }
      toast('Shared to the gallery'); await galRefreshServer(); return;
    }
    const code = await encodeSong(); if (code.length > 150000) { toast('This song is too big to share.'); return; }
    await GAL.db.doc('gallery/' + GAL.uid).set({ name: (name || 'Untitled').slice(0, 60), desc: (desc || '').slice(0, 160), code, by: GAL.uid, at: new Date().toISOString(), tracks: S_.tracks.length, bpm: S_.bpm });
    toast('Shared to the gallery');
  } catch (e) { toast(e && e.code === 'invalid_argument' ? 'You need Contributor access to share songs here.' : 'Could not share the song' + (e && e.message ? ': ' + e.message : '.')); }
}
/** Only the browser that published a song holds its delete token. */
const galCanRemove = (r) => (GAL.mode === 'server' ? !!tokens()[r.id] : r.by === GAL.uid);
async function galRemove(id) {
  try {
    if (GAL.mode === 'server') { await API.req('DELETE', 'gallery/' + id, undefined, { 'X-Delete-Token': tokens()[id] || '' }); await galRefreshServer(); }
    else await GAL.db.doc('gallery/' + id).delete();
    toast('Removed from the gallery');
  } catch (e) { toast('Could not remove it.'); }
}
async function galOpen(r) {
  if (r.code) { openSongCode(r.code, r.name); return; }
  try { const p = cleanProject((await API.req('GET', 'gallery/' + r.id)).project); p.name = r.name; loadProject(p); } catch (e) { toast('Could not open it: ' + e.message); }
}

/* ---- js/features/library-tab.js ---- */
/**
 * Library tab: starter songs, my songs, community gallery, project
 */
let libTag = 'All';
function songCard(title, desc, tag, actions) {
  return h('div', { class: 'card' }, h('div', {}, h('b', { text: title }), h('span', { text: desc }), tag ? h('em', { class: 'tag', text: tag }) : null), h('div', { class: 'cardbtns' }, actions));
}
function renderLib() {
  const box = $('#tab-lib'); if (!box) return; box.innerHTML = ''; galInit();
  const tags = ['All'].concat([...new Set(PRESETS.map((p) => PRESET_TAG[p.name] || 'Melody'))]);
  const chips = h('div', { class: 'row', style: 'flex-wrap:wrap;gap:6px' }, tags.map((t) => h('button', { class: 'chip' + (t === libTag ? ' on' : ''), type: 'button', style: 'font-family:var(--f-body)', 'aria-pressed': t === libTag, onclick: () => { libTag = t; renderLib(); } }, t)));
  const cards = h('div', { class: 'cards' });
  PRESETS.filter((p) => libTag === 'All' || (PRESET_TAG[p.name] || 'Melody') === libTag).forEach((pr) => cards.append(songCard(pr.name, pr.desc, PRESET_TAG[pr.name] || 'Melody', h('button', { class: 'btn small', type: 'button', onclick: () => loadProject(pr) }, 'Open'))));
  box.append(h('div', { class: 'panel' }, h('h2', {}, 'Starter songs'), chips, cards));
  // my songs (files on the server when it runs, otherwise this browser)
  const nameIn = h('input', { class: 'txtin', placeholder: 'Name this song', 'aria-label': 'Song name', maxlength: 60, style: 'flex:1 1 160px;min-width:0' });
  if (SongStore.items === null) SongStore.refresh();
  const mine = SongStore.items || [], mcards = h('div', { class: 'cards' });
  mine.forEach((m) => mcards.append(songCard(m.name, (m.at ? new Date(m.at).toLocaleDateString() + ' · ' : '') + m.tracks + ' tracks', '',
    [h('button', { class: 'btn small', type: 'button', onclick: () => SongStore.open(m) }, 'Open'),
      h('button', { class: 'btn small danger', type: 'button', 'aria-label': 'Delete ' + m.name, onclick: () => SongStore.remove(m) }, 'Delete')])));
  box.append(h('div', { class: 'panel' }, h('h2', {}, 'My songs'),
    h('div', { class: 'row' }, nameIn, h('button', { class: 'btn small primary', type: 'button', onclick: () => SongStore.save(nameIn.value) }, 'Save current song')),
    mine.length ? mcards : h('p', { class: 'hint', text: SongStore.where() === 'server' ? 'Songs you save here are written as files in the data/songs folder of the project.' : 'Songs you save here stay in this browser. Use Share to send one to a friend.' })));
  // community
  const cbox = h('div', { class: 'panel' }, h('h2', {}, 'Community gallery'));
  if (GAL.status === 'loading' || GAL.status === 'idle') cbox.append(h('p', { class: 'hint', text: 'Loading...' }));
  else if (GAL.status === 'none' || GAL.status === 'error') cbox.append(h('p', { class: 'hint', text: 'The shared gallery needs the Equation Studio server (npm run dev) or the claude.ai page while signed in. You can still share songs with a link or code.' }));
  else {
    const gn = h('input', { class: 'txtin', placeholder: 'Song name', maxlength: 60, 'aria-label': 'Gallery song name', style: 'flex:1 1 140px;min-width:0' }), gd = h('input', { class: 'txtin', placeholder: 'One line about it (optional)', maxlength: 160, 'aria-label': 'Gallery description', style: 'flex:2 1 200px;min-width:0' });
    if (GAL.uid && GAL.canWrite !== false) cbox.append(h('div', { class: 'row' }, gn, gd, h('button', { class: 'btn small primary', type: 'button', onclick: () => galPublish(gn.value.trim() || 'Untitled', gd.value.trim()) }, 'Share my song')), h('p', { class: 'hint', text: 'Each person has one shared song at a time. Sharing again replaces yours.' }));
    else cbox.append(h('p', { class: 'hint', text: GAL.uid ? 'You can open songs here but not add your own. Ask the owner for contributor access.' : 'Sign in to share your own songs.' }));
    const gc = h('div', { class: 'cards' });
    GAL.rows.forEach((r) => {
      const who = r.by === GAL.uid ? 'you' : GAL.names[r.by] || 'someone', acts = [h('button', { class: 'btn small', type: 'button', onclick: () => galOpen(r) }, 'Open')];
      if (galCanRemove(r)) acts.push(h('button', { class: 'btn small danger', type: 'button', onclick: () => galRemove(r.id) }, 'Remove'));
      gc.append(songCard(String(r.name || 'Untitled'), (r.desc ? r.desc + ' · ' : '') + 'by ' + who + ' · ' + (r.bpm || '?') + ' BPM', '', acts));
    });
    cbox.append(GAL.rows.length ? gc : h('p', { class: 'hint', text: 'Nothing shared yet. Be the first.' }));
  }
  box.append(cbox);
  box.append(h('div', { class: 'panel' }, h('h2', {}, 'Your project'),
    h('div', { class: 'row' },
      h('button', { class: 'btn small primary', type: 'button', onclick: openShare }, 'Share & export'),
      h('button', { class: 'btn small', type: 'button', onclick: saveProject }, 'Save to file'),
      h('button', { class: 'btn small', type: 'button', onclick: () => $('#fileIn').click() }, 'Open file'),
      h('button', { class: 'btn small danger', type: 'button', onclick: () => loadProject({ bpm: 100, key: 0, scale: 'minor', bars: 2, tracks: [] }) }, 'Clear all')),
    h('p', { class: 'hint', text: 'Changes are kept in this browser automatically. Undo and redo are in the top bar.' })));
}

/* ---- js/features/perform-view.js ---- */
/**
 * Performance view (full window 3D)
 */
let perfOn = false, perfSaved = null;
function setPerf(on) {
  if (on === perfOn) return; perfOn = on; document.body.classList.toggle('perf', on);
  const b = $('#btnPerf'); if (b) { b.classList.toggle('primary', on); b.setAttribute('aria-pressed', on); }
  if (on) {
    perfSaved = { ov: V.overview, rot: V.ok ? V.controls.autoRotate : false };
    if (S_.tracks.length > 1) { V.overview = true; applyKind(); }
    if (V.ok) { V.controls.autoRotate = true; V.controls.autoRotateSpeed = 0.6; }
    try { const el = document.documentElement; if (el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().catch(() => {}); } catch (e) { /* not allowed here */ }
    toast('Performance view. Space plays and stops, Esc leaves.');
  } else {
    if (perfSaved) { V.overview = perfSaved.ov; applyKind(); if (V.ok) V.controls.autoRotate = perfSaved.rot; }
    try { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {}); } catch (e) { /* ignore */ }
  }
  setTimeout(() => { resizeScene(); if (V.ok) { V.force = 2; resetCamera(); } }, 60);
}

/* ---- js/features/tour.js ---- */
/**
 * First-open tour
 */
const TOUR = [
  { sel: '#btnPlay', t: 'Press Play', d: 'Every sound here comes from an equation. Press Play (or Space) to hear the loop. Try the starter song first.' },
  { sel: '#stage', t: 'The 3D view', d: 'X is time, Y is the sound (higher is higher), and Z is the instrument. Drag to look around, scroll to zoom. A glowing line sweeps across as the song plays.' },
  { sel: '#pTracks', t: 'Tracks', d: 'Each track is one equation. Mute silences it and Solo plays only that one. Add melody, drum or random tracks below the list.' },
  { sel: '#pEq', t: 'Make it your own', d: 'Type your own equation, or use the Step editor (click notes on a grid) or Ideas (ready-made patterns). Letters like a and b become sliders. Switch the track to Terrain or Curve for 3D shapes.' },
  { sel: '#tabs', t: 'Sound, mix and automation', d: 'Sound shapes the instrument. Mix & FX has faders and effects. Automate moves a knob over time with an equation, like a filter that slowly opens.' },
  { sel: '#btnShare', t: 'Share and export', d: 'Send a song to a friend with a link or code, or export it as WAV or MP3. The Library tab has more starter songs and a community gallery. Undo and redo sit next to this button. The ? button replays this tour.' },
];
function endTour() { const t = $('#tour'); if (t) t.remove(); document.removeEventListener('keydown', tourKey, true); window.removeEventListener('resize', tourPlace); try { localStorage.setItem('eqstudio.tour', '1'); } catch (e) { /* ignore */ } }
let tourI = 0;
function tourKey(e) { if (e.key === 'Escape') { e.stopPropagation(); endTour(); } else if (e.key === 'ArrowRight') tourGo(1); else if (e.key === 'ArrowLeft') tourGo(-1); }
function tourGo(d) { tourI = clamp(tourI + d, 0, TOUR.length); if (tourI >= TOUR.length) { endTour(); return; } tourPlace(); }
function tourPlace() {
  const root = $('#tour'); if (!root) return; const st = TOUR[tourI]; let el = $(st.sel);
  if (el && st.sel !== '#stage' && st.sel !== '#btnPlay') { try { el.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ } }
  let r = el && el.offsetWidth > 0 && el.offsetHeight > 0 ? el.getBoundingClientRect() : null;
  const hl = root.querySelector('.thl'), card = root.querySelector('.tcard'), vw = window.innerWidth, vh = window.innerHeight;
  card.querySelector('h3').textContent = st.t; card.querySelector('p').textContent = st.d; card.querySelector('.tstep').textContent = (tourI + 1) + ' of ' + TOUR.length;
  card.querySelector('.tnext').textContent = tourI === TOUR.length - 1 ? 'Finish' : 'Next'; card.querySelector('.tback').hidden = tourI === 0;
  if (r) { const pad = 6, x = Math.max(4, r.left - pad), y = Math.max(4, r.top - pad), w = Math.min(vw - x - 4, r.width + pad * 2), hh = Math.min(vh - y - 4, r.height + pad * 2); Object.assign(hl.style, { display: 'block', left: x + 'px', top: y + 'px', width: w + 'px', height: hh + 'px' }); } else hl.style.display = 'none';
  const cw = Math.min(340, vw - 24); card.style.width = cw + 'px'; const ch = card.offsetHeight || 190; let cx = 12, cy = 12;
  if (r) { const below = r.bottom + 14, above = r.top - ch - 14; if (below + ch < vh - 8) cy = below; else if (above > 8) cy = above; else cy = clamp(vh - ch - 12, 8, vh); cx = clamp(r.left + r.width / 2 - cw / 2, 12, vw - cw - 12); if (r.height > vh * 0.5) { cy = clamp(vh - ch - 16, 8, vh); } } else { cx = (vw - cw) / 2; cy = (vh - ch) / 2; }
  card.style.left = cx + 'px'; card.style.top = cy + 'px';
}
function startTour() {
  endTour(); tourI = 0; try { localStorage.removeItem('eqstudio.tour'); } catch (e) { /* ignore */ }
  const root = h('div', { id: 'tour', class: 'tour', role: 'dialog', 'aria-label': 'Quick tour' }, h('div', { class: 'thl' }),
    h('div', { class: 'tcard' }, h('span', { class: 'tstep' }), h('h3'), h('p'),
      h('div', { class: 'row' }, h('button', { class: 'btn small primary tnext', type: 'button', onclick: () => tourGo(1) }, 'Next'), h('button', { class: 'btn small tback', type: 'button', onclick: () => tourGo(-1) }, 'Back'), h('span', { style: 'flex:1' }), h('button', { class: 'btn small', type: 'button', onclick: endTour }, 'Skip'))));
  document.body.append(root); document.addEventListener('keydown', tourKey, true); window.addEventListener('resize', tourPlace); tourPlace();
}

/* ---- js/features/extras-init.js ---- */
/**
 * Wiring for undo/redo, share, perform, tour, shortcuts and #song= links
 */
function initExtras(firstRun) {
  $('#btnUndo').addEventListener('click', () => histGo(-1)); $('#btnRedo').addEventListener('click', () => histGo(1));
  $('#btnShare').addEventListener('click', openShare); $('#btnPerf').addEventListener('click', () => setPerf(!perfOn)); $('#btnExitPerf').addEventListener('click', () => setPerf(false));
  $('#btnTour').addEventListener('click', startTour);
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || ''), typing = tag === 'TEXTAREA' || (tag === 'INPUT' && !/^(range|checkbox|button)$/.test(e.target.type || ''));
    if ((e.ctrlKey || e.metaKey) && !typing && !dlgEl) { const k = e.key.toLowerCase(); if (k === 'z') { e.preventDefault(); histGo(e.shiftKey ? 1 : -1); } else if (k === 'y') { e.preventDefault(); histGo(1); } }
    if (e.key === 'Escape' && perfOn && !dlgEl && !$('#tour')) setPerf(false);
  });
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && perfOn) setPerf(false); });
  histInit();
  if (firstRun) setTimeout(startTour, 900);
}
async function openFromHash() {
  const m = /song=(ES[01]\.[A-Za-z0-9_-]+)/.exec(location.hash || ''); if (!m) return false;
  const ok = await openSongCode(m[1], 'Shared song'); try { history.replaceState(null, '', location.href.split('#')[0]); } catch (e) { /* ignore */ } return ok;
}

/* ---- js/ui/dialog.js ---- */
/**
 * Dialog helper
 */
let dlgEl = null, dlgRaf = 0, dlgOnClose = null;
function openDialog(title, body, onClose) {
  closeDialog();
  const back = h('div', { class: 'dlgback', onclick: (e) => { if (e.target === back) closeDialog(); } });
  const box = h('div', { class: 'dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    h('div', { class: 'dlghead' }, h('h2', { text: title }), h('button', { class: 'btn small primary', type: 'button', onclick: closeDialog }, 'Done')), body);
  back.append(box); document.body.append(back); dlgEl = back; dlgOnClose = onClose || null; box.focus();
}
function closeDialog() {
  if (!dlgEl) return; cancelAnimationFrame(dlgRaf); dlgEl.remove(); dlgEl = null;
  const f = dlgOnClose; dlgOnClose = null; if (f) f();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dlgEl) closeDialog(); });


/* ---- js/features/ideas.js ---- */
/**
 * Ideas: ready-made formulas to pick from
 */
const IDEAS = [
  { mode: 'hits', n: 'Four on the floor', d: 'A kick on every beat. The heart of house and techno.', eq: '(x mod 1) < 0.1', res: 4 },
  { mode: 'hits', n: 'Backbeat snare', d: 'Hits on beats 2 and 4, the classic snare spot.', eq: '(x mod 2) == 1', res: 4 },
  { mode: 'hits', n: 'Off-beat hats', d: 'Hats between the beats for that bouncy lift.', eq: '(x mod 1) == 0.5', res: 4 },
  { mode: 'hits', n: 'Steady hats with accents', d: 'Every step plays, the beat itself hits harder.', eq: '0.55 + 0.4*((x mod 1) == 0)', res: 4 },
  { mode: 'hits', n: 'Euclidean rhythm', d: 'k hits spread evenly over n steps. Move the k and n sliders.', eq: 'euclid(i, k, n)', res: 2, params: { k: 5, n: 8 } },
  { mode: 'hits', n: 'Random hits', d: 'Scattered hits. Slider p is how busy, s changes the pattern.', eq: 'rnd(i + s*100) < p', res: 4, params: { s: 1, p: 0.3 } },
  { mode: 'hits', n: 'Boom-bap kick', d: 'A laid-back hip-hop kick pattern over one bar.', eq: 'pick(i, 1,0,0,0, 0,0,0,1, 0,0,1,0, 0,0,0,0)', res: 4 },
  { mode: 'hits', n: 'Fill at the end of each bar', d: 'Silent for three beats, then a fast roll on the last.', eq: '(x mod 4) >= 3', res: 8 },
  { mode: 'hits', n: 'Triplet bounce', d: 'Swung triplet hits with the first of each three accented.', eq: '0.55 + 0.4*((i mod 3) == 0)', res: 3 },
  { mode: 'notes', n: 'Rising arpeggio', d: 'Four notes climbing, over and over.', eq: 'pick(i, 0, 2, 4, 7)', res: 4, len: 0.7 },
  { mode: 'notes', n: 'Up and down arpeggio', d: 'Climbs then falls back, smooth and flowing.', eq: 'pick(i, 0, 2, 4, 7, 4, 2)', res: 4, len: 0.7 },
  { mode: 'notes', n: 'Climbing scale', d: 'Walks up eight notes of the scale, then restarts.', eq: 'mod(i, 8)', res: 2, len: 0.9 },
  { mode: 'notes', n: 'Falling scale', d: 'Walks down the scale.', eq: '7 - mod(i, 8)', res: 2, len: 0.9 },
  { mode: 'notes', n: 'Random melody', d: 'Repeatable random notes with a few rests. Slider s changes the tune.', eq: 'round(rnd(i + s*100) * 7)', gate: 'rnd(i + 77) < 0.8', res: 2, len: 0.8, params: { s: 1 } },
  { mode: 'notes', n: 'Wandering melody', d: 'Two sine waves mixed. Sliders a and b change how it drifts.', eq: 'round(3 + 3*sin(x*a) + 2*sin(x*b))', res: 2, len: 0.9, params: { a: 0.8, b: 1.9 } },
  { mode: 'notes', n: 'Sine wave melody', d: 'The note height follows a smooth wave, like the viral graphs.', eq: 'round(3.5 + 3.5*sin(x*pi/4))', res: 4, len: 0.9 },
  { mode: 'notes', n: 'Staircase hills', d: 'Steps that rise and fall like a skyline. Slider a is the height.', eq: 'floor(a*abs(sin(x*pi/4)))', res: 4, len: 0.8, params: { a: 6 } },
  { mode: 'notes', n: 'Two-note bounce', d: 'Jumps between the root and a higher note. Slider a is the jump.', eq: 'a*mod(i, 2)', res: 4, len: 0.6, params: { a: 4 } },
  { mode: 'notes', n: 'Bass pulse', d: 'A root-note bass that changes every bar.', eq: 'pick(bar, 0, 4, 5, 3)', gate: 'euclid(i, 5, 8)', res: 2, len: 0.8 },
  { mode: 'notes', n: 'Syncopated riff', d: 'A short off-kilter riff with gaps.', eq: 'pick(i, 0,0,3,0,4,0,2,0)', gate: 'euclid(i, 5, 8)', res: 2, len: 0.7 },
  { mode: 'notes', n: 'Chords by the bar', d: 'One slow chord per bar. Pair it with a pad.', eq: 'pick(bar, 0, 5, 2, 6)', res: 0.25, len: 0.98, chord: 'triad' },
  { mode: 'terrain', n: 'Rolling waves', d: 'Diagonal ridges drifting through the pitches. Sliders a to d reshape them.', eq: '0.5 + 0.5*sin(x*a + y*b)*cos(y*c - x*d)', res: 2, len: 0.95, thr: 0.78, params: { a: 1.1, b: 0.8, c: 0.6, d: 0.35 } },
  { mode: 'terrain', n: 'Rising chord bands', d: 'A bump of notes that climbs up the pitches as the bar goes on.', eq: 'gauss(y, 2 + mod(x, 8)*a, 1.2)', res: 1, len: 0.95, thr: 0.5, params: { a: 1 } },
  { mode: 'terrain', n: 'Rain of notes', d: 'Random notes dotted over the surface. Slider s changes the weather.', eq: 'rnd(i*7 + y*13 + s*100)*0.9 + 0.1*sin(x)', res: 4, len: 0.5, thr: 0.88, params: { s: 1 } },
  { mode: 'terrain', n: 'Two breathing chords', d: 'Two pitch groups that swell in turn.', eq: 'gauss(y,2,1)*(0.5+0.5*sin(x*a)) + gauss(y,6,1)*(0.5+0.5*cos(x*a))', res: 1, len: 0.95, thr: 0.45, params: { a: 0.8 } },
  { mode: 'curve', n: 'Looping wave across instruments', d: 'Pitch sweeps like a sine wave while the depth slowly moves from one instrument to the next. Add 2 or more instruments.', eq: 'round(3.5 + 3.5*sin(x*pi/2))', zq: '0.5 + 0.5*sin(x*pi/8)', res: 4, len: 0.8 },
  { mode: 'curve', n: 'Spiral', d: 'Pitch and depth trace a circle together, so every instrument gets a turn.', eq: 'round(3 + 3*sin(x*a))', zq: '0.5 + 0.5*cos(x*a)', res: 4, len: 0.7, params: { a: 1.2 } },
  { mode: 'curve', n: 'Staircase through the band', d: 'Climbs the scale while moving through each instrument in order.', eq: 'mod(i, 8)', zq: 'mod(i, 16)/16', res: 4, len: 0.8 },
  { mode: 'notes', n: 'Rise and fall sweep', d: 'A triangle of notes that shifts each bar.', eq: 'abs(8*fract(x/2) - 4) + pick(bar, 0, 5, 2, 6)', res: 4, len: 0.8 },
];
function ideaPreview(idea) {
  const n = Math.max(4, Math.min(64, Math.round(8 * idea.res)));
  const tmp = newTrack({ eq: idea.eq, gate: idea.gate || '', zq: idea.zq || '', lanes: 12, mode: idea.mode, res: idea.res, thr: idea.thr != null ? idea.thr : 0.5, params: Object.assign({}, idea.params) });
  recompile(tmp);
  const st = []; for (let i = 0; i < n; i++) st.push(stepInfo(tmp, i, n));
  let r = '';
  if (idea.mode === 'terrain') st.forEach((s, i) => { if (s) for (const d of s.degs) r += '<rect x="' + (i + 0.1) + '" y="' + (28 - (d / 12) * 26) + '" width="0.8" height="2.4"/>'; });
  else if (idea.mode === 'curve') st.forEach((s, i) => { if (s) r += '<rect x="' + (i + 0.08) + '" y="' + (26 - (clamp(s.y, 0, 7) / 7) * 22) + '" width="0.84" height="3" opacity="' + (0.35 + s.pos * 0.65) + '"/>'; });
  else if (idea.mode === 'hits') st.forEach((s, i) => { if (s) { const hh = 4 + s.vel * 24; r += '<rect x="' + (i + 0.1) + '" y="' + (30 - hh) + '" width="0.8" height="' + hh + '"/>'; } });
  else {
    const ds = st.filter(Boolean).map((s) => s.deg), lo = Math.min(...ds, 0), hi = Math.max(...ds, 3), span = Math.max(3, hi - lo);
    st.forEach((s, i) => { if (s) r += '<rect x="' + (i + 0.08) + '" y="' + (26 - ((s.deg - lo) / span) * 22) + '" width="0.84" height="3"/>'; });
  }
  return '<svg viewBox="0 0 ' + n + ' 30" preserveAspectRatio="none" aria-hidden="true">' + r + '</svg>';
}
function refreshAfterEq(t) { renderEq(); renderTracks(); touchTrack(t); }
function applyIdea(t, idea) {
  const snap = { eq: t.eq, gate: t.gate, zq: t.zq, lanes: t.lanes, mode: t.mode, res: t.res, chord: t.chord, len: t.len, thr: t.thr, params: Object.assign({}, t.params) };
  Object.assign(t, { eq: idea.eq, gate: idea.gate || '', zq: idea.zq || '', lanes: 12, mode: idea.mode, res: idea.res, chord: idea.chord || 'single', len: idea.len || 0.8, thr: idea.thr != null ? idea.thr : 0.5, params: Object.assign({}, idea.params) });
  recompile(t); refreshAfterEq(t);
  toast('Applied "' + idea.n + '" to ' + t.name, { label: 'Undo', fn: () => { Object.assign(t, snap); recompile(t); refreshAfterEq(t); } });
}
function openIdeas() {
  const t = curTrack(); if (!t) { toast('Add a track first.'); return; }
  let kind = t.mode;
  const grid = h('div', { class: 'ideas' });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Kind of idea' });
  const draw = () => {
    grid.innerHTML = ''; seg.innerHTML = '';
    [['hits', 'Drums'], ['notes', 'Melody and bass'], ['terrain', 'Terrain'], ['curve', 'Flying curve']].forEach(([k, l]) => seg.append(h('button', { type: 'button', class: kind === k ? 'on' : '', onclick: () => { kind = k; draw(); } }, l)));
    IDEAS.filter((i) => i.mode === kind).forEach((i) => {
      const pv = h('div', { class: 'pv' }); pv.innerHTML = ideaPreview(i);
      grid.append(h('button', { class: 'idea', type: 'button', onclick: () => { closeDialog(); applyIdea(t, i); if (i.mode === 'curve' && t.layers.length < 2) toast('Tip: add 2 or more instruments so the depth has something to choose from.'); } },
        h('b', { text: i.n }), h('span', { class: 'hint', text: i.d }), pv, h('code', { text: i.eq + (i.gate ? '   gate: ' + i.gate : '') })));
    });
  };
  draw();
  const body = h('div', { class: 'dlgbody' },
    h('div', { class: 'row', style: 'justify-content:space-between;flex-wrap:wrap' }, seg,
      h('button', { class: 'btn small', type: 'button', onclick: () => { const l = IDEAS.filter((i) => i.mode === kind); closeDialog(); applyIdea(t, rpick(l)); } }, 'Surprise me')),
    h('p', { class: 'hint', text: 'Pick one to put it on "' + t.name + '". It becomes a normal equation you can edit, and any single letter in it turns into a slider.' }), grid);
  openDialog('Ideas for ' + t.name, body);
}


/* ---- js/features/step-editor.js ---- */
/**
 * Step editor: piano roll / drum grid that writes the equation
 */
function noteName(deg) { const m = rootMidi() + degToSemis(deg); return KEYS[mod(m, 12)] + (Math.floor(m / 12) - 1); }
function previewNote(t, deg, vel) {
  if (!ensureAudio()) return; applyStrips();
  const info = { y: deg, vel, deg, filt: 1, pan: null }, now = A.ctx.currentTime + 0.02;
  for (const l of t.layers) if (!l.mute) fireLayer(t, l, info, now, 0.28);
}
function openStepEditor() {
  const t = curTrack(); if (!t) { toast('Add a track first.'); return; }
  if (t.mode === 'terrain' || t.mode === 'curve') { toast('The step editor is for Notes and Hits tracks. Switch this track to Notes or Hits first.'); return; }
  const scn = SCALES[S_.scale].s.length, rowH = 18, headH = 24, gut = 48, hitH = 120;
  const st = { res: t.res }, isHits = () => t.mode === 'hits', blank = () => (isHits() ? 0 : null);
  const L = () => Math.max(1, Math.round(loopBeats() * st.res));
  let cells = trackTbl(t).map((inf) => (isHits() ? (inf ? (inf.vel >= 0.85 ? 1 : 2) : 0) : inf ? inf.deg : null));
  let cw = 24, top = 2 * scn, bot = -scn, dirty = true, lastKey = -2, paint = null;
  const range = () => { const ds = cells.filter((c) => c != null && !isHits()); top = Math.max(2 * scn, ...ds.map((d) => d + 1)); bot = Math.min(-scn, ...ds.map((d) => d - 1)); };
  const cv = h('canvas', { role: 'img', 'aria-label': 'Step grid. Click or drag to place notes.', style: 'display:block;touch-action:none;cursor:crosshair' });
  const g = cv.getContext('2d'), scroller = h('div', { class: 'gridscroll' }, cv);
  const eqLine = h('code', { class: 'eqline' });
  const col = () => trackColor(t, 62);
  const rows = () => (isHits() ? 1 : top - bot + 1);
  function size() {
    const n = L(), avail = Math.max(300, (dlgEl ? scroller.clientWidth : 800) - 2);
    cw = clamp(Math.floor((avail - gut) / n), 14, 46);
    const W = gut + n * cw, H = headH + (isHits() ? hitH : rows() * rowH), dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.width = W + 'px'; cv.style.height = H + 'px'; cv._dpr = dpr; cv._W = W; cv._H = H; dirty = true;
  }
  function draw() {
    const n = L(), W = cv._W, H = cv._H; g.setTransform(cv._dpr, 0, 0, cv._dpr, 0, 0);
    g.fillStyle = '#0b0e16'; g.fillRect(0, 0, W, H);
    g.font = '700 11px Figtree, system-ui, sans-serif'; g.textBaseline = 'middle';
    const bodyY = headH, R = rows();
    if (!isHits()) {
      for (let r = 0; r < R; r++) {
        const deg = top - r, y = bodyY + r * rowH, root = mod(deg, scn) === 0;
        if (root) { g.fillStyle = 'rgba(255,216,74,.09)'; g.fillRect(gut, y, W - gut, rowH); } else if (r % 2) { g.fillStyle = 'rgba(255,255,255,.02)'; g.fillRect(gut, y, W - gut, rowH); }
        g.fillStyle = root ? '#ffd84a' : '#6b7494'; g.textAlign = 'right'; g.fillText(noteName(deg), gut - 8, y + rowH / 2 + 1);
      }
    } else { g.fillStyle = '#6b7494'; g.textAlign = 'right'; g.fillText('HIT', gut - 8, bodyY + hitH / 2); }
    const stepsPerBeat = st.res;
    for (let j = 0; j <= n; j++) {
      const x = gut + j * cw, beat = j / stepsPerBeat, onBeat = Math.abs(beat - Math.round(beat)) < 1e-6, onBar = onBeat && Math.round(beat) % 4 === 0;
      g.strokeStyle = onBar ? '#4d5880' : onBeat ? '#2a3047' : '#171c2b'; g.lineWidth = onBar ? 1.5 : 1;
      g.beginPath(); g.moveTo(x + 0.5, onBar ? 0 : headH - 6); g.lineTo(x + 0.5, H); g.stroke();
      if (onBar && j < n) { g.fillStyle = '#ffd84a'; g.textAlign = 'left'; g.fillText('BAR ' + (Math.round(beat) / 4 + 1), x + 5, 11); }
      else if (onBeat && j < n && cw >= 18) { g.fillStyle = '#6b7494'; g.textAlign = 'left'; g.fillText(String((Math.round(beat) % 4) + 1), x + 4, headH - 7); }
    }
    const c = col();
    for (let j = 0; j < n; j++) {
      const v = cells[j], x = gut + j * cw;
      if (isHits()) {
        g.fillStyle = '#141827'; g.fillRect(x + 2, bodyY + 4, cw - 3, hitH - 8);
        if (v) { const f = v === 1 ? 1 : 0.55, hh = (hitH - 8) * f; g.fillStyle = c; g.fillRect(x + 2, bodyY + 4 + (hitH - 8) - hh, cw - 3, hh); }
      } else if (v != null) {
        const y = bodyY + (top - v) * rowH; g.fillStyle = c; g.beginPath();
        if (g.roundRect) g.roundRect(x + 1.5, y + 1.5, cw - 2, rowH - 3, 4); else g.rect(x + 1.5, y + 1.5, cw - 2, rowH - 3); g.fill();
      }
    }
    const ph = A.playing ? playheadBeat() : -1;
    if (ph >= 0) { const j = Math.floor(ph * st.res), x = gut + j * cw; g.fillStyle = 'rgba(255,216,74,.13)'; g.fillRect(x, headH, cw, H - headH); g.fillStyle = '#ffd84a'; g.fillRect(x, 0, cw, 3); }
  }
  function commit() {
    t.res = st.res;
    if (isHits()) { t.eq = 'pick(i, ' + cells.map((c) => (c === 1 ? '1' : c === 2 ? '0.6' : '0')).join(', ') + ')'; t.gate = ''; t.thr = 0.5; }
    else { t.eq = 'pick(i, ' + cells.map((c) => (c == null ? 0 : c)).join(', ') + ')'; t.gate = cells.some((c) => c == null) ? 'pick(i, ' + cells.map((c) => (c == null ? 0 : 1)).join(', ') + ')' : ''; }
    recompile(t); touchTrack(t); eqLine.textContent = 'y = ' + t.eq; eqLine.title = t.eq; dirty = true;
  }
  function pos(e) {
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, j = Math.floor((x - gut) / cw);
    if (j < 0 || j >= L() || y < headH) return null;
    return { j, deg: isHits() ? 0 : top - Math.floor((y - headH) / rowH) };
  }
  function apply(p) {
    if (!p) return;
    if (isHits()) { if (cells[p.j] !== paint.lvl) { cells[p.j] = paint.lvl; if (paint.lvl) previewNote(t, t.hitDeg, paint.lvl === 1 ? 0.95 : 0.6); commit(); } return; }
    if (paint.erase) { if (cells[p.j] === p.deg) { cells[p.j] = null; commit(); } } else if (cells[p.j] !== p.deg) { cells[p.j] = p.deg; previewNote(t, p.deg, 0.85); commit(); }
  }
  cv.addEventListener('pointerdown', (e) => {
    const p = pos(e); if (!p) return; cv.setPointerCapture(e.pointerId);
    paint = isHits() ? { lvl: (cells[p.j] + 1) % 3 } : { erase: cells[p.j] === p.deg }; apply(p);
  });
  cv.addEventListener('pointermove', (e) => { if (paint) apply(pos(e)); });
  const end = () => { paint = null; };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);

  const mut = (fn) => () => { fn(); if (!isHits()) range(); size(); commit(); };
  const btn = (label, fn, cls, title) => h('button', { class: 'btn small ' + (cls || ''), type: 'button', title, onclick: fn }, label);
  const barN = () => Math.max(1, Math.round(4 * st.res));
  const playBtn = btn('Hear loop', () => togglePlay(), 'primary');
  const resSel = selectEl(RES_OPTS.filter(([v]) => v <= 8), st.res, (v) => {
    const nr = parseFloat(v), old = cells, oldRes = st.res; st.res = nr;
    const n = L(); cells = new Array(n).fill(blank());
    for (let j = 0; j < n; j++) { const q = (j / nr) * oldRes, k = Math.round(q); if (Math.abs(q - k) < 1e-6 && k < old.length) cells[j] = old[k]; }
    if (!isHits()) range(); size(); commit();
  });
  const modeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Track mode' });
  const drawSeg = () => { modeSeg.innerHTML = ''; [['notes', 'Notes'], ['hits', 'Hits']].forEach(([k, l]) => modeSeg.append(h('button', { type: 'button', class: t.mode === k ? 'on' : '', onclick: () => { if (t.mode === k) return; t.mode = k; cells = new Array(L()).fill(blank()); if (!isHits()) range(); size(); commit(); drawSeg(); drawHint(); } }, l))); };
  const hint = h('p', { class: 'hint' });
  const drawHint = () => { hint.textContent = isHits() ? 'Click a step: hard hit, then soft hit, then off. Drag to paint more.' : 'Click to place a note, click it again to remove. Drag to paint. Rows are the notes of ' + KEYS[S_.key] + ' ' + SCALES[S_.scale].n.toLowerCase() + '.'; };
  const tools = h('div', { class: 'row', style: 'flex-wrap:wrap;gap:6px' },
    playBtn, h('label', { class: 'sm inl' }, 'Steps', resSel), modeSeg,
    btn('Shift ←', mut(() => { cells.push(cells.shift()); }), '', 'Move everything one step earlier'),
    btn('Shift →', mut(() => { cells.unshift(cells.pop()); }), '', 'Move everything one step later'),
    btn('Note up', mut(() => { if (!isHits()) cells = cells.map((c) => (c == null ? c : c + 1)); }), '', 'Raise all notes one scale step'),
    btn('Note down', mut(() => { if (!isHits()) cells = cells.map((c) => (c == null ? c : c - 1)); }), '', 'Lower all notes one scale step'),
    btn('Copy bar 1 to all', mut(() => { const b = barN(); for (let j = b; j < cells.length; j++) cells[j] = cells[j % b]; }), '', 'Repeat the first bar through the whole loop'),
    btn('Random', mut(() => {
      let d = Math.floor(scn / 2);
      cells = cells.map((_, j) => { const onBeat = Math.abs(j / st.res - Math.round(j / st.res)) < 1e-6; if (isHits()) return Math.random() < (onBeat ? 0.55 : 0.22) ? (Math.random() < 0.7 ? 1 : 2) : 0; if (Math.random() < 0.3) return null; d = clamp(d + Math.round((Math.random() - 0.5) * 4), -2, scn + 2); return d; });
    })),
    btn('Clear', mut(() => { cells = new Array(L()).fill(blank()); }), 'danger'));
  const body = h('div', { class: 'dlgbody' }, tools, hint, scroller,
    h('div', { class: 'eqfoot' }, h('span', { class: 'hint', text: 'Every click writes this track\'s equation:' }), eqLine),
    h('p', { class: 'hint', text: 'You can still type your own equation any time. The grid reads whatever equation the track has, so you can also open it to edit a formula\'s pattern by hand. Saving a grid edit replaces the equation and gate.' }));
  drawSeg(); drawHint(); if (!isHits()) range();
  openDialog('Step editor: ' + t.name, body, () => { refreshAfterEq(t); });
  size(); eqLine.textContent = 'y = ' + t.eq; eqLine.title = t.eq;
  if (!isHits()) { const ds = cells.filter((c) => c != null), mid = ds.length ? ds.reduce((a, b) => a + b, 0) / ds.length : scn / 2; scroller.parentNode.scrollTop = Math.max(0, headH + (top - mid) * rowH - 150); }
  let lastW = scroller.clientWidth;
  const loop = () => {
    if (!dlgEl) return;
    if (scroller.clientWidth !== lastW) { lastW = scroller.clientWidth; size(); }
    const ph = A.playing ? playheadBeat() : -1, key = ph < 0 ? -1 : Math.floor(ph * st.res);
    if (key !== lastKey || dirty) { lastKey = key; dirty = false; draw(); }
    const lbl = A.playing ? 'Stop' : 'Hear loop'; if (playBtn.textContent !== lbl) playBtn.textContent = lbl;
    dlgRaf = requestAnimationFrame(loop);
  };
  loop();
}


/* ---- js/main.js ---- */
/**
 * Entry point: runs last, after every other file has been loaded.
 */
boot();

/* ---- js/features/fl-bridge.js ---- */
/**
 * FL Studio bridge: renders the song to MIDI notes, and lets the Csnister
 * shell drive this studio (set the key, write equations, export).
 *
 * The note maths here mirrors playStep/fireLayer exactly, including swing and
 * note length, so a MIDI file matches what you just heard.
 */
const FL = {
  /** Equation Studio drum voices -> General MIDI, which is what FPC expects. */
  GM: { kick: 36, snare: 38, clap: 39, hat: 42, ohat: 46, tom: 45, rim: 37, cowbell: 56, crash: 49, shaker: 70 },

  /** Beat position of loop step `ii`, with the project's swing applied. */
  stepBeat(track, ii) {
    let b = ii / track.res;
    if (S_.swing > 0 && track.res >= 2 && ii % 2 === 1) b += S_.swing * 0.5 / track.res;
    return b;
  },

  /** Note length in beats — max(0.03s, one step * track.len), as playStep does. */
  stepDur(track) {
    return Math.max(0.03 * S_.bpm / 60, track.len / track.res);
  },

  vel(v) { return Math.max(1, Math.min(127, Math.round(clamp(v, 0, 1.2) * 100))); },

  /** Every audible note in the loop, grouped into drum and pitched parts. */
  renderTracks() {
    const out = [];
    for (const track of S_.tracks) {
      if (!audible(track)) continue;
      const total = Math.max(1, Math.round(loopBeats() * track.res));
      const tbl = trackTbl(track);
      const dur = this.stepDur(track);
      const scLen = SCALES[S_.scale].s.length;
      const offs = track.mode === 'terrain' ? [0] : (CHORDS[track.chord] ? CHORDS[track.chord].d(scLen) : [0]);
      const drums = [], tonal = [];

      for (let ii = 0; ii < total; ii++) {
        const info = tbl[ii];
        if (!info) continue;
        const beat = this.stepBeat(track, ii);
        let layers = track.layers.filter((l) => !l.mute);
        if (track.mode === 'curve' && track.layers.length > 1) {
          const pick = track.layers[Math.min(track.layers.length - 1, Math.floor((info.pos || 0) * track.layers.length))];
          layers = pick && !pick.mute ? [pick] : [];
        }
        for (const layer of layers) {
          const def = INST[layer.inst];
          if (!def) continue;
          if (def.kind === 'drum') {
            const g = this.GM[layer.inst];
            if (g === undefined) continue;
            drums.push({ pitch: g, start: beat, dur: Math.min(dur, 0.25), vel: this.vel(info.vel) });
          } else {
            const degs = info.degs || [info.deg];
            degs.forEach((d, k) => {
              const v = this.vel(info.vels ? info.vels[k] : info.vel);
              for (const o of offs) {
                const midi = rootMidi() + 12 * layer.oct + degToSemis(d + o);
                if (midi >= 0 && midi <= 127) tonal.push({ pitch: midi, start: beat, dur, vel: v });
              }
            });
          }
        }
      }
      const name = track.name || 'Track';
      if (drums.length) out.push({ name, drum: true, notes: this.dedupe(drums) });
      if (tonal.length) out.push({ name, drum: false, notes: this.dedupe(tonal) });
    }
    return out;
  },

  /** Layers often stack the same pitch on a step; FL only needs it once. */
  dedupe(notes) {
    const seen = new Set(), out = [];
    for (const n of notes) {
      const k = n.pitch + '@' + n.start.toFixed(5);
      if (seen.has(k)) continue;
      seen.add(k); out.push(n);
    }
    return out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  },

  /** Render and hand the notes to Csnister, which writes the .mid files. */
  async exportMidi(name) {
    const tracks = this.renderTracks();
    if (!tracks.length) { toast('Nothing to export — every track is silent or muted.'); return null; }
    const body = { name: name || (S_.name || 'studio'), bpm: S_.bpm, bars: S_.bars, tracks };
    try {
      const r = await fetch('api/fl/midi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Export failed');
      toast(j.notes + ' notes sent to FL Studio');
      FLBridge.post({ type: 'studio.exported', result: j });
      return j;
    } catch (e) {
      toast('Could not export: ' + e.message);
      FLBridge.post({ type: 'studio.error', message: String(e.message || e) });
      return null;
    }
  },

  /** Compact description of the song, for the shell and the agent. */
  state() {
    return {
      name: S_.name || 'untitled',
      bpm: S_.bpm, key: S_.key, keyName: KEYS[S_.key], scale: S_.scale,
      scaleName: (SCALES[S_.scale] || {}).n || S_.scale,
      bars: S_.bars, swing: S_.swing, playing: !!A.playing,
      tracks: S_.tracks.map((t) => ({
        name: t.name, mode: t.mode, res: t.res, chord: t.chord,
        thr: t.thr, lanes: t.lanes, len: t.len, hitDeg: t.hitDeg,
        mute: !!t.mute, solo: !!t.solo,
        eq: t.eq, gate: t.gate, volq: t.volq, filtq: t.filtq, panq: t.panq,
        params: Object.assign({}, t.params),
        layers: t.layers.map((l) => ({ inst: l.inst, oct: l.oct, mute: !!l.mute })),
      })),
    };
  },
};

/* ---------------------------------------------------------------- shell link */
const FLBridge = {
  /** Send a message to the Csnister shell hosting this iframe. */
  post(msg) {
    try { if (window.parent && window.parent !== window) window.parent.postMessage(msg, '*'); } catch (e) { /* standalone */ }
  },

  /** Push the current song up, and cache it in Python for the agent to read. */
  pushState() {
    const s = FL.state();
    this.post({ type: 'studio.state', state: s });
    if (window.EQ_CONFIG && window.EQ_CONFIG.server) {
      fetch('api/fl/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) }).catch(() => {});
    }
  },

  /** Debounced — edits fire continuously while a slider moves. */
  touch() {
    clearTimeout(this._t);
    this._t = setTimeout(() => this.pushState(), 400);
  },

  findTrack(ref) {
    if (ref == null) return null;
    if (typeof ref === 'number') return S_.tracks[ref] || null;
    const n = String(ref).toLowerCase();
    return S_.tracks.find((t) => (t.name || '').toLowerCase() === n) || null;
  },

  /** Create or update one track. Unknown fields are ignored on purpose. */
  setTrack(spec) {
    const FIELDS = ['name', 'eq', 'gate', 'volq', 'filtq', 'panq', 'zq', 'mode', 'res', 'chord', 'thr', 'lanes', 'len', 'hitDeg', 'vol', 'pan', 'mute', 'solo'];
    let tr = this.findTrack(spec.track != null ? spec.track : spec.name);
    const made = !tr;
    if (!tr) {
      if (S_.tracks.length >= 16) throw new Error('16 tracks is the limit.');
      tr = newTrack({ name: spec.name || 'Track ' + (S_.tracks.length + 1) });
      S_.tracks.push(tr);
    }
    for (const k of FIELDS) if (spec[k] !== undefined) tr[k] = spec[k];
    if (Array.isArray(spec.layers)) {
      const insts = spec.layers.filter((i) => INST[i]).slice(0, 8);
      if (insts.length) tr.layers = insts.map((i) => newLayer(i));
    }
    if (!tr.layers.length) tr.layers = [newLayer(spec.inst && INST[spec.inst] ? spec.inst : 'pluck')];
    recompile(tr);
    if (spec.params && typeof spec.params === 'object') {
      for (const [k, v] of Object.entries(spec.params)) if (k in tr.params) tr.params[k] = Number(v) || 0;
      tr._env = Object.assign(tr._env || {}, tr.params);
      tr._dirty = true; tr._tbl = null;
    }
    sel.t = tr.id; sel.l = tr.layers[0] ? tr.layers[0].id : null;
    return { made, name: tr.name, error: (tr._c.eq || {}).error || null };
  },

  setProject(p) {
    if (p.bpm !== undefined) changeBpm(clamp(Number(p.bpm) || S_.bpm, 20, 300));
    if (p.key !== undefined) S_.key = clamp(Math.round(Number(p.key)), 0, 11);
    if (p.scale !== undefined && SCALES[p.scale]) S_.scale = p.scale;
    if (p.bars !== undefined) S_.bars = clamp(Math.round(Number(p.bars)), 1, 32);
    if (p.swing !== undefined) S_.swing = clamp(Number(p.swing), 0, 1);
    if (p.name !== undefined) S_.name = String(p.name).slice(0, 60);
    S_.tracks.forEach((t) => { t._dirty = true; t._tbl = null; });
  },

  redraw() {
    try { renderAllPanels(); } catch (e) { /* panels not up yet */ }
    try { syncScene(); } catch (e) { /* no 3D */ }
    try { autosave(); } catch (e) { /* no storage */ }
  },

  /** Commands arriving from the Csnister shell. */
  async handle(msg) {
    const reply = (ok, data) => this.post(Object.assign({ type: 'studio.reply', id: msg.id, ok }, data || {}));
    try {
      switch (msg.action) {
        case 'state':
          reply(true, { state: FL.state() }); return;
        case 'project':
          this.setProject(msg.project || {}); this.redraw(); break;
        case 'track': {
          const r = this.setTrack(msg.spec || {}); this.redraw();
          reply(true, { state: FL.state(), made: r.made, formulaError: r.error });
          this.pushState(); return;
        }
        case 'removeTrack': {
          const tr = this.findTrack(msg.track);
          if (!tr) { reply(false, { error: 'No track called ' + msg.track }); return; }
          S_.tracks = S_.tracks.filter((t) => t !== tr);
          sel.t = S_.tracks[0] ? S_.tracks[0].id : null; this.redraw(); break;
        }
        case 'load':
          loadProject(cleanProject(msg.project)); break;
        case 'preset': {
          const all = (typeof PRESETS !== 'undefined' ? PRESETS : []).concat(typeof PRESETS2 !== 'undefined' ? PRESETS2 : []);
          const p = all.find((x) => (x.name || '').toLowerCase() === String(msg.name || '').toLowerCase());
          if (!p) { reply(false, { error: 'No preset called ' + msg.name }); return; }
          loadProject(JSON.parse(JSON.stringify(p))); break;
        }
        case 'play': transportPlay(); setPlayLabel(); break;
        case 'stop': transportStop(); setPlayLabel(); break;
        case 'export': {
          const r = await FL.exportMidi(msg.name);
          reply(!!r, r ? { result: r } : { error: 'Nothing was exported.' }); return;
        }
        default:
          reply(false, { error: 'Unknown action ' + msg.action }); return;
      }
      reply(true, { state: FL.state() });
      this.pushState();
    } catch (e) {
      reply(false, { error: String(e.message || e) });
    }
  },

  init() {
    window.addEventListener('message', (e) => {
      const m = e.data;
      if (!m || m.type !== 'csnister.cmd') return;
      this.handle(m);
    });
    // Let the shell know the studio is alive and what is loaded.
    this.post({ type: 'studio.ready' });
    setTimeout(() => this.pushState(), 600);
    // Keep the shell's copy current without polling.
    document.addEventListener('input', () => this.touch(), true);
    document.addEventListener('change', () => this.touch(), true);
    document.addEventListener('click', () => this.touch(), true);
  },
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => FLBridge.init());
else FLBridge.init();
