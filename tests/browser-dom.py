"""Offline Chromium DOM smoke test. Actual app scripts + CSS, fake auth/DB/network.
No navigation to or access to external websites; no real users or credentials.
"""
import json, os, re
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
source=(ROOT/'tests/cloud.test.js').read_text()
fake=source[source.index('function fakeDb('):source.index('\nfunction env(')]
uid='11111111-1111-4111-8111-111111111111'; cid='33333333-3333-4333-8333-333333333333'
t1='2026-01-01T00:00:00.000Z';t2='2026-01-02T00:00:00.000Z'
initial={'conversations':[{'id':cid,'user_id':uid,'title':'Smoke chat','kind':'discover','created_at':t1,'updated_at':t2}], 'messages':[{'id':'44444444-4444-4444-8444-444444444444','user_id':uid,'conversation_id':cid,'role':'user','content':'Smoke question','metadata':{},'created_at':t1},{'id':'55555555-5555-4555-8555-555555555555','user_id':uid,'conversation_id':cid,'role':'assistant','content':'Smoke answer','metadata':{},'created_at':t2}]}
html=re.sub(r'<script\b[^>]*>.*?</script>|<link\b[^>]*>', '',(ROOT/'index.html').read_text(),flags=re.S|re.I)
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),args=['--no-sandbox'])
 def boot(data,signed,fail):
  page=browser.new_page(viewport={'width':390,'height':844}); errors=[]; page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(6000)
  page.route('**/*',lambda r:r.abort());page.set_content(html);page.add_style_tag(content=(ROOT/'style.css').read_text())
  session={'user':{'id':uid,'email':'test@example.invalid','user_metadata':{'name':'Smoke User'}},'access_token':'test-token'} if signed else None
  setup='''(()=>{const mem=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,String(v)),removeItem:k=>mem.delete(k)}});if(!crypto.randomUUID)Object.defineProperty(crypto,'randomUUID',{value:()=>{let a=crypto.getRandomValues(new Uint8Array(16));a[6]=a[6]&15|64;a[8]=a[8]&63|128;const h=Array.from(a,b=>b.toString(16).padStart(2,'0')).join('');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;}});const webcrypto=crypto;'''
  setup+='const t1='+json.dumps(t1)+',t2='+json.dumps(t2)+';'+fake+';let session='+json.dumps(session)+';const db=fakeDb('+json.dumps(data)+');window.__testDB=db;let callback;db.auth={onAuthStateChange(fn){callback=fn;queueMicrotask(()=>fn("INITIAL_SESSION",session))},getSession:async()=>({data:{session}}),signOut:async()=>{session=null;callback("SIGNED_OUT",null);return {error:null}}};window.supabase={createClient:()=>db};window.DEALPING_PUBLIC_CONFIG={url:"https://stage.supabase.co",key:"sb_publishable_test"};window.__fail='+json.dumps(fail)+';window.__balance=15;window.fetch=async(url,opts)=>{if(url==="/api/account")return window.__fail?Response.json({error:"Simulated account failure"},{status:503}):Response.json({remaining:window.__balance,leadLimit:5,costs:{search:1,response:1,analysis:5},packs:[{id:"c50",credits:50,usd:5}],history:[],checkoutEnabled:false});if(url==="/api/leads"){window.__balance--;return Response.json({leads:[],remaining:window.__balance});}throw Error("Unexpected offline request");};})();'
  page.add_script_tag(content=setup)
  for f in ['browser-cloud.js','browser-auth.js','app.js']:page.add_script_tag(content=(ROOT/f).read_text())
  return page,errors
 page,errors=boot(initial,True,True)
 page.get_by_text('Account loading failed',exact=True).wait_for();assert page.locator('#auth').get_by_text('Simulated account failure').is_visible();print('PASS: account loading error renders')
 page.evaluate('window.__fail=false');page.get_by_role('button',name='Retry',exact=True).click();page.locator('#app').wait_for(state='visible');assert page.get_by_text('Hello',exact=False).first.is_visible();print('PASS: retry opens dashboard with mock session')
 page.get_by_role('button',name='15 credits',exact=True).click();page.get_by_text('Proposed credit packs',exact=True).wait_for();assert page.get_by_role('button',name='Checkout unavailable').is_disabled();print('PASS: wallet and disabled checkout')
 page.locator('#nv button[data-k="h"]').click();page.locator('[data-a="op"][data-id="'+cid+'"]').first.click();page.get_by_text('Smoke question',exact=True).wait_for();assert page.get_by_text('Smoke answer',exact=True).is_visible();print('PASS: conversation restored in UI')
 page.locator('#nv button[data-k="n"]').click();page.locator('[data-a="nn"]').first.click();page.locator('#nt').fill('Smoke note');page.locator('#nb').fill('Smoke body');page.locator('[data-a="ns"]').click();page.get_by_text('Smoke note',exact=True).wait_for();page.wait_for_function("window.__testDB.tables.notes.some(n=>n.title==='Smoke note')");print('PASS: note saved to fake database')
 data=page.evaluate('window.__testDB.tables');assert not errors,errors;page.close()
 page,errors=boot(data,True,False);page.locator('#app').wait_for(state='visible');page.locator('#nv button[data-k="n"]').click();page.get_by_text('Smoke note',exact=True).wait_for();print('PASS: note restored in independent browser page');assert not errors,errors;page.close()
 page,errors=boot({},False,False);page.get_by_role('button',name='Continue with Google').wait_for();print('PASS: unauthenticated login screen');assert not errors,errors;page.close()
 print('PASS: no uncaught JavaScript errors in exercised flows');browser.close()
