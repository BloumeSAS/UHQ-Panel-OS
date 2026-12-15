import json, sys, time, urllib.request, subprocess, base64, socket
B = 'http://localhost:18000'
FARM = sys.argv[1]; N = int(sys.argv[2])
def call(method, path, body=None, token=None, key=None):
    req = urllib.request.Request(B + path, method=method, data=json.dumps(body).encode() if body is not None else None)
    req.add_header('Content-Type', 'application/json')
    if token: req.add_header('Authorization', 'Bearer ' + token)
    if key: req.add_header('X-API-Key', key)
    try:
        with urllib.request.urlopen(req, timeout=60) as r: return json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        return {'_http': e.code, '_body': e.read().decode()[:300]}
r = call('POST', '/api/panel/setup', {'email': 'admin@test.local', 'password': 'TestPassw0rd!x'})
token = r.get('token'); print('setup', 'ok' if token else r)
if not token:
    r = call('POST', '/api/panel/auth/login', {'email': 'admin@test.local', 'password': 'TestPassw0rd!x'}); token = r.get('token'); print('login', bool(token), r if not token else '')
key = call('GET', '/api/panel/settings/api-key', token=token).get('apiKey'); print('apiKey', bool(key))
print('pool', call('POST', '/api/panel/proxy-pools', {'name': 'vpntest'}, token=token))
links = '\n'.join('ss://%s@%s:%d#t%d' % (base64.b64encode(('aes-128-gcm:pw%d' % i).encode()).decode(), FARM, 21000 + i, i) for i in range(N))
print('import', call('POST', '/api/panel/vpn/import', {'text': links, 'pool': 'vpntest'}, token=token))
print('maxTunnels', call('PUT', '/api/panel/vpn/settings', {'maxTunnels': N}, token=token))
t0 = time.time()
while time.time() - t0 < 240:
    st = call('GET', '/api/panel/vpn/status', token=token)
    up = sum(1 for x in st.get('tunnels', []) if x['state'] == 'up'); tot = len(st.get('tunnels', []))
    print('t=%ds up=%d tunnels=%d caps=%s' % (time.time() - t0, up, tot, {k: v for k, v in st.get('capabilities', {}).items() if k in ('singbox', 'openvpn')}))
    if up >= N: break
    time.sleep(10)
sub = call('POST', '/api/v1/sub-user/create', {'username': 'e2euser', 'password': 'e2epass12345', 'pool': 'vpntest', 'label': 'e2e'}, key=key)
print('sub-user', json.dumps(sub)[:300])
