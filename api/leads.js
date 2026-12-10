'use strict';
const dpServer=require('../lib/supabase-server');
const {cleanText}=require('../lib/source-verifier');
const {orchestrate}=require('../lib/orchestrator');
const {createTrace,publish}=require('../lib/diagnostics');

function parseRequestBody(body) {
  if (typeof body === 'string') {
    try {
      return JSON.parse(body || '{}');
    } catch (_) {
      throw new Error('Request body must contain valid JSON.');
    }
  }
  if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  return {};
}

function validateInput(body) {
  const service = cleanText(body.svc, 120);
  const location = cleanText(body.loc, 100);
  const limitValue = Number(body.limit);
  const pageValue = Number(body.page);

  if (!service) throw new Error('Service query (svc) is required.');
  if (service.length < 2) throw new Error('Service query must contain at least 2 characters.');

  const limit = Number.isFinite(limitValue) && limitValue > 0
    ? Math.min(30, Math.max(1, Math.floor(limitValue)))
    : 5;
  const page = Number.isFinite(pageValue) && pageValue >= 0
    ? Math.min(20, Math.floor(pageValue))
    : 0;

  const filters = body.filters && typeof body.filters === 'object' && !Array.isArray(body.filters)
    ? body.filters
    : {};
  const src = cleanText(filters.src || 'Any', 60).toLowerCase();
  const sourceLabels = new Map([
    ['any', 'Any'],
    ['reddit', 'Reddit'],
    ['facebook groups', 'Facebook Groups'],
    ['facebook', 'Facebook'],
    ['x', 'X'],
    ['twitter', 'Twitter'],
    ['quora', 'Quora'],
    ['linkedin', 'LinkedIn'],
    ['classifieds', 'Classifieds']
  ]);
  const normalizedSource = sourceLabels.get(src) || 'Any';

  const query = typeof body.query === "string" ? body.query.trim().slice(0,4000) : "";
  return { query, service, location, limit, page, filters: { src: normalizedSource } };
}

function applyCors(req, res) {
  const origin = req.headers?.origin || '';
  const allowList = (process.env.ALLOWED_ORIGINS || '*').split(',').map(value => value.trim()).filter(Boolean);
  const allowed = allowList.includes('*') || allowList.includes(origin);

  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', allowList.includes('*') ? '*' : origin);
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  return allowed;
}

// Public responses never expose provider names, upstream bodies or private diagnostics.
module.exports=async function handler(req,res){
 const deadline=Date.now()+55000;
 if(!applyCors(req,res))return res.status(403).json({error:'Origin is not allowed.'});
 if(req.method==='OPTIONS')return res.status(204).end();
 if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
 let user;try{user=await dpServer.requireUser(req);}catch(e){return dpServer.sendError(res,e);}
 let input,requestId;
 try{const body=parseRequestBody(req.body);if(Buffer.byteLength(JSON.stringify(body),'utf8')>20000)return res.status(413).json({error:'Search request is too large.'});if(typeof body.requestId!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.requestId))throw Error('Invalid request ID.');requestId=body.requestId.toLowerCase();input=validateInput(body);input.limit=Math.min(input.limit,5);}catch(e){return res.status(400).json({error:e.message,requestId});}
 const trace=createTrace(requestId);let reserved=false,settlementStarted=false,creditStatus='not_charged';
 const finish=async(status,payload)=>{await publish(trace,dpServer,deadline);return res.status(status).json({requestId,...payload});};
 async function settle(outcome){settlementStarted=true;const t=Date.now();try{const r=await dpServer.settleCredits(user.id,requestId,outcome);creditStatus=outcome==='failed'?'refunded':'succeeded';trace.add('credit','wallet',creditStatus,{durationMs:Date.now()-t});return{remaining:r.balance,creditStatus};}catch(_){creditStatus='pending_review';trace.add('credit','wallet','pending_review',{code:'settlement_error',durationMs:Date.now()-t});return{creditStatus};}}
 try{
 const reservation=await dpServer.reserveCredits(user.id,requestId,'search',input);
 if(!reservation.accepted){trace.add('credit','wallet','denied',{code:'insufficient_credits'});return await finish(429,{error:'Insufficient search credits.',remaining:reservation.balance,creditStatus});}
 if(!reservation.new){trace.add('credit','wallet','skipped',{code:'duplicate'});return await finish(409,{error:'Request already processed or reserved. Check your wallet.',remaining:reservation.balance});}
 reserved=true;trace.add('credit','wallet','ok',{code:'reserved'});
 const result=await orchestrate({input,deadline,trace});const success=result.status==='matched';
 const settlement=await settle(success?'succeeded':'failed');
 if(settlement.creditStatus==='pending_review')return await finish(503,{error:'Credit settlement could not be confirmed. Check your wallet before retrying.',...settlement,searchStatus:'settlement_pending'});
 const meta={searchStatus:result.status,shown:result.leads.length,plan:result.plan?{service:result.plan.service,location:result.plan.location,maxAgeHours:result.plan.maxAgeHours}:null};
 if(!success&&!['no_results','no_eligible'].includes(result.status))return await finish(502,{error:result.status==='interpretation_failed'?'Could not understand the search request. Try a shorter description.':result.status==='source_unavailable'?'Could not retrieve original public sources. Please retry.':'Search is temporarily unavailable. Please retry.',searchStatus:result.status,meta,...settlement});
 return await finish(200,{leads:result.leads,searchStatus:result.status,meta,...settlement});
 }catch(e){if(!reserved)return dpServer.sendError(res,e);if(settlementStarted)return await finish(503,{error:'Credit settlement could not be confirmed.',creditStatus:'pending_review'});trace.add('verify','dealping','failed',{code:'unexpected'});return await finish(500,{error:'Opportunity search failed.',searchStatus:'search_unavailable',...(await settle('failed'))});}
};
