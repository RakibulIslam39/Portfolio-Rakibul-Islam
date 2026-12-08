/**
 * The Activity page: live numbers from /api/activity, this build's facts from /activity/build.json,
 * your own visit timing from the browser, and a dotted globe drawn on a canvas.
 * Every part fills in on its own; anything missing stays as "–".
 */
import { getJSON, relativeTime } from './live';
import { showVisit } from './visit';

interface Activity {
  now: string;
  totals: { today: number; yesterday: number; week: number; prevWeek: number; countries: number } | null;
  recent: number | null;
  latest: Array<{ at: string; country: string; section: string }> | null;
  places: Array<{ country: string; visits: number }> | null;
  vitals: {
    loads: number;
    lcp: { seconds: number | null; good: number | null };
    inp: { ms: number | null; good: number | null };
    cls: { score: number | null; good: number | null };
  } | null;
  world: Array<{ country: string; seconds: number; loads: number }> | null;
  hourly?: Array<{ at: string; visits: number }> | null;
  response?: { typical: number; slow: number; slowLabel: string; hours: Array<{ at: string; ms: number }> } | null;
  pages?: Array<{ path: string; views: number }> | null;
  devices?: Array<{ name: string; views: number }> | null;
  browsers?: Array<{ name: string; views: number }> | null;
  referrers?: Array<{ host: string; views: number }> | null;
}
interface Build {
  commit: string | null;
  at: string | null;
  message: string | null;
  homepage: { bytes: number; files: number } | null;
  repo: { commits: number; days: number; firstCommit: string | null; linesAdded: number; linesRemoved: number; files: number; commitsPerDay: Record<string, number> } | null;
}
interface Geo {
  dots: [number, number][];
  places: Record<string, { c: [number, number]; k: string | null }>;
}

const fmt = new Intl.NumberFormat('en');
const regionName = (() => {
  try {
    const d = new Intl.DisplayNames(['en'], { type: 'region' });
    return (code: string) => {
      try {
        return d.of(code) ?? code;
      } catch {
        return code;
      }
    };
  } catch {
    return (code: string) => code;
  }
})();
const flag = (code: string) => (/^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '🌐');
const $ = <T extends Element = HTMLElement>(root: ParentNode, sel: string) => root.querySelector<T>(sel);

function renderLive(root: HTMLElement, a: Activity) {
  if (a.recent != null) $(root, '[data-recent]')!.textContent = fmt.format(a.recent);
  if (a.totals) {
    const t = a.totals;
    $(root, '[data-total="today"]')!.textContent = fmt.format(t.today);
    $(root, '[data-total="week"]')!.textContent = fmt.format(t.week);
    $(root, '[data-total="countries"]')!.textContent = fmt.format(t.countries);
    const change = (key: string, now: number, before: number) => {
      const el = $(root, `[data-change="${key}"]`)!;
      if (!before) {
        el.textContent = now ? 'New' : '';
        el.dataset.trend = now ? 'up' : 'flat';
        return;
      }
      const pct = Math.round(((now - before) / before) * 100);
      el.textContent = `${pct > 0 ? '+' : ''}${pct}%`;
      el.dataset.trend = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
    };
    change('today', t.today, t.yesterday);
    change('week', t.week, t.prevWeek);
  }
  renderFeed(root, a.latest ?? []);
  if (a.hourly) renderHours(root, a.hourly);
}

/** The latest visits. On a refresh, visits that weren't there before slide in; times stay current. */
const seen = new Set<string>();
let feedTimer = 0;
function renderFeed(root: HTMLElement, latest: NonNullable<Activity['latest']>) {
  const feed = $(root, '[data-feed]')!;
  const first = seen.size === 0;
  const items = latest.slice(0, 5);
  const draw = () =>
    feed.replaceChildren(
      ...items.map((v) => {
        const key = `${v.at}|${v.country}|${v.section}`;
        const li = document.createElement('li');
        if (!first && !seen.has(key)) li.classList.add('is-new');
        const name = document.createElement('strong');
        name.textContent = regionName(v.country);
        const when = document.createElement('time');
        when.dateTime = v.at;
        when.textContent = relativeTime(v.at);
        li.append(`${flag(v.country)} `, name, ` opened ${v.section} · `, when);
        return li;
      }),
    );
  draw();
  items.forEach((v) => seen.add(`${v.at}|${v.country}|${v.section}`));
  window.clearInterval(feedTimer);
  feedTimer = window.setInterval(() => {
    feed.querySelectorAll('time').forEach((t) => (t.textContent = relativeTime(t.dateTime)));
  }, 60_000);
}

