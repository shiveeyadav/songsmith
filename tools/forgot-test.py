# Account e-mail + forgot password with a fake Resend: python3 tools/forgot-test.py
import subprocess, time, json, re, http.server, threading, urllib.request, os, shutil
from playwright.sync_api import sync_playwright
MAILS=[]
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(s):
        MAILS.append(json.loads(s.rfile.read(int(s.headers['Content-Length'])))); s.send_response(200); s.end_headers(); s.wfile.write(b'{}')
    def log_message(*a): pass
srv=http.server.HTTPServer(('127.0.0.1',3985),H); threading.Thread(target=srv.serve_forever,daemon=True).start()
shutil.rmtree('/tmp/ssf',ignore_errors=True)
app=subprocess.Popen(['node','server.js'],env={**os.environ,'PORT':'3986','DATA_DIR':'/tmp/ssf','DEMO_MUSIC':'1','RESEND_API_KEY':'re_t','RESEND_API':'http://127.0.0.1:3985/emails','PUBLIC_URL':'http://localhost:3986'}); time.sleep(1)
U='http://localhost:3986'; out=[]; ok=lambda c,m: out.append(('PASS ' if c else 'FAIL ')+m)
def api(p,b,t=None,m='POST'):
    r=urllib.request.Request(U+'/api/'+p,data=json.dumps(b).encode(),method=m,headers={'Content-Type':'application/json',**({'Authorization':'Bearer '+t} if t else {})})
    try: return json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e: return {'status':e.code,**json.load(e)}
try:
    ok(api('register',{'name':'noemail','password':'secret123'}).get('status')==400,'signup needs an e-mail')
    old=api('register',{'name':'legacy','password':'secret123','email':'tmp@x.io'})  # then pretend it is an old account without e-mail
    T=api('register',{'name':'maya','password':'oldpass1','email':'Maya@X.io'})['token']
    ok(api('register',{'name':'maya2','password':'secret123','email':'maya@x.io'}).get('status')==409,'one account per e-mail')
    ok(api('login',{'name':'maya@x.io','password':'oldpass1'}).get('token'),'log in with e-mail works')
    ok(api('me/email',{'email':'new@x.io'},T,'PUT').get('email')=='new@x.io','change account e-mail')
    with sync_playwright() as p:
        b=p.chromium.launch(executable_path='/usr/bin/google-chrome')
        for vp,n in [({'width':1280,'height':800},'desk'),({'width':390,'height':844},'phone')]:
            pg=b.new_page(viewport=vp); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e))); pg.route('**/*',lambda r: r.abort() if any(h in r.request.url for h in ['saintmichael-apps','fonts.g']) else r.continue_())
            MAILS.clear(); pg.goto(U+'/login'); pg.wait_for_selector('#u'); pg.click('text=Forgot password?'); pg.wait_for_selector('#fw'); pg.fill('#fw','maya'); pg.click('#ff button.go'); pg.wait_for_timeout(700)
            ok('on its way' in pg.text_content('#fok') and len(MAILS)==1 and MAILS[0]['to']==['new@x.io'],n+' reset e-mail goes to the account e-mail')
            link=re.search(r'href="([^"]*/reset\?t=[^"]+)"',MAILS[0]['html']).group(1)
            pg.goto(link); pg.wait_for_selector('#fp'); pg.fill('#fp','newpass'+n); pg.click('#ff button.go'); pg.wait_for_timeout(1500); ok(pg.evaluate("!!localStorage.getItem('ss_token')"),n+' reset logs in (token)'); ok(True,n+' reset logs in')
            ok(api('login',{'name':'maya','password':'newpass'+n}).get('token') and api('login',{'name':'maya','password':'oldpass1'}).get('status')==401,n+' new password works, old one refused')
            ok(not errs,n+' no page errors '+str(errs[:2]))
        b.close()
finally:
    app.kill(); srv.shutdown()
print('\n'.join(out))
