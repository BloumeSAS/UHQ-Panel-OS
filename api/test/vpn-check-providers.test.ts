import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeVpnCheckProvider, parseVpnCheck, vpnCheckKeySetting, vpnCheckRequest,
} from '../src/modules/proxy-engine/vpn-check-providers.ts';

test('réglage vpnCheckProvider', () => {
  assert.equal(normalizeVpnCheckProvider('vpndetection'), 'vpndetection');
  assert.equal(normalizeVpnCheckProvider(' VPNDetection '), 'vpndetection');
  assert.equal(normalizeVpnCheckProvider('ip2location'), 'ip2location');
  assert.equal(normalizeVpnCheckProvider('proxycheck'), 'proxycheck');
  assert.equal(normalizeVpnCheckProvider(''), 'proxycheck');
  assert.equal(normalizeVpnCheckProvider(undefined), 'proxycheck');
  assert.equal(normalizeVpnCheckProvider('inconnu'), 'proxycheck');
});

test('une clé par service', () => {
  assert.equal(vpnCheckKeySetting('proxycheck'), 'vpnCheckApiKey');
  assert.equal(vpnCheckKeySetting('vpndetection'), 'vpnDetectionApiKey');
  assert.equal(vpnCheckKeySetting('ip2location'), 'ip2locationApiKey');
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

test('réponse proxycheck.io : une erreur ne se met pas en cache', () => {
  assert.deepEqual(parseVpnCheck('proxycheck', '1.2.3.4', { status: 'ok', '1.2.3.4': { proxy: 'yes' } }), { vpn: true, cache: true });
  assert.deepEqual(parseVpnCheck('proxycheck', '1.2.3.4', { status: 'ok', '1.2.3.4': { proxy: 'no' } }), { vpn: false, cache: true });
  assert.deepEqual(parseVpnCheck('proxycheck', '1.2.3.4', { status: 'denied', message: 'quota' }), { vpn: null, cache: false });
  assert.deepEqual(parseVpnCheck('proxycheck', '1.2.3.4', null), { vpn: null, cache: false });
});

test('réponse VPNDetection : VPN ou Tor bloquent, sans is_vpn rien ne tranche', () => {
  assert.deepEqual(parseVpnCheck('vpndetection', '146.70.55.196', { ip: '146.70.55.196', is_vpn: true, is_tor: false }), { vpn: true, cache: true });
  assert.deepEqual(parseVpnCheck('vpndetection', '185.220.101.1', { ip: '185.220.101.1', is_tor: true }), { vpn: true, cache: true });
  assert.deepEqual(parseVpnCheck('vpndetection', '8.8.8.8', { ip: '8.8.8.8', is_vpn: false, is_tor: false }), { vpn: false, cache: true });
  assert.deepEqual(parseVpnCheck('vpndetection', '8.8.8.8', { ip: '8.8.8.8', is_tor: false }), { vpn: null, cache: true });
  assert.deepEqual(parseVpnCheck('vpndetection', '8.8.8.8', null), { vpn: null, cache: false });
});

test('requête IP2Location.io : clé en paramètre, optionnelle', () => {
  assert.deepEqual(vpnCheckRequest('ip2location', '2001:db8::1', ''), {
    url: 'https://api.ip2location.io/?ip=2001%3Adb8%3A%3A1', headers: {},
  });
  assert.equal(vpnCheckRequest('ip2location', '1.2.3.4', 'k&1').url, 'https://api.ip2location.io/?ip=1.2.3.4&key=k%261');
});

test('réponse IP2Location.io : is_proxy tranche, une erreur ne se met pas en cache', () => {
  assert.deepEqual(parseVpnCheck('ip2location', '8.8.8.8', { ip: '8.8.8.8', country_code: 'US', is_proxy: false }), { vpn: false, cache: true });
  assert.deepEqual(parseVpnCheck('ip2location', '1.2.3.4', { ip: '1.2.3.4', is_proxy: true }), { vpn: true, cache: true });
  assert.deepEqual(parseVpnCheck('ip2location', '1.2.3.4', { ip: '1.2.3.4', country_code: 'US' }), { vpn: null, cache: true });
  assert.deepEqual(parseVpnCheck('ip2location', '1.2.3.4', { error: { error_code: 10003, error_message: 'Invalid API key.' } }), { vpn: null, cache: false });
  assert.deepEqual(parseVpnCheck('ip2location', '1.2.3.4', null), { vpn: null, cache: false });
});
