'use strict';
const PRODUCTION_URL='https://oqqzgfpwpchncrmbdjry.supabase.co';
const PRODUCTION_KEY='sb_publishable_IkFzw2dHt6CJAv-mSJEgGA_-hFOw_66';
function publicConfig(env=process.env){
 const isolated=env.VERCEL_ENV==='preview'||env.DEALPING_ENV==='staging';
 if(env.VERCEL_ENV==='production'&&env.DEALPING_ENV==='staging')throw Error('Conflicting deployment environments.');
 const u=env.SUPABASE_URL,k=env.SUPABASE_PUBLISHABLE_KEY;
 if(Boolean(u)!==Boolean(k)||isolated&&(!u||!k))throw Error('Supabase deployment configuration requires both public values.');
 const url=u||PRODUCTION_URL,key=k||PRODUCTION_KEY;
 if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key))throw Error('Invalid Supabase public configuration.');
 if(isolated&&(url===PRODUCTION_URL||key===PRODUCTION_KEY))throw Error('Staging must not use production Supabase configuration.');
 if(env.VERCEL_ENV==='production'&&url!==PRODUCTION_URL)throw Error('Production must use the designated production project.');
 return {url,key};
}
module.exports={publicConfig,PRODUCTION_URL};
