'use strict';
// Plain browser JS. All numbers come from the API; this file only renders.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LOCALE = 'en-US';
const pct = (x, d = 2) => (x == null ? '—' : (x * 100).toFixed(d) + '%');
const ms = (x) => (x == null ? '—' : Math.round(x).toLocaleString(LOCALE) + ' ms');
const usd = (x) => (x == null ? '—' : '$' + x.toLocaleString(LOCALE, { maximumFractionDigits: 0 }));
const num = (x) => x.toLocaleString(LOCALE);
const compact = (x) => Intl.NumberFormat(LOCALE, { notation: 'compact', maximumFractionDigits: 1 }).format(x);
const shortDate = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString(LOCALE, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const STATUS = {
  critical: { icon: '!', label: 'Critical' },
  serious: { icon: '!', label: 'Worsening' },
  warning: { icon: '▲', label: 'Watch' },
  good: { icon: '✓', label: 'Steady' },
  unknown: { icon: '?', label: 'Too few days' },
};
const pill = (s) => `<span class="pill s-${s}"><span class="dot" aria-hidden="true">${STATUS[s].icon}</span>${STATUS[s].label}</span>`;

const ICONS = {
  alert: '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17.5v.01"/>',
  pulse: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
  dollar: '<path d="M12 2v20M17 6.5C17 4.6 14.8 3.5 12 3.5S7 4.8 7 7s2.2 3 5 3.5 5 1.5 5 3.7-2.2 3.3-5 3.3-5-1.2-5-3"/>',
};
const icon = (name) => `<span class="tile-icon"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg></span>`;

const form = $('filters');
const tip = $('tooltip');

// ---------- Theme ----------
function syncThemeButton() {
  const dark = document.documentElement.dataset.theme === 'dark';
  $('theme').setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
}
$('theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('theme', next);
  syncThemeButton();
});
syncThemeButton();

// ---------- Data ----------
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

// ---------- Charts ----------
function showTip(html, x, y) {
  tip.innerHTML = html;
  tip.hidden = false;
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}
const hideTip = () => { tip.hidden = true; };

// Small one-series sparkline. Gaps for missing values; the shaded band is the
// "last 7 days" window the trend compares against. Each point has a hover title.
function spark(series, key, fmt, cut) {
  const W = 120, H = 28;
  const vals = series.map((p) => p[key]);
  const max = Math.max(...vals.filter((v) => v != null), 0) || 1;
  const x = (i) => (series.length === 1 ? W / 2 : (i / (series.length - 1)) * W);
  const y = (v) => H - (v / max) * (H - 2) - 1;
  let d = '', pen = false;
  vals.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  const ci = cut ? series.findIndex((p) => p.date === cut) : -1;
  const band = ci > 0 ? `<rect class="recent" x="${x(ci)}" y="0" width="${W - x(ci)}" height="${H}" rx="2"/>` : '';
  const hits = vals.map((v, i) => v == null ? '' :
    `<circle class="hit" cx="${x(i)}" cy="${y(v)}" r="4"><title>${series[i].date}: ${fmt(v)}</title></circle>`).join('');
  return `<svg class="spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${key} by day">${band}<path d="${d}" vector-effect="non-scaling-stroke"/>${hits}</svg>`;
}

