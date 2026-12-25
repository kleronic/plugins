// Three shells' own word rules, small: bash, cmd and PowerShell. Each turns a script into the simple commands it would run,
// in order, and never runs or expands anything. A command is an array of words { t, ok, q }: t the word after quoting, ok
// false when part of it is only known when the shell runs (a variable, a substitution), q when any of it was quoted. The
// array also carries scope (the subshells it sits in), stdin ({ t, ok }: a heredoc or here-string), from (the command piped
// into it) and to (files its output is written to: { t, ok, append }). In bash also op (the operator before it: && || | & or ;)
// and fn (a function's name, whose body follows). null when the script doesn't parse.

const cmdOf = (scope) => Object.assign([], { scope, to: [] });

// Braces bash would expand are kept apart from quoted ones until the word ends: private-use characters stand in for { , and }.
const [OPEN, COMMA, CLOSE] = ['\uE000', '\uE001', '\uE002'];
const plain = (t) => t.replace(/[\uE000-\uE002]/g, (c) => (c === OPEN ? '{' : c === COMMA ? ',' : '}'));
/** `{a,b}` in a word, as bash expands it: one word each. A range (`{1..3}`) or too many words can't be told: the word is unread. */
function braces(word) {
  if (!word.t.includes(OPEN)) return [word.t.includes(COMMA) || word.t.includes(CLOSE) ? { ...word, t: plain(word.t) } : word];
  const done = [], todo = [word.t];
  while (todo.length) {
    const t = todo.shift();
    // The innermost list, its commas its own.
    const m = /\uE000([^\uE000\uE002]*)\uE002/.exec(t);
    if (!m) { done.push(plain(t)); continue; }
    if (!m[1].includes(COMMA)) {
      if (/^[^.]+\.\.[^.]+/.test(m[1])) return [{ ...word, t: plain(word.t), ok: false }];
      todo.unshift(`${t.slice(0, m.index)}{${m[1]}}${t.slice(m.index + m[0].length)}`); continue;
    }
    todo.unshift(...m[1].split(COMMA).map((x) => t.slice(0, m.index) + x + t.slice(m.index + m[0].length)));
    if (todo.length + done.length > 200) return [{ ...word, t: plain(word.t), ok: false }];
  }
  return done.filter(Boolean).map((t) => ({ ...word, t }));
}