/** Visits per hour for the last 24 hours, as 24 small bars. */
function renderHours(root: HTMLElement, hours: NonNullable<Activity['hourly']>) {
  const box = $(root, '[data-hours]');
  if (!box) return;
  const max = Math.max(1, ...hours.map((h) => h.visits));
  const bars = Array.from(box.children) as HTMLElement[];
  hours.slice(-24).forEach((h, i) => {
    const bar = bars[i];
    if (!bar) return;
    bar.style.setProperty('--h', `${Math.max(6, (h.visits / max) * 100)}%`);
    bar.title = `${h.visits} page view${h.visits === 1 ? '' : 's'}, ${new Date(h.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
  });
  const total = hours.reduce((n, h) => n + h.visits, 0);
  const busiest = hours.reduce((b, h) => (h.visits > b.visits ? h : b), hours[0]!);
  box.setAttribute(
    'aria-label',
    `Page views per hour over the last 24 hours: ${total} in all, the busiest hour had ${busiest.visits}`,
  );
}

/** One row of a ranked list: a label (with an optional badge and note), a bar and a count. */
function rankRow(label: string, value: number, max: number, opts: { badge?: string; note?: string } = {}) {
  const li = document.createElement('li');
  const name = document.createElement('span');
  if (opts.badge) {
    const b = document.createElement('span');
    b.className = 'ac-badge';
    b.setAttribute('aria-hidden', 'true');
    b.textContent = opts.badge;
    name.append(b);
  }
  const text = document.createElement('span');
  text.textContent = label;
  if (opts.note) {
    const small = document.createElement('small');
    small.textContent = opts.note;
    text.append(small);
  }
  name.append(text);
  const track = document.createElement('i');
  const bar = document.createElement('b');
  bar.style.width = `${Math.max(4, (value / Math.max(1, max)) * 100)}%`;
  track.append(bar);
  const n = document.createElement('em');
  n.textContent = fmt.format(value);
  li.append(name, track, n);
  return li;
}

/** Phones or computers: the device split as one bar, then the top browsers. */
function renderDevices(root: HTMLElement, devices: NonNullable<Activity['devices']>, browsers: Activity['browsers']) {
  const card = $(root, '[data-devices]');
  if (!card || !devices.length) return;
  const total = devices.reduce((n, d) => n + d.views, 0);
  const label = (n: string) => ({ desktop: 'Computers', mobile: 'Phones', tablet: 'Tablets' })[n.toLowerCase()] ?? n;
  const top = devices.slice(0, 3);
  const parts = Array.from($(card, '[data-split]')!.children) as HTMLElement[];
  parts.forEach((el, i) => el.style.setProperty('--w', String(top[i]?.views ?? 0)));
  const pct = (v: number) => `${Math.round((v / total) * 100)}%`;
  $(card, '[data-legend]')!.replaceChildren(
    ...top.map((d) => {
      const li = document.createElement('li');
      const dot = document.createElement('i');
      const b = document.createElement('strong');
      b.textContent = pct(d.views);
      li.append(dot, b, ` ${label(d.name)}`);
      return li;
    }),
  );
  $(card, '[data-split]')!.setAttribute('aria-label', `Page views this week: ${top.map((d) => `${pct(d.views)} ${label(d.name)}`).join(', ')}`);
  // Cloudflare's names, as people say them: "ChromeDerivative" is Brave, Opera, Arc and the like.
  const browserName = (n: string) =>
    ({ ChromeDerivative: 'Chromium', MobileSafari: 'Safari (iPhone)', SamsungBrowser: 'Samsung Internet', EdgeChromium: 'Edge' })[n] ??
    n.replace(/([a-z])([A-Z])/g, '$1 $2');
  const list = (browsers ?? []).map((b) => ({ ...b, name: browserName(b.name) }));
  const most = Math.max(1, ...list.map((b) => b.views));
  $(card, '[data-browsers]')!.replaceChildren(...list.slice(0, 6).map((b) => rankRow(b.name, b.views, most)));
  $(card, '[data-empty]')!.hidden = true;
}

/** Most read: this week's top pages, named by their title. */
function renderPages(root: HTMLElement, pages: NonNullable<Activity['pages']>) {
  const card = $(root, '[data-pages]');
  if (!card || !pages.length) return;
  let titles: Record<string, string> = {};
  try {
    titles = JSON.parse(card.dataset.titles ?? '{}') as Record<string, string>;
  } catch {
    /* fall back to the paths */
  }
  const norm = (p: string) => (p.endsWith('/') ? p : `${p}/`);
  const most = Math.max(...pages.map((p) => p.views));
  $(card, '[data-rank]')!.replaceChildren(...pages.slice(0, 6).map((p, i) => rankRow(titles[norm(p.path)] ?? p.path, p.views, most, { badge: String(i + 1), note: norm(p.path) })));
  $(card, '[data-empty]')!.hidden = true;
}

/** Where readers come from: referring sites, and typed-in or bookmarked visits. */
function renderReferrers(root: HTMLElement, refs: NonNullable<Activity['referrers']>) {
  const card = $(root, '[data-refs]');
  if (!card || !refs.length) return;
  const most = Math.max(...refs.map((r) => r.views));
  const nice = (h: string) => h.replace(/^www\./, '');
  $(card, '[data-rank]')!.replaceChildren(
    ...refs.map((r) =>
      r.host
        ? rankRow(nice(r.host), r.views, most, { badge: nice(r.host)[0]!.toUpperCase() })
        : rankRow('Direct', r.views, most, { badge: '↗', note: 'Typed in, bookmarked or shared in an app' }),
    ),
  );
  $(card, '[data-empty]')!.hidden = true;
}

/**
 * A smooth line through points that never overshoots them (monotone cubic, as d3's curveMonotoneX):
 * between two points it stays within their heights, and it never curls back in x.
 */
export function monotonePath(pts: ReadonlyArray<readonly [number, number]>): string {
  const n = pts.length;
  if (!n) return '';
  const f = (v: number) => v.toFixed(1);
  if (n === 1) return `M${f(pts[0]![0])} ${f(pts[0]![1])}`;
  const dx = pts.slice(1).map((p, i) => p[0] - pts[i]![0]);
  const sl = pts.slice(1).map((p, i) => (dx[i]! ? (p[1] - pts[i]![1]) / dx[i]! : 0));
  const m = pts.map((_, i) => {
    if (i === 0) return sl[0]!;
    if (i === n - 1) return sl[n - 2]!;
    const a = sl[i - 1]!;
    const b = sl[i]!;
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  let d = `M${f(pts[0]![0])} ${f(pts[0]![1])}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i]!;
    const [x1, y1] = pts[i + 1]!;
    const h = dx[i]! / 3;
    d += ` C${f(x0 + h)} ${f(y0 + m[i]! * h)} ${f(x1 - h)} ${f(y1 - m[i + 1]! * h)} ${f(x1)} ${f(y1)}`;
  }
  return d;
}

