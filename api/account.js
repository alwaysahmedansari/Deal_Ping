'use strict';
const {requireUser,account,sendError}=require('../lib/supabase-server');
module.exports=async function(req,res){
  res.setHeader('Cache-Control','no-store');
  if(req.method==='OPTIONS')return res.status(204).end();
  if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
  try {const user=await requireUser(req);return res.status(200).json(await account(user.id));}
  catch(error){return sendError(res,error);}
};
