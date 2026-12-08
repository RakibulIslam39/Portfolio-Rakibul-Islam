import { fetchWithTimeout, type Fetch } from './http';
import { fetchStats, type StatsEnv } from './stats';

/**
 * Everything the Activity page shows that comes from Cloudflare Web Analytics (cookie-free RUM).
 * Each part is its own GraphQL request: if Cloudflare renames a field, only that part turns into
 * null (and its message lands in `errors`), and the rest of the page keeps working.
 */
interface Activity {
  now: string;
  totals: { today: number; yesterday: number; week: number; prevWeek: number; countries: number } | null;
  /** Visits in the last 30 minutes. */
  recent: number | null;
  /** The latest page views: when, which country (ISO 3166 alpha-2) and which section of the site. */
  latest: Array<{ at: string; country: string; section: string }> | null;
  /** Visits per country this week, most first. */
  places: Array<{ country: string; visits: number }> | null;
  /** Core Web Vitals this week: 75th percentile and the share of visits Google rates "good". */
  vitals: {
    loads: number;
    lcp: { seconds: number | null; good: number | null };
    inp: { ms: number | null; good: number | null };
    cls: { score: number | null; good: number | null };
  } | null;
  /** Typical page load time by country this week. */
  world: Array<{ country: string; seconds: number; loads: number }> | null;
  /** Page views per hour over the last 24 hours, oldest first (quiet hours are 0). */
  hourly: Array<{ at: string; visits: number }> | null;
  /** This week's most-read pages, most first. */
  pages: Array<{ path: string; views: number }> | null;
  /** Page views this week by kind of device (desktop, mobile, tablet). */
  devices: Array<{ name: string; views: number }> | null;
  /** Page views this week by browser, most first. */
  browsers: Array<{ name: string; views: number }> | null;
  /** Where readers came from this week: the referring site, or "" for typed-in and bookmarked visits. */
  referrers: Array<{ host: string; views: number }> | null;
  /**
   * Server response time over the last 24 hours: how long after asking for a page its first byte
   * arrives (the browser's request phase). `typical` is the median, `slow` the 95th percentile
   * (or the 90th, if Cloudflare doesn't offer the 95th), and `hours` the median per hour.
   */
  response: { typical: number; slow: number; slowLabel: string; hours: Array<{ at: string; ms: number }> } | null;
  errors: Record<string, string>;
}

const GQL = 'https://api.cloudflare.com/client/v4/graphql';

