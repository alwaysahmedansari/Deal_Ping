"""Optional local Chromium smoke test. Requires Python playwright and Chromium.
All network calls are intercepted; no production accounts or services are used.
Run from any directory: python tests/browser-smoke.py
"""
import json, os, mimetypes
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
source=(ROOT/'tests/cloud.test.js').read_text()
fake=source[source.index('function fakeDb('):source.index('\nfunction env(')]
uid='11111111-1111-4111-8111-111111111111'
cid='33333333-3333-4333-8333-333333333333'
t1='2026-01-01T00:00:00.000Z';t2='2026-01-02T00:00:00.000Z'
initial={'conversations':[{'id':cid,'user_id':uid,'title':'Smoke chat','kind':'discover','created_at':t1,'updated_at':t2}], 'messages':[{'id':'44444444-4444-4444-8444-444444444444','user_id':uid,'conversation_id':cid,'role':'user','content':'Smoke question','metadata':{},'created_at':t1},{'id':'55555555-5555-4555-8555-555555555555','user_id':uid,'conversation_id':cid,'role':'assistant','content':'Smoke answer','metadata':{},'created_at':t2}]}
base='https://dealping.test'
try:
 with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),args=['--no-sandbox'])
    page=browser.new_page(viewport={'width':390,'height':844});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
    control={'fail':True,'initial':initial,'signed':True}
    def route(r):
      url=r.request.url
      if 'cdn.jsdelivr.net/npm/@supabase/' in url:
        session={'user':{'id':uid,'email':'test@example.invalid','user_metadata':{'name':'Smoke User'}},'access_token':'test-token'} if control['signed'] else None
        script='(()=>{const webcrypto=crypto;const t1='+json.dumps(t1)+',t2='+json.dumps(t2)+';'+fake+';let session='+json.dumps(session)+';let callback;const db=fakeDb('+json.dumps(control['initial'])+');window.__testDB=db;db.auth={onAuthStateChange(fn){callback=fn;queueMicrotask(()=>fn("INITIAL_SESSION",session))},getSession:async()=>({data:{session}}),signOut:async()=>{session=null;callback("SIGNED_OUT",null);return {error:null}}};window.supabase={createClient:()=>db};})();'
        r.fulfill(status=200,content_type='application/javascript',body=script)
      elif url.startswith(base+'/api/config'):
        r.fulfill(status=200,content_type='application/javascript',body='window.DEALPING_PUBLIC_CONFIG={url:"https://stage.supabase.co",key:"sb_publishable_test"};')
      elif url.startswith(base+'/api/account'):
        r.fulfill(status=503 if control['fail'] else 200,json={'error':'Simulated account failure'} if control['fail'] else {'remaining':15,'leadLimit':5,'costs':{'search':1,'response':1,'analysis':5},'packs':[{'id':'c50','credits':50,'usd':5}],'history':[],'checkoutEnabled':False})
      elif url.startswith(base+'/'):
        name=url[len(base)+1:] or 'index.html'
        file=ROOT/name
        if file.is_file() and file.resolve().is_relative_to(ROOT):r.fulfill(status=200,content_type=mimetypes.guess_type(file)[0] or 'text/plain',body=file.read_bytes())
        else:r.fulfill(status=404,body='not found')
      else:r.abort()
    page.route('**/*',route);page.set_default_timeout(6000)
    page.goto(base);page.get_by_text('Account loading failed',exact=True).wait_for();assert page.get_by_text('Simulated account failure').is_visible();print('PASS: account error renders without ReferenceError')
    control['fail']=False;page.get_by_role('button',name='Retry',exact=True).click();page.locator('#app').wait_for(state='visible');assert page.get_by_text('Hello',exact=False).first.is_visible();print('PASS: retry restores full session and dashboard')
    page.get_by_role('button',name='15 credits',exact=True).click();page.get_by_text('Proposed credit packs',exact=True).wait_for();assert page.get_by_role('button',name='Checkout unavailable').is_disabled();print('PASS: wallet shows credits and disables checkout')
    page.locator('#nv button[data-k="h"]').click();page.get_by_text('Smoke chat',exact=True).wait_for();page.locator('[data-a="op"][data-id="'+cid+'"]').first.click();page.get_by_text('Smoke question',exact=True).wait_for();assert page.get_by_text('Smoke answer',exact=True).is_visible();print('PASS: restored conversation renders in actual mobile UI')
    page.locator('#nv button[data-k="n"]').click();page.locator('[data-a="nn"]').first.click();page.locator('#nt').fill('Smoke note');page.locator('#nb').fill('Smoke body');page.locator('[data-a="ns"]').click();page.get_by_text('Smoke note',exact=True).wait_for();page.wait_for_function("window.__testDB.tables.notes.some(n=>n.title==='Smoke note')");print('PASS: note creation triggers cloud write against fake database')
    control['initial']=page.evaluate('window.__testDB.tables');page.reload();page.locator('#app').wait_for(state='visible');page.locator('#nv button[data-k="n"]').click();page.get_by_text('Smoke note',exact=True).wait_for();print('PASS: note reloads from fake cloud after new page load')
    control['signed']=False;page.reload();page.get_by_role('button',name='Continue with Google').wait_for();print('PASS: unauthenticated login screen')
    assert not errors,errors
    print('PASS: no uncaught browser JavaScript errors')
    browser.close()
finally:pass
