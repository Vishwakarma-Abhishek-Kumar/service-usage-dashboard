'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server');

let server, base;
test.before(async () => {
  server = createServer();
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };

test('GET /api/meta lists the 8 cleaned services and the date range', async () => {
  const { status, body } = await get('/api/meta');
  assert.equal(status, 200);
  assert.equal(body.services.length, 8);
  assert.ok(!body.services.includes('Payments-API'));
  assert.deepEqual(body.range, { from: '2026-10-01', to: '2026-10-30' });
});

test('GET /api/summary filters by service and date range', async () => {
  const { body } = await get('/api/summary?service=search&from=2026-10-10&to=2026-10-30');
  assert.deepEqual(body.services.map((s) => s.service), ['search']);
  assert.deepEqual(body.range, { from: '2026-10-10', to: '2026-10-30' });
  assert.equal(body.alerts[0].service, 'search');
});

test('GET /api/rows supports search', async () => {
  const { body } = await get('/api/rows?q=eu-west');
  assert.equal(body.length, 30);
  assert.ok(body.every((r) => r.service === 'reports'));
});

test('bad parameters get a 400 with a reason', async () => {
  assert.equal((await get('/api/summary?service=nope')).status, 400);
  assert.equal((await get('/api/summary?from=10/01/2026')).status, 400);
  assert.equal((await get('/api/summary?from=2026-10-20&to=2026-10-01')).status, 400);
});

test('static files cannot escape public/', async () => {
  const r = await fetch(base + '/..%2fserver.js');
  assert.notEqual(r.status, 200);
});

test('api/index.js (the Vercel function) answers with the same handler', async () => {
  const http = require('http');
  const handler = require('../api/index.js');
  assert.equal(typeof handler, 'function');
  const s = http.createServer(handler);
  await new Promise((r) => s.listen(0, r));
  try {
    const r = await fetch(`http://127.0.0.1:${s.address().port}/api/summary?service=search`);
    const body = await r.json();
    assert.equal(r.status, 200);
    assert.equal(body.alerts[0].service, 'search');
  } finally {
    s.close();
  }
});
