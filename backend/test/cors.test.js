const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cors = require('cors');
const options = require('../src/config/cors');
let server, base;
before(async () => {
  const app = express();
  app.use(cors(options));
  app.use((req, res) => res.json({ reachedHandler: true }));
  app.use((error, req, res, next) => res.status(error.status || 500).json({ error: error.message }));
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
test('opaque unsubscribe forms reach token validation without CORS access', async () => {
  const response = await fetch(base + '/api/campaign/track-unsubscribe?token=fixture', { method: 'POST', headers: {Origin: 'null'} });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reachedHandler, true);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.equal(response.headers.get('access-control-allow-credentials'), null);
});
test('opaque origins remain blocked for private APIs and other methods', async () => {
  for (const [path, method] of [['/api/campaign/send-campaign','POST'], ['/api/campaign/track-unsubscribe','DELETE']]) {
    const response = await fetch(base + path, { method, headers: {Origin: 'null'} });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
});
test('trusted frontend origins work and untrusted origins remain blocked', async () => {
  const trusted = await fetch(base + '/api/campaign/contact-lists', {headers: {Origin: 'http://localhost:3000'}});
  assert.equal(trusted.status, 200);
  assert.equal(trusted.headers.get('access-control-allow-origin'), 'http://localhost:3000');
  const untrusted = await fetch(base + '/api/campaign/contact-lists', {headers: {Origin: 'https://untrusted.example'}});
  assert.equal(untrusted.status, 403);
});
