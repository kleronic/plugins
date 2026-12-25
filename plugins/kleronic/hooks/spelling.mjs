// Which well-known package a name that isn't there was meant to be, or nothing. An agent installs what is said here, so a wrong answer
// is worse than none (25 Dec: `pg-client` got @mollie/api-client). Only a plain slip is answered: the same words written another way
// (hyphens, dots, `js`, their order, the scope), or one slipped key in a word that isn't a word of its own. Two names that fit as well
// as each other are no answer. Whether the answer is deprecated is asked by the caller, as it can change any day.

const words = (s) => s.trim().split(/\s+/);
/** Words that say what kind of thing a package is and not which one: sharing only these is no likeness. */
const GENERIC = new Set(words(`adapter addon agent agents ai api app apps async auth autocomplete avatar base browser button bundle cache calendar card carousel chart charts chat check
  cli client cloud code color colors command common component components config connect connector context core css dashboard data database date db dev dialog dnd dom
  driver editor email env error event events express extension fetch file files flow font fonts form forms framework generator graph grid helper helpers hook hooks html http icon icons image images
  input js json kit label language layout lib library list loader log logger logging manager map maps markdown menu message middleware mobile modal model models module monitor native navigation next
  nextjs node nodejs notification notifications nuxt oauth orm package parser payment payments pdf picker plugin plugins popover preset progress prompt provider providers proxy python
  query queue react reactjs renderer request router runner runtime schema script sdk search select server service session sheet slider slot socket source stack state storage store stream styles
  svelte switch sync system table tables tabs template test testing text theme time toast toolkit tools tooltip transform types typescript ui upload user util utilities utils validation validator vector
  video view virtual vite vue web webhook webhooks websocket worker workflow wrapper`));
/** Everyday words of package names. One of these in place of another is another package, not a slip: `expo-audit` isn't `expo-audio`. */
const WORDS = words(`access account action active activity add address admin alert align analysis analytics analyzer animate animated animation anchor answer archive args array asset assets assistant
  attach audio audit author auto backend back backup badge balance band bank bar barcode batch bean beat bench bill billing binary bind binder bit block blog blue blur board body book bookmark
  boost boot border bot bottom box brand break bridge brief bright broker brush bubble bucket buffer build builder built bulk bus business cable call camera canvas capture care cart case cash cast catalog
  category cell center chain change channel charge chef child choice chunk circle city class clean clear click clip clipboard clock clone close cluster coach coin collect collection column combo comment
  compare compiler compress compute console consent contact container content contract control convert cookie cookies copy count counter country course cover craft crash create credit cron crop cross
  crypto currency cursor custom customer cut cycle daily dark dash datetime day deal debug deck deep default delay delete delta demo depth design desk desktop detail detect device diagram dice dict diff digest
  direct directory disk display dock doc docs document domain done door dot double down download draft drag draw drawer drive drop dropdown duration dynamic edge edit effect element embed emoji empty
  encode encoder engine enter entry equal estimate evaluate exact exam example exchange exit expand export extend external extra extract eye face factory fade fail fake family fast favorite feature feed feedback field
  fill film filter final find fine finger fire first fix flag flash flat flex flip float floor fold folder follow food foot force fork format forward frame free fresh front frontend full function
  fuse game gate gateway gauge gen generate geo gesture get gift git glass global goal gold good grab gradient grant graphic graphics green group guard guide hand handle handler hard hash head header health
  heart heat height help hero hide high highlight history hold home host hot hour house hover human idea idle import inbox index info infinite inline inner insert inside insight install instant integration intent
  interface internal interval intl invite invoice item job join joint journal jump keep key keyboard kind label lamp land lane large last latest launch layer lazy lead leaf learn left legal lens lesson level light
  limit limiter line link links lint linter live load loading local locale location lock login logo long look loop low machine magic mail mailer main maker mark marker market mask master match math matrix
  meta meter metric metrics micro mid migrate migration mind mini minute mint mirror mix mock mode modern moment money month mood motion mount mouse move multi music mute name near nest net network new news night noise
  note notes notice notify now number object offer offline off old online only open optimize optimizer option order origin out outline output overlay owner pack packet page paginate pagination paint pair palette panda pane panel paper
  parallel param parent park parse part party pass password past patch path pattern pause pay peer pen people perf permission permissions person phone photo pick pin pipe pipeline pixel place plan planner play player plot
  point policy poll poller pool pop popup port portal post power preview price pricing prime print printer prism privacy private process product profile program project promise proof protect protocol public publish pull pulse
  purchase purchases push qr quality quick quiz quote rate rating rating ratings raw reach read reader real realtime record recorder recovery red reduce ref refresh region register registry relay release reload remote remove render reorder repeat replay report
  repo reset resize resolve resource response rest result retry return review reward rich right ring risk road robot role roll room root rotate round route routes row rule rules run safe sale sample sandbox save scale scan
  scanner scene schedule scheduler scope score scrape scraper screen scroll season seat secret secure security seed segment self send sender sentence sentiment sequence serial serve set setting settings setup shade shadow shake shape share sharing
  sharp shell shield shift ship shipping shop short show side sign signal signature simple simulator single site size skeleton skill skin slack slice slide small smart smooth snap snippet social soft solid solo sort sound space spark spec speech speed
  spell spin spinner split sport spot spring sql ssr stable staff stage star start stat static stats status step sticky stock stop stories story strategy stress strict string strip studio style sub submit subscribe subscription
  suggest suite summary super support surface survey swipe symbol tab tag tags tail take talk target task tasks tax team tech telemetry term terminal terms thread threads thumb ticket tile tiles timeline timer timezone tiny tip title
  today todo token tokens tool top topic total touch tour trace tracer track tracker tracking trade train transfer transition translate translation transport travel tray tree trend trigger true trust tune turbo turn tutorial twin type ultra
  under undo unified unit universal unlock update updater uploader usage use valid value values variant vault verify version vertical view viewer visible vision visit visual voice vote wait wake walk wall wallet warm watch
  watcher wave weather week weight wheel wide widget window wire wizard word words work world wrap write writer yaml year zero zip zone zoom claude gemini gpt llm rag mcp lora bert whisper mistral cohere groq ollama azure aws gcp`);

