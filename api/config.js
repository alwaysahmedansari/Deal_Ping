'use strict';
const {publicConfig}=require('../lib/deployment-config');
module.exports=async function(req,res){
 res.setHeader('Cache-Control','no-store');
 res.setHeader('Content-Type','application/javascript; charset=utf-8');
 res.setHeader('X-Content-Type-Options','nosniff');
 if(req.method!=='GET')return res.status(405).end();
 try{return res.status(200).send('window.DEALPING_PUBLIC_CONFIG=Object.freeze('+JSON.stringify(publicConfig())+');');}
 catch(_){return res.status(503).send('window.DEALPING_PUBLIC_CONFIG=null;');}
};
