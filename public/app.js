'use strict';
// Plain browser JS. All numbers come from the API; this file only renders.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, d = 2) => (x == null ? '—' : (x * 100).toFixed(d) + '%');
const ms = (x) => (x == null ? '—' : Math.round(x).toLocaleString() + ' ms');
const usd = (x) => (x == null ? '—' : '$' + x.toLocaleString(undefined, { maximumFractionDigits: 0 }));
const num = (x) => x.toLocaleString();

const STATUS = {
  critical: { icon: '!', label: 'Critical' },
  serious: { icon: '!', label: 'Worsening' },
  warning: { icon: '▲', label: 'Watch' },
  good: { icon: '✓', label: 'Steady' },
  unknown: { icon: '?', label: 'Too few days' },
};
const pill = (s) => `<span class="pill s-${s}"><span class="dot" aria-hidden="true">${STATUS[s].icon}</span>${STATUS[s].label}</span>`;

const form = $('filters');
let meta;

function currentFilters() {
  const f = {};
  for (const [k, v] of new FormData(form)) if (v) f[k] = v;
  return f;
}

async function getJSON(path, params = {}) {
  const res = await fetch(path + '?' + new URLSearchParams(params));
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

// Small one-series SVG sparkline; gaps for missing values; dashed line marks
// where the "last 7 days" comparison window starts. Each point has a hover title.
function spark(series, key, fmt, cut) {
  const W = 120, H = 28;
  const vals = series.map((p) => p[key]);
  const max = Math.max(...vals.filter((v) => v != null), 0) || 1;
  const x = (i) => (series.length === 1 ? W / 2 : (i / (series.length - 1)) * W);
  const y = (v) => H - (v / max) * H;
  let d = '', pen = false;
  vals.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  const ci = cut ? series.findIndex((p) => p.date === cut) : -1;
  const cutLine = ci > 0 ? `<line class="cut" x1="${x(ci)}" x2="${x(ci)}" y1="0" y2="${H}"/>` : '';
  const hits = vals.map((v, i) => v == null ? '' :
    `<circle class="hit" cx="${x(i)}" cy="${y(v)}" r="4"><title>${series[i].date}: ${fmt(v)}</title></circle>`).join('');
  return `<svg class="spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${key} trend">${cutLine}<path d="${d}"/>${hits}</svg>`;
}

function change(before, recent, fmt, higherIsBad = true) {
  if (before == null || recent == null || !before) return '';
  const r = recent / before;
  const worse = higherIsBad ? r > 1.05 : r < 0.95;
  const better = higherIsBad ? r < 0.95 : r > 1.05;
  const cls = worse ? 'up-bad' : better ? 'down-good' : '';
  const arrow = r > 1.05 ? '↑' : r < 0.95 ? '↓' : '→';
  return `<span class="${cls}">${arrow} ${fmt(recent)}</span> last 7 days, vs ${fmt(before)} before`;
}

function renderAlerts(s) {
  const el = $('alerts');
  if (!s.services.length) { el.innerHTML = ''; return; }
  if (!s.fleetTrend) {
    el.innerHTML = `<div class="alert ok s-unknown">${pill('unknown')}<div><strong>Pick at least 14 days to spot trends</strong><span class="why">Trends compare the last 7 days with the days before them.</span></div></div>`;
    return;
  }
  if (!s.alerts.length) {
    el.innerHTML = `<div class="alert ok s-good">${pill('good')}<div><strong>Nothing is getting worse</strong><span class="why">No service's error rate or p95 rose 1.5× or more in the last 7 days.</span></div></div>`;
    return;
  }
  el.innerHTML = s.alerts.map((a) => `
    <div class="alert s-${a.status}" data-service="${esc(a.service)}" role="button" tabindex="0">
      ${pill(a.status)}
      <div><strong>${esc(a.service)} is getting worse</strong><span class="why">${esc(a.message)}</span></div>
    </div>`).join('');
}

function renderTiles(s) {
  const t = s.fleetTrend, tot = s.totals;
  const flagged = s.alerts.map((a) => a.service).join(', ');
  $('tiles').innerHTML = `
    <div class="tile">
      <div class="label">Services needing attention</div>
      <div class="value">${s.fleetTrend ? s.attention : '—'} <small class="hint">of ${s.services.length}</small></div>
      <div class="detail">${s.fleetTrend ? (flagged ? esc(flagged) : 'All steady') : 'Needs 14+ days'}</div>
    </div>
    <div class="tile">
      <div class="label">Error rate</div>
      <div class="value">${pct(t ? t.recent.errorRate : tot.errorRate)}</div>
      <div class="detail">${t ? change(t.before.errorRate, t.recent.errorRate, pct) : `${num(tot.errors)} errors / ${num(tot.requests)} requests`}</div>
    </div>
    <div class="tile">
      <div class="label">Spend per day</div>
      <div class="value">${usd(t ? t.recent.costPerDay : tot.costPerDay)}</div>
      <div class="detail">${t ? change(t.before.costPerDay, t.recent.costPerDay, usd) + ' · ' : ''}${usd(tot.cost)} in range</div>
    </div>`;
}

function renderServices(s, selected) {
  $('services').innerHTML = `
    <thead><tr>
      <th class="l">Status</th><th class="l">Service</th><th>Requests</th><th>Error rate</th>
      <th class="l">Error rate / day</th><th>Avg p95</th><th class="l">p95 / day</th><th>Spend / day</th>
    </tr></thead>
    <tbody>${s.services.map((v) => `
      <tr data-service="${esc(v.service)}" class="${v.service === selected ? 'sel' : ''}">
        <td>${pill(v.status)}</td>
        <td class="l"><strong>${esc(v.service)}</strong><span class="region">${esc(v.region || '')} · ${v.days} days</span></td>
        <td>${num(v.requests)}</td>
        <td>${pct(v.errorRate)}</td>
        <td class="l">${spark(v.series, 'errorRate', pct, v.trend && v.trend.recentFrom)}</td>
        <td>${ms(v.p95)}</td>
        <td class="l">${spark(v.series, 'p95', ms, v.trend && v.trend.recentFrom)}</td>
        <td>${usd(v.costPerDay)}</td>
      </tr>`).join('') || '<tr><td colspan="8" class="na">No rows match these filters.</td></tr>'}
    </tbody>`;
}

// The table view: day-by-day numbers when one service is in focus.
function renderDaily(rows, service) {
  $('daily-section').hidden = !service;
  if (!service) return;
  $('daily-h').textContent = `${service}: day by day`;
  $('daily').innerHTML = `
    <thead><tr><th class="l">Date</th><th>Requests</th><th>Errors</th><th>Error rate</th><th>p95</th><th>Cost</th></tr></thead>
    <tbody>${rows.map((r) => `<tr>
      <td class="l">${r.date}</td><td>${num(r.requests)}</td><td>${num(r.errors)}</td>
      <td>${pct(r.requests ? r.errors / r.requests : null)}</td>
      <td class="${r.p95_ms == null ? 'na' : ''}">${r.p95_ms == null ? 'missing' : ms(r.p95_ms)}</td>
      <td class="${r.cost_usd == null ? 'na' : ''}">${r.cost_usd == null ? 'excluded' : '$' + r.cost_usd.toFixed(2)}</td>
    </tr>`).join('')}</tbody>`;
}

async function refresh() {
  const f = currentFilters();
  history.replaceState(null, '', '?' + new URLSearchParams(f));
  try {
    const [summary, rows] = await Promise.all([
      getJSON('/api/summary', f),
      f.service ? getJSON('/api/rows', f) : Promise.resolve([]),
    ]);
    $('error').hidden = true;
    $('range').textContent = summary.range
      ? `${summary.range.from} → ${summary.range.to} · ${summary.services.length} service(s)`
      : 'No data in this range';
    renderAlerts(summary);
    renderTiles(summary);
    renderServices(summary, f.service);
    renderDaily(rows, f.service);
  } catch (e) {
    $('error').textContent = 'Could not load: ' + e.message;
    $('error').hidden = false;
  }
}

function focusService(name) {
  $('service').value = $('service').value === name ? '' : name;
  refresh();
}

async function init() {
  meta = await getJSON('/api/meta');
  $('service').insertAdjacentHTML('beforeend',
    meta.services.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join(''));
  for (const id of ['from', 'to']) { $(id).min = meta.range.from; $(id).max = meta.range.to; }

  // Restore filters from the URL so a view can be bookmarked or shared.
  const params = new URLSearchParams(location.search);
  for (const k of ['service', 'from', 'to', 'q']) if (params.get(k)) $(k).value = params.get(k);

  let t;
  form.addEventListener('change', refresh);
  $('q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(refresh, 250); });
  form.addEventListener('submit', (e) => { e.preventDefault(); refresh(); });
  $('reset').addEventListener('click', () => { form.reset(); refresh(); });
  document.addEventListener('click', (e) => {
    const row = e.target.closest('[data-service]');
    if (row) focusService(row.dataset.service);
  });
  document.addEventListener('keydown', (e) => {
    const row = e.target.closest && e.target.closest('.alert[data-service]');
    if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); focusService(row.dataset.service); }
  });

  const issues = await getJSON('/api/issues');
  $('notes-count').textContent = issues.length;
  $('notes-list').innerHTML = issues.map((i) =>
    `<li><code>${esc(i.type)}</code> ${esc(i.date || '')} ${esc(i.service || '')}: ${esc(i.detail)}</li>`).join('');

  refresh();
}

init().catch((e) => { $('error').textContent = 'Could not start: ' + e.message; $('error').hidden = false; });