async function gql<T>(env: StatsEnv, f: Fetch, query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await fetchWithTimeout(f, GQL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}` },
    body: JSON.stringify({ query, variables: { account: env.CF_ACCOUNT_ID, site: env.CF_SITE_TAG, ...variables } }),
  });
  if (!res.ok) throw new Error(`Cloudflare API ${res.status}`);
  const body = (await res.json()) as { data?: { viewer?: { accounts?: T[] } }; errors?: Array<{ message: string }> | null };
  if (body.errors?.length) throw new Error(body.errors[0]!.message);
  const account = body.data?.viewer?.accounts?.[0];
  if (!account) throw new Error('no account data');
  return account;
}

const wrap = (inner: string) => `query Activity($account: String!, $site: String!, $from: Time!, $to: Time!) {
  viewer { accounts(filter: { accountTag: $account }) { ${inner} } }
}`;

const by = (dim: string) =>
  wrap(`rows: rumPageloadEventsAdaptiveGroups(limit: 50, orderBy: [count_DESC], filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) {
    count
    dimensions { ${dim} }
  }`);

const QUERIES = {
  hourly: wrap(`rows: rumPageloadEventsAdaptiveGroups(limit: 48, filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) {
    count
    dimensions { datetimeHour }
  }`),
  pages: by('requestPath'),
  devices: by('deviceType'),
  browsers: by('userAgentBrowser'),
  referrers: by('refererHost'),
  responseHours: wrap(`rows: rumPerformanceEventsAdaptiveGroups(limit: 48, filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) {
    count
    dimensions { datetimeHour }
    quantiles { requestTimeP50 }
  }`),
  response95: wrap(`rows: rumPerformanceEventsAdaptiveGroups(limit: 1, filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) {
    quantiles { requestTimeP50 requestTimeP95 }
  }`),
  response90: wrap(`rows: rumPerformanceEventsAdaptiveGroups(limit: 1, filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) {
    quantiles { requestTimeP50 requestTimeP90 }
  }`),
  recent: wrap(`rows: rumPageloadEventsAdaptiveGroups(limit: 1, filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) { sum { visits } }`),
  latest: wrap(`rows: rumPageloadEventsAdaptiveGroups(limit: 6, orderBy: [datetimeMinute_DESC], filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) {
    count
    dimensions { datetimeMinute countryName requestPath }
  }`),
  places: wrap(`rows: rumPageloadEventsAdaptiveGroups(limit: 250, orderBy: [sum_visits_DESC], filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) {
    sum { visits }
    dimensions { countryName }
  }`),
  vitals: wrap(`rows: rumWebVitalsEventsAdaptiveGroups(limit: 1, filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) {
    count
    quantiles { largestContentfulPaintP75 interactionToNextPaintP75 cumulativeLayoutShiftP75 }
  }`),
  shares: wrap(`rows: rumWebVitalsEventsAdaptiveGroups(limit: 1, filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) {
    sum { lcpTotal lcpGood inpTotal inpGood clsTotal clsGood }
  }`),
  world: wrap(`rows: rumPerformanceEventsAdaptiveGroups(limit: 250, filter: { siteTag: $site, datetime_geq: $from, datetime_leq: $to }) {
    count
    dimensions { countryName }
    quantiles { pageLoadTimeP50 }
  }`),
};

/** Cloudflare reports RUM timings in microseconds; this keeps working if a field ever comes back in milliseconds. */
export const toMs = (v: number | null | undefined): number | null => (typeof v === 'number' && v >= 0 ? (v > 20_000 ? v / 1000 : v) : null);
/** Short timings (a server's response is often under 20 ms) can't be told apart by size, so they are read as microseconds, as Cloudflare documents RUM timings. */
export const usToMs = (v: number | null | undefined): number | null => (typeof v === 'number' && v >= 0 ? v / 1000 : null);

/** Which part of this site a path belongs to. */
export function section(path: string): string {
  const first = path.split('/').filter(Boolean)[0] ?? '';
  const names: Record<string, string> = { '': 'Home', about: 'About', projects: 'Projects', writing: 'Blog', certificates: 'Certificates', cv: 'CV', qa: 'QA report', activity: 'Activity', gallery: 'Gallery' };
  return names[first] ?? 'a page';
}

type Rows<T> = { rows?: T[] };

export async function fetchActivity(env: StatsEnv, now = new Date(), f: Fetch = fetch): Promise<Activity> {
  const iso = (d: Date) => d.toISOString();
  const to = iso(now);
  const week = iso(new Date(now.getTime() - 7 * 864e5));
  const errors: Record<string, string> = {};
  const safe = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (e) {
      errors[name] = (e as Error).message;
      return null;
    }
  };

  const day = iso(new Date(now.getTime() - 864e5));
  // The 24 hour slots, oldest first, each named by the start of its UTC hour.
  const slots = Array.from({ length: 24 }, (_, i) => {
    const d = new Date(now.getTime() - (23 - i) * 36e5);
    d.setUTCMinutes(0, 0, 0);
    return d.toISOString();
  });
  const hourKey = (v?: string) => (v ? new Date(v).toISOString() : '');

  type Counted = Rows<{ count?: number; dimensions?: Record<string, string> }>;
  const counted = async (q: string, dim: string) => {
    const a = await gql<Counted>(env, f, q, { from: week, to });
    const total = new Map<string, number>();
    for (const r of a.rows ?? []) {
      const k = r.dimensions?.[dim] ?? '';
      total.set(k, (total.get(k) ?? 0) + (r.count ?? 0));
    }
    return [...total].map(([name, views]) => ({ name, views })).filter((r) => r.views > 0).sort((x, y) => y.views - x.views);
  };

  const [totals, recent, latest, places, vitals, shares, world, hourly, response, pages, devices, browsers, referrers] = await Promise.all([
    safe('totals', async () => {
      const s = await fetchStats(env, now, f);
      return { today: s.today, yesterday: s.yesterday, week: s.week, prevWeek: s.prevWeek, countries: s.countries };
    }),
    safe('recent', async () => {
      const a = await gql<Rows<{ sum?: { visits?: number } }>>(env, f, QUERIES.recent, { from: iso(new Date(now.getTime() - 30 * 6e4)), to });
      return (a.rows ?? []).reduce((n, r) => n + (r.sum?.visits ?? 0), 0);
    }),
    safe('latest', async () => {
      const a = await gql<Rows<{ dimensions?: { datetimeMinute?: string; countryName?: string; requestPath?: string } }>>(env, f, QUERIES.latest, {
        from: iso(new Date(now.getTime() - 864e5)),
        to,
      });
      return (a.rows ?? []).map((r) => ({ at: r.dimensions?.datetimeMinute ?? '', country: r.dimensions?.countryName ?? '', section: section(r.dimensions?.requestPath ?? '/') }));
    }),
    safe('places', async () => {
      const a = await gql<Rows<{ sum?: { visits?: number }; dimensions?: { countryName?: string } }>>(env, f, QUERIES.places, { from: week, to });
      return (a.rows ?? []).map((r) => ({ country: r.dimensions?.countryName ?? '', visits: r.sum?.visits ?? 0 })).filter((r) => r.country && r.visits);
    }),
    safe('vitals', async () => {
      const a = await gql<Rows<{ count?: number; quantiles?: Record<string, number> }>>(env, f, QUERIES.vitals, { from: week, to });
      return a.rows?.[0] ?? null;
    }),
    safe('shares', async () => {
      const a = await gql<Rows<{ sum?: Record<string, number> }>>(env, f, QUERIES.shares, { from: week, to });
      return a.rows?.[0]?.sum ?? null;
    }),
    safe('world', async () => {
      const a = await gql<Rows<{ count?: number; dimensions?: { countryName?: string }; quantiles?: { pageLoadTimeP50?: number } }>>(env, f, QUERIES.world, { from: week, to });
      return (a.rows ?? [])
        .map((r) => ({ country: r.dimensions?.countryName ?? '', seconds: (toMs(r.quantiles?.pageLoadTimeP50) ?? 0) / 1000, loads: r.count ?? 0 }))
        .filter((r) => r.country && r.loads && r.seconds);
    }),
    safe('hourly', async () => {
      // Page views, not "visits": Cloudflare only counts a visit when someone arrives from another site.
      const a = await gql<Rows<{ count?: number; dimensions?: { datetimeHour?: string } }>>(env, f, QUERIES.hourly, { from: day, to });
      const views = new Map<string, number>();
      for (const r of a.rows ?? []) {
        const k = hourKey(r.dimensions?.datetimeHour);
        if (k) views.set(k, (views.get(k) ?? 0) + (r.count ?? 0));
      }
      return slots.map((at) => ({ at, visits: views.get(at) ?? 0 }));
    }),
    safe('response', async () => {
      type Q = Rows<{ quantiles?: Record<string, number> }>;
      // Ask for the 95th percentile; if Cloudflare doesn't know that field, fall back to the 90th.
      let label = 'Slowest 5%';
      let overall: Q;
      try {
        overall = await gql<Q>(env, f, QUERIES.response95, { from: day, to });
      } catch {
        overall = await gql<Q>(env, f, QUERIES.response90, { from: day, to });
        label = 'Slowest 10%';
      }
      const oq = overall.rows?.[0]?.quantiles ?? {};
      const typical = usToMs(oq.requestTimeP50);
      const slow = usToMs(oq.requestTimeP95 ?? oq.requestTimeP90);
      if (typical == null || slow == null) return null;
      const a = await gql<Rows<{ count?: number; dimensions?: { datetimeHour?: string }; quantiles?: { requestTimeP50?: number } }>>(env, f, QUERIES.responseHours, { from: day, to });
      const hours = (a.rows ?? [])
        .map((r) => ({ at: hourKey(r.dimensions?.datetimeHour), ms: usToMs(r.quantiles?.requestTimeP50) }))
        .filter((r): r is { at: string; ms: number } => !!r.at && r.ms != null)
        .sort((x, y) => x.at.localeCompare(y.at))
        .map((r) => ({ at: r.at, ms: Math.round(r.ms) }));
      return { typical: Math.round(typical), slow: Math.round(slow), slowLabel: label, hours };
    }),
    safe('pages', async () => (await counted(QUERIES.pages, 'requestPath')).slice(0, 6).map((r) => ({ path: r.name || '/', views: r.views }))),
    safe('devices', async () => (await counted(QUERIES.devices, 'deviceType')).filter((r) => r.name)),
    safe('browsers', async () => (await counted(QUERIES.browsers, 'userAgentBrowser')).filter((r) => r.name).slice(0, 6)),
    safe('referrers', async () =>
      (await counted(QUERIES.referrers, 'refererHost'))
        // Moving between this site's own pages isn't "coming from" anywhere.
        .filter((r) => !/(^|\.)rakibul-portfolio\.pages\.dev$/.test(r.name))
        .slice(0, 6)
        .map((r) => ({ host: r.name, views: r.views })),
    ),
  ]);

  const share = (good?: number, total?: number) => (good != null && total ? good / total : null);
  const q = vitals?.quantiles ?? {};
  const lcp = toMs(q.largestContentfulPaintP75);
  const inp = toMs(q.interactionToNextPaintP75);
  const cls = typeof q.cumulativeLayoutShiftP75 === 'number' ? q.cumulativeLayoutShiftP75 : null;

  return {
    now: to,
    totals,
    recent,
    latest,
    places,
    vitals:
      vitals || shares
        ? {
            loads: vitals?.count ?? shares?.lcpTotal ?? 0,
            lcp: { seconds: lcp == null ? null : Math.round(lcp / 10) / 100, good: share(shares?.lcpGood, shares?.lcpTotal) },
            inp: { ms: inp == null ? null : Math.round(inp), good: share(shares?.inpGood, shares?.inpTotal) },
            cls: { score: cls == null ? null : Math.round(cls * 100) / 100, good: share(shares?.clsGood, shares?.clsTotal) },
          }
        : null,
    world,
    hourly,
    response,
    pages,
    devices,
    browsers,
    referrers,
    errors,
  };
}
