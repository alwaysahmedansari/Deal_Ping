'use strict';
const dpServer=require('../lib/supabase-server');
const {createTrace,publish}=require('../lib/diagnostics');

/**
 * Dealping — Gemini AI Assistant (Vercel Serverless Function)
 *
 * Keeps the existing frontend contract:
 *   POST /api/gemini
 *   body: { system, prompt, history, documents, images, modelTier }
 *   response: { text }
 *
 * Uses Google's Interactions API and current model IDs. No SDK dependency is
 * * required; the API key stays on the server in GEMINI_API_KEY.
 */

const GEMINI_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const DEFAULT_MODELS = Object.freeze({
  // Low-cost default requested by Google's model migration error.
  flash: 'gemini-3.5-flash-lite',
  // Higher-capability stable tier for the app's existing "Think/Pro" toggle.
  pro: 'gemini-3.6-flash'
});

function cleanString(value, maxLength = 200000) {
  if (value === null || value === undefined) return '';
  return String(value).slice(0, maxLength).trim();
}

function parseBody(body) {
  if (typeof body === 'string') {
    try {
      const parsed = JSON.parse(body || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      throw new Error('Request body must contain valid JSON.');
    }
  }

  return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

function getModel(tier) {
  const normalizedTier = String(tier || 'flash').toLowerCase() === 'pro' ? 'pro' : 'flash';
  const envName = normalizedTier === 'pro' ? 'GEMINI_PRO_MODEL' : 'GEMINI_FLASH_MODEL';
  const configured = cleanString(process.env[envName], 100);
  const model = configured || DEFAULT_MODELS[normalizedTier];

  // Prevent malformed environment values from becoming part of the API path.
  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(model)) {
    throw new Error(`${envName} contains an invalid Gemini model ID.`);
  }

  return model;
}

function toHistorySteps(history) {
  if (!Array.isArray(history)) return [];

  return history
    .slice(-40)
    .filter(turn => turn && turn.text !== undefined && turn.text !== null)
    .map(turn => {
      const text = cleanString(turn.text, 50000);
      if (!text) return null;

      return {
        type: turn.role === 'model' || turn.role === 'assistant' ? 'model_output' : 'user_input',
        content: [{ type: 'text', text }]
      };
    })
    .filter(Boolean);
}

function toImageContent(image) {
  if (!image || typeof image !== 'object') return null;

  let data = cleanString(image.data, 12000000);
  if (!data) return null;

  // Accept either raw base64 or a browser data URL.
  const dataUrlMatch = data.match(/^data:([^;,]+);base64,([\s\S]+)$/i);
  let mimeType = cleanString(image.mimeType || image.mime_type, 100) || 'image/jpeg';
  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1];
    data = dataUrlMatch[2];
  }

  if (!/^image\/[a-z0-9.+-]+$/i.test(mimeType)) return null;
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data)) return null;

  return {
    type: 'image',
    data: data.replace(/\s+/g, ''),
    mime_type: mimeType.toLowerCase()
  };
}

function buildInteractionInput({ history, documents, images, prompt }) {
  const input = toHistorySteps(history);
  const currentContent = [];

  const documentText = cleanString(documents, 150000);
  if (documentText) {
    currentContent.push({
      type: 'text',
      text: `Document context:\n${documentText}`
    });
  }

  if (Array.isArray(images)) {
    // Keep image payloads bounded to avoid oversized serverless requests.
    for (const image of images.slice(0, 6)) {
      const imageContent = toImageContent(image);
      if (imageContent) currentContent.push(imageContent);
    }
  }

  currentContent.push({
    type: 'text',
    text: cleanString(prompt, 50000) || 'Hello'
  });

  input.push({ type: 'user_input', content: currentContent });
  return input;
}

async function readJsonResponse(response) {
  const responseText = await response.text();
  if (!responseText) return {};

  try {
    return JSON.parse(responseText);
  } catch (_) {
    return { rawResponse: responseText.slice(0, 1000) };
  }
}

