# Service health: morning check

The first page an operations lead opens each morning. It covers 30 days of usage
for 8 services and tells you within seconds **which service needs action today**.
With the shipped data, that service is **search**: its error rate went from 0.69%
to 2.70% and its p95 from 271 ms to 1,059 ms over the last 7 days.

**Live:** https://service-usage-dashboard-orpin.vercel.app

```
npm start      # http://localhost:3000   (Node 18+, no npm install needed)
npm test       # 17 tests: data handling + API + the Vercel entry point
```

There are no dependencies. You need Node and nothing else.

On Vercel, `public/` is served as static files and every `/api/*` request goes to
[`api/index.js`](api/index.js), which exports the same request handler `npm start` uses.
`vercel.json` sets `"framework": null`. Without it, Vercel's automatic detection
treated `public/app.js` (the browser script) as the server, and every request failed with
`document is not defined`.

## What's on the page, top to bottom

1. **Headline card.** A plain-English sentence about the worst service ("Search is
   getting worse. Since Oct 24, error rate is up 3.9×…") with a trend chart. The
   chart shades the last 7 days, draws a dashed line at the earlier average, and has a hover
   crosshair. One button focuses on that service. If nothing is worse, the card says so.
2. **Three numbers**, each with a coloured change chip:
   - *Needs attention*: how many services need a decision today, and which ones.
   - *Error rate*: last 7 days against before, across the fleet or the filtered services.
   - *Spend per day*: last 7 days against before, plus total spend in the selected range.
3. **Services table**, worst first, with a sparkline for daily error rate and one for p95. The shaded
   band is the "last 7 days" window. Click a row to see a **day-by-day table** for that service.
4. **Data notes**: every fix applied to the raw file, so the numbers can be audited.

Filters: **service**, **date range**, and **search** (matches service or region).
The filters are stored in the URL, so a view can be bookmarked or shared.

The UI is plain HTML, CSS and JS with no framework or build step. It has a **light/dark toggle**
(it follows the system setting and remembers your choice), and it is **responsive**: on a phone the
filters stack and the service table becomes cards. Status is always shown with an icon
and a label, never colour alone.

## API

All endpoints are `GET` and accept `?service=&from=YYYY-MM-DD&to=YYYY-MM-DD&q=`.
Bad values return `400` with a reason.

| Endpoint | Returns |
|---|---|
| `/api/meta` | service list, date range, issue count |
| `/api/summary` | totals, fleet trend, alerts, per-service figures and daily series |
| `/api/rows` | cleaned daily rows |
| `/api/issues` | every data fix applied at load |

## The data's rough edges, and what I did

All the handling is in [`lib/data.js`](lib/data.js) (`clean()`), and each rule has a test.

| Found | What I did | Why |
|---|---|---|
| `payments-api` 2026-10-12 appears **twice**, identical | Dropped the copy | It would double that day's traffic and cost |
| A row labelled **`Payments-API`** on 2026-10-19 | **Reassigned to `web-gateway`** | This is more than a casing problem. `payments-api` already has a row that day, `web-gateway` is *missing* that day, and the row's numbers (588k requests, 46 ms p95, $147) match gateway's profile, not payments' (~90k, ~180 ms). The rule is general: a mis-cased row that collides is moved only to a same-region service that is missing that day and is within 2× on volume and p95. Otherwise it's quarantined. |
| **`p95_ms: null`** (media-resize 10-05, auth-api 10-15) | Kept the row, left out of latency averages | Treating it as 0 ms would make latency look better than it was |
| **Negative cost** (search 10-09, −$130.28) | Kept the row, left the cost out of spend | I can't tell a sign flip from a refund, so I don't guess. Spend per day averages only valid days. |
| **Rows out of order** (ledger 10-25 comes after search 10-26) | Sorted by date, then service | Trend windows depend on order |
| (Defensive) bad dates, errors > requests, negative counts | Quarantined and reported | Didn't occur in this file, but tested |
| (Defensive) gaps in a service's days | Reported as `missing_day` | After the reassignment, the real data has none |

Result: 241 raw rows become 240 clean rows (8 services × 30 days), with 5 fixes listed under Data notes.

## How "getting worse" is judged

The last 7 days of the selected range are compared with the days before them. The
range must be at least 14 days long; otherwise the page says "Too few days" rather than guessing.

- Only **ratios** are judged: error rate (errors ÷ requests) and p95. Request
  volume drops about 40% every weekend, so judging on volume would raise false alarms.
- Error rate counts only if it also rose by at least 0.1 percentage points, so a
  tiny service can't trip the alert going from 0.01% to 0.02%.
- Severity: 1.5× is *Watch*, 2× is *Worsening*, 3× is *Critical*. Status always
  shows an icon and a label, never colour alone.

## How I checked my own work

- **Tests** ([`test/data.test.js`](test/data.test.js), [`test/api.test.js`](test/api.test.js)):
  each cleaning rule on small synthetic data, a test against the real file
  (5 issues, 240 rows, only search flagged), and the API filters, 400s and path traversal.
- **Profiled the raw file before writing any code**, to find the edges above rather than assume them.
- **Printed and read the real summary.** That caught a bug the tests had missed: fleet
  "spend per day" was averaging *rows* (≈$70) instead of summing services (≈$565).
  I fixed it and added a test.
- **Used the page in a browser:** default view, clicking a service, a short date
  range plus search, and the browser console (no errors).

## What I'd change

**The trend window should not depend on the selected range.** Right now the
comparison is made inside whatever range is filtered, so picking the last 10 days
hides the search problem ("Too few days") just when someone is looking closely.
I'd always compute alerts against a fixed trailing baseline (for example 7 days
against the 21 before) from the full dataset, and let the date filter change only
the tables and charts.

Other things I'd do with more time:
- Compare each weekday with the same weekday, so weekend dips don't blur the baseline.
- Use a real percentile model. "Avg p95" is an average of daily p95s, which is a
  readable summary but not a true p95 over the period.
- Show the quarantine and reassignment decisions on the chart (mark 10-19 on web-gateway).

## Layout

```
server.js          HTTP server: API + static files (node:http only)
lib/data.js        load → clean → filter → summarise (pure functions)
public/            index.html, app.js, style.css: plain browser JS, SVG sparklines
data/              service-usage.json, the provided dataset (unchanged)
test/              node:test suites
```