// Larger area chart for the hero card, with baseline average and a crosshair tooltip.
function heroChart(svc, key, fmt) {
  const series = svc.series;
  const W = 560, H = 180, L = 46, R = 8, T = 10, B = 22;
  const vals = series.map((p) => p[key]);
  const max = Math.max(...vals.filter((v) => v != null)) * 1.1 || 1;
  const x = (i) => L + (series.length === 1 ? 0 : (i / (series.length - 1)) * (W - L - R));
  const y = (v) => T + (1 - v / max) * (H - T - B);
  const cut = svc.trend ? series.findIndex((p) => p.date === svc.trend.recentFrom) : -1;
  const base = svc.trend ? (key === 'errorRate' ? svc.trend.before.errorRate : svc.trend.before.p95) : null;

  let line = '', pen = false;
  const pts = [];
  vals.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    line += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true; pts.push(i);
  });
  const area = pts.length ? `${line}L${x(pts[pts.length - 1])},${H - B}L${x(pts[0])},${H - B}Z` : '';
  const ticks = [0, 0.5, 1].map((f) => {
    const v = (max / 1.1) * f;
    return `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>
      <text class="axis" x="${L - 8}" y="${y(v) + 3}" text-anchor="end">${fmt(v)}</text>`;
  }).join('');
  const xLabels = [0, cut, series.length - 1].filter((i, k, a) => i >= 0 && a.indexOf(i) === k)
    .map((i) => `<text class="axis" x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle'}">${shortDate(series[i].date)}</text>`).join('');
  const band = cut > 0 ? `<rect class="recent" x="${x(cut)}" y="${T}" width="${W - R - x(cut)}" height="${H - T - B}" rx="4"/>` : '';
  const baseLine = base != null ? `<line class="base" x1="${L}" x2="${W - R}" y1="${y(base)}" y2="${y(base)}"/>
      <text class="base-label" x="${L + 6}" y="${y(base) - 5}">before: ${fmt(base)}</text>` : '';

  return `
    <div class="chart-title">
      <span>${esc(svc.service)} · ${key === 'errorRate' ? 'daily error rate' : 'daily p95 latency'}</span>
      ${cut > 0 ? '<span class="legend-key"><i></i>last 7 days</span>' : ''}
    </div>
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img"
         aria-label="${esc(svc.service)} ${key === 'errorRate' ? 'error rate' : 'p95'} by day; see the daily table for values"
         data-key="${key}">
      <defs><linearGradient id="heroFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="var(--accent)" stop-opacity=".28"/>
        <stop offset="1" stop-color="var(--accent)" stop-opacity="0"/>
      </linearGradient></defs>
      ${band}${ticks}${baseLine}
      <path class="area" d="${area}"/><path class="line" d="${line}"/>
      ${xLabels}
      <line class="cross" y1="${T}" y2="${H - B}" visibility="hidden"/>
      <circle class="focus" r="4.5" visibility="hidden"/>
      <rect class="hitbox" x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent"/>
    </svg>`;
}

function wireHeroChart(svc, key, fmt) {
  const svg = document.querySelector('#hero svg.chart');
  if (!svg) return;
  const series = svc.series;
  const W = 560, H = 180, L = 46, R = 8, T = 10, B = 22;
  const max = Math.max(...series.map((p) => p[key]).filter((v) => v != null)) * 1.1 || 1;
  const cross = svg.querySelector('.cross'), dot = svg.querySelector('.focus');
  svg.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect();
    const sx = ((e.clientX - box.left) / box.width) * W;
    const i = Math.max(0, Math.min(series.length - 1, Math.round(((sx - L) / (W - L - R)) * (series.length - 1))));
    const p = series[i], v = p[key];
    const px = L + (i / (series.length - 1)) * (W - L - R);
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    if (v == null) { dot.setAttribute('visibility', 'hidden'); }
    else {
      const py = T + (1 - v / max) * (H - T - B);
      dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible');
    }
    const scale = box.width / W;
    const ty = box.top + (v == null ? T : T + (1 - v / max) * (H - T - B)) * (box.height / H);
    showTip(`<b>${shortDate(p.date)}</b> · ${v == null ? 'no data' : fmt(v)}`, box.left + px * scale, ty);
  });
  svg.addEventListener('pointerleave', () => {
    cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); hideTip();
  });
}

// ---------- Sections ----------
function steadyText(steady, otherAlerts) {
  if (!steady) return '';
  if (!otherAlerts) return steady === 1 ? 'The other service is steady.' : `The other ${steady} services are steady.`;
  return `${steady} service${steady === 1 ? ' is' : 's are'} steady.`;
}

