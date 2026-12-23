# Suno 2026 extras: Daily Song Challenge, For you + My Taste, Style influence, Mashup, Use as sample.
# Server: DATA_DIR=/tmp/ss2 PORT=3967 DEMO_MUSIC=1 node server.js
from playwright.sync_api import sync_playwright
import json,urllib.request,time,random
U='http://localhost:3967'; ok=lambda c,m: print(('PASS ' if c else 'FAIL ')+m)
def api(path,body=None,tok=''):
    req=urllib.request.Request(U+'/api/'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Content-Type':'application/json','Authorization':'Bearer '+tok})
    try: return json.loads(urllib.request.urlopen(req).read())
    except urllib.error.HTTPError as e: return {'_status':e.code,**json.loads(e.read())}
def ready(tok,n):
    for i in range(40):
        ss=api('songs',tok=tok)['songs']
        if len([x for x in ss if x['status']=='ready'])>=n: return ss
        time.sleep(1)
    return ss
r=random.randint(100,999); t1=api('register',{'name':f'sam{r}','password':'secret123','email':str(f'sam{r}')+'@x.io'})['token']; t2=api('register',{'name':f'lia{r}','password':'secret123','email':str(f'lia{r}')+'@x.io'})['token']
api('songs',{'mode':'custom','title':'Ocean Lights','style':'dreamy synthpop, female vocals','lyrics':'[Verse]\nWaves are calling me tonight\n\n[Chorus]\nOcean lights, ocean lights','versions':1},t2)
api('songs',{'mode':'custom','title':'Dust Road','style':'country rock, harmonica','lyrics':'[Verse]\nDriving down a dusty road\n\n[Chorus]\nTake me home','versions':1},t2)
ss=ready(t2,2); a,b=[x for x in ss if x['title']=='Ocean Lights'][0],[x for x in ss if x['title']=='Dust Road'][0]
with sync_playwright() as p:
    br=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    for name,vp in [('desk',{'width':1300,'height':900}),('phone',{'width':390,'height':844})]:
        ctx=br.new_context(viewport=vp); pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.route('https://fonts.googleapis.com/**',lambda r:r.fulfill(status=200,content_type='text/css',body=''))
        pg.goto(U+'/'); pg.evaluate(f"localStorage.setItem('ss_token','{t1}')"); pg.goto(U+'/'); pg.wait_for_selector('.chal'); ok('Daily Song Challenge' in pg.text_content('.chal'),name+' daily challenge on Discover')
        pg.click('#chgo'); pg.wait_for_url('**/create'); pg.wait_for_selector('#idea'); ok(pg.input_value('#idea')!='' and pg.locator('.chal.small').count()==1,name+' challenge prompt goes into Create')
        pg.wait_for_selector('#taste #tedit'); pg.click('#tedit'); pg.click('[data-tp="lo-fi"]'); pg.click('#tsave'); pg.wait_for_selector('#taste [data-chip="lo-fi"]'); ok(True,name+' my taste saved')
        pg.click('.adv summary') if not pg.locator('#sinf').is_visible() else None; pg.fill('#sinf','90') if False else pg.evaluate("document.querySelector('#sinf').value=90")
        pg.fill('#style','lo-fi, chill') if pg.locator('#style').count() else None; pg.click('#make'); pg.wait_for_timeout(1500); mine=api('songs',tok=t1)['songs']; ok(any(x.get('challenge') for x in mine) and True ,name+' challenge entry'); ok(any('strictly in this style' in (x['style'] or '') for x in mine),name+' style influence 90% reaches the prompt: '+str([x['style'] for x in mine][:1]))
        pg.goto(U+'/'); pg.wait_for_selector('[data-s="foryou"]'); pg.click('[data-s="foryou"]'); pg.wait_for_function("!document.querySelector('#g').textContent.includes('Loading')"); ok('lo-fi' in pg.text_content('#g') or pg.locator('#g .card').count()>0,name+' For you feed')
        pg.goto(U+'/song/'+a['id']); pg.wait_for_selector('#msh',state='attached'); pg.click('[data-dd] >> nth=0'); pg.click('#msh'); pg.wait_for_selector(f'[data-mh="{b["id"]}"]'); pg.click(f'[data-mh="{b["id"]}"]'); pg.click('#mhGo'); pg.wait_for_url('**/song/**'); pg.wait_for_selector('.by:has-text("mashup of")',timeout=10000)
        t=pg.text_content('.songpage'); ok('Ocean Lights × Dust Road' in t and 'mashup of' in t,name+' mashup made')
        pg.goto(U+'/song/'+a['id']); pg.wait_for_selector('#smp',state='attached'); pg.click('[data-dd] >> nth=0'); pg.click('#smp'); pg.fill('#spa','0'); pg.fill('#spb','3'); pg.fill('#sps','boom bap hip hop'); pg.click('#spGo'); pg.wait_for_url('**/song/**',timeout=20000); pg.wait_for_selector('.by:has-text("samples")',timeout=10000); ok('Sampled: Ocean Lights' in pg.text_content('.songpage'),name+' song built from a sample')
        ok(not errs,name+' no errors '+str(errs[:2])); ctx.close()
    br.close()