const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
/** Two keys that touch on the keyboard. */
const near = (a, b) => {
  const at = (c) => { const r = ROWS.findIndex((x) => x.includes(c)); return r < 0 ? null : [r, ROWS[r].indexOf(c) + r * 0.5]; }, x = at(a), y = at(b);
  return !!x && !!y && Math.abs(x[0] - y[0]) <= 1 && Math.abs(x[1] - y[1]) <= 1;
};
const VOWEL = /[aeiouy]/, digit = /\d/;
/** Whether `a` is `b` with one key slipped: 'swap' (two letters changed places), 'drop', 'double' (or a neighbour key hit too), 'key' (a
 *  neighbour key instead, or, in a longer word, one vowel for another), 's' (a plural); null for anything else. */
function slip(a, b) {
  if (a === b || a[0] !== b[0] || Math.abs(a.length - b.length) > 1 || Math.max(a.length, b.length) < 5 || a.length < 4) return null;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return digit.test(a[i] + b[i]) ? null : near(a[i], b[i]) || (a.length >= 7 && VOWEL.test(a[i]) && VOWEL.test(b[i])) ? 'key' : null;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2) && !digit.test(a[i] + b[i]) ? 'swap' : null;
  }
  const short = a.length < b.length ? a : b, long = short === a ? b : a;
  if (short.slice(i) !== long.slice(i + 1)) return null;
  const c = long[i], last = i === short.length;
  // A number at the end left off (beautifulsoup) is a slip; one put on, or one inside, is another package.
  if (digit.test(c)) return last && short === a && !digit.test(short.at(-1)) ? 'drop' : null;
  if (c === 's' && last) return 's';
  if (short === a) return 'drop';
  return long[i - 1] === c || (!last && (near(c, long[i - 1]) || near(c, long[i + 1]) || short.length >= 8)) ? 'double' : null;
}

const split = (name) => { const m = /^@([^/]+)\/(.+)$/.exec(name); return m ? [m[1], m[2]] : ['', name]; };
const parts = (s) => s.toLowerCase().split(/[-._~/@]+/).filter(Boolean);
const flat = (s) => parts(s).join('');
/** Without `js` at either end: `nextjs`, `next-js`, `next.js` and `next` are one name. */
const noJs = (s) => flat(s).replace(/^js(?=.{3})|(?<=.{3})js$/, '');
const sameWords = (a, b) => a.length > 1 && a.length === b.length && [...a].sort().join(' ') === [...b].sort().join(' ');

/** What is known about a list of names, worked out once: each one's scope, name and words, every word any of them holds. */
function study(names, found) {
  const known = new Set(names), all = [...new Set([...names, ...found])].map((n) => { const [scope, bare] = split(n); return { n, scope, bare, known: known.has(n), w: parts(bare), flat: flat(bare), noJs: noJs(bare), whole: parts(n) }; });
  const real = new Set([...GENERIC, ...WORDS]), scopes = new Set(), bares = new Map();
  for (const x of all) { for (const w of x.whole) real.add(w); real.add(x.flat); if (x.scope) scopes.add(x.scope); bares.set(x.bare, (bares.get(x.bare) ?? 0) + 1); }
  return { all, real, scopes, bares, singles: new Set(all.filter((x) => !x.scope && x.w.length === 1).map((x) => x.flat)) };
}
/** Whether `b`'s name can stand for it without its scope: only one package has it, and it says which one that is (`supabase-js`,
 *  `flash-list`), not only what kind (`react-dialog`) or what other package it goes with (`zod-validator`). */