/** Response time · 24 hours: a smooth line of the typical (median) time per hour. */
function renderResponse(root: HTMLElement, r: NonNullable<Activity['response']>, now: string) {
  const card = $(root, '[data-resp]');
  if (!card) return;
  $(card, '[data-resp-typical]')!.textContent = fmt.format(r.typical);
  $(card, '[data-resp-slow]')!.textContent = `${fmt.format(r.slow)} ms`;
  $(card, '[data-resp-slow-label]')!.textContent = r.slowLabel;
  const pts = r.hours;
  if (pts.length < 1) return;
  const W = 600;
  const H = 160;
  const pad = 10;
  const max = Math.max(...pts.map((p) => p.ms)) * 1.15;
  // From zero, so a small change looks small.
  const min = 0;
  // Place each hour on the full 24-hour window, so a quiet night shows as a gap in time, not a stretch.
  const end = Date.parse(now) || Date.now();
  const t0 = end - 864e5;
  const span = 864e5;
  // Each hour sits at its start, so the current hour is never past "Now".
  const xy = pts.map((p) => [Math.min(W, Math.max(0, ((Date.parse(p.at) - t0) / span) * W)), pad + (1 - (p.ms - min) / Math.max(1, max - min)) * (H - pad * 2)] as const);
  const d = monotonePath(xy);
  $(card, '[data-resp-line]')!.setAttribute('d', d);
  const [x0] = xy[0]!;
  const [x1] = xy.at(-1)!;
  $(card, '[data-resp-area]')!.setAttribute('d', `${d} L${x1.toFixed(1)} ${H} L${x0.toFixed(1)} ${H} Z`);
  // Dots sit in HTML over the stretched SVG, so they stay round at any width.
  const dots = $(card, '[data-resp-dots]')!;
  const chart = $(card, '[data-resp-chart]')!;
  dots.replaceChildren(
    ...xy.map(([x, y], i) => {
      const dot = document.createElement('span');
      if (i === xy.length - 1) dot.className = 'is-now';
      dot.style.left = `${(x / W) * 100}%`;
      dot.style.top = `${(y / H) * 100}%`;
      return dot;
    }),
  );
  chart.setAttribute(
    'aria-label',
    `Typical response time per hour over the last 24 hours, from ${fmt.format(Math.min(...pts.map((p) => p.ms)))} to ${fmt.format(Math.max(...pts.map((p) => p.ms)))} ms; ${fmt.format(r.typical)} ms overall`,
  );
}

