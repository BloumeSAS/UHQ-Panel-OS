import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBody } from '../src/modules/proxy-engine/request-framing.ts';

const NEXT = 'GET http://blocked.com/ HTTP/1.1\r\n\r\n';
/** Ce qui part vers l'amont, les octets du client arrivant par morceaux de `size`. */
function forwarded(headers: string[], stream: string, size = 1e9): string {
  const plan = planBody(headers);
  let out = '';
  for (let i = 0; i < stream.length; i += size) out += plan.take(Buffer.from(stream.slice(i, i + size))).toString();
  return out;
}

test('sans corps : rien de plus ne passe', () => {
  assert.equal(forwarded(['Host: a.com'], NEXT), '');
  assert.equal(planBody(['Content-Length: 0']).hasBody, false);
});

test('Content-Length : exactement le corps', () => {
  for (const size of [1, 2, 1000]) assert.equal(forwarded(['Content-Length: 3'], 'abc' + NEXT, size), 'abc');
});

test('chunked : jusqu’au dernier morceau', () => {
  const body = '3;x=1\r\nabc\r\n0\r\nT: 1\r\n\r\n';
  for (const size of [1, 3, 1000]) assert.equal(forwarded(['Transfer-Encoding: chunked'], body + NEXT, size), body);
  assert.equal(forwarded(['Transfer-Encoding: chunked'], '0\n\n' + NEXT), '0');
  assert.equal(forwarded(['Transfer-Encoding: chunked'], 'zz\r\n' + NEXT), 'zz\r\n');
});

test('cadrage ambigu : un seul en-tête de cadrage, cohérent avec ce qui est relayé', () => {
  const both = planBody(['Content-Length: 99', 'Transfer-Encoding: chunked']);
  assert.deepEqual(both.headers, ['Transfer-Encoding: chunked']);
  for (const h of [['Content-Length: 3', 'Content-Length: 50'], ['Content-Length: 1e3'], ['Transfer-Encoding: gzip, chunked'], ['Content-Length : 9']]) {
    assert.deepEqual(planBody(h).headers, [], h.join());
    assert.equal(forwarded(h, NEXT), '');
  }
  assert.deepEqual(planBody(['X: a\nHost: blocked.com', ' plié', 'Accept: */*']).headers, ['Accept: */*']);
});
