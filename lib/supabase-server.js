'use strict';
const URL = 'https://oqqzgfpwpchncrmbdjry.supabase.co';
const PUBLIC_KEY = 'sb_publishable_IkFzw2dHt6CJAv-mSJEgGA_-hFOw_66';
class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }
async function request(path, options={}) {
  let response;
  try { response = await fetch(URL + path, { ...options, signal: AbortSignal.timeout(12000) }); }
  catch (_) { throw new ApiError(503, 'Account service temporarily unavailable.'); }
  return response;
}
async function requireUser(req) {
  const match = (req.headers.authorization || '').match(/^Bearer\s+(.+)$/);
  if (!match) throw new ApiError(401, 'Please sign in.');
  const response = await request('/auth/v1/user', {headers:{apikey:PUBLIC_KEY,Authorization:'Bearer '+match[1]}});
  if (!response.ok) throw new ApiError(response.status >= 500 || response.status === 429 ? 503 : 401, 'Unable to verify your session.');
  const user = await response.json();
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(user.id || '') || user.is_anonymous) throw new ApiError(401, 'Please sign in.');
  return user;
}
function serverHeaders(extra={}) {
  const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret || secret === PUBLIC_KEY) throw new ApiError(503, 'Database server credentials are not configured.');
  const headers = { apikey: secret, 'Content-Type': 'application/json', ...extra };
  if (!secret.startsWith('sb_secret_')) {
    headers.Authorization = 'Bearer ' + secret;
  }
  return headers;
}
async function db(path, options={}) {
  const response=await request('/rest/v1/'+path,{...options,headers:serverHeaders(options.headers)});
  if(!response.ok) throw new ApiError(503,'Database request failed.');
  return response;
}
const LIMITS={free:[15,5],starter:[50,10],pro:[200,20],unlimited:[null,30]};
function effectivePlan(row, now=Date.now()) {
  return row && row.plan !== 'free' && Object.hasOwn(LIMITS,row.plan) && ['active','trialing'].includes(row.status) && Date.parse(row.period_start)<=now && Date.parse(row.period_end)>now ? row.plan : 'free';
}
async function account(userId){
  const rows=await (await db('subscriptions?select=plan,status,period_start,period_end&user_id=eq.'+encodeURIComponent(userId))).json();
  const row=rows[0],plan=effectivePlan(row),[cap,leadLimit]=LIMITS[plan];
  if(cap===null)return {plan,remaining:null,leadLimit};
  const query=new URLSearchParams({select:'id',limit:'1',user_id:'eq.'+userId,plan:'eq.'+plan});
  if(plan!=='free')query.set('created_at','gte.'+row.period_start);
  const res=await db('usage_events?'+query,{headers:{Prefer:'count=exact'}});
  const count=Number((res.headers.get('content-range')||'').split('/')[1]);
  if(!Number.isFinite(count))throw new ApiError(503,'Unable to read search balance.');
  return {plan,remaining:Math.max(0,cap-count),leadLimit};
}
async function reserve(userId,requestId,query){
  return (await db('rpc/reserve_lead_search',{method:'POST',body:JSON.stringify({p_user_id:userId,p_request_id:requestId,p_query:query})})).json();
}
async function finish(userId,id,status,results=[]){
  await db('lead_searches?user_id=eq.'+encodeURIComponent(userId)+'&id=eq.'+encodeURIComponent(id)+'&status=eq.reserved',{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({status,results,completed_at:new Date().toISOString()})});
}
async function createTicket(userId,category,message){
  return (await (await db('support_tickets?select=id',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({user_id:userId,category,message})})).json())[0];
}
function sendError(res,error){return res.status(error instanceof ApiError?error.status:500).json({error:error instanceof ApiError?error.message:'Unexpected account service error.'});}
module.exports={ApiError,requireUser,account,reserve,finish,createTicket,effectivePlan,sendError};
