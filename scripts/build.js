'use strict';
const fs=require('node:fs'),path=require('node:path');
const {publicConfig}=require('../lib/deployment-config');
async function verifyRelease(env=process.env,fetcher=fetch){
 if(!['preview','production'].includes(env.VERCEL_ENV)&&env.DEALPING_ENV!=='staging')throw Error('Explicit preview, production or staging environment required.');
 if(env.VERCEL_ENV==='production'&&env.DEALPING_RELEASE_APPROVED!=='credit-wallet-v1')throw Error('Production release approval missing. Keep the existing deployment active.');
 const {url,key}=publicConfig(env);const secret=env.SUPABASE_SECRET_KEY||env.SUPABASE_SERVICE_ROLE_KEY;
 if(!secret||secret===key||secret.startsWith('sb_publishable_'))throw Error('Missing or invalid server secret.');
 const headers={apikey:secret};if(!secret.startsWith('sb_secret_'))headers.Authorization='Bearer '+secret;
 for(const table of ['credit_wallets','credit_requests','credit_ledger']){
  let response;try{response=await fetcher(`${url}/rest/v1/${table}?select=user_id&limit=0`,{headers,signal:AbortSignal.timeout(10000)});}catch(_){throw Error('Wallet schema check unavailable; build stopped.');}
  if(!response.ok)throw Error(`Wallet schema check failed (${table}); build stopped.`);
  const body=await response.json();if(!Array.isArray(body))throw Error('Invalid wallet schema response; build stopped.');
 }
}
function copyStatic(){const root=path.resolve(__dirname,'..'),out=path.join(root,'dist');fs.mkdirSync(out,{recursive:true});for(const file of ['index.html','style.css','app.js','browser-auth.js','browser-cloud.js'])fs.copyFileSync(path.join(root,file),path.join(out,file));}
if(require.main===module)verifyRelease().then(()=>{copyStatic();console.log('Wallet preflight passed; static assets built.');}).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={verifyRelease,copyStatic};
