'use strict';
const {publicConfig}=require('./deployment-config');
function config(){try{return publicConfig();}catch(_){throw new ApiError(503,'Deployment configuration is unavailable.');}}
class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }
async function request(path, options={}) {
  let response;
  try { response = await fetch(config().url + path, { ...options, signal: AbortSignal.timeout(12000) }); }
  catch (_) { throw new ApiError(503, 'Account service temporarily unavailable.'); }
  return response;
}
async function requireUser(req) {
  const match = (req.headers.authorization || '').match(/^Bearer\s+(.+)$/);
  if (!match) throw new ApiError(401, 'Please sign in.');
  const response = await request('/auth/v1/user', {headers:{apikey:config().key,Authorization:'Bearer '+match[1]}});
  if (!response.ok) throw new ApiError(response.status >= 500 || response.status === 429 ? 503 : 401, 'Unable to verify your session.');
  const user = await response.json();
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(user.id || '') || user.is_anonymous) throw new ApiError(401, 'Please sign in.');
  return user;
}
function serverHeaders(extra={}) {
  const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret || secret === config().key) throw new ApiError(503, 'Database server credentials are not configured.');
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
const {createHash}=require('node:crypto');
const COSTS=Object.freeze({search:1,response:1,analysis:5});
const PACKS=Object.freeze([{id:'c50',credits:50,usd:5},{id:'c150',credits:150,usd:12},{id:'c500',credits:500,usd:35},{id:'c1000',credits:1000,usd:60}]);
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
async function rpc(name,body){return (await db('rpc/'+name,{method:'POST',body:JSON.stringify(body)})).json();}
function stable(value){if(Array.isArray(value))return value.map(stable);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])]));return value;}
function creditFingerprint(payload){return createHash('sha256').update(JSON.stringify(stable(payload))).digest('hex');}
function validBalance(v){if(!Number.isSafeInteger(v)||v<0)throw new ApiError(503,'Credit balance is unavailable.');return v;}
async function account(userId){
  const r=await rpc('credit_account',{p_user_id:userId});
  return {remaining:validBalance(r.balance),leadLimit:5,costs:COSTS,packs:PACKS,checkoutEnabled:false,currency:'USD',history:Array.isArray(r.history)?r.history:[]};
}
async function reserveCredits(userId,requestId,operation,payload){
  if(typeof requestId!=='string'||!UUID.test(requestId)||!Object.hasOwn(COSTS,operation))throw new ApiError(400,'Invalid credit request.');
  const r=await rpc('credit_reserve',{p_user_id:userId,p_request_id:requestId.toLowerCase(),p_operation:operation,p_fingerprint:creditFingerprint(payload)});
  validBalance(r.balance);
  if(r.accepted===false){if(r.reason==='request_conflict')throw new ApiError(409,'Request ID already used for a different operation.');return r;}
  if(r.accepted!==true||typeof r.new!=='boolean'||r.cost!==COSTS[operation])throw new ApiError(503,'Credit reservation could not be confirmed.');
  return r;
}
async function settleCredits(userId,requestId,outcome){
  const r=await rpc('credit_settle',{p_user_id:userId,p_request_id:requestId,p_outcome:outcome});
  if(r.status!==(outcome==='failed'?'refunded':'succeeded'))throw new ApiError(503,'Credit settlement could not be confirmed.');
  validBalance(r.balance);return r;
}
async function createTicket(userId,category,message){
  return (await (await db('support_tickets?select=id',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({user_id:userId,category,message})})).json())[0];
}
function sendError(res,error){return res.status(error instanceof ApiError?error.status:500).json({error:error instanceof ApiError?error.message:'Unexpected account service error.'});}
// Explicit server-side allowlist, never user-editable metadata or client flags.
function isAdmin(user){const ids=String(process.env.DEALPING_ADMIN_USER_IDS||'').split(',').map(x=>x.trim().toLowerCase()).filter(x=>UUID.test(x));return Boolean(user&&UUID.test(user.id||'')&&ids.includes(user.id.toLowerCase()));}
async function writeDiagnostic(snapshot,timeoutMs=2000){const r=await fetch(config().url+'/rest/v1/search_diagnostics',{method:'POST',headers:serverHeaders({Prefer:'return=minimal'}),signal:AbortSignal.timeout(timeoutMs),body:JSON.stringify({id:snapshot.id,request_id:snapshot.requestId,elapsed_ms:Math.max(0,Math.min(60000,snapshot.elapsedMs)),stages:snapshot.stages})});if(!r.ok)throw new ApiError(503,'Diagnostics persistence unavailable.');}
async function listDiagnostics(){const r=await db('search_diagnostics?select=id,request_id,created_at,elapsed_ms,stages&order=created_at.desc,id.desc&limit=50');return r.json();}
module.exports={ApiError,requireUser,account,reserveCredits,settleCredits,creditFingerprint,createTicket,sendError,isAdmin,writeDiagnostic,listDiagnostics};
