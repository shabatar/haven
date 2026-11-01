import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { fetchPreview, isPublicAddress } from '../server/preview.js';

let server;
let port;
let hits = 0;

before(async () => {
  server = http.createServer((req, res) => {
    hits++;
    res.end('<title>internal page</title>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});
after(() => server.close());

test('private, loopback and link-local addresses are not public', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:192.168.1.1', 'not-an-ip']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
});

test('public addresses are allowed', () => {
  for (const ip of ['1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
});

test('previews never reach this computer, however the address is written', async () => {
  for (const host of ['127.0.0.1', 'localhost', '[::1]', '2130706433', '0x7f.0.0.1', '127.1', '[::ffff:127.0.0.1]']) {
    await assert.rejects(fetchPreview(`http://${host}:${port}/`, async () => 'blob'), /public internet|ECONNREFUSED|EADDRNOTAVAIL/, host);
  }
  assert.equal(hits, 0);
});

test('only http(s) links are fetched', async () => {
  await assert.rejects(fetchPreview('file:///etc/passwd', async () => 'blob'), /http\(s\)/);
});