function renderHero(s, focused) {
  const el = $('hero');
  el.classList.remove('skeleton', 's-critical', 's-serious', 's-warning', 's-good', 's-unknown', 'single');

  if (!s.services.length) {
    el.classList.add('single', 's-unknown');
    el.innerHTML = `<div>${pill('unknown')}<p class="headline">Nothing matches these filters.</p>
      <p class="why">Try clearing the search or widening the date range.</p></div>`;
    return;
  }
  if (!s.fleetTrend) {
    el.classList.add('single', 's-unknown');
    el.innerHTML = `<div>${pill('unknown')}<p class="headline">Pick at least 14 days to spot trends.</p>
      <p class="why">Trends compare the last 7 days with the days before them. The numbers below still cover the range you picked.</p></div>`;
    return;
  }
  if (!s.alerts.length) {
    const n = s.services.length;
    el.classList.add('single', 's-good');
    el.innerHTML = `<div>${pill('good')}<p class="headline">${n === 1 ? esc(cap(s.services[0].service)) + ' is' : `All ${n} services are`} steady.</p>
      <p class="why">No error rate or p95 rose 1.5× or more in the last 7 days compared with the days before.</p></div>`;
    return;
  }

  const a = s.alerts[0];
  const svc = s.services.find((v) => v.service === a.service);
  const t = svc.trend;
  const parts = [];
  if (t.errorRateRatio >= 1.5) parts.push(`error rate is up <b>${t.errorRateRatio.toFixed(1)}×</b> (${pct(t.before.errorRate)} → ${pct(t.recent.errorRate)})`);
  if (t.p95Ratio >= 1.5) parts.push(`p95 latency is up <b>${t.p95Ratio.toFixed(1)}×</b> (${ms(t.before.p95)} → ${ms(t.recent.p95)})`);
  const steady = s.services.filter((v) => v.status === 'good').length;
  const others = s.alerts.slice(1).map((x) => esc(x.service));
  const key = t.errorRateRatio >= (t.p95Ratio || 0) ? 'errorRate' : 'p95';
  const fmt = key === 'errorRate' ? (v) => pct(v, 1) : ms;

  el.classList.add('s-' + a.status);
  el.innerHTML = `
    <div>
      ${pill(a.status)}
      <p class="headline">${esc(cap(a.service))} is getting worse.</p>
      <p class="why">Since ${shortDate(t.recentFrom)}, ${parts.join(' and ')}.
        ${steadyText(steady, others.length)}</p>
      <button type="button" class="btn-primary" data-focus="${esc(a.service)}">
        ${focused === a.service ? 'Show all services' : `Investigate ${esc(a.service)} →`}
      </button>
      ${others.length ? `<p class="also">Also worsening: ${others.join(', ')}</p>` : ''}
    </div>
    <div class="hero-chart">${heroChart(svc, key, fmt)}</div>`;
  wireHeroChart(svc, key, fmt);
}

function chip(before, recent, fmt, label = 'vs before') {
  if (before == null || recent == null || !before) return '';
  const r = recent / before;
  const change = Math.round((r - 1) * 100);
  const cls = r > 1.05 ? 'bad' : r < 0.95 ? 'good' : '';
  const arrow = r > 1.05 ? '▲' : r < 0.95 ? '▼' : '';
  return `<span class="chip ${cls}">${arrow} ${change > 0 ? '+' : ''}${change}%</span><span>${label} (${fmt(before)})</span>`;
}

function renderTiles(s) {
  const t = s.fleetTrend, tot = s.totals;
  const flagged = s.alerts.map((a) => a.service);
  $('tiles').innerHTML = `
    <div class="tile card">
      <div class="tile-top">${icon('alert')} Needs attention</div>
      <div class="value">${t ? s.attention : '—'} <small>of ${s.services.length} service${s.services.length === 1 ? '' : 's'}</small></div>
      <div class="foot">${!t ? 'Needs 14+ days to judge' : flagged.length
        ? flagged.map((f) => `<span class="chip bad">${esc(f)}</span>`).join('') : '<span class="chip good">✓ all steady</span>'}</div>
    </div>
    <div class="tile card">
      <div class="tile-top">${icon('pulse')} Error rate${t ? ' · last 7 days' : ''}</div>
      <div class="value">${pct(t ? t.recent.errorRate : tot.errorRate)}</div>
      <div class="foot">${t ? chip(t.before.errorRate, t.recent.errorRate, pct)
        : `${compact(tot.errors)} errors of ${compact(tot.requests)} requests`}</div>
    </div>
    <div class="tile card">
      <div class="tile-top">${icon('dollar')} Spend per day${t ? ' · last 7 days' : ''}</div>
      <div class="value">${usd(t ? t.recent.costPerDay : tot.costPerDay)}</div>
      <div class="foot">${t ? chip(t.before.costPerDay, t.recent.costPerDay, usd) : ''}<span>${usd(tot.cost)} in range</span></div>
    </div>`;
}

