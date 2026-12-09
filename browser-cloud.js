/* Owner-scoped cloud collections. Only rows observed in the current session can be deleted. */
const dpCollections={
  notes:{key:'id',read:r=>({id:r.id,title:r.title,body:r.body,kind:r.kind,ts:Date.parse(r.created_at)}),write:n=>({id:n.id,title:n.title.slice(0,500),body:n.body.slice(0,200000),kind:n.kind})},
  saved_leads:{key:'lead_key',read:r=>({...r.payload,id:r.lead_key,status:r.status,savedAt:Date.parse(r.created_at)}),write:l=>({lead_key:l.id,payload:l,status:l.status})}
};
async function dpReadRows(table,id){
  const rows=[];
  for(let from=0;;from+=200){
    const result=await DP.from(table).select('*').eq('user_id',id).order('created_at',{ascending:false}).order('id').range(from,from+199);
    if(result.error)throw Error('Could not load '+table.replace('_',' '));
    rows.push(...result.data);
    if(result.data.length<200)return rows;
  }
}
async function dpLoadCollections(id){
  const [notes,saved_leads,tickets,conversations]=await Promise.all(['notes','saved_leads','support_tickets'].map(t=>dpReadRows(t,id)).concat([dpLoadConversations(id)]));
  return {notes,saved_leads,tickets,conversations};
}
function dpApplyCollections(state,rows){
  state.notes=rows.notes.map(dpCollections.notes.read);
  state.saved=rows.saved_leads.map(dpCollections.saved_leads.read).filter(validLead);
  state.tickets=rows.tickets.map(r=>({id:r.id,cat:r.category,text:r.message,ts:Date.parse(r.created_at)}));
  if(rows.conversations&&rows.conversations.length){
    const aiConv=rows.conversations.find(c=>c.kind==='assistant');
    if(aiConv&&aiConv.msgs)state.ai=aiConv.msgs.map(m=>({...m.meta,r:m.r,t:m.t,ts:m.ts}));
    state.convs=rows.conversations.filter(c=>c.kind!=='assistant');
  }
  const baseline=Object.fromEntries(Object.entries(dpCollections).map(([table,c])=>[table,new Map(rows[table].filter(r=>table!=='saved_leads'||validLead(c.read(r))).map(r=>[r[c.key],{row:r,local:JSON.stringify(c.write(c.read(r)))}]))]));
  baseline.conversations=new Map((rows.conversations||[]).map(c=>[c.id,{row:{id:c.id,title:c.title,kind:c.kind,created_at:new Date(c.ts).toISOString(),updated_at:new Date(c.ts).toISOString()},local:JSON.stringify(dpConversationCollection.write(c)),messages:new Map((c.msgs||[]).map(m=>[m.id,{row:{id:m.id,conversation_id:c.id,role:m.r==='u'?'user':'assistant',content:m.t||'',metadata:m.meta||{},created_at:new Date(m.ts).toISOString()},local:JSON.stringify({id:m.id,conversation_id:c.id,role:m.r==='u'?'user':'assistant',content:m.t||'',metadata:m.meta||{}})}]))}]));
  return baseline;
}
async function dpSaveCollections(id,state,baseline,active){
  // Sync AI assistant history as a special conversation
  if(!baseline.aiConversation)baseline.aiConversation=null;
  const aiConvId='00000000-0000-0000-0000-000000000001';
  const aiMessages=(state.ai||[]).map((m,i)=>({id:m.id||crypto.randomUUID(),r:m.r,t:m.t||'',att:m.att||[],meta:m,ts:m.ts||Date.now()}));
  if(aiMessages.length){
    const aiConv={id:aiConvId,title:'AI Assistant',kind:'assistant',ts:Date.now(),msgs:aiMessages,pool:[],page:0,q:null,f:{}};
    if(!state.convs.some(c=>c.id===aiConvId))state.convs.push(aiConv);
  }
  await dpSaveConversations(id,state,baseline,active);
  // Remove the pseudo-conversation from state after sync
  state.convs=state.convs.filter(c=>c.id!==aiConvId);
  for(const [table,c] of Object.entries(dpCollections)){
    const known=baseline[table], current=new Map((table==='notes'?state.notes:state.saved).map(item=>[item.id,c.write(item)]));
    for(const key of new Set([...current.keys(),...known.keys()])){
      if(!active())return;
      const next=current.get(key),old=known.get(key),local=JSON.stringify(next);
      if(old?.local===local)continue;
      let q=DP.from(table);
      if(old){
        q=(next?q.update(next):q.delete()).eq('user_id',id).eq(c.key,key).eq('updated_at',old.row.updated_at);
      }else q=q.insert({...next,user_id:id});
      const result=await q.select().maybeSingle();
      if(!active())return;
      if(result.error||!result.data)throw Error('Cloud save could not be confirmed. Your changes remain on this device.');
      if(next)known.set(key,{row:result.data,local});else known.delete(key);
    }
  }
}

