'use strict';
// Zero-dependency API + static file server. Data is loaded and cleaned once at start.
// createHandler() is the whole app as one (req, res) function: the local server
// below wraps it, and api/index.js exports it as a Vercel serverless function.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadRaw, clean, filterRows, summarize } = require('./lib/data');

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function createHandler(raw = loadRaw()) {
  const { rows, issues } = clean(raw);
  const services = [...new Set(rows.map((r) => r.service))].sort();

  // Returns { filters } or { error } for the shared query params.
  function parseFilters(params) {
    const f = {
      service: params.get('service') || undefined,
      from: params.get('from') || undefined,
      to: params.get('to') || undefined,
      q: params.get('q') || undefined,
    };
    if (f.service && !services.includes(f.service)) return { error: `unknown service "${f.service}"` };
    for (const k of ['from', 'to']) if (f[k] && !DATE_RE.test(f[k])) return { error: `${k} must be YYYY-MM-DD` };
    if (f.from && f.to && f.from > f.to) return { error: 'from is after to' };
    return { filters: f };
  }

  const api = {
    '/api/meta': () => ({
      services,
      range: { from: rows[0].date, to: rows[rows.length - 1].date },
      issueCount: issues.length,
    }),
    '/api/summary': (f) => summarize(filterRows(rows, f)),
    '/api/rows': (f) => filterRows(rows, f),
    '/api/issues': () => issues,
  };

  return (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };

    if (req.method !== 'GET') return send(405, { error: 'GET only' });

    if (url.pathname.startsWith('/api/')) {
      const handler = api[url.pathname];
      if (!handler) return send(404, { error: 'not found' });
      const { filters, error } = parseFilters(url.searchParams);
      if (error) return send(400, { error });
      return send(200, handler(filters));
    }

    // Static files, confined to /public.
    const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(PUBLIC + path.sep)) return send(403, 'forbidden', 'text/plain');
    fs.readFile(file, (err, buf) => {
      if (err) return send(404, 'not found', 'text/plain');
      res.writeHead(200, { 'Content-Type': (TYPES[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8' });
      res.end(buf);
    });
  };
}

function createServer(raw) {
  return http.createServer(createHandler(raw));
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, () => console.log(`Service usage dashboard: http://localhost:${port}`));
}

module.exports = { createHandler, createServer };
