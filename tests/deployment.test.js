'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {publicConfig,PRODUCTION_URL}=require('../lib/deployment-config');
const handler=require('../api/config');
const preview={VERCEL_ENV:'preview',SUPABASE_URL:'https://isolated-stage.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_stage_test',SUPABASE_SECRET_KEY:'sb_secret_never_return'};
test('production public defaults and preview require a matching explicit pair',()=>{
 assert.equal(publicConfig({}).url,PRODUCTION_URL);
 assert.throws(()=>publicConfig({VERCEL_ENV:'preview'}));
 assert.throws(()=>publicConfig({SUPABASE_URL:preview.SUPABASE_URL}));
 assert.deepEqual(publicConfig(preview),{url:preview.SUPABASE_URL,key:preview.SUPABASE_PUBLISHABLE_KEY});
});
test('preview cannot connect to production or expose a secret key as public',()=>{
 assert.throws(()=>publicConfig({...preview,SUPABASE_URL:PRODUCTION_URL}));
 assert.throws(()=>publicConfig({...preview,SUPABASE_PUBLISHABLE_KEY:preview.SUPABASE_SECRET_KEY}));
 assert.throws(()=>publicConfig({...preview,SUPABASE_URL:'https://evil.example/'}));
 assert.throws(()=>publicConfig({...preview,VERCEL_ENV:'production'}));
 assert.throws(()=>publicConfig({VERCEL_ENV:'production',DEALPING_ENV:'staging'}));
});
test('config endpoint serves only public configuration, with no caching',async()=>{
 const old={...process.env};Object.assign(process.env,preview);
 const res={headers:{},statusCode:200,setHeader(k,v){this.headers[k]=v;return this},status(c){this.statusCode=c;return this},send(s){this.body=s;return this},end(){return this}};
 try{await handler({method:'GET'},res);assert.equal(res.statusCode,200);assert.match(res.body,/isolated-stage/);assert.match(res.body,/sb_publishable_stage_test/);assert.doesNotMatch(res.body,/sb_secret/);assert.equal(res.headers['Cache-Control'],'no-store');}
 finally{for(const k of Object.keys(preview))if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}
});
