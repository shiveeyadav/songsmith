# needs the server from plans-test (DEMO_MUSIC=1, mock Stripe): a Pro user downloads a WAV, a free user is sent to Plans
from playwright.sync_api import sync_playwright
import json,urllib.request,time
U='http://localhost:3966'
ok=lambda c,m: print(('PASS ' if c else 'FAIL ')+m)
def api(p,b=None,t=''):
    r=urllib.request.Request(U+'/api/'+p,data=json.dumps(b).encode() if b is not None else None,headers={'Content-Type':'application/json','Authorization':'Bearer '+t})
    try: return json.loads(urllib.request.urlopen(r).read())
    except urllib.error.HTTPError as e: return {'_status':e.code,**json.loads(e.read())}
t=api('register',{'name':'wavpro','password':'secret123','email':str('wavpro')+'@x.io'})['token']
co=api('billing/checkout',{'plan':'pro'},t); api('billing/confirm',{'session':'cs_test1'},t)
sid=api('songs',{'mode':'simple','idea':'wav test','versions':1},t)['songs'][0]['id']
for i in range(60):
    if api('songs/'+sid,tok:=None) if False else None: pass
    s=[x for x in api('songs',t=t)['songs'] if x['id']==sid][0]
    if s['status']=='ready': break
    time.sleep(1)
ok(s['status']=='ready','demo song ready')
with sync_playwright() as p:
    br=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox']); ctx=br.new_context(accept_downloads=True); pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(U+'/'); pg.evaluate(f"localStorage.setItem('ss_token','{t}')"); pg.goto(U+'/song/'+sid); pg.wait_for_selector('#wav',state='attached'); print('dd count',pg.locator('.dd [data-dd]').count(), pg.locator('#wav').evaluate('e=>e.closest(".dd").querySelector("[data-dd]").outerHTML'))
    pg.click('.dd [data-dd] >> nth=-1'); 
    with pg.expect_download(timeout=30000) as d: pg.click('#wav')
    f=d.value.path(); head=open(f,'rb').read(12); ok(head[:4]==b'RIFF' and head[8:12]==b'WAVE','Pro user gets a real WAV file ('+d.value.suggested_filename+')')
    t2=api('register',{'name':'wavfree','password':'secret123','email':str('wavfree')+'@x.io'})['token']; pg.evaluate(f"localStorage.setItem('ss_token','{t2}')"); pg.goto(U+'/song/'+sid); pg.wait_for_selector('#wav',state='attached'); pg.click('.dd [data-dd] >> nth=-1'); pg.click('#wav'); pg.wait_for_timeout(800)
    ok('/plans' in pg.url,'free user is sent to Plans')
    ok(not errs,'no page errors '+str(errs[:2])); br.close()
