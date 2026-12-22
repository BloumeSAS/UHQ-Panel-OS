import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDomainBlocked, requestHosts } from '../src/common/utils/proxy-format.ts';

const refused = (method: string, path: string, headers: string[] = []) =>
  requestHosts(method, path, headers).some((h) => isDomainBlocked(h, 'blocked.com, é.fr'));

test('écritures équivalentes du même hôte', () => {
  for (const t of ['blocked.com:443', 'BLOCKED.com.:443', 'blocked.com..:443', 'bl%6Fcked.com:443', 'api.blocked.com.:443'])
    assert.equal(refused('CONNECT', t), true, t);
  assert.equal(refused('CONNECT', Buffer.from('é.fr:443').toString('latin1')), true);
  for (const t of ['allowed.com:443', 'notblocked.com:443', 'blocked.com.allowed.com:443']) assert.equal(refused('CONNECT', t), false, t);
});

test('HTTP en clair : URL et tous les en-têtes Host', () => {
  assert.equal(refused('GET', 'http://blocked.com/', ['Host: allowed.com']), true);
  assert.equal(refused('GET', 'http://allowed.com/', ['Host: blocked.com']), true);
  assert.equal(refused('GET', 'http://allowed.com/', ['Host: allowed.com', 'Host: blocked.com']), true);
  assert.equal(refused('GET', '@blocked.com/', ['Host: allowed.com']), true);
  assert.equal(refused('GET', 'http://allowed.com\\@blocked.com/', ['Host: allowed.com']), true);
  assert.equal(refused('GET', 'http://user@blocked.com./x', []), true);
  assert.equal(refused('GET', 'http://allowed.com/?u=http://blocked.com', ['Host: allowed.com']), false);
});