function renderVitals(root: HTMLElement, v: NonNullable<Activity['vitals']>) {
  const set = (key: string, text: string | null, good: number | null) => {
    if (text) $(root, `[data-vital="${key}"]`)!.textContent = text;
    const ring = $<SVGCircleElement>(root, `[data-ring="${key}"]`);
    if (ring && good != null) {
      const c = Number(ring.dataset.c);
      ring.setAttribute('stroke-dasharray', `${(Math.max(0, Math.min(1, good)) * c).toFixed(1)} ${c}`);
    }
  };
  set('lcp', v.lcp.seconds != null ? `${v.lcp.seconds.toFixed(1)} s` : null, v.lcp.good);
  set('inp', v.inp.ms != null ? `${v.inp.ms} ms` : null, v.inp.good);
  set('cls', v.cls.score != null ? v.cls.score.toFixed(2) : null, v.cls.good);
  const shares = [v.lcp.good, v.inp.good, v.cls.good].map((g) => (g == null ? '?' : `${Math.round(g * 100)}%`));
  $(root, '[data-rings]')!.setAttribute('aria-label', `Visits rated good this week: loading ${shares[0]}, responding ${shares[1]}, staying put ${shares[2]}`);
}

function renderWorld(root: HTMLElement, rows: NonNullable<Activity['world']>, geo: Geo | null) {
  if (!geo) return;
  const by: Record<string, { t: number; n: number }> = {};
  for (const r of rows) {
    const k = geo.places[r.country]?.k;
    if (!k) continue;
    by[k] ??= { t: 0, n: 0 };
    by[k].t += r.seconds * r.loads;
    by[k].n += r.loads;
  }
  const max = Math.max(1, ...Object.values(by).map((v) => v.t / v.n));
  const list = root.querySelector<HTMLElement>('[data-regions]');
  const items = Array.from(root.querySelectorAll<HTMLElement>('[data-region]'));
  items.forEach((li) => {
    const v = by[li.dataset.region!];
    if (!v) return;
    const s = v.t / v.n;
    li.dataset.s = String(s);
    li.querySelector('em')!.textContent = `${s.toFixed(1)} s`;
    li.querySelector<HTMLElement>('b')!.style.width = `${Math.max(4, (s / max) * 100)}%`;
  });
  // Fastest first; continents with no visits yet stay at the bottom.
  const speed = (li: HTMLElement) => (li.dataset.s ? Number(li.dataset.s) : Infinity);
  list?.append(...items.sort((x, y) => speed(x) - speed(y)));
}

