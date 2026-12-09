/* Supabase Auth: the browser receives only a publishable key. */
const dpPublicConfig=window.DEALPING_PUBLIC_CONFIG;
const DP=dpPublicConfig&&window.supabase?.createClient(dpPublicConfig.url,dpPublicConfig.key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
let dpUser=null, dpGeneration=0, dpRecovery=false, dpBusy=false, dpSaveTimer, dpProfileTimer, dpLastProfile='', dpBaseline=null, dpWrites=Promise.resolve(), dpInitStarted=false, dpSessionPromise=Promise.resolve(), dpSaveRevision=0, dpDirty=false, dpLocalBlocked=false;
function dpFresh(){return JSON.parse(JSON.stringify(D));}
async function dpAccount(){
  const id=dpUser, state=S;
  if(!id||!S.auth.token)throw Error('Please sign in.');
  const r=await fetch('/api/account',{headers:{Authorization:'Bearer '+S.auth.token}});
  const data=await r.json();if(!r.ok)throw Error(data.error||'Unable to load account');
  if(!Number.isSafeInteger(data.remaining)||data.remaining<0||!data.costs||!Array.isArray(data.packs))throw Error("Credit wallet is not available. Contact support.");
  if(dpUser===id&&S===state)S.sub={left:data.remaining,leadLimit:data.leadLimit,costs:data.costs,packs:data.packs,history:Array.isArray(data.history)?data.history:[],checkoutEnabled:false};
}
function dpPersistCache(state,pending){
  if(dpLocalBlocked)return;
  const {auth,sub,...data}=state;
  try{localStorage.setItem(KEY+'.'+dpUser,JSON.stringify({...data,...(!state.p.hist?{convs:[],cur:null,ai:[]}:{}),_cloudVersion:2,_pending:pending}));}catch(_){toast('Device storage is full; local recovery could not be updated.');}
}
function dpQueueSave(){
  clearTimeout(dpSaveTimer);dpSaveTimer=null;
  if(!dpUser||!S.auth.loggedIn||dpRecovery||!dpBaseline||!dpDirty)return dpWrites;
  const id=dpUser,generation=dpGeneration,state=S,baseline=dpBaseline,revision=dpSaveRevision;
  const {auth,sub,...data}=state;const snapshot=structuredClone(data);
  const active=()=>generation===dpGeneration&&id===dpUser&&state===S&&!dpRecovery;
  dpWrites=dpWrites.catch(()=>{}).then(async()=>{
    if(!active())return;
    let profileError;try{await dpSaveProfile(id,snapshot.p,baseline,active);}catch(e){profileError=e;}
    if(active())await dpSaveCollections(id,snapshot,baseline,active);
    if(profileError)throw profileError;
    if(active()&&revision===dpSaveRevision){dpDirty=false;dpPersistCache(state,false);}
  }).catch(e=>{if(active())toast(e.message||'Cloud save failed. Local copy retained.');});
  return dpWrites;
}
function dpCache(){
  if(!dpUser||!S.auth.loggedIn||dpRecovery)return;
  for(const c of S.convs){dpEnsureMessages(c.msgs);const last=[...c.msgs].reverse().find(m=>!m.pend);if(last&&c.q)last.searchContext=structuredClone({q:c.q,f:c.f,page:c.page,pool:c.pool});}
  dpEnsureMessages(S.ai);dpDirty=true;++dpSaveRevision;dpPersistCache(S,true);
  clearTimeout(dpSaveTimer);dpSaveTimer=setTimeout(dpQueueSave,350);
}
function dpSession(event,session){
  // Chain synchronously: all callers await their own turn, not the same prior lock.
  dpSessionPromise=dpSessionPromise.catch(()=>{}).then(()=>dpApplySession(event,session));
  return dpSessionPromise;
}
async function dpApplySession(event,session){
  if(event==='PASSWORD_RECOVERY')dpRecovery=true;
  const user=session?.user;
  if(!user){
    if(dpUser){location.reload();return;}
    ++dpGeneration;dpUser=null;dpRecovery=false;clearTimeout(dpSaveTimer);clearTimeout(dpProfileTimer);S=dpFresh();authView='login';authForm.pass='';rd();return;
  }
  if(dpUser&&dpUser!==user.id){location.reload();return;}
  if(dpUser===user.id&&S.auth.loggedIn&&!dpRecovery){S.auth.token=session.access_token;return;}
  const generation=++dpGeneration;
  dpUser=user.id;dpBaseline=null;dpDirty=false;dpLocalBlocked=false;clearTimeout(dpSaveTimer);clearTimeout(dpProfileTimer);S=dpFresh();
  let recoveryPending=false;
  try{
    const raw=localStorage.getItem(KEY+'.'+user.id);const saved=JSON.parse(raw||'{}');
    // Cloud is authoritative. Never resurrect rows deleted on another device.
    // Keep pre-upgrade/unsynced caches separately for manual recovery.
    if(raw&&(saved._pending||!saved._cloudVersion)){
      const key=KEY+'.recovery.'+user.id;
      const copies=JSON.parse(localStorage.getItem(key)||'[]');
      if(!copies.some(c=>c.data===raw))copies.push({at:new Date().toISOString(),data:raw});
      localStorage.setItem(key,JSON.stringify(copies));recoveryPending=true;
    }
    S.cur=saved.cur||null;
  }catch(_){dpLocalBlocked=true;recoveryPending=true;}
  S.auth={loggedIn:false,provider:user.app_metadata?.provider||'email',token:session.access_token};
  if(dpRecovery){authView='recovery';rd();return;}
  // Show loading state while account data loads
  S.auth.loading=true;rd();
  let accountError=null;
  try{
    await dpAccount();
    const [collections,profile,settings]=await Promise.all([dpLoadCollections(user.id),DP.from('profiles').select('display_name,bio,business_name,business_description,updated_at').eq('user_id',user.id).maybeSingle(),DP.from('user_settings').select('preferences,updated_at').eq('user_id',user.id).maybeSingle()]);
    if(generation!==dpGeneration||dpUser!==user.id)return;
    if(profile.error||settings.error)throw Error('Could not load your account settings.');
    if(settings.data?.preferences){for(const k of Object.keys(D.p))if(Object.hasOwn(settings.data.preferences,k)&&typeof settings.data.preferences[k]===typeof D.p[k])S.p[k]=settings.data.preferences[k];}
    if(profile.data)Object.assign(S.p,{name:profile.data.display_name,info:profile.data.bio,biz:profile.data.business_name,desc:profile.data.business_description});
    dpBaseline=dpApplyCollections(S,collections);
    if(profile.data){const {updated_at,...values}=profile.data;dpBaseline.profiles={row:profile.data,local:dpCanonical(values)};}
    if(settings.data)dpBaseline.user_settings={row:settings.data,local:dpCanonical({preferences:settings.data.preferences})};
    S.p.email=user.email||'';S.p.name=S.p.name||user.user_metadata?.full_name||user.user_metadata?.name||S.p.email.split('@')[0]||'';
    dpLastProfile=profile.data&&settings.data?JSON.stringify(S.p):'';
    S.auth.loggedIn=true;S.auth.loading=false;authForm.pass='';authView='login';v='d';applyTheme();dpCache();rd();if(recoveryPending)toast('Local recovery copy retained. Export it from Settings.');
  }catch(e){
    if(generation!==dpGeneration||dpUser!==user.id)return;
    accountError=e;
    S.auth.loading=false;
    S.auth.accountError=e.message||'Could not load account data.';
    // Don't set loggedIn=false - keep the session, show retry option
    rd();
    toast(S.auth.accountError);
  }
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
async function dpSignout(){if(busy||aiBusy||dpBusy)return toast('Finish the current request before signing out.');if(!DP)return;await dpQueueSave();if(dpDirty&&!confirm('Some cloud changes were not saved. Cancel to retry or export a recovery copy. Sign out anyway?'))return;const {error}=await DP.auth.signOut();if(error)return toast(error.message);location.reload();}
async function dpResetPassword(password){if(!DP||!dpRecovery)return;if(password.length<8)return toast('Password must be at least 8 characters');const {error}=await DP.auth.updateUser({password});if(error)return toast(error.message);dpRecovery=false;await dpSignout();}
// The SDK owns token storage and rotation. Never copy refresh tokens into app caches.
let dpAuthEpoch=0,dpRestoreAttempt=0,dpInitialHandled=false;
function dpValidSession(session){return Boolean(session?.user?.id&&session.access_token);}
function dpStorageAvailable(){
  const key='dealping.storage-check';
  try{localStorage.setItem(key,'1');const ok=localStorage.getItem(key)==='1';localStorage.removeItem(key);return ok;}catch(_){return false;}
}
function dpRestoreError(message){
  if(S.auth.loggedIn){toast(message);return;}
  S.auth.loading=false;S.auth.accountError=message;rd();
}
async function dpRestore(){
  if(!DP){location.reload();return;}
  const attempt=++dpRestoreAttempt,epoch=dpAuthEpoch;
  const current=()=>attempt===dpRestoreAttempt&&epoch===dpAuthEpoch;
  if(!S.auth.loggedIn){S.auth.accountError=null;S.auth.loading=true;rd();}
  try{
    const {data,error}=await DP.auth.getSession();
    if(!current())return;
    if(error)throw error;
    const session=data?.session;
    if(dpValidSession(session)){
      dpInitialHandled=true;
      return await dpSession('INITIAL_SESSION',session);
    }
    if(!dpStorageAvailable())return dpRestoreError('Browser storage is unavailable. Open Dealping in a regular browser and allow site data.');
    return await dpSession('INITIAL_SESSION',null);
  }catch(_){if(current())dpRestoreError('Could not restore your session. Check your connection and retry.');}
}
function dpStart(){
  if(!DP){dpRestoreError('Authentication service failed to load. Retry to reload the page.');return;}
  if(dpInitStarted)return;dpInitStarted=true;
  DP.auth.onAuthStateChange((event,session)=>{
    // INITIAL_SESSION is also a valid SDK result, not just a duplicate notification.
    if(event==='INITIAL_SESSION'){
      if(dpInitialHandled||dpAuthEpoch!==0||!dpValidSession(session))return;
      dpInitialHandled=true;
    }else if(!dpValidSession(session)&&event!=='SIGNED_OUT')return;
    ++dpAuthEpoch;
    // Avoid calling Supabase APIs while its auth callback holds the SDK lock.
    setTimeout(()=>dpSession(event,session).catch(()=>dpRestoreError('Could not load your session. Retry.')),0);
  });
  dpRestore();
}
