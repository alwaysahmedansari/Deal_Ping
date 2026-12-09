'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {verifyRelease}=require('../scripts/build');
const stage={VERCEL_ENV:'preview',SUPABASE_URL:'https://isolated-stage.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_stage_test',SUPABASE_SECRET_KEY:'sb_secret_stage_test'};
test('production cannot build without deliberate release approval',async()=>{
 let called=0;await assert.rejects(verifyRelease({VERCEL_ENV:'production'},async()=>{called++;}),/approval/i);assert.equal(called,0);
});
test('staging checks every wallet table and never uses production credentials',async()=>{
 const urls=[];await verifyRelease(stage,async(url,opt)=>{urls.push(url);assert.equal(opt.headers.apikey,stage.SUPABASE_SECRET_KEY);return new Response('[]',{status:200})});
 assert.equal(urls.length,3);assert.ok(urls.every(u=>u.startsWith(stage.SUPABASE_URL)));assert.ok(urls.some(u=>u.includes('credit_ledger')));
});
test('release fails closed if migration or server key is missing',async()=>{
 await assert.rejects(verifyRelease({...stage,SUPABASE_SECRET_KEY:''}),/secret/i);
 await assert.rejects(verifyRelease(stage,async()=>new Response('',{status:404})),/schema/i);
});