function renderBuild(root: HTMLElement, b: Build) {
  if (b.at) {
    const at = Date.parse(b.at);
    const ago = $(root, '[data-ago]')!;
    const tick = () => {
      let s = Math.max(0, Math.floor((Date.now() - at) / 1000));
      const d = Math.floor(s / 86400);
      s -= d * 86400;
      const h = Math.floor(s / 3600);
      s -= h * 3600;
      const m = Math.floor(s / 60);
      s -= m * 60;
      const p = (n: number) => String(n).padStart(2, '0');
      ago.textContent = `${d ? `${d}d ` : ''}${p(h)}h ${p(m)}m ${p(s)}s`;
    };
    tick();
    window.setInterval(tick, 1000);
  }
  if (b.message) $(root, '[data-commit]')!.textContent = `Latest change: “${b.message}”${b.commit ? ` (${b.commit})` : ''}`;
  if (b.homepage) $(root, '[data-weight]')!.textContent = `${Math.round(b.homepage.bytes / 1024)} KB`;
  const r = b.repo;
  if (!r) return;
  (['linesAdded', 'commits', 'days', 'linesRemoved', 'files'] as const).forEach((k) => {
    $(root, `[data-repo="${k}"]`)!.textContent = fmt.format(r[k]);
  });
  if (r.firstCommit) {
    const since = new Date(`${r.firstCommit}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    $(root, '[data-since]')!.textContent = `Counted from the site's git history, from the first commit on ${since} to this deploy.`;
  }
  // One bar per day from the first commit to today, empty days included.
  const days = $(root, '[data-days]')!;
  const first = r.firstCommit ? Date.parse(`${r.firstCommit}T00:00:00Z`) : null;
  if (first == null) return;
  const last = Math.max(Date.parse(`${Object.keys(r.commitsPerDay).sort().at(-1)}T00:00:00Z`), first);
  const max = Math.max(1, ...Object.values(r.commitsPerDay));
  const bars: HTMLElement[] = [];
  for (let t = first; t <= last && bars.length < 400; t += 864e5) {
    const key = new Date(t).toISOString().slice(0, 10);
    const n = r.commitsPerDay[key] ?? 0;
    const i = document.createElement('i');
    i.title = `${key}: ${n} commit${n === 1 ? '' : 's'}`;
    if (!n) i.dataset.zero = '';
    i.style.height = `${(n / max) * 100}%`;
    bars.push(i);
  }
  days.replaceChildren(...bars);
  days.setAttribute('aria-label', `Commits per day, ${bars.length} days, busiest day ${max} commits`);
}

/** A slowly turning dotted globe. Countries with visits this week glow; their size follows the visits. */
function globe(canvas: HTMLCanvasElement, geo: Geo, places: Activity['places'], latest: string | null = null) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const size = canvas.clientWidth || 520;
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  ctx.scale(dpr, dpr);
  const R = size / 2 - 4;
  const cx = size / 2;
  const cy = size / 2;
  const rad = Math.PI / 180;
  const tilt = 18 * rad;
  const hits = (places ?? [])
    .map((p) => ({ ...p, c: geo.places[p.country]?.c }))
    .filter((p): p is { country: string; visits: number; c: [number, number] } => !!p.c);
  const most = Math.max(1, ...hits.map((h) => h.visits));
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Start facing the busiest country (Bangladesh until there is data).
  let spin = -((hits[0]?.c[0] ?? 90) * rad);

  const project = (lon: number, lat: number) => {
    const l = lon * rad + spin;
    const p = lat * rad;
    const x = Math.cos(p) * Math.sin(l);
    const y0 = Math.sin(p);
    const z0 = Math.cos(p) * Math.cos(l);
    const y = y0 * Math.cos(tilt) - z0 * Math.sin(tilt);
    const z = y0 * Math.sin(tilt) + z0 * Math.cos(tilt);
    return { x: cx + x * R, y: cy - y * R, z };
  };

  // Drag (or swipe sideways) to turn the globe; it carries on turning slowly when let go.
  let drag: { x: number; spin: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, spin };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    spin = drag.spin + ((e.clientX - drag.x) / R) * 1.2;
    if (reduce) draw(0);
  });
  const end = () => (drag = null);
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  const ping = latest ? geo.places[latest]?.c : undefined;

  const draw = (t: number) => {
    const dark = document.documentElement.dataset.theme !== 'light';
    ctx.clearRect(0, 0, size, size);
    const g = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.3, R * 0.1, cx, cy, R);
    g.addColorStop(0, dark ? 'rgba(80,110,160,0.16)' : 'rgba(60,90,140,0.10)');
    g.addColorStop(1, dark ? 'rgba(20,24,40,0.05)' : 'rgba(200,210,230,0.05)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = dark ? 'rgba(220,230,255,0.55)' : 'rgba(40,50,80,0.45)';
    for (const [lon, lat] of geo.dots) {
      const p = project(lon, lat);
      if (p.z <= 0) continue;
      ctx.globalAlpha = 0.25 + p.z * 0.75;
      ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
    }
    ctx.globalAlpha = 1;
    for (const h of hits) {
      const p = project(h.c[0], h.c[1]);
      if (p.z <= 0.05) continue;
      const r = 3 + Math.sqrt(h.visits / most) * 7;
      const pulse = reduce ? 0 : (Math.sin(t / 600 + h.c[0]) + 1) / 2;
      ctx.fillStyle = `rgba(47,208,138,${0.18 + pulse * 0.15})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * (1.8 + pulse * 0.6), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2fd08a';
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
    // The most recent visit sends out a ring every two seconds.
    if (ping) {
      const p = project(ping[0], ping[1]);
      if (p.z > 0.05) {
        const k = reduce ? 0.5 : (t % 2000) / 2000;
        ctx.strokeStyle = `rgba(255,255,255,${0.9 * (1 - k)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 6 + k * 22, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  };

  let raf = 0;
  let last = 0;
  const loop = (t: number) => {
    if (last && !drag) spin += ((t - last) / 1000) * 0.08;
    last = t;
    draw(t);
    raf = requestAnimationFrame(loop);
  };
  if (reduce) {
    draw(0);
    return;
  }
  // Only animate while the globe is on screen.
  new IntersectionObserver(([e]) => {
    if (e?.isIntersecting) {
      last = 0;
      raf = requestAnimationFrame(loop);
    } else cancelAnimationFrame(raf);
  }).observe(canvas);
  draw(0);
}

export function initActivity(): void {
  const root = document.querySelector<HTMLElement>('[data-activity]');
  if (!root) return;
  showVisit($(root, '[data-visit]'), (city) => `to reach you, from Cloudflare in ${city}`);

  void getJSON<Build>('/activity/build.json').then((b) => {
    if (b) renderBuild(root, b);
    root.querySelectorAll<HTMLElement>('[data-build]').forEach((el) => {
      delete el.dataset.loading;
      el.removeAttribute('aria-busy');
    });
  });

  const geoP = getJSON<Geo>('/activity/geo.json', 8000);
  const load = async () => {
    const a = await getJSON<Activity>('/api/activity', 8000);
    root.dataset.state = a ? 'ready' : 'off';
    delete root.dataset.loading;
    root.removeAttribute('aria-busy');
    $(root, '[data-off]')!.hidden = !!a;
    if (!a) return null;
    renderLive(root, a);
    if (a.vitals) renderVitals(root, a.vitals);
    if (a.response) renderResponse(root, a.response, a.now);
    if (a.devices) renderDevices(root, a.devices, a.browsers ?? null);
    if (a.pages) renderPages(root, a.pages);
    if (a.referrers) renderReferrers(root, a.referrers);
    const geo = await geoP;
    if (a.world) renderWorld(root, a.world, geo);
    return { a, geo };
  };
  void load().then(async (res) => {
    const geo = res?.geo ?? (await geoP);
    const canvas = $<HTMLCanvasElement>(root, '[data-globe]');
    if (geo && canvas) globe(canvas, geo, res?.a.places ?? null, res?.a.latest?.[0]?.country ?? null);
  });
  // Refresh the live numbers every five minutes while the page is open.
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void load();
  }, 300_000);
}