function renderServices(s, selected) {
  $('services').innerHTML = `
    <thead><tr>
      <th class="l">Service</th><th class="l">Status</th><th>Requests</th><th>Error rate</th>
      <th class="l">Error rate / day</th><th>Avg p95</th><th class="l">p95 / day</th><th>Spend / day</th>
    </tr></thead>
    <tbody>${s.services.map((v) => {
      const cut = v.trend && v.trend.recentFrom;
      return `
      <tr data-service="${esc(v.service)}" class="${v.service === selected ? 'sel' : ''}" tabindex="0">
        <td class="l c-name"><span class="svc-name">${esc(v.service)}</span><span class="region">${esc(v.region || '')} · ${v.days} days</span></td>
        <td class="l c-status">${pill(v.status)}</td>
        <td data-label="Requests">${compact(v.requests)}</td>
        <td data-label="Error rate">${pct(v.errorRate)}</td>
        <td class="l c-spark mobile-show">${spark(v.series, 'errorRate', pct, cut)}</td>
        <td data-label="Avg p95">${ms(v.p95)}</td>
        <td class="l c-spark">${spark(v.series, 'p95', ms, cut)}</td>
        <td data-label="Spend / day">${usd(v.costPerDay)}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="8" class="empty">No services match these filters.</td></tr>'}
    </tbody>`;
}

// The table view: day-by-day numbers when one service is in focus.
function renderDaily(rows, service) {
  $('daily-section').hidden = !service;
  if (!service) return;
  $('daily-h').textContent = `${service} · day by day`;
  $('daily').innerHTML = `
    <thead><tr><th class="l">Date</th><th>Requests</th><th>Errors</th><th>Error rate</th><th>p95</th><th>Cost</th></tr></thead>
    <tbody>${rows.map((r) => `<tr>
      <td class="l">${shortDate(r.date)}</td><td>${num(r.requests)}</td><td>${num(r.errors)}</td>
      <td>${pct(r.requests ? r.errors / r.requests : null)}</td>
      <td class="${r.p95_ms == null ? 'na' : ''}">${r.p95_ms == null ? 'missing' : ms(r.p95_ms)}</td>
      <td class="${r.cost_usd == null ? 'na' : ''}">${r.cost_usd == null ? 'excluded' : '$' + r.cost_usd.toFixed(2)}</td>
    </tr>`).join('')}</tbody>`;
}

const NOTE_LABEL = {
  duplicate_dropped: 'duplicate', service_reassigned: 'relabelled', service_renamed: 'renamed',
  missing_p95: 'missing p95', invalid_cost: 'bad cost', quarantined: 'quarantined', missing_day: 'missing day',
};
function renderNotes(issues) {
  $('notes-count').textContent = issues.length;
  $('notes-list').innerHTML = issues.map((i) => `
    <li><span class="tag">${esc(NOTE_LABEL[i.type] || i.type)}</span>
      <span><b>${esc(i.service || '')}</b> ${i.date ? esc(shortDate(i.date)) : ''} · ${esc(i.detail)}</span></li>`).join('');
}

// ---------- Wiring ----------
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
      ? `${shortDate(summary.range.from)} – ${shortDate(summary.range.to)} · ${summary.services.length} service${summary.services.length === 1 ? '' : 's'}`
      : 'No data in this range';
    renderHero(summary, f.service);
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
  if ($('service').value) setTimeout(() => $('daily-section').scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
}

async function init() {
  const meta = await getJSON('/api/meta');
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
  $('clear-focus').addEventListener('click', () => { $('service').value = ''; refresh(); });
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-focus]');
    if (btn) return focusService(btn.dataset.focus);
    const row = e.target.closest('tr[data-service]');
    if (row) focusService(row.dataset.service);
  });
  document.addEventListener('keydown', (e) => {
    const row = e.target.closest && e.target.closest('tr[data-service]');
    if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); focusService(row.dataset.service); }
  });

  renderNotes(await getJSON('/api/issues'));
  refresh();
}

init().catch((e) => { $('error').textContent = 'Could not start: ' + e.message; $('error').hidden = false; });
