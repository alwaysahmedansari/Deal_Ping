'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const server=require('../lib/supabase-server');
const user='ca7e53f3-8490-4740-b132-c7dd5f644ee1', request='8132e3ac-8ee1-4a2d-9302-58eb65ecf5a1';
test('credit wallet reads authoritative balance and immutable public cost schedule',async()=>{
 const old=global.fetch,secret=process.env.SUPABASE_SECRET_KEY;process.env.SUPABASE_SECRET_KEY='sb_secret_test_only';
 try{global.fetch=async(url,opt)=>{assert.match(url,/rpc\/credit_account$/);assert.equal(JSON.parse(opt.body).p_user_id,user);return Response.json({balance:12});};const a=await server.account(user);assert.equal(a.remaining,12);assert.equal(a.costs.search,1);assert.equal(a.costs.analysis,5);assert.equal(a.checkoutEnabled,false);}
 finally{global.fetch=old;if(secret===undefined)delete process.env.SUPABASE_SECRET_KEY;else process.env.SUPABASE_SECRET_KEY=secret;}
});
test('reservation binds operation and payload fingerprint to a verified user, not a client-supplied price',async()=>{
 const old=global.fetch,secret=process.env.SUPABASE_SECRET_KEY;process.env.SUPABASE_SECRET_KEY='sb_secret_test_only';
 try{global.fetch=async(url,opt)=>{assert.match(url,/rpc\/credit_reserve$/);const b=JSON.parse(opt.body);assert.equal(b.p_user_id,user);assert.equal(b.p_request_id,request);assert.equal(b.p_operation,'analysis');assert.match(b.p_fingerprint,/^[a-f0-9]{64}$/);assert.equal(b.p_cost,undefined);return Response.json({accepted:true,new:true,balance:7,cost:5});};const a=await server.reserveCredits(user,request,'analysis',{prompt:'hi'});assert.equal(a.cost,5);}
 finally{global.fetch=old;if(secret===undefined)delete process.env.SUPABASE_SECRET_KEY;else process.env.SUPABASE_SECRET_KEY=secret;}
});
test('reusing a request ID with a different fingerprint is rejected as conflict',async()=>{
 const old=global.fetch,secret=process.env.SUPABASE_SECRET_KEY;process.env.SUPABASE_SECRET_KEY='sb_secret_test_only';
 try{global.fetch=async()=>Response.json({accepted:false,new:false,reason:'request_conflict',balance:12});await assert.rejects(server.reserveCredits(user,request,'search',{svc:'different'}),{status:409});}
 finally{global.fetch=old;if(secret===undefined)delete process.env.SUPABASE_SECRET_KEY;else process.env.SUPABASE_SECRET_KEY=secret;}
});
