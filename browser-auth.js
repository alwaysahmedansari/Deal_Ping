/* Supabase Auth: the browser receives only a publishable key. */
const DP = window.supabase?.createClient('https://oqqzgfpwpchncrmbdjry.supabase.co','sb_publishable_IkFzw2dHt6CJAv-mSJEgGA_-hFOw_66');
let dpUser=null, dpGeneration=0, dpRecovery=false, dpBusy=false, dpSaveTimer, dpProfileTimer, dpLastProfile='', dpBaseline=null, dpWrites=Promise.resolve(), dpInitStarted=false, dpSessionPromise=null;
function dpFresh(){return JSON.parse(JSON.stringify(D));}
async function dpAccount(){
  const id=dpUser, state=S;
  if(!id||!S.auth.token)throw Error('Please sign in.');
  const r=await fetch('/api/account',{headers:{Authorization:'Bearer '+S.auth.token}});
  const data=await r.json();if(!r.ok)throw Error(data.error||'Unable to load account');
  if(dpUser===id&&S===state)S.sub={plan:data.plan,left:data.remaining===null?1e9:data.remaining};
}
function dpCache(){
  if(!dpUser||!S.auth.loggedIn||dpRecovery)return;
  const {auth,sub,...data}=S;
  try{localStorage.setItem(KEY+'.'+dpUser,JSON.stringify(S.p.hist?data:{...data,convs:[],cur:null,ai:[]}));}catch(_){}
  clearTimeout(dpSaveTimer);
  const id=dpUser, generation=dpGeneration, state=S, baseline=dpBaseline, snapshot=JSON.stringify(S.p);
  const active=()=>generation===dpGeneration&&id===dpUser&&state===S&&!dpRecovery;
  if(baseline)dpSaveTimer=setTimeout(()=>{
    dpWrites=dpWrites.then(async()=>{
      if(!active())return;
      // Persist profile and settings
      const p=JSON.parse(snapshot);
      const {name,email,info,biz,desc,...preferences}=p;
      const results=await Promise.all([
        DP.from('profiles').upsert({user_id:id,display_name:name||'',bio:info||'',business_name:biz||'',business_description:desc||''}),
        DP.from('user_settings').upsert({user_id:id,preferences})
      ]).catch(()=>null);
      if(active()){if(results&&results.every(r=>!r.error))dpLastProfile=snapshot;else toast('Could not sync settings. Saved on this device.');}
      if(active())await dpSaveCollections(id,state,baseline,active);
    }).catch(e=>{if(active())toast(e.message);});
  },350);
}
async function dpSession(event,session){
  if(dpSessionPromise){await dpSessionPromise.catch(()=>{});}
  dpSessionPromise=(async()=>{
  if(event==='PASSWORD_RECOVERY')dpRecovery=true;
  const user=session?.user;
  if(!user){
    if(dpUser){location.reload();return;}
    ++dpGeneration;dpUser=null;dpRecovery=false;clearTimeout(dpSaveTimer);clearTimeout(dpProfileTimer);S=dpFresh();authView='login';authForm.pass='';rd();return;
  }
  if(dpUser&&dpUser!==user.id){location.reload();return;}
  if(dpUser===user.id&&S.auth.loggedIn&&!dpRecovery){S.auth.token=session.access_token;return;}
  const generation=++dpGeneration;
  dpUser=user.id;dpBaseline=null;clearTimeout(dpSaveTimer);clearTimeout(dpProfileTimer);S=dpFresh();
  try{
    const saved=JSON.parse(localStorage.getItem(KEY+'.'+user.id)||'{}');
    for(const k of ['convs','saved','notes','ai','tickets'])if(Array.isArray(saved[k]))S[k]=saved[k];
    S.cur=saved.cur||null;S.p={...D.p,...(saved.p||{})};
  }catch(_){}
  S.auth={loggedIn:false,provider:user.app_metadata?.provider||'email',token:session.access_token};
  if(dpRecovery){authView='recovery';rd();return;}
  // Show loading state while account data loads
  S.auth.loading=true;rd();
  let accountError=null;
  try{
    await dpAccount();
    const [collections,profile,settings]=await Promise.all([dpLoadCollections(user.id),DP.from('profiles').select('display_name,bio,business_name,business_description').eq('user_id',user.id).maybeSingle(),DP.from('user_settings').select('preferences').eq('user_id',user.id).maybeSingle()]);
    if(generation!==dpGeneration||dpUser!==user.id)return;
    if(profile.error||settings.error)throw Error('Could not load your account settings.');
    if(settings.data?.preferences){for(const k of Object.keys(D.p))if(Object.hasOwn(settings.data.preferences,k)&&typeof settings.data.preferences[k]===typeof D.p[k])S.p[k]=settings.data.preferences[k];}
    if(profile.data)Object.assign(S.p,{name:profile.data.display_name,info:profile.data.bio,biz:profile.data.business_name,desc:profile.data.business_description});
    const localNotes=S.notes,localSaved=S.saved;
    dpBaseline=dpApplyCollections(S,collections);
    for(const n of localNotes)if(n&&typeof n.title==='string'&&typeof n.body==='string'&&!S.notes.some(x=>x.id===n.id))S.notes.push({...n,id:/^[0-9a-f-]{36}$/i.test(n.id)?n.id:crypto.randomUUID(),kind:n.kind==='Document'?'Document':'Note'});
    for(const l of localSaved.filter(validLead))if(!S.saved.some(x=>x.id===l.id))S.saved.push(l);
    S.p.email=user.email||'';S.p.name=S.p.name||user.user_metadata?.full_name||user.user_metadata?.name||S.p.email.split('@')[0]||'';
    dpLastProfile=profile.data&&settings.data?JSON.stringify(S.p):'';
    S.auth.loggedIn=true;S.auth.loading=false;authForm.pass='';authView='login';v='d';applyTheme();dpCache();rd();
  }catch(e){
    if(generation!==dpGeneration||dpUser!==user.id)return;
    accountError=e;
    S.auth.loading=false;
    S.auth.accountError=e.message||'Could not load account data.';
    // Don't set loggedIn=false - keep the session, show retry option
    rd();
    toast(S.auth.accountError);
  }
  })().finally(()=>{dpSessionPromise=null;});
}
async function dpEmail(){
  if(!DP)return toast('Authentication service failed to load. Reload to retry.');
  if(dpBusy)return;dpBusy=true;
  try{
    const email=authForm.email.trim(),password=authForm.pass,name=authForm.name.trim();
    if(!email.includes('@'))throw Error('Please enter a valid email address');
    if(authView==='forgot'){
      const {error}=await DP.auth.resetPasswordForEmail(email,{redirectTo:location.origin+'/'});if(error)throw error;
      authView='login';rd();return toast('If this email is registered, a reset link will be sent.');
    }
    if(password.length<8)throw Error('Password must be at least 8 characters');
    if(authView==='register'&&!name)throw Error('Please enter your name');
    if(authView==='register'&&!authForm.agree)throw Error('Please agree to the Terms & Conditions');
    const result=authView==='register'?await DP.auth.signUp({email,password,options:{data:{full_name:name},emailRedirectTo:location.origin+'/'}}):await DP.auth.signInWithPassword({email,password});
    if(result.error)throw result.error;
    authForm.pass='';
    if(!result.data.session){authView='login';rd();toast('Check your email to confirm your account.');}
  }catch(e){toast(e.message||'Authentication failed');}finally{dpBusy=false;}
}
async function dpGoogle(){if(!DP)return toast('Authentication service unavailable');if(!authForm.agree)return toast('Please agree to the Terms & Conditions');const {error}=await DP.auth.signInWithOAuth({provider:'google',options:{redirectTo:location.origin+'/'}});if(error)toast(error.message);}
async function dpSignout(){if(busy||aiBusy||dpBusy)return toast('Finish the current request before signing out.');if(!DP)return;const {error}=await DP.auth.signOut();if(error)return toast(error.message);location.reload();}
async function dpResetPassword(password){if(!DP||!dpRecovery)return;if(password.length<8)return toast('Password must be at least 8 characters');const {error}=await DP.auth.updateUser({password});if(error)return toast(error.message);dpRecovery=false;await dpSignout();}
function dpStart(){if(!DP){rd();toast('Authentication service failed to load.');return;}if(dpInitStarted)return;dpInitStarted=true;DP.auth.onAuthStateChange((event,session)=>{if(event==='INITIAL_SESSION')return;setTimeout(()=>dpSession(event,session),0);});DP.auth.getSession().then(({data})=>{if(data?.session)dpSession('INITIAL_SESSION',data.session);}).catch(()=>{});}
