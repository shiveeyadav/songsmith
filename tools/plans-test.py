# Server: DATA_DIR=/tmp/ssp PORT=3966 DEMO_MUSIC=1 DAILY_SONGS=2 STRIPE_SECRET_KEY=sk_test_x STRIPE_API=http://localhost:4999/ node server.js, plus node tools/stripe-mock.js
from playwright.sync_api import sync_playwright
import json,urllib.request
U='http://localhost:3966'
ok=lambda c,m: print(('PASS ' if c else 'FAIL ')+m)
def api(path,body=None,tok=''):
    req=urllib.request.Request(U+'/api/'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Content-Type':'application/json','Authorization':'Bearer '+tok})
    try: return json.loads(urllib.request.urlopen(req).read())
    except urllib.error.HTTPError as e: return {'_status':e.code,**json.loads(e.read())}
r=api('register',{'name':'planuser','password':'secret123','email':str('planuser')+'@x.io'}); tok=r.get('token'); ok(bool(tok),'register '+str(r)[:80])
me=api('me',tok=tok); ok(me['plan']=='free' and me['left']==2 and me['per']=='day','free quota '+str(me)[:120])
s=api('songs',{'mode':'simple','idea':'a song about rain'},tok); ok(s.get('left')==0,'two versions used '+str(s)[:100])
s=api('songs',{'mode':'simple','idea':'again','versions':1},tok); ok(s.get('_status')==429 and 'upgrade' in s['error'],'blocked at limit '+str(s)[:120])
ok(api('plans')['payments']==True,'plans list')
with sync_playwright() as p:
    br=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    for name,vp in [('desk',{'width':1300,'height':900}),('phone',{'width':390,'height':844})]:
        if name=='phone':
            tok2=api('register',{'name':'planuser2','password':'secret123','email':str('planuser2')+'@x.io'})['token']; t=tok2
        else: t=tok
        ctx=br.new_context(viewport=vp); pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto(U+'/'); pg.evaluate(f"localStorage.setItem('ss_token','{t}')"); pg.goto(U+'/plans'); pg.wait_for_selector('.plan')
        ok(pg.locator('.plan').count()==3 and 'Most popular' in pg.text_content('.plans'),name+' plans page'); pg.screenshot(path=f'/tmp/sst/plans_{name}.png',full_page=True)
        pg.click('[data-plan="pro"]'); pg.wait_for_url('**/plans'); pg.wait_for_timeout(1500)
        ok('Pro plan' in pg.text_content('#who') and 'this month' in pg.text_content('#who'),name+' upgraded to Pro: '+pg.text_content('#who'))
        ok(pg.locator('#manage').count()==1,name+' manage billing shown')
        ok(not errs,name+' errors '+str(errs[:2]))
    br.close()
me=api('me',tok=tok); ok(me['plan']=='pro' and me['left']==500-2 and me['canManage'],'pro quota counts month '+str(me)[:140])
s=api('songs',{'mode':'simple','idea':'pro song','versions':1},tok); ok(s['songs'][0]['commercial']==True and s['left']==497,'paid song is commercial')
ok(api('billing/checkout',{'plan':'premier'},tok).get('_status')==400,'switching goes via manage billing')
ok('url' in api('billing/portal',{},tok),'billing portal sets itself up')
