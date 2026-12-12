import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeVpnCheckProvider, parseVpnCheck, vpnCheckRequest,
} from '../src/modules/proxy-engine/vpn-check-providers.ts';

test('réglage vpnCheckProvider', () => {
  assert.equal(normalizeVpnCheckProvider('vpndetection'), 'vpndetection');
  assert.equal(normalizeVpnCheckProvider(' VPNDetection '), 'vpndetection');
  assert.equal(normalizeVpnCheckProvider('proxycheck'), 'proxycheck');
  assert.equal(normalizeVpnCheckProvider(''), 'proxycheck');
  assert.equal(normalizeVpnCheckProvider(undefined), 'proxycheck');
  assert.equal(normalizeVpnCheckProvider('inconnu'), 'proxycheck');
});

test('requête proxycheck.io inchangée', () => {
  assert.deepEqual(vpnCheckRequest('proxycheck', '1.2.3.4', ''), {
    url: 'https://proxycheck.io/v2/1.2.3.4?vpn=1&asn=0', headers: {},
  });
  assert.equal(vpnCheckRequest('proxycheck', '1.2.3.4', 'k&1').url, 'https://proxycheck.io/v2/1.2.3.4?vpn=1&asn=0&key=k%261');
});

test('requête VPNDetection : clé en en-tête Bearer, optionnelle', () => {
  assert.deepEqual(vpnCheckRequest('vpndetection', '2001:db8::1', ''), {
    url: 'https://api.vpndetection.io/2001%3Adb8%3A%3A1', headers: {},
  });
  assert.deepEqual(vpnCheckRequest('vpndetection', '1.2.3.4', 'abc').headers, { authorization: 'Bearer abc' });
});

test('réponse proxycheck.io', () => {
  assert.equal(parseVpnCheck('proxycheck', '1.2.3.4', { status: 'ok', '1.2.3.4': { proxy: 'yes' } }), true);
  assert.equal(parseVpnCheck('proxycheck', '1.2.3.4', { status: 'ok', '1.2.3.4': { proxy: 'no' } }), false);
  assert.equal(parseVpnCheck('proxycheck', '1.2.3.4', { status: 'denied', message: 'quota' }), null);
});

test('réponse VPNDetection : VPN ou Tor bloquent, sans is_vpn rien ne tranche', () => {
  assert.equal(parseVpnCheck('vpndetection', '146.70.55.196', { ip: '146.70.55.196', is_vpn: true, is_tor: false }), true);
  assert.equal(parseVpnCheck('vpndetection', '185.220.101.1', { ip: '185.220.101.1', is_tor: true }), true);
  assert.equal(parseVpnCheck('vpndetection', '8.8.8.8', { ip: '8.8.8.8', is_vpn: false, is_tor: false }), false);
  assert.equal(parseVpnCheck('vpndetection', '8.8.8.8', { ip: '8.8.8.8', is_tor: false }), null);
  assert.equal(parseVpnCheck('vpndetection', '8.8.8.8', null), null);
});
