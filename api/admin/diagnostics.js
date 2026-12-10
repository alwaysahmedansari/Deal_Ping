'use strict';
const db=require('../../lib/supabase-server');
module.exports=async function(req,res){
 res.setHeader('Cache-Control','private, no-store');res.setHeader('Vary','Authorization');
 if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
 try{const user=await db.requireUser(req);const authorized=db.isAdmin(user);if(String(req.query?.check||'')==='1')return res.status(200).json({authorized});if(!authorized)return res.status(403).json({error:'Forbidden'});if(process.env.DEALPING_DIAGNOSTICS_DB!=='1')return res.status(503).json({error:'Diagnostics storage is not enabled.'});const rows=await db.listDiagnostics();return res.status(200).json({rows:Array.isArray(rows)?rows:[]});}catch(e){return db.sendError(res,e);}
};