function extractOutputText(interaction) {
  if (typeof interaction?.output_text === 'string' && interaction.output_text.trim()) {
    return interaction.output_text.trim();
  }

  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  return steps
    .filter(step => step && step.type === 'model_output' && Array.isArray(step.content))
    .flatMap(step => step.content)
    .filter(part => part && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('')
    .trim();
}

module.exports = async function handler(req, res) {
  const deadline=Date.now()+55000;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let user;
  try {user=await dpServer.requireUser(req);} catch(error){return dpServer.sendError(res,error);}
  const apiKey = cleanString(process.env.GEMINI_API_KEY, 500);
  if (!apiKey) {
    return res.status(500).json({ error: 'AI service is temporarily unavailable.' });
  }

  let timeout, requestId, trace, providerStart, reserved=false, settlementStarted=false;
  async function finish(status,body){if(trace&&reserved)await publish(trace,dpServer,deadline);return res.status(status).json(body);}
  async function fail(status,message){
    if(!reserved)return res.status(status).json({error:message});
    if(trace)trace.add('response','gemini','failed',{code:'http_'+status,durationMs:providerStart?Date.now()-providerStart:0});
    settlementStarted=true;
    try{const settled=await dpServer.settleCredits(user.id,requestId,'failed');if(trace)trace.add('credit','wallet','refunded');return await finish(status,{error:message,requestId,remaining:settled.balance,creditStatus:'refunded'});}
    catch(e){if(trace)trace.add('credit','wallet','pending_review',{code:'settlement_error'});return await finish(status,{error:message+' Credit refund is pending review.',requestId,creditStatus:'pending_review'});}
  }
  try {
    const body = parseBody(req.body);
    requestId=body.requestId;
    if(typeof requestId!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId))return res.status(400).json({error:'Invalid request ID.'});
    requestId=requestId.toLowerCase();
    trace=createTrace(requestId);
    const {
      system = '',
      prompt = '',
      history = [],
      documents = '',
      images = [],
      modelTier = 'flash'
    } = body;

    if(!String(prompt||'').trim()&&!String(documents||'').trim()&&!(Array.isArray(images)&&images.length))return res.status(400).json({error:'A prompt or attachment is required.'});
    if(!['flash','pro'].includes(modelTier))return res.status(400).json({error:'Invalid model tier.'});
    // Bound provider cost before charging.
    if(Buffer.byteLength(JSON.stringify(body),'utf8')>4000000)return res.status(413).json({error:'Request is too large.'});
    const model = getModel(modelTier);
    const payload = {
      model,
      input: buildInteractionInput({ history, documents, images, prompt }),
      store: false,
      generation_config: {
        max_output_tokens: 2048,
        thinking_level: modelTier === 'pro' ? 'high' : 'low'
      }
    };

    const systemInstruction = cleanString(system, 30000);
    if (systemInstruction) payload.system_instruction = systemInstruction;

    const reservation=await dpServer.reserveCredits(user.id,requestId,modelTier==='pro'?'analysis':'response',payload);
    if(!reservation.accepted)return res.status(429).json({error:'Insufficient AI credits.',remaining:reservation.balance});
    if(!reservation.new)return res.status(409).json({error:'Request already reserved.',remaining:reservation.balance});
    reserved=true;trace.add('credit','wallet','ok',{code:'reserved'});
    const controller = new AbortController();
    const budget=Math.min(45000,deadline-Date.now()-12000);
    if(budget<1000)return await fail(504,'AI processing time budget exhausted.');
    timeout = setTimeout(() => controller.abort(), budget);

    providerStart=Date.now();
    const response = await fetch(GEMINI_INTERACTIONS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    const data = await readJsonResponse(response);
    if (!response.ok) {
      const message = 'AI service could not complete the request.';
      return await fail(response.status,message);
    }

    const text = extractOutputText(data);
    if (!text) {
      const status = data?.status ? ` (status: ${data.status})` : '';
      return await fail(502,'AI returned no usable response.');
    }

    // Keep the response shape expected by the existing Dealping frontend.
    trace.add('response','gemini','ok',{durationMs:Date.now()-providerStart});
    settlementStarted=true;
    const settled=await dpServer.settleCredits(user.id,requestId,'succeeded');trace.add('credit','wallet','succeeded');
    return await finish(200,{ text,remaining:settled.balance });
  } catch (error) {
    if(settlementStarted){if(trace)trace.add('credit','wallet','pending_review',{code:'settlement_error'});return await finish(503,{error:'Credit settlement could not be confirmed. Check your wallet before retrying.',requestId,creditStatus:'pending_review'});}
    if(error instanceof dpServer.ApiError&&!reserved)return dpServer.sendError(res,error);
    if (error && error.name === 'AbortError') {
      return await fail(504,'AI request timed out.');
    }
    return await fail(500,'AI request failed.');
  } finally {
    if (timeout) clearTimeout(timeout);

  }
};
