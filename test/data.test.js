'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { clean, filterRows, summarize, loadRaw } = require('../lib/data');

// Build a fake service with steady numbers for `days` days in October.
function series(service, { days = 20, requests = 1000, errors = 10, p95 = 100, cost = 10, region = 'r1' } = {}) {
  return Array.from({ length: days }, (_, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, '0')}`,
    service, region, requests, errors, p95_ms: p95, cost_usd: cost,
  }));
}
const types = (issues) => issues.map((i) => i.type);

test('exact duplicate rows are dropped once and reported', () => {
  const raw = series('a', { days: 3 });
  raw.push({ ...raw[1] });
  const { rows, issues } = clean(raw);
  assert.equal(rows.length, 3);
  assert.deepEqual(types(issues), ['duplicate_dropped']);
});

test('mis-cased name with no collision is just normalised', () => {
  const raw = series('a', { days: 3 });
  raw[2].service = '  A ';
  const { rows, issues } = clean(raw);
  assert.equal(rows.filter((r) => r.service === 'a').length, 3);
  assert.deepEqual(types(issues), ['service_renamed']);
});

test('mis-cased row that collides is reassigned to the missing service it matches', () => {
  const big = series('gateway', { requests: 600000, p95: 45 });
  const small = series('payments', { requests: 90000, p95: 170 });
  const gap = big.splice(5, 1)[0];                 // gateway loses day 6...
  const raw = [...small, ...big, { ...gap, service: 'Payments' }]; // ...which turns up labelled Payments
  const { rows, issues } = clean(raw);
  const day6 = rows.filter((r) => r.date === gap.date);
  assert.deepEqual(day6.map((r) => [r.service, r.requests]).sort(),
    [['gateway', 600000], ['payments', 90000]]);
  assert.deepEqual(types(issues), ['service_reassigned']);
});

test('colliding row that matches no missing service is quarantined, not guessed', () => {
  const raw = series('payments', { requests: 90000 });
  raw.push({ ...raw[3], service: 'PAYMENTS', requests: 5000000 });
  const { rows, issues } = clean(raw);
  assert.equal(rows.length, 20);
  assert.equal(rows[3].requests, 90000);
  assert.deepEqual(types(issues), ['quarantined']);
});

test('null p95 and negative cost are excluded from averages, not treated as zero', () => {
  const raw = series('a', { days: 4, p95: 100, cost: 10 });
  raw[0].p95_ms = null;
  raw[1].cost_usd = -10;
  const { rows, issues } = clean(raw);
  assert.deepEqual(types(issues).sort(), ['invalid_cost', 'missing_p95']);
  const s = summarize(rows).services[0];
  assert.equal(s.p95, 100);          // not 75
  assert.equal(s.costPerDay, 10);    // not 5
  assert.equal(s.cost, 30);          // negative day excluded
});

test('invalid rows are quarantined; output is sorted; day gaps are reported', () => {
  const raw = series('a', { days: 3 }).reverse();
  raw.push({ date: '2026/10/09', service: 'a', requests: 1, errors: 0 });
  raw.push({ date: '2026-10-02', service: 'b', requests: 10, errors: 20 }); // errors > requests
  raw.push({ date: '2026-10-01', service: 'c', requests: 10, errors: 0, region: 'r1' });
  const { rows, issues } = clean(raw);
  assert.deepEqual(rows.map((r) => r.date + r.service),
    ['2026-10-01a', '2026-10-01c', '2026-10-02a', '2026-10-03a']);
  assert.equal(types(issues).filter((t) => t === 'quarantined').length, 2);
  assert.deepEqual(issues.filter((i) => i.type === 'missing_day').map((i) => i.date + i.service),
    ['2026-10-02c', '2026-10-03c']);
});

test('fleet spend per day sums services, not averages rows', () => {
  const raw = [...series('a', { days: 4, cost: 10 }), ...series('b', { days: 4, cost: 30 })];
  raw[0].cost_usd = -5; // one excluded day for a
  const s = summarize(clean(raw).rows);
  assert.equal(s.totals.costPerDay, 40);
});

test('filterRows applies service, inclusive date range and search', () => {
  const rows = clean([...series('auth-api', { days: 5 }), ...series('search', { days: 5, region: 'eu' })]).rows;
  assert.equal(filterRows(rows, { service: 'search' }).length, 5);
  assert.equal(filterRows(rows, { from: '2026-10-02', to: '2026-10-03' }).length, 4);
  assert.equal(filterRows(rows, { q: 'EU' }).length, 5);
  assert.equal(filterRows(rows, { q: 'auth' }).length, 5);
});

test('a service whose error rate triples in the last 7 days is flagged; volume swings are not', () => {
  const worse = series('worse');
  for (const r of worse.slice(-7)) r.errors = 40;           // 1% -> 4%
  const busy = series('busy');
  for (const r of busy.slice(-7)) r.requests = 3000;         // traffic up, errors flat => rate down
  const s = summarize(clean([...worse, ...busy]).rows);
  assert.deepEqual(s.alerts.map((a) => [a.service, a.status]), [['worse', 'critical']]);
  assert.equal(s.services.find((x) => x.service === 'busy').status, 'good');
});

test('trends need at least 14 days', () => {
  const s = summarize(clean(series('a', { days: 10 })).rows);
  assert.equal(s.services[0].status, 'unknown');
  assert.equal(s.fleetTrend, null);
});

test('the real dataset: known rough edges are handled and search is flagged', () => {
  const { rows, issues } = clean(loadRaw());
  const count = (t) => issues.filter((i) => i.type === t).length;
  assert.equal(count('duplicate_dropped'), 1);
  assert.equal(count('service_reassigned'), 1);
  assert.equal(count('missing_p95'), 2);
  assert.equal(count('invalid_cost'), 1);
  assert.equal(count('missing_day'), 0);
  assert.equal(count('quarantined'), 0);
  assert.equal(rows.length, 240);                     // 8 services x 30 days
  assert.equal(new Set(rows.map((r) => r.service)).size, 8);
  const s = summarize(rows);
  assert.deepEqual(s.alerts.map((a) => a.service), ['search']);
  assert.equal(s.alerts[0].status, 'critical');
});
