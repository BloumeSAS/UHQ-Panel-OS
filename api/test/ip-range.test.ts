import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCloudflareIp, isPrivateIp } from '../src/common/utils/ip-range.ts';

test('isCloudflareIp matches valid Cloudflare IPv4, IPv4-mapped, and IPv6 addresses', () => {
  assert.equal(isCloudflareIp('104.16.0.1'), true);
  assert.equal(isCloudflareIp('::ffff:104.16.0.1'), true);
  assert.equal(isCloudflareIp('2606:4700::1'), true);
  assert.equal(isCloudflareIp('8.8.8.8'), false);
  assert.equal(isCloudflareIp('2001:db8::1'), false);
});

test('isPrivateIp matches valid private IPv4 and IPv6 ranges only', () => {
  for (const ip of ['10.0.0.1', '127.0.0.1', '192.168.1.1', '172.16.0.1', '172.31.255.255', '169.254.1.1']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['::1', '0:0:0:0:0:0:0:1', 'fc00::1', 'fd12:3456::1']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['172.15.255.255', '172.32.0.1', '8.8.8.8', 'fe80::1']) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
});

test('isCloudflareIp rejects malformed IPv4 octets', () => {
  for (const ip of ['104.16..1', '104.16. .1', '0x68.16.0.1', '104.16.+0.1']) {
    assert.equal(isCloudflareIp(ip), false, ip);
  }
});

test('isPrivateIp rejects malformed IPv4 octets and non-ULA / non-IPv6 fc/fd strings', () => {
  for (const ip of ['10..0.1', '172.16..1', '...', 'fd.example.com', 'fc-proxy', 'fc::1']) {
    assert.equal(isPrivateIp(ip), false, ip);
  }
});
