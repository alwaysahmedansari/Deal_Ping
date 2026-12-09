// api/leads.js — Vercel Serverless Function for Live Customer Intent Discovery
function normalizeLeads(rawList, fallbackSvc, fallbackLoc) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter(item => item && (item.req || item.request || item.title || item.snippet))
    .map((item, idx) => {
      const reqText = String(item.req || item.request || item.title || item.snippet || "").trim();
      const platform = String(item.platform || item.source || "Web").trim();
      const loc = String(item.loc || item.location || fallbackLoc || "Global").trim();
      const ageMin = Math.max(5, Number(item.ageMin ?? item.age_minutes ?? (35 + idx * 45)) || 60);
      const rel = Math.min(99, Math.max(55, Number(item.rel ?? item.relevance ?? (94 - idx * 4)) || 85));
      const why = String(
        item.why ||
        item.reason ||
        `Publicly expressed interest in ${fallbackSvc}${loc && loc !== "Global" ? " in " + loc : ""}.`
      ).trim();
      const url = typeof item.url === "string" && item.url.startsWith("http") ? item.url.trim() : "";

      return {
        id: String(item.id || `ld_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`),
        svc: String(item.svc || fallbackSvc),
        loc,
        platform,
        ageMin,
        rel,
        req: reqText,
        why,
        url,
        ...(item.pitch ? { pitch: String(item.pitch) } : {})
      };
    });
}

async function searchWithTinyFish({ svc, loc, limit, page, filters }) {
  const tfKey = process.env.TINYFISH_API_KEY;
  if (!tfKey) return null;

  const endpoint = process.env.TINYFISH_API_URL || "https://api.tinyfish.ai/v1/search";
  const query = `People or businesses looking for ${svc}${loc ? " in " + loc : ""}`;

  const resp = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${tfKey}`
    },
    body: JSON.stringify({ query, svc, loc, limit, page, filters })
  });

  if (!resp.ok) {
    throw new Error(`TinyFish API error (${resp.status})`);
  }

  const data = await resp.json();
  const list = data.leads || data.results || data.items || [];
  return normalizeLeads(list, svc, loc).slice(0, limit);
}

async function searchWithGeminiGround({ svc, loc, limit, page, filters }) {
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    throw new Error("Neither TINYFISH_API_KEY nor GEMINI_API_KEY is configured on the server.");
  }

  const locationHint = loc ? `in or near "${loc}"` : "globally or in relevant local communities";
  const sourceHint = filters?.src && filters.src !== "Any" ? `Focus on ${filters.src}.` : "Include platforms such as Reddit, Facebook Groups, X, Quora, LinkedIn, or local forums/classifieds.";

  const prompt = `Find ${limit} real, recent public buyer requests, questions, or discussions from people or businesses actively looking for "${svc}" ${locationHint} (page ${page + 1}). ${sourceHint}

Use Google Search grounding to find genuine discussions and URLs. Return ONLY valid JSON with this exact schema (no markdown fences, no commentary):
{
  "leads": [
    {
      "platform": "Reddit | Facebook Groups | X | Quora | Forum | Classifieds",
      "loc": "City or Region",
      "ageMin": 90,
      "rel": 92,
      "req": "Clear summary of what the buyer posted or asked for",
      "why": "Specific reason why this matches ${svc}",
      "url": "https://..."
    }
  ]
}`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      tools: [{ googleSearch: {} }],
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 2048
      }
    })
  });

  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data?.error?.message || `Gemini Search grounding error (${resp.status})`);
  }

  const rawText = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("");
  const cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (_) {
    const match = cleaned.match(/\{[\s\S]*\}/);
    parsed = match ? JSON.parse(match[0]) : { leads: [] };
  }

  return normalizeLeads(parsed.leads || [], svc, loc).slice(0, limit);
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const svc = String(body.svc || "").trim();
    const loc = String(body.loc || "").trim();
    const limit = Math.min(30, Math.max(1, Number(body.limit) || 5));
    const page = Math.max(0, Number(body.page) || 0);
    const filters = body.filters || {};

    if (!svc) {
      return res.status(400).json({ error: "Service query (svc) is required." });
    }

    let leads = await searchWithTinyFish({ svc, loc, limit, page, filters });
    if (!leads || !leads.length) {
      leads = await searchWithGeminiGround({ svc, loc, limit, page, filters });
    }

    return res.status(200).json({ leads });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Unexpected server error in /api/leads" });
  }
};