const distinctive = (x, k) => k.bares.get(x.bare) === 1 && (x.w.includes(flat(x.scope)) || flat(x.scope).endsWith(x.flat) && x.w.length > 1 || (x.known && x.w.length > 1 && x.w.some((w) => w.length > 3 && !GENERIC.has(w) && !k.singles.has(w))));

/** How `name` could be a slip of `x`: 0 the same letters with hyphens, dots or the scope written another way, 0.5 the same but for `js` or the order of the words, 1 one slipped key, 2 two of them in a long name; null when it isn't. */
function likeness(g, x, k) {
  const same = (gw, gf, gj, xw, xf, xj) => (gf === xf ? 0 : (gj === xj && xj.length >= 3) || sameWords(gw, xw) ? 0.5 : null);
  const joined = x.scope ? { w: x.whole, flat: flat(x.n), noJs: noJs(x.n.slice(1)) } : null;
  const plain = g.scope === x.scope ? same(g.w, g.flat, g.noJs, x.w, x.flat, x.noJs) : x.scope && !g.scope ? same(g.w, g.flat, g.flat, joined.w, joined.flat, joined.flat) : null;
  if (plain !== null) return plain;
  if (x.scope && !g.scope) {
    if ((g.flat === x.flat && distinctive(x, k)) || (g.flat === flat(x.scope) && x.w.length > 1 && flat(x.scope).endsWith(x.flat))) return 0;
  }
  if (g.scope && g.scope !== x.scope) {
    // The right name behind a scope it never had: the package's own name twice (@axios/axios), or another well-known maker's.
    if (g.flat === x.flat && ((!x.scope && flat(g.scope) === x.flat) || (k.scopes.has(g.scope) && g.scope !== 'types' && distinctive({ ...x, scope: x.scope || '-' }, k)))) return 0.5;
  }
  // The scope said twice: @clerk/clerk-nextjs.
  if (g.scope && g.scope === x.scope && g.w.length > 1 && g.w[0] === flat(g.scope) && g.w.slice(1).join('') === x.flat) return 0;
  const one = (gw, gf, xw, xf) => {
    const kind = slip(gf, xf);
    if (!kind) return false;
    // The word the slip is in must be no word of its own, or the name is another package's. A plural is always a word.
    if (kind === 's') return true;
    const odd = gw.filter((w) => !xw.includes(w));
    return odd.some((w) => !k.real.has(w)) && !odd.some((w) => k.real.has(w) && gw.length === xw.length);
  };
  const two = (gw, xw) => {
    if (gw.length !== xw.length || xw.join('').length < 12) return false;
    const off = gw.map((w, i) => [w, xw[i]]).filter(([a, b]) => a !== b);
    return off.length === 2 && off.every(([a, b]) => { const s = slip(a, b); return s && (s === 's' || !k.real.has(a)); });
  };
  if (g.scope === x.scope) { if (one(g.w, g.flat, x.w, x.flat)) return 1; if (two(g.w, x.w)) return 2; }
  if (g.scope && x.scope && g.scope !== x.scope && !k.scopes.has(g.scope)) { const s = slip(flat(g.scope), flat(x.scope)); if (s && !k.real.has(flat(g.scope))) { if (g.flat === x.flat) return 1; if (one(g.w, g.flat, x.w, x.flat)) return 2; } }
  if (x.scope && !g.scope) {
    if (one(g.w, g.flat, joined.w, joined.flat) || (distinctive(x, k) && one(g.w, g.flat, x.w, x.flat)) || (x.w.length > 1 && flat(x.scope).endsWith(x.flat) && one(g.w, g.flat, parts(x.scope), flat(x.scope)))) return 1;
    if (two(g.w, joined.w)) return 2;
  }
  return null;
}

/** The names in `names` (the well-known ones) and `found` (well-used ones from a search) that `name` is plainly a slip of, all of them equally close: one is the answer, more than one is none, once
 *  the caller has put aside those that are deprecated. */
export function slipsOf(name, names, found = []) {
  if (typeof name !== 'string' || name.length > 100) return [];
  const k = study(names, found), [scope, bare] = split(name), g = { n: name, scope, bare, w: parts(bare), flat: flat(bare), noJs: noJs(bare) };
  if (g.flat.length < 3) return [];
  let best = 3, out = [];
  for (const x of k.all) {
    if (x.n === name) continue;
    const d = likeness(g, x, k);
    if (d === null || d > best) continue;
    if (d < best) { best = d; out = []; }
    out.push(x.n);
  }
  return out;
}
