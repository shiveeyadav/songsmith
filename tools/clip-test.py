# Lyric video clip: a 15-second clip from the chorus records and downloads. Starts its own server (demo music).
import subprocess, os, time, json, urllib.request, random
from playwright.sync_api import sync_playwright
P = 3969; U = f'http://localhost:{P}'; R = []
srv = subprocess.Popen(['node', 'server.js'], env={**os.environ, 'PORT': str(P), 'DATA_DIR': '/tmp/ss-clip', 'DEMO_MUSIC': '1'}, stdout=subprocess.DEVNULL); time.sleep(1.2)
def ok(c, m): R.append(bool(c)); print(('PASS ' if c else 'FAIL ') + m, flush=True)
def api(p, b=None, t=''):
    r = urllib.request.Request(U + '/api/' + p, data=json.dumps(b).encode() if b is not None else None, headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + t})
    try: return json.loads(urllib.request.urlopen(r).read())
    except urllib.error.HTTPError as e: return {'_status': e.code, **json.loads(e.read())}
n = 'clip' + str(random.randint(1, 10**7)); t = api('register', {'name': n, 'password': 'secret123', 'email': n + '@x.io'})['token']
sid = api('songs', {'mode': 'simple', 'idea': 'a happy song about Sunday mornings', 'versions': 1}, t)['songs'][0]['id']
for i in range(60):
    s = [x for x in api('songs', t=t)['songs'] if x['id'] == sid][0]
    if s['status'] == 'ready': break
    time.sleep(1)
ok(s['status'] == 'ready', 'demo song ready (' + str(round(s.get('duration') or 0)) + ' s)')
with sync_playwright() as p:
    br = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required']); ctx = br.new_context(accept_downloads=True); pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(U + '/'); pg.evaluate(f"localStorage.setItem('ss_token','{t}')"); pg.goto(U + '/song/' + sid); pg.wait_for_selector('#vid', state='attached')
    pg.evaluate("document.querySelector('#vid').click()"); pg.wait_for_selector('#vcan'); pg.click('[data-f=story]'); pg.click('[data-l="15"]')
    ok(pg.evaluate("document.querySelector('#vcan').height") == 1280, 'story format is 9:16')
    t0 = time.time(); pg.click('#vGo'); pg.wait_for_selector('#vst a', timeout=60000); took = time.time() - t0
    dur = s.get('duration') or 0; ok(took <= min(15, dur) + 12, f'clip recorded in {took:.0f} s (song {dur:.0f} s, clip 15 s)')
    with pg.expect_download() as d: pg.evaluate("document.querySelector('#vst a').click()")
    sz = os.path.getsize(d.value.path()); ok(sz > 20000 and d.value.suggested_filename.endswith(('.mp4', '.webm')), f'video downloads ({d.value.suggested_filename}, {sz // 1024} KB)')
    ok(not errs, 'no page errors ' + str(errs[:2])); br.close()
srv.kill(); print(f'\n{sum(R)} passed, {len(R) - sum(R)} failed')
