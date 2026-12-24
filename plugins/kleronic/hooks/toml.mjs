// A small reader for the TOML a Python project keeps its packages and indexes in (pyproject.toml, uv.toml). It adds no dependency
// and says null for anything it can't read as TOML, so a broken file is reported and never taken for an empty one.

const BARE = /[A-Za-z0-9_-]/;
const table = () => Object.create(null);

/** The whole file as nested objects (no prototype), or null when it isn't TOML. Numbers and dates are left as their text. */
export function readToml(text) {
  const s = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  let i = 0;
  const bad = () => { throw new Error('toml'); };
  const space = () => { while (s[i] === ' ' || s[i] === '\t') i++; };
  const comment = () => { if (s[i] === '#') while (i < s.length && s[i] !== '\n') i++; };
  /** Blank lines and comments. */
  const gap = () => { for (;;) { space(); comment(); if (s[i] === '\n') i++; else return; } };
  const end = () => { space(); comment(); if (i < s.length && s[i] !== '\n') bad(); };
  const string = () => {
    const q = s[i], long = s.startsWith(q.repeat(3), i);
    i += long ? 3 : 1;
    if (long && s[i] === '\n') i++;
    let out = '';
    for (;;) {
      if (i >= s.length || (!long && s[i] === '\n')) bad();
      if (long ? s.startsWith(q.repeat(3), i) : s[i] === q) {
        i += long ? 3 : 1;
        while (long && s[i] === q) { out += q; i++; }
        return out;
      }
      if (q === '"' && s[i] === '\\') {
        const c = s[i + 1];
        if (long && /[ \t\n]/.test(c ?? '')) { i++; while (/\s/.test(s[i] ?? '')) i++; continue; }
        const u = c === 'u' ? 4 : c === 'U' ? 8 : 0;
        if (u) { const h = s.slice(i + 2, i + 2 + u); if (h.length < u || !/^[0-9a-f]+$/i.test(h) || parseInt(h, 16) > 0x10ffff) bad(); out += String.fromCodePoint(parseInt(h, 16)); i += 2 + u; continue; }
        const e = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\', e: '\x1b' }[c];
        if (e === undefined) bad();
        out += e; i += 2; continue;
      }
      out += s[i++];
    }
  };
  const key = () => {
    const parts = [];
    for (;;) {
      space();
      if (s[i] === '"' || s[i] === "'") parts.push(string());
      else { const from = i; while (i < s.length && BARE.test(s[i])) i++; if (from === i) bad(); parts.push(s.slice(from, i)); }
      space();
      if (s[i] !== '.') return parts;
      i++;
    }
  };
  /** The table a dotted key leads to; the last of an array of tables stands for it. */
  const into = (t, parts) => {
    for (const p of parts) {
      let n = t[p];
      if (n === undefined) n = t[p] = table();
      if (Array.isArray(n)) n = n.at(-1);
      if (!n || typeof n !== 'object' || Array.isArray(n)) bad();
      t = n;
    }
    return t;
  };
  const pair = (t, depth) => {
    const k = key();
    if (s[i++] !== '=') bad();
    space();
    const at = into(t, k.slice(0, -1)), last = k.at(-1);
    if (at[last] !== undefined) bad();
    at[last] = value(depth);
  };
  const value = (depth) => {
    if (depth > 40) bad();
    const c = s[i];
    if (c === '"' || c === "'") return string();
    if (c === '[') {
      const out = [];
      i++;
      for (;;) {
        gap();
        if (s[i] === ']') { i++; return out; }
        out.push(value(depth + 1));
        gap();
        if (s[i] === ',') i++; else if (s[i] !== ']') bad();
      }
    }
    if (c === '{') {
      const out = table();
      i++;
      for (;;) {
        gap();
        if (s[i] === '}') { i++; return out; }
        pair(out, depth + 1);
        gap();
        if (s[i] === ',') i++; else if (s[i] !== '}') bad();
      }
    }
    const m = /^(?:true|false|[+-]?(?:inf|nan)|[+-]?\d[\w.:+-]*(?: \d\d:\d\d[\d:.]*(?:Z|[+-]\d\d:\d\d)?)?)/i.exec(s.slice(i, i + 80));
    if (!m) bad();
    i += m[0].length;
    return m[0] === 'true' ? true : m[0] === 'false' ? false : m[0];
  };
  try {
    const root = table();
    let at = root;
    for (;;) {
      gap();
      if (i >= s.length) return root;
      if (s[i] === '[') {
        const many = s[i + 1] === '[';
        i += many ? 2 : 1;
        const k = key();
        if (!s.startsWith(many ? ']]' : ']', i)) bad();
        i += many ? 2 : 1;
        end();
        if (many) {
          const up = into(root, k.slice(0, -1)), last = k.at(-1);
          if (up[last] === undefined) up[last] = [];
          if (!Array.isArray(up[last])) bad();
          up[last].push(at = table());
        } else at = into(root, k);
      } else { pair(at, 0); end(); }
    }
  } catch { return null; }
}
