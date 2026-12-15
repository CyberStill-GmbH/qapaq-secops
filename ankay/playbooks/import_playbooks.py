"""Importa los playbooks de ankay/playbooks en la org del admin de Shuffle.

Idempotente (omite los que ya existen por nombre) y nunca activa webhooks: la contención queda con
qapaq_contencion_habilitada=false hasta su aprobación. Se ejecuta EN el host, como root:

  BASE=http://<IP del contenedor qapaq-shuffle-backend-1>:5001 \
    python3 ankay/playbooks/import_playbooks.py /opt/qapaq/src/ankay/playbooks

Lee SHUFFLE_ADMIN_USERNAME/PASSWORD de /opt/qapaq/secrets/compose.env; no imprime secretos.
"""
import glob
import json
import os
import re
import sys
import urllib.error
import urllib.request

env = {}
for line in open('/opt/qapaq/secrets/compose.env'):
    m = re.match(r'^([A-Z0-9_]+)=(.*)$', line.strip())
    if m:
        env.setdefault(m.group(1), m.group(2).strip("'\""))
BASE = os.environ['BASE']


def call(method, path, data=None, cookie=None):
    req = urllib.request.Request(BASE + path, method=method,
                                 data=json.dumps(data).encode() if data is not None else None)
    req.add_header('Content-Type', 'application/json')
    if cookie:
        req.add_header('Cookie', cookie)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {}), r.headers.get_all('Set-Cookie') or []
    except urllib.error.HTTPError as e:
        return e.code, {'error': e.read()[:300].decode(errors='replace')}, []


_, body, _ = call('POST', '/api/v1/login', {'username': env['SHUFFLE_ADMIN_USERNAME'], 'password': env['SHUFFLE_ADMIN_PASSWORD']})
token = next(c['value'] for c in body['cookies'] if c['key'] == 'session_token')
cookie = f'session_token={token}'
org_id = body['active_org']['id']
status, existing, _ = call('GET', '/api/v1/workflows', cookie=cookie)
assert status == 200, (status, existing)
names = {w.get('name') for w in existing}
print('workflows antes:', len(existing))

PLAYBOOKS = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
for path in sorted(glob.glob(os.path.join(PLAYBOOKS, '*.json'))):
    wf = json.load(open(path, encoding='utf-8'))
    name = wf['name']
    if name in names:
        print('ya existe:', name)
        continue
    status, created, _ = call('POST', '/api/v1/workflows', {'name': name, 'description': wf.get('description', '')}, cookie)
    assert status == 200 and created.get('id'), (status, created)
    wf.update(id=created['id'], org_id=org_id, previously_saved=True)
    for trigger in wf.get('triggers', []):
        if trigger.get('trigger_type') == 'WEBHOOK':
            trigger['status'] = 'stopped'  # nunca se exponen webhooks en la importación
    status, saved, _ = call('PUT', f"/api/v1/workflows/{created['id']}", wf, cookie)
    print('importado' if status == 200 else f'ERROR {status} {saved}', name)

status, after, _ = call('GET', '/api/v1/workflows', cookie=cookie)
print('workflows después:', len(after))
for w in after:
    flag = [v.get('value') for v in w.get('workflow_variables') or [] if v.get('name') == 'qapaq_contencion_habilitada']
    print(' -', w.get('name'), '| acciones', len(w.get('actions') or []), '| webhooks',
          [t.get('status') for t in w.get('triggers') or [] if t.get('trigger_type') == 'WEBHOOK'], '| contención', flag)