const dpConversationCollection={
  key:'id',
  read:r=>({id:r.id,title:r.title,kind:r.kind,ts:Date.parse(r.created_at),msgs:[],pool:[],page:0,q:null,f:{}}),
  write:c=>({id:c.id,title:(c.title||'New chat').slice(0,500),kind:c.kind||'discover'})
};
async function dpLoadConversations(id){
  const [conversations,messages]=await Promise.all([
    dpReadRows('conversations',id),
    dpReadRows('messages',id)
  ]);
  const byConversation=new Map(conversations.map(r=>[r.id,{...dpConversationCollection.read(r),msgs:[]}]));
  for(const row of messages){
    const conversation=byConversation.get(row.conversation_id);
    if(conversation)conversation.msgs.push({id:row.id,r:row.role==='user'?'u':'a',t:row.content,meta:row.metadata||{},ts:Date.parse(row.created_at)});
  }
  return [...byConversation.values()];
}
async function dpSaveConversations(id,state,baseline,active){
  const known=baseline.conversations||new Map();
  const current=new Map(state.convs.map(c=>[c.id,dpConversationCollection.write(c)]));
  // Save conversations
  for(const key of new Set([...current.keys(),...known.keys()])){
    if(!active())return;
    const next=current.get(key),old=known.get(key),local=JSON.stringify(next);
    const conversationChanged=!old||old.local!==local;
    if(conversationChanged){
      let q=DP.from('conversations');
      if(old){
        q=(next?q.update(next):q.delete()).eq('user_id',id).eq('id',key).eq('updated_at',old.row.updated_at);
      }else if(next) q=q.insert({...next,user_id:id});
      if(!next&&!old)continue;
      const result=next?await q.select().maybeSingle():await q;
      if(!active())return;
      if(result.error)throw Error('Cloud save could not be confirmed. Your changes remain on this device.');
      if(next)known.set(key,{row:result.data,local, messages: old?.messages||new Map()});else known.delete(key);
    } else if(!known.has(key)&&next){
      known.set(key,{row:old.row,local, messages: old?.messages||new Map()});
    }
    // Always sync messages independently of conversation metadata changes
    if(next&&state.convs.find(c=>c.id===key)){
      const conversation=state.convs.find(c=>c.id===key);
      const messageKnown=known.get(key)?.messages||new Map();
      const messageCurrent=new Map((conversation.msgs||[]).map(m=>[m.id,{id:m.id,conversation_id:key,role:m.r==='u'?'user':'assistant',content:m.t||'',metadata:{...m.meta,att:m.att||[],err:m.err?1:0,pend:m.pend?1:0,ai:m.ai?1:0,leads:m.leads||[],fl:m.fl||[]}}]));
      for(const mKey of new Set([...messageCurrent.keys(),...messageKnown.keys()])){
        if(!active())return;
        const mNext=messageCurrent.get(mKey),mOld=messageKnown.get(mKey),mLocal=JSON.stringify(mNext);
        if(mOld?.local===mLocal)continue;
        let mq=DP.from('messages');
        if(mOld){
          mq=(mNext?mq.update(mNext):mq.delete()).eq('user_id',id).eq('id',mKey).eq('conversation_id',key);
        }else if(mNext) mq=mq.insert({...mNext,user_id:id});
        if(!mNext&&!mOld)continue;
        const mResult=mNext?await mq.select().maybeSingle():await mq;
        if(!active())return;
        if(mResult.error)throw Error('Cloud save could not be confirmed. Your changes remain on this device.');
        if(mNext)messageKnown.set(mKey,{row:mResult.data,local:mLocal});else messageKnown.delete(mKey);
      }
      known.get(key).messages=messageKnown;
    }
  }
  if(!baseline.conversations)baseline.conversations=known;
}
