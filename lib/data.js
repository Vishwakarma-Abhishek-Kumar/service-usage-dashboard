'use strict';
// All data handling lives here as pure functions, so the server stays thin
// and every rule below is covered by test/data.test.js.

const fs = require('fs');
const path = require('path');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC = ['requests', 'errors', 'p95_ms', 'cost_usd'];

function loadRaw(file = path.join(__dirname, '..', 'data', 'service-usage.json')) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const median = (xs) => {
  const v = xs.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

const sameValues = (a, b) =>
  a.region === b.region && NUMERIC.every((k) => a[k] === b[k]);

// Turn the raw file into trustworthy rows plus a list of every change made.
// Rules, in order:
//  1. Rows with an unusable date, service, requests or errors are quarantined.
//  2. Service names are trimmed and lower-cased.
//  3. An exact repeat of a (date, service) row is dropped.
//  4. A row whose name only matched after normalising AND collides with a
//     different row for that service/day is treated as mislabelled: it is
//     reassigned to the same-region service that is missing that day and whose
//     typical volume and latency it matches (within 2x). Otherwise quarantined.
//  5. Missing p95 stays null (excluded from latency averages, not zero).
//  6. Negative cost becomes null (excluded from spend; we can't tell a sign
//     flip from a refund).
//  7. Rows are sorted by date then service; per-service day gaps are reported.
function clean(raw) {
  const issues = [];
  const note = (type, row, detail) =>
    issues.push({ type, date: row && row.date, service: row && row.service, detail });

  // Pass 1: shape validation + normalisation.
  const valid = [];
  raw.forEach((r, i) => {
    const bad =
      !r || typeof r !== 'object' ||
      typeof r.date !== 'string' || !DATE_RE.test(r.date) ||
      typeof r.service !== 'string' || !r.service.trim() ||
      !Number.isFinite(r.requests) || r.requests < 0 ||
      !Number.isFinite(r.errors) || r.errors < 0 || r.errors > r.requests;
    if (bad) {
      note('quarantined', r, `row ${i}: invalid date/service/requests/errors`);
      return;
    }
    const service = r.service.trim().toLowerCase();
    valid.push({
      row: {
        date: r.date,
        service,
        region: typeof r.region === 'string' ? r.region : null,
        requests: r.requests,
        errors: r.errors,
        p95_ms: Number.isFinite(r.p95_ms) ? r.p95_ms : null,
        cost_usd: Number.isFinite(r.cost_usd) ? r.cost_usd : null,
      },
      original: r,
      renamed: service !== r.service,
      index: i,
    });
  });

  // Rows already spelled canonically go first, so a mis-cased row can't
  // displace the real one in a collision.
  valid.sort((a, b) => (a.renamed - b.renamed) || (a.index - b.index));

  const originalOf = new Map(valid.map((v) => [v.row, v.original]));
  const byKey = new Map();
  const key = (r) => `${r.date}|${r.service}`;
  const pending = []; // mislabel candidates, resolved once typical values are known

  for (const v of valid) {
    const { row, original } = v;
    const existing = byKey.get(key(row));
    if (existing && sameValues(existing, row)) {
      note('duplicate_dropped', row, 'exact repeat of an existing row');
      continue;
    }
    if (existing) {
      if (v.renamed) pending.push(v);
      else note('quarantined', row, `conflicting second row for ${row.service} on ${row.date}`);
      continue;
    }
    if (v.renamed) {
      note('service_renamed', row, `"${original.service}" normalised to "${row.service}"`);
    }
    byKey.set(key(row), row);
  }

  // Resolve mislabelled rows against each service's typical profile.
  const services = [...new Set([...byKey.values()].map((r) => r.service))];
  const profile = {};
  for (const s of services) {
    const rs = [...byKey.values()].filter((r) => r.service === s);
    profile[s] = {
      region: rs[0].region,
      requests: median(rs.map((r) => r.requests)),
      p95: median(rs.map((r) => r.p95_ms)),
    };
  }
  for (const { row, original } of pending) {
    const fits = services
      .filter((s) => !byKey.has(`${row.date}|${s}`) && profile[s].region === row.region)
      .map((s) => {
        const reqRatio = Math.abs(Math.log(row.requests / profile[s].requests));
        const p95Ratio = row.p95_ms && profile[s].p95
          ? Math.abs(Math.log(row.p95_ms / profile[s].p95)) : 0;
        return { s, score: reqRatio + p95Ratio, ok: reqRatio < Math.LN2 && p95Ratio < Math.LN2 };
      })
      .filter((c) => c.ok)
      .sort((a, b) => a.score - b.score);
    if (fits.length) {
      const target = fits[0].s;
      note('service_reassigned', { ...row, service: target },
        `labelled "${original.service}", but ${row.service} already has a row that day and ` +
        `the numbers match ${target}, which was missing ${row.date}`);
      const moved = { ...row, service: target };
      originalOf.set(moved, original);
      byKey.set(`${row.date}|${target}`, moved);
    } else {
      note('quarantined', row,
        `labelled "${original.service}", conflicts with an existing ${row.service} row and matches no missing service`);
    }
  }

  const rows = [...byKey.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));

  for (const r of rows) {
    const orig = originalOf.get(r);
    if (r.p95_ms === null) note('missing_p95', r, 'p95 missing; excluded from latency figures');
    if (r.cost_usd === null) {
      note('invalid_cost', r, `cost ${JSON.stringify(orig.cost_usd)} unusable; excluded from spend`);
    }
    if (r.cost_usd !== null && r.cost_usd < 0) {
      note('invalid_cost', r, `negative cost ${r.cost_usd}; excluded from spend`);
      r.cost_usd = null;
    }
  }

  // Report gaps per service across the overall date span.
  if (rows.length) {
    const days = dateSpan(rows[0].date, rows[rows.length - 1].date);
    for (const s of services) {
      const have = new Set(rows.filter((r) => r.service === s).map((r) => r.date));
      for (const d of days) if (!have.has(d)) note('missing_day', { date: d, service: s }, 'no data for this day');
    }
  }

  return { rows, issues };
}

