/* Owner-scoped cloud persistence. All mutations must return the affected row. */
const dpCollections={
  notes:{key:'id',read:r=>({id:r.id,title:r.title,body:r.body,kind:r.kind,ts:Date.parse(r.created_at)}),write:n=>({id:n.id,title:n.title.slice(0,500),body:n.body.slice(0,200000),kind:n.kind})},
  saved_leads:{key:'lead_key',read:r=>({...r.payload,id:r.lead_key,status:r.status,savedAt:Date.parse(r.created_at)}),write:l=>({lead_key:l.id,payload:l,status:l.status})}
};
const dpCanonical=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const dpUuid=v=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
function dpEnsureMessages(messages){let previous=0;for(const m of messages){if(!dpUuid(m.id))m.id=crypto.randomUUID();if(!Number.isFinite(m.ts))m.ts=Math.max(Date.now(),previous+1);previous=Math.max(previous,m.ts);}}
async function dpAssistantId(owner){const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('dealping:assistant:v1:'+owner)));bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;const h=Array.from(bytes.slice(0,16),b=>b.toString(16).padStart(2,'0')).join('');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;}
async function dpReadRows(table,id){
  const rows=[];
  for(let from=0;;from+=200){
    const result=await DP.from(table).select('*').eq('user_id',id).order('created_at',{ascending:false}).order('id').range(from,from+199);
    if(result.error||!Array.isArray(result.data))throw Error('Could not load '+table.replace('_',' '));
    rows.push(...result.data);if(result.data.length<200)return rows;
  }
}
async function dpLoadCollections(id){
  const [notes,saved_leads,tickets,conversations]=await Promise.all(['notes','saved_leads','support_tickets'].map(t=>dpReadRows(t,id)).concat([dpLoadConversations(id)]));
  return {notes,saved_leads,tickets,conversations};
}
const dpConversationWrite=c=>({id:c.id,title:(c.title||'New chat').slice(0,500),kind:c.kind==='assistant'?'assistant':'discover'});
function dpMessageWrite(m,cid){
  const metadata={};for(const k of ['att','err','ai','leads','fl','plan','searchContext','searchOutcome'])if(m[k]!==undefined)metadata[k]=m[k];
  return {id:m.id,conversation_id:cid,role:m.r==='u'?'user':'assistant',content:String(m.t||'').slice(0,200000),metadata};
}
function dpMessageRead(r){const meta=r.metadata||{};const m={id:r.id,r:r.role==='user'?'u':'a',t:r.content,ts:Date.parse(r.created_at)};
  for(const k of ['att','fl'])if(Array.isArray(meta[k]))m[k]=meta[k].filter(x=>typeof x==='string');
  if(Array.isArray(meta.leads))m.leads=meta.leads.filter(validLead);
  for(const k of ['err','ai','plan'])if(meta[k])m[k]=1;
  if(meta.pend&&!m.t){m.err=1;m.t='This response was interrupted.';}
  if(meta.searchContext&&typeof meta.searchContext==='object')m.searchContext=meta.searchContext;
  if(meta.searchOutcome&&typeof meta.searchOutcome==='object')m.searchOutcome=meta.searchOutcome;
  return m;
}
function dpRestoreContext(c){const m=[...c.msgs].reverse().find(x=>x.searchContext);const x=m?.searchContext;if(!x||typeof x.q?.svc!=='string')return;
  c.q={svc:x.q.svc,loc:String(x.q.loc||''),...(typeof x.q.query==='string'?{query:x.q.query.slice(0,4000)}:{})};c.page=Number.isInteger(x.page)&&x.page>=0?x.page:0;c.f={time:'any',loc:'',rel:0,src:'Any',...x.f};c.pool=Array.isArray(x.pool)?x.pool.filter(validLead):[];
}
async function dpLoadConversations(id){
  const [conversations,messages]=await Promise.all([dpReadRows('conversations',id),dpReadRows('messages',id)]);
  const byConversation=new Map(conversations.map(r=>[r.id,{id:r.id,title:r.title,kind:r.kind,ts:Date.parse(r.created_at),msgs:[],pool:[],page:0,q:null,f:{},row:r,messageRows:[]}]));
  for(const r of messages){const c=byConversation.get(r.conversation_id);if(c){c.msgs.push(dpMessageRead(r));c.messageRows.push(r);}}
  for(const c of byConversation.values()){c.msgs.sort((a,b)=>a.ts-b.ts||a.id.localeCompare(b.id));dpRestoreContext(c);}
  return [...byConversation.values()];
}
function dpApplyCollections(state,rows){
  state.notes=rows.notes.map(dpCollections.notes.read);state.saved=rows.saved_leads.map(dpCollections.saved_leads.read).filter(validLead);state.tickets=rows.tickets.map(r=>({id:r.id,cat:r.category,text:r.message,ts:Date.parse(r.created_at)}));
  const conversations=rows.conversations||[], assistant=conversations.find(c=>c.kind==='assistant');
  state.ai=[];state.convs=conversations.map(({row,messageRows,...c})=>({...c,msgs:c.msgs.map(m=>c.kind==='assistant'&&m.r==='a'&&!m.leads&&!m.searchContext?{...m,ai:1}:m)}));
  if(!state.convs.some(c=>c.id===state.cur))state.cur=null;
  const baseline=Object.fromEntries(Object.entries(dpCollections).map(([table,c])=>[table,new Map(rows[table].filter(r=>table!=='saved_leads'||validLead(c.read(r))).map(r=>[r[c.key],{row:r,local:dpCanonical(c.write(c.read(r)))}]))]));
  baseline.assistantId=assistant?.id||null;
  baseline.conversations=new Map(conversations.map(c=>[c.id,{row:c.row,local:dpCanonical(dpConversationWrite(c)),messages:new Map(c.messageRows.map(r=>[r.id,{row:r,local:dpCanonical(dpMessageWrite(dpMessageRead(r),c.id))}]))}]));
  return baseline;
}
async function dpConfirmed(q){const result=await q.select().maybeSingle();if(result.error||!result.data)throw Error('Cloud change not confirmed (possible conflict). Local recovery copy retained.');return result.data;}
async function dpSyncRows(table,id,key,known,current,active,scope){
  for(const k of new Set([...current.keys(),...known.keys()])){
    if(!active())return;const next=current.get(k),old=known.get(k),local=dpCanonical(next);if(old?.local===local)continue;
    let q=DP.from(table);
    if(old){q=(next?q.update(next):q.delete()).eq('user_id',id).eq(key,k);if(scope)q=q.eq('conversation_id',scope);if(old.row.updated_at)q=q.eq('updated_at',old.row.updated_at);}
    else if(next)q=q.insert({...next,user_id:id});else continue;
    const row=await dpConfirmed(q);if(!active())return;
    if(next)known.set(k,{row,local});else known.delete(k);
  }
}
async function dpSaveConversations(id,state,baseline,active){
  const known=baseline.conversations;const conversations=[...state.convs];
  if(state.ai?.length&&!conversations.some(c=>c.id===baseline.assistantId)){
    baseline.assistantId ||= await dpAssistantId(id);if(!active())return;
    // Keep the assistant row even when the user clears messages; no global hardcoded ID.
    conversations.push({id:baseline.assistantId,title:'AI Assistant',kind:'assistant',msgs:state.ai});
  }
  const current=new Map(conversations.map(c=>[c.id,c]));
  for(const k of new Set([...current.keys(),...known.keys()])){
    if(!active())return;const c=current.get(k),old=known.get(k),next=c&&dpConversationWrite(c),local=dpCanonical(next);
    if(old?.local!==local){let q=DP.from('conversations');if(old)q=(next?q.update(next):q.delete()).eq('user_id',id).eq('id',k).eq('updated_at',old.row.updated_at);else if(next)q=q.insert({...next,user_id:id});else continue;
      const row=await dpConfirmed(q);if(!active())return;if(next)known.set(k,{row,local,messages:old?.messages||new Map()});else{known.delete(k);continue;}}
    if(!c)continue;
    dpEnsureMessages(c.msgs);const messageKnown=known.get(k).messages;
    // Never persist transient spinner messages. Keep original timestamps on inserts.
    const messageCurrent=new Map(c.msgs.filter(m=>!m.pend).map(m=>[m.id,dpMessageWrite(m,k)]));
    for(const [mid,m] of messageCurrent)if(!messageKnown.has(mid)){
      if(!active())return;const row=await dpConfirmed(DP.from('messages').insert({...m,user_id:id,created_at:new Date(c.msgs.find(x=>x.id===mid).ts).toISOString()}));if(!active())return;messageKnown.set(mid,{row,local:dpCanonical(m)});
    }
    await dpSyncRows('messages',id,'id',messageKnown,messageCurrent,active,k);
  }
}
async function dpSaveCollections(id,state,baseline,active){
  await dpSaveConversations(id,state,baseline,active);
  for(const [table,c] of Object.entries(dpCollections)){
    if(!active())return;const current=new Map((table==='notes'?state.notes:state.saved).map(item=>[item.id,c.write(item)]));await dpSyncRows(table,id,c.key,baseline[table],current,active);
  }
}
function dpProfileValues(p){const {name,email,info,biz,desc,...preferences}=p;return {profiles:{display_name:String(name||'').slice(0,200),bio:String(info||'').slice(0,5000),business_name:String(biz||''),business_description:String(desc||'')},user_settings:{preferences}};}
async function dpSaveProfile(id,p,baseline,active){const values=dpProfileValues(p);for(const [table,next] of Object.entries(values)){if(!active())return;const old=baseline[table],local=dpCanonical(next);if(old?.local===local)continue;let q=DP.from(table);q=old?.row?q.update(next).eq('user_id',id).eq('updated_at',old.row.updated_at):q.insert({...next,user_id:id});const row=await dpConfirmed(q);if(!active())return;baseline[table]={row,local};}}
