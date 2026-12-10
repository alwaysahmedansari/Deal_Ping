'use strict';
const MAX_HOURS=720;
const text=(v,n=120)=>typeof v==='string'?v.trim().replace(/\s+/g,' ').slice(0,n):'';
function explicitHours(q){const m=q.match(/\b(?:within\s+(?:the\s+)?|(?:in|during|from)\s+(?:the\s+)?)?(?:last|past)\s+(\d+)\s*(hours?|hrs?|days?|weeks?|months?)\b/i)||q.match(/(?:گزشتہ|پچھلے)\s*(\d+)\s*(گھنٹے|دن|ہفتے)/u);if(!m)return /\b(?:today|last 24h)\b/i.test(q)?24:null;const n=Number(m[1]),u=m[2].toLowerCase();return Math.max(1,Math.min(MAX_HOURS,n*(/^(h|گھنٹے)/.test(u)?1:/^(w|ہفتے)/.test(u)?168:/^m/.test(u)?720:24)));}
function parseQuery(input,proposal={}){
 const query=text(input.query,4000),explicit=explicitHours(query);
 let phrase=query.split(/(?:[.!?;\n](?:\s|$)|\b(?:include original|exclude service|do not invent)\b)/i)[0].trim();
 phrase=phrase.replace(/\s+(?:within\s+(?:the\s+)?|(?:in|during|from)\s+(?:the\s+)?)?(?:last|past)\s+\d+\s*(?:hours?|hrs?|days?|weeks?|months?)\b.*$/i,'').replace(/\s+today$/i,'');
 const locMatch=phrase.match(/\s+in\s+([^,;!?]+)$/i);const loc=locMatch?text(locMatch[1],100):'';if(locMatch)phrase=phrase.slice(0,locMatch.index);
 let s=phrase.replace(/^(?:please\s+)?(?:find|show|search for|look for|get me|discover)\s+/i,'').replace(/^(?:recent\s+|verified\s+|public\s+)*(?:posts|requests|conversations|opportunities|leads)\s+(?:from|by|for)\s+/i,'').replace(/^(?:people|customers|clients|businesses|companies)\s*(?:who\s+|that\s+)?(?:are\s+)?/i,'').replace(/^(?:looking\s+(?:to\s+hire|for)|searching\s+for|(?:need|want)(?:s)?(?:\s+to\s+hire)?|hiring)\s+/i,'').replace(/\s+(?:customers?|clients?|leads|opportunities)$/i,'').replace(/^(?:a|an|the)\s+/i,'');
 // Explicit date/location constraints are never relaxed by model output. Model may shorten ambiguous service text.
 const service=text(proposal.service)||text(s)||text(input.service);const location=loc||text(proposal.location,100)||text(input.location,100);
 const hours=explicit??(Number.isInteger(proposal.maxAgeHours)&&proposal.maxAgeHours>0?Math.min(MAX_HOURS,proposal.maxAgeHours):MAX_HOURS);
 if(!service||service.length<2)throw Object.assign(Error('Invalid search plan'),{code:'invalid_plan'});
 const source=input.filters?.src||'Any';return{service,location,maxAgeHours:hours,source};
}
module.exports={parseQuery,explicitHours,MAX_HOURS};