function dateSpan(from, to) {
  const out = [];
  for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

function filterRows(rows, { service, from, to, q } = {}) {
  const needle = q ? q.trim().toLowerCase() : '';
  return rows.filter((r) =>
    (!service || r.service === service) &&
    (!from || r.date >= from) &&
    (!to || r.date <= to) &&
    (!needle || r.service.includes(needle) || (r.region || '').includes(needle)));
}

// --- Summaries -----------------------------------------------------------

const RECENT_DAYS = 7;

function aggregate(rs) {
  const requests = rs.reduce((t, r) => t + r.requests, 0);
  const errors = rs.reduce((t, r) => t + r.errors, 0);
  const p95s = rs.map((r) => r.p95_ms).filter((x) => x !== null);
  const costs = rs.map((r) => r.cost_usd).filter((x) => x !== null);
  // Spend per day = sum over services of (that service's average daily cost over
  // days with a usable cost). Summing per service keeps a fleet-wide figure from
  // becoming a per-row average, and an excluded cost doesn't count as $0.
  const perService = {};
  for (const r of rs) {
    if (r.cost_usd === null) continue;
    const p = (perService[r.service] ||= { sum: 0, n: 0 });
    p.sum += r.cost_usd; p.n += 1;
  }
  const costPerDay = costs.length
    ? Object.values(perService).reduce((t, p) => t + p.sum / p.n, 0) : null;
  return {
    days: rs.length,
    requests,
    errors,
    errorRate: requests ? errors / requests : null,
    p95: p95s.length ? p95s.reduce((t, x) => t + x, 0) / p95s.length : null,
    cost: costs.reduce((t, x) => t + x, 0),
    costPerDay,
  };
}

// Compare the last RECENT_DAYS of the window with everything before it.
// Only ratios (error rate, p95) are judged: request volume swings ~40% on
// weekends and would raise false alarms.
function trend(rs) {
  const dates = [...new Set(rs.map((r) => r.date))].sort();
  if (dates.length < RECENT_DAYS * 2) return null; // not enough baseline to judge
  const cut = dates[dates.length - RECENT_DAYS];
  const before = aggregate(rs.filter((r) => r.date < cut));
  const recent = aggregate(rs.filter((r) => r.date >= cut));
  const ratio = (a, b) => (a != null && b ? a / b : null);
  return {
    recentFrom: cut,
    before, recent,
    errorRateRatio: ratio(recent.errorRate, before.errorRate),
    p95Ratio: ratio(recent.p95, before.p95),
  };
}

function severity(t) {
  if (!t) return 'unknown';
  const errWorse = t.errorRateRatio >= 1.5 && (t.recent.errorRate - t.before.errorRate) >= 0.001;
  const worst = Math.max(errWorse ? t.errorRateRatio : 1, t.p95Ratio || 1);
  if (worst >= 3) return 'critical';
  if (worst >= 2) return 'serious';
  if (worst >= 1.5) return 'warning';
  return 'good';
}

const RANK = { critical: 0, serious: 1, warning: 2, unknown: 3, good: 4 };

function summarize(rows) {
  const services = [...new Set(rows.map((r) => r.service))].map((name) => {
    const rs = rows.filter((r) => r.service === name);
    const t = trend(rs);
    return {
      service: name,
      region: rs[0].region,
      ...aggregate(rs),
      trend: t,
      status: severity(t),
      series: rs.map((r) => ({
        date: r.date,
        errorRate: r.requests ? r.errors / r.requests : null,
        p95: r.p95_ms,
        cost: r.cost_usd,
      })),
    };
  }).sort((a, b) => RANK[a.status] - RANK[b.status] || b.requests - a.requests);

  const alerts = services
    .filter((s) => ['critical', 'serious', 'warning'].includes(s.status))
    .map((s) => ({
      service: s.service,
      status: s.status,
      message: describe(s),
    }));

  const t = trend(rows);
  return {
    range: rows.length ? { from: rows[0].date, to: rows[rows.length - 1].date } : null,
    totals: aggregate(rows),
    fleetTrend: t,
    attention: alerts.length,
    alerts,
    services,
  };
}

const pct = (x) => (x * 100).toFixed(2) + '%';
function describe(s) {
  const t = s.trend;
  const parts = [];
  if (t.errorRateRatio >= 1.5) parts.push(`error rate ${pct(t.before.errorRate)} → ${pct(t.recent.errorRate)} (${t.errorRateRatio.toFixed(1)}×)`);
  if (t.p95Ratio >= 1.5) parts.push(`p95 ${Math.round(t.before.p95)} → ${Math.round(t.recent.p95)} ms (${t.p95Ratio.toFixed(1)}×)`);
  return `${s.service}: ${parts.join(', ')} in the last ${RECENT_DAYS} days vs before`;
}

module.exports = { loadRaw, clean, filterRows, summarize, aggregate, trend, severity, dateSpan, RECENT_DAYS };
