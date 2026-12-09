'use strict';
const {requireUser,createTicket,sendError}=require('../lib/supabase-server');
module.exports=async function(req,res){
 if(req.method==='OPTIONS')return res.status(204).end();
 if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
 try{
  const user=await requireUser(req);
  let body;try{body=typeof req.body==='string'?JSON.parse(req.body):req.body||{};}catch(_){return res.status(400).json({error:'Invalid JSON'});}
  const category=typeof body.cat==='string'?body.cat.trim():'Suggestion',message=typeof body.text==='string'?body.text.trim():'';
  if(!category||category.length>100||!message||message.length>20000)return res.status(400).json({error:'Invalid ticket.'});
  if(body.img)return res.status(400).json({error:'Screenshot upload is not supported yet.'});
  const ticket=await createTicket(user.id,category,message);
  return res.status(200).json({ok:true,id:ticket.id});
 }catch(error){return sendError(res,error);}
};
