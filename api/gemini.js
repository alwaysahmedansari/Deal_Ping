'use strict';
const dpServer=require('../lib/supabase-server');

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
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const user=await dpServer.requireUser(req);
    const account=await dpServer.account(user.id);
    if(account.plan==='free')return res.status(403).json({error:'AI Assistant requires an active paid plan.'});
  } catch(error){return dpServer.sendError(res,error);}
  const apiKey = cleanString(process.env.GEMINI_API_KEY, 500);
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
  }

  let timeout;
  try {
    const body = parseBody(req.body);
    const {
      system = '',
      prompt = '',
      history = [],
      documents = '',
      images = [],
      modelTier = 'flash'
    } = body;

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

    const controller = new AbortController();
    timeout = setTimeout(() => controller.abort(), 45000);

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
      const message = data?.error?.message || data?.message || `Gemini Interactions API error (${response.status})`;
      return res.status(response.status).json({ error: message });
    }

    const text = extractOutputText(data);
    if (!text) {
      const status = data?.status ? ` (status: ${data.status})` : '';
      return res.status(502).json({ error: `Gemini returned no text output${status}.` });
    }

    // Keep the response shape expected by the existing Dealping frontend.
    return res.status(200).json({ text });
  } catch (error) {
    if (error && error.name === 'AbortError') {
      return res.status(504).json({ error: 'Gemini request timed out. Please try again.' });
    }
    return res.status(500).json({ error: error.message || 'Unexpected server error in /api/gemini.' });
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};
