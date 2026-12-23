# Full-screen Now Playing. Server: DATA_DIR=/tmp/ss3 PORT=3968 DEMO_MUSIC=1 node server.js
from playwright.sync_api import sync_playwright
import json,urllib.request,time,random
U='http://localhost:3968'; ok=lambda c,m: print(('PASS ' if c else 'FAIL ')+m)
def api(p,b=None,t=''):
    r=urllib.request.Request(U+'/api/'+p,data=json.dumps(b).encode() if b is not None else None,headers={'Content-Type':'application/json','Authorization':'Bearer '+t}); return json.loads(urllib.request.urlopen(r).read())
t=api('register',{'name':'np'+str(random.randint(100,999)),'password':'secret123','email':'np'+str(random.randint(1000,99999))+'@x.io'})['token']
for n in ['One','Two']: api('songs',{'mode':'custom','title':'Song '+n,'style':'pop','lyrics':'[Verse]\nLine one here\nLine two here\nLine three here\n\n[Chorus]\nSing it loud\nSing it proud','versions':1},t)
for i in range(30):
    ss=api('songs',t=t)['songs']
    if len([x for x in ss if x['status']=='ready'])>=2: break
    time.sleep(1)
sid=[x for x in ss if x['status']=='ready'][0]['id']
with sync_playwright() as p:
    br=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox','--autoplay-policy=no-user-gesture-required'])
    for tag,vp in [('desk',{'width':1300,'height':860}),('phone',{'width':390,'height':844})]:
        pg=br.new_page(viewport=vp); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.route('https://fonts.googleapis.com/**',lambda r:r.fulfill(status=200,content_type='text/css',body=''))
        pg.goto(U+'/'); pg.evaluate(f"localStorage.setItem('ss_token','{t}')"); pg.goto(U+'/song/'+sid); pg.wait_for_selector('#lyr, .songpage')
        pg.evaluate("(async()=>{const s=(await (await fetch('/api/songs',{headers:{Authorization:'Bearer '+localStorage.getItem('ss_token')}})).json()).songs.filter(x=>x.status==='ready'); play(s[0], s);})()"); pg.wait_for_selector('#player:not([hidden])')
        pg.click('#pCover'); pg.wait_for_selector('#np:not([hidden])'); ok('Song' in pg.text_content('#npT'),tag+' now playing opens')
        ok(pg.locator('#npL p').count()==5,tag+' lyrics shown without section tags')
        pg.evaluate("audio.currentTime = audio.duration*0.7"); pg.wait_for_timeout(700); ok(pg.locator('#npL p.now').count()==1,tag+' current lyric line lights up')
        pg.click('#npShuf'); ok('on' in pg.get_attribute('#npShuf','class'),tag+' shuffle on'); pg.click('#npRep'); pg.click('#npRep'); ok(pg.text_content('#npRep')=='🔂',tag+' repeat one')
        pg.screenshot(path=f'/tmp/np_{tag}.png'); pg.keyboard.press('Escape'); pg.wait_for_timeout(300); ok(pg.locator('#np').is_hidden(),tag+' closes')
        ok(not errs,tag+' no errors '+str(errs[:2])); pg.close()
    br.close()
