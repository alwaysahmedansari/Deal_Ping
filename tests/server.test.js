'use strict';
const test=require('node:test'); const assert=require('node:assert/strict');
const {requireUser,account,creditFingerprint,reserveCredits}=require('../lib/supabase-server');
const id='ca7e53f3-8490-4740-b132-c7dd5f644ee1';
test('no token is rejected without calling upstream',async()=>{await assert.rejects(requireUser({headers:{}}),{status:401});});
test('verified user comes from Auth service, never body',async()=>{const old=global.fetch;try{global.fetch=async (url,opt)=>{assert.match(url,/auth\/v1\/user$/);assert.equal(opt.headers.Authorization,'Bearer good');return Response.json({id});}; assert.equal((await requireUser({headers:{authorization:'Bearer good'},body:{id:'fake'}})).id,id);global.fetch=async()=>new Response('',{status:401});await assert.rejects(requireUser({headers:{authorization:'Bearer bad'}}),{status:401});}finally{global.fetch=old;}});
test('request fingerprint is canonical across property ordering but changes with content',()=>{assert.equal(creditFingerprint({x:1,y:2}),creditFingerprint({y:2,x:1}));assert.notEqual(creditFingerprint({x:1}),creditFingerprint({x:2}));});
test('unavailable or invalid balance fails closed',async()=>{const old=global.fetch,secret=process.env.SUPABASE_SECRET_KEY;process.env.SUPABASE_SECRET_KEY='sb_secret_test_only';try{global.fetch=async()=>Response.json({balance:-1});await assert.rejects(account(id),{status:503});}finally{global.fetch=old;if(secret===undefined)delete process.env.SUPABASE_SECRET_KEY;else process.env.SUPABASE_SECRET_KEY=secret;}});