/** Bash, sh, zsh. Commands inside $(...), backticks, subshells and process substitutions are listed too: the shell runs them. */
export function commands(src, ids = { n: 0 }, base = []) {
  const s = String(src);
  const out = [];
  let i = 0, scope = base;
  const nested = (stop, op) => { const keep = scope; scope = [...scope, ++ids.n]; const r = parse(stop, op); scope = keep; return r; };

  /** `$...` at s[i], inside double quotes or not: its source text, leaving i after it. */
  function dollar() {
    const from = i;
    if (s.startsWith('$((', i)) {
      const e = s.indexOf('))', i + 3);
      if (e < 0) return null;
      i = e + 2; return s.slice(from, i);
    }
    if (s[i + 1] === '(') {
      const n = out.length;
      i += 2;
      if (!nested(')')) return null;
      // Two that say which folder it is are kept as written; any other is only known when it runs.
      const text = out.slice(n).map((c) => c.map((w) => w.t).join(' ')).join(';');
      return text === 'pwd' || text === 'git rev-parse --show-toplevel' ? `$(${text})` : '$_';
    }
    if (s[i + 1] === '{') {
      const e = s.indexOf('}', i + 2);
      if (e < 0) return null;
      i = e + 1; return s.slice(from, i);
    }
    const m = /^\$(?:[A-Za-z_]\w*|[0-9@*#?$!-])/.exec(s.slice(i, i + 80));
    if (!m) { i++; return '$'; }
    i += m[0].length; return m[0];
  }
  function backtick() {
    let body = '';
    for (i++; i < s.length; i++) {
      if (s[i] === '\\' && i + 1 < s.length) { body += s[++i]; continue; }
      if (s[i] === '`') { i++; const inner = commands(body, ids, [...scope, ++ids.n]); if (!inner) return null; out.push(...inner); return '$_'; }
      body += s[i];
    }
    return null;
  }

  /** Reads commands up to `stop` (or the end), listing each; false when the script doesn't parse. */
  function parse(stop, before = ';') {
    let words = cmdOf(scope), word = null, redir = null, last = null, piped = null, op = before;
    /** Open `case` statements: true while a pattern list is being read, up to its `)`. */
    const cases = [];
    const docs = [];
    const add = (t, ok = true, q = false) => { word ??= { t: '', ok: true, q: false }; word.t += t; if (!ok) word.ok = false; if (q) word.q = true; };
    const endWord = () => {
      if (!word) return;
      if (redir || (!words.length && /^\w+=/.test(word.t))) word.t = plain(word.t); // `x={a,b}` alone isn't expanded
      if (!redir) words.push(...braces(word));
      else if (redir.kind === 'doc') docs.push({ end: word.t, tabs: redir.tabs, raw: word.q, cmd: words });
      else if (redir.kind === 'str') words.stdin = { t: word.t, ok: word.ok };
      else if (redir.kind === 'out') words.to.push({ t: word.t, ok: word.ok, append: redir.append });
      redir = null; word = null;
      if (words.length === 3 && words[0].t === 'case' && !words[0].q && words[2].t === 'in') { out.push(Object.assign(cmdOf(scope), [words[0]], { op })); words = cmdOf(scope); cases.push(true); }
      else if (cases.length && words.length === 1 && words[0].t === 'esac' && !words[0].q) { words = cmdOf(scope); cases.pop(); }
    };
    const endCmd = (pipe = false, next = ';') => {
      endWord(); redir = null;
      words.op = op; op = next;
      if (words.length || words.to.length) { if (piped) words.from = piped; out.push(words); last = words; piped = pipe ? words : null; } else if (!pipe) piped = null;
      words = cmdOf(scope);
    };
    const expand = () => { const r = s[i] === '`' ? backtick() : dollar(); if (r === null) return false; add(r, r === '$'); return true; };
    while (i < s.length) {
      const c = s[i];
      if (cases.at(-1)) {
        // A pattern list: everything up to `)`, unless the statement ends here.
        const esac = /^(?:\s|#[^\n]*\n)*esac(?![\w-])/.exec(s.slice(i));
        if (esac) { i += esac[0].length; cases.pop(); continue; }
        const pat = /^(?:\s|#[^\n]*\n)*\(?(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\.|[^)'"\\])*\)/.exec(s.slice(i, i + 2000));
        if (!pat) return false;
        i += pat[0].length; cases[cases.length - 1] = false;
        continue;
      }
      if (c === '\\') {
        const nl = /^\\\r?\n/.exec(s.slice(i, i + 3));
        if (nl) { i += nl[0].length; continue; }
        add(s[i + 1] ?? '\\', true, true); i += 2;
      } else if (c === "'" || (c === '$' && s[i + 1] === "'")) {
        const ansi = c === '$';
        let e = i + (ansi ? 2 : 1);
        const from = e;
        while (e < s.length && s[e] !== "'") e += ansi && s[e] === '\\' ? 2 : 1;
        if (e >= s.length) return false;
        const t = s.slice(from, e);
        add(t, !(ansi && t.includes('\\')), true); i = e + 1;
      } else if (c === '"' || (c === '$' && s[i + 1] === '"')) {
        i += c === '"' ? 1 : 2;
        add('', true, true);
        for (;;) {
          if (i >= s.length) return false;
          if (s[i] === '"') { i++; break; }
          if (s[i] === '\\') {
            const n = s[i + 1];
            if (n === '\n') i += 2; else if (n !== undefined && '$`"\\'.includes(n)) { add(n); i += 2; } else { add('\\'); i++; }
          } else if (s[i] === '$' || s[i] === '`') { if (!expand()) return false; } else add(s[i++]);
        }
      } else if (c === '$' || c === '`') { if (!expand()) return false; }
      else if (c === '#' && !word) { while (i < s.length && s[i] !== '\n') i++; }
      else if (c === '\n') {
        endCmd(); i++;
        for (const d of docs.splice(0)) {
          let body = '';
          for (;;) {
            if (i >= s.length) break;
            const e = s.indexOf('\n', i);
            let line = s.slice(i, e < 0 ? s.length : e).replace(/\r$/, '');
            i = e < 0 ? s.length : e + 1;
            if (d.tabs) line = line.replace(/^\t+/, '');
            if (line === d.end) break;
            body += `${line}\n`;
          }
          // An unquoted heredoc expands variables; read as a script again, they are still seen as variables.
          d.cmd.stdin = { t: body, ok: d.raw || !/\$[\w({]|`/.test(body) };
        }
      } else if (/\s/.test(c)) { endWord(); i++; }
      else if (c === '&' && s[i + 1] === '>') { endWord(); const ap = s[i + 2] === '>'; i += ap ? 3 : 2; redir = { kind: 'out', append: ap }; }
      else if (c === ';' && cases.length && /^;(?:;&?|&)/.test(s.slice(i, i + 3))) { i += /^;(?:;&?|&)/.exec(s.slice(i, i + 3))[0].length; endCmd(); cases[cases.length - 1] = true; }
      else if (c === '|' && s[i + 1] !== '|') { endCmd(true, '|'); i += s[i + 1] === '&' ? 2 : 1; }
      else if (c === ';' || c === '&' || c === '|') { const two = s[i + 1] === c && c !== ';'; endCmd(false, two ? c + c : c); i += two ? 2 : 1; }
      else if (c === '<' || c === '>') {
        if (s[i + 1] === '(') { i += 2; if (!nested(')')) return false; add('$_', false); continue; }
        let fd = '';
        if (word && !word.q && /^\d+$/.test(word.t)) { fd = word.t; word = null; } else endWord(); // `2>file`: the number is the stream
        const op = /^(?:<<<|<<-|<<|<>|<&|>>|>\||>&|<|>)/.exec(s.slice(i, i + 3))[0];
        i += op.length;
        redir = op === '<<' || op === '<<-' ? { kind: 'doc', tabs: op === '<<-' } : op === '<<<' ? { kind: 'str' }
          : /^>/.test(op) && op !== '>&' && (fd === '' || fd === '1') ? { kind: 'out', append: op === '>>' } : { kind: 'other' };
      } else if (c === '(') {
        // `x=(a b)` is an array, not commands; anything else in brackets runs.
        if (word && /=$/.test(word.t)) { const n = out.length; i++; if (!nested(')')) return false; out.length = n; add('$_', false); continue; }
        if (word && !words.length && /^\(\s*\)/.test(s.slice(i, i + 20))) words.fn = true;
        endCmd(false, op); i++;
        if (!nested(')', op)) return false;
      } else if (c === ')') { if (stop !== ')' || cases.length) return false; endCmd(); i++; return true; }
      else { add(c === '{' ? OPEN : c === ',' ? COMMA : c === '}' ? CLOSE : c); i++; }
    }
    endCmd();
    return !stop && !cases.length;
  }
  return parse(null) ? out : null;
}

/** cmd.exe: `^` escapes, only double quotes quote, %X% and !X! are variables, & && || | separate, brackets group. */
export function cmdCommands(src) {
  const s = String(src), out = [];
  let words = cmdOf([]), word = null, redir = null, piped = null, i = 0, quoted = false;
  const add = (t, ok = true) => { word ??= { t: '', ok: true, q: false }; word.t += t; if (!ok) word.ok = false; };
  const endWord = () => {
    if (!word) return;
    if (redir) { if (redir.out) words.to.push({ t: word.t, ok: word.ok, append: redir.append }); redir = null; } else if (words.length || (word.t = word.t.replace(/^@+/, '')) || word.q) words.push(word);
    word = null;
  };
  const endCmd = (pipe = false) => { endWord(); redir = null; if (words.length) { if (piped) words.from = piped; out.push(words); piped = pipe ? words : null; } words = cmdOf([]); };
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { quoted = false; i++; continue; }
      if (c === '\n') return null;
    } else if (words.length === 0 && !word && /^@?(?:rem(?=\s|$)|::)/i.test(s.slice(i))) { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '"') { add(''); word.q = true; quoted = true; i++; continue; }
    const v = /^(?:%~?[\w:.~$-]*[^%\s"&|<>]*%|%%?~?\w+|![\w]+!)/.exec(s.slice(i, i + 80));
    if (v && (c === '%' || c === '!')) { add(v[0], false); i += v[0].length; continue; }
    if (quoted) { add(c); i++; continue; }
    if (c === '^') { const nl = /^\^\r?\n/.exec(s.slice(i, i + 3)); if (nl) i += nl[0].length; else { add(s[i + 1] ?? ''); i += 2; } continue; }
    if (c === '\n' || c === '(' || c === ')') { endCmd(); i++; continue; }
    if (/\s/.test(c)) { endWord(); i++; continue; }
    if (c === '&' || c === '|') { const two = s[i + 1] === c; endCmd(c === '|' && !two); i += two ? 2 : 1; continue; }
    if (c === '<' || c === '>') {
      let fd = '';
      if (word && !word.q && /^\d$/.test(word.t)) { fd = word.t; word = null; } else endWord();
      const op = /^(?:>>|>&|<&|>|<)/.exec(s.slice(i, i + 2))[0];
      i += op.length; redir = { out: /^>>?$/.test(op) && (fd === '' || fd === '1'), append: op === '>>' };
      continue;
    }
    add(c); i++;
  }
  if (quoted) endWord(); // cmd closes an open quote at the end of the line
  endCmd();
  return out;
}

/** PowerShell: backtick escapes, '' and "" inside quotes, here-strings, # and <# #> comments; brackets and braces hold more
 *  commands; a comma makes a list, which a program gets as separate arguments. */
export function psCommands(src) {
  const s = String(src).replace(/\r\n/g, '\n'), out = [];
  let words = cmdOf([]), word = null, redir = null, piped = null, i = 0;
  /** Open brackets: 'a' for an array literal `@(`, which only groups arguments. */
  const open = [];
  const add = (t, ok = true, q = false) => { word ??= { t: '', ok: true, q: false }; word.t += t; if (!ok) word.ok = false; if (q) word.q = true; };
  const endWord = () => {
    if (!word) return;
    if (redir) { if (redir.out) words.to.push({ t: word.t, ok: word.ok, append: redir.append }); redir = null; } else words.push(word);
    word = null;
  };
  const endCmd = (pipe = false) => { endWord(); redir = null; if (words.length) { if (piped) words.from = piped; out.push(words); piped = pipe ? words : null; } else if (!pipe) piped = null; words = cmdOf([]); };
  const variable = () => {
    if (s[i + 1] === '(') { // $( ... ): its commands run; its value isn't known
      let d = 0, j = i + 1;
      for (; j < s.length; j++) { if (s[j] === '(') d++; else if (s[j] === ')' && --d === 0) break; }
      if (j >= s.length) return false;
      const inner = psCommands(s.slice(i + 2, j)); if (!inner) return false;
      out.push(...inner); add('$_', false); i = j + 1; return true;
    }
    const m = /^\$(?:\{[^}\n]*\}|(?:env:)?[A-Za-z_]\w*|[$?^_])/i.exec(s.slice(i, i + 120));
    if (!m) { add('$'); i++; return true; }
    add(m[0], /^\$(?:true|false|null)$/i.test(m[0])); i += m[0].length; return true;
  };
  while (i < s.length) {
    const c = s[i];
    const here = !word && /^@(['"])[ \t]*\n/.exec(s.slice(i, i + 200));
    if (here) {
      const e = s.indexOf(`\n${here[1]}@`, i + here[0].length - 1);
      if (e < 0) return null;
      const t = s.slice(i + here[0].length, Math.max(e, i + here[0].length));
      add(t, here[1] === "'" || !/\$[\w({]/.test(t), true); i = e + 3; continue;
    }
    if (c === '`') { if (s[i + 1] === '\n') { endWord(); i += 2; } else { add(s[i + 1] ?? '', true, true); i += 2; } continue; }
    if (c === "'") {
      let j = i + 1, t = '';
      for (;;) { if (j >= s.length) return null; if (s[j] === "'") { if (s[j + 1] === "'") { t += "'"; j += 2; continue; } break; } t += s[j++]; }
      add(t, true, true); i = j + 1; continue;
    }
    if (c === '"') {
      add('', true, true); i++;
      for (;;) {
        if (i >= s.length) return null;
        if (s[i] === '"') { if (s[i + 1] === '"') { add('"'); i += 2; continue; } i++; break; }
        if (s[i] === '`') { add(s[i + 1] ?? ''); i += 2; continue; }
        if (s[i] === '$') { if (!variable()) return null; continue; }
        add(s[i++]);
      }
      continue;
    }
    if (c === '<' && s[i + 1] === '#') { const e = s.indexOf('#>', i); if (e < 0) return null; i = e + 2; continue; }
    if (c === '#' && !word) { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '$') { if (!variable()) return null; continue; }
    if (c === '@' && s[i + 1] === '(' && !word) { open.push('a'); i += 2; continue; }
    if (c === '@' && !word && /^@[A-Za-z_]\w*(?![\w/-])/.test(s.slice(i, i + 60))) { const m = /^@\w+/.exec(s.slice(i, i + 60)); add(m[0], false); i += m[0].length; continue; } // splatting
    if (c === '(' || c === '{') {
      // A bracket among a command's arguments is an expression whose value isn't known; its own commands run.
      if (c === '(' && (words.length || word) && !/^(?:if|elseif|while|foreach|switch|for|until)$/i.test(words[0]?.t ?? word?.t ?? '')) {
        let d = 0, j = i;
        for (; j < s.length; j++) { if (s[j] === '(') d++; else if (s[j] === ')' && --d === 0) break; }
        if (j >= s.length) return null;
        const inner = psCommands(s.slice(i + 1, j)); if (!inner) return null;
        out.push(...inner); add('$_', false); i = j + 1; continue;
      }
      endCmd(); open.push(c); i++; continue;
    }
    if (c === ')' || c === '}') { const o = open.pop(); if (!o) return null; if (o === 'a') endWord(); else endCmd(); i++; continue; }
    if (c === '\n') { if (open.at(-1) === 'a') endWord(); else endCmd(); i++; continue; }
    if (/\s/.test(c) || c === ',') { endWord(); i++; continue; }
    if (c === '=' && words.length === 0 && word && /^\$/.test(word.t)) { endWord(); add('='); endWord(); i++; continue; }
    if (c === '&' && s[i + 1] !== '&' && !words.length && !word) { words.call = true; i++; continue; } // the call operator
    if (c === ';' || c === '&' || c === '|') { const two = c !== ';' && s[i + 1] === c; endCmd(c === '|' && !two); i += two ? 2 : 1; continue; }
    if (c === '>' || (c === '<' && !word)) {
      let fd = '';
      if (word && !word.q && /^[\d*]$/.test(word.t)) { fd = word.t; word = null; } else endWord();
      const op = /^(?:>>|>&\d|>|<)/.exec(s.slice(i, i + 3))[0];
      i += op.length;
      if (!/&/.test(op)) redir = { out: fd === '' || fd === '1' || fd === '*', append: op === '>>' };
      continue;
    }
    add(c); i++;
  }
  if (open.length) return null;
  endCmd();
  return out;
}
