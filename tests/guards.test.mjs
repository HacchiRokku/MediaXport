// SSRF guard self-checks (node --test). No network: literals + rejects only,
// plus one public IP literal that must pass without DNS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBlockedIp, validateUrl } from '../api/_lib/guards.js';

test('blocks private / loopback / metadata IPv4', () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '198.18.0.1', '224.0.0.1', '255.255.255.255']) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test('blocks private IPv6 incl. mapped forms', () => {
  for (const ip of ['::1', '::', 'fe80::1', 'fd00:ec2::254', 'fc00::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '64:ff9b::a9fe:a9fe']) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test('allows public IPs', () => {
  for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:2800:220:1:248:1893:25c8:1946', '::ffff:93.184.216.34']) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test('validateUrl rejects bad schemes, ports, hosts, literals', async () => {
  await assert.rejects(validateUrl('file:///etc/passwd'));
  await assert.rejects(validateUrl('ftp://example.com/x'));
  await assert.rejects(validateUrl('https://example.com:8080/x'));
  await assert.rejects(validateUrl('https://user:pw@example.com/x'));
  await assert.rejects(validateUrl('http://127.0.0.1/admin'));
  await assert.rejects(validateUrl('http://169.254.169.254/latest/meta-data'));
  await assert.rejects(validateUrl('http://[::1]/'));
  await assert.rejects(validateUrl('http://metadata.google.internal/'));
  await assert.rejects(validateUrl('not a url'));
});

test('validateUrl accepts a public IP literal on the default port', async () => {
  const url = await validateUrl('https://93.184.216.34/file.pdf');
  assert.equal(url.hostname, '93.184.216.34');
});
