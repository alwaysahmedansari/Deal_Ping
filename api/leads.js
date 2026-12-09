// api/leads.js — Buyer-Intent Lead Discovery (TinyFish + Smart Competitor Filter + Gemini Grounding)

const PLATFORM_DOMAINS = {
  "reddit": "reddit.com",
  "facebook groups": "facebook.com",
  "facebook": "facebook.com",
  "x": "x.com",
  "twitter": "twitter.com",
  "quora": "quora.com",
  "linkedin": "linkedin.com",
  "classifieds": "olx.com.pk"
};

function inferPlatform(url, fallback) {
  if (fallback && fallback !== "Web") return fallback;
  if (!url) return "Web";
  const u = url.toLowerCase();
  if (u.includes("reddit.com")) return "Reddit";
  if (u.includes("facebook.com") || u.includes("fb.com")) return "Facebook Groups";
  if (u.includes("x.com") || u.includes("twitter.com")) return "X";
  if (u.includes("quora.com")) return "Quora";
  if (u.includes("linkedin.com")) return "LinkedIn";
  if (u.includes("pakwheels.com") || u.includes("forum") || u.includes("community")) return "Forum";
  if (u.includes("olx.") || u.includes("craigslist.") || u.includes("classified")) return "Classifieds";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch (_) {
    return "Web";
  }
}

function isDiscussionUrl(url) {
  if (!url) return false;
  const u = url.toLowerCase();
  return (
    u.includes("reddit.com/r/") ||
    u.includes("quora.com/") ||
    u.includes("facebook.com/groups") ||
    u.includes("facebook.com/permalink") ||
    u.includes("facebook.com/share") ||
    u.includes("x.com/") ||
    u.includes("twitter.com/") ||
    u.includes("linkedin.com/posts") ||
    u.includes("linkedin.com/feed") ||
    u.includes("/forum") ||
    u.includes("/thread") ||
    u.includes("/topic") ||
    u.includes("/question") ||
    u.includes("/discussions")
  );
}

// Filters out competitor/agency promotional websites so only real buyers/questions remain
function isCompetitorOrPromo(item) {
  const title = String(item.title || "").toLowerCase();
  const snippet = String(item.req || item.request || item.snippet || item.description || "").toLowerCase();
  const url = String(item.url || "").toLowerCase();
  const combined = `${title} ${snippet}`;

  // Never discard genuine community/social discussion threads
  if (isDiscussionUrl(url)) return false;

  // Hard promotional / service-provider indicators
  const promoPatterns = [
    /\bwe specialize in\b/,
    /\bwe offer\b/,
    /\bwe provide\b/,
    /\bour services\b/,
    /\bserving customers (in|across)\b/,
    /\bcontact us (today|now|for)\b/,
    /\bget a free quote\b/,
    /\bcall\s*\+?\d[\d\s-]{6,}/,
    /\bbest\s+[a-z0-9\s]{1,35}\s+company\b/,
    /\btop\s+\d+\s+[a-z0-9\s]{1,35}\s+(companies|agencies|providers)\b/,
    /\bleading\s+[a-z0-9\s]{1,35}\s+(company|provider|agency)\b/,
    /\bofficial website\b/,
    /\bbook (an appointment|now|online)\b/,
    /\btrusted by \d+/,
    /\byears of experience\b/
  ];

  if (promoPatterns.some(rx => rx.test(combined))) {
    return true;
  }

  // Corporate landing page URL paths (when not on a forum/social site)
  if (url) {
    try {
      const parsed = new URL(url);
      const path = parsed.pathname.toLowerCase();
      if (
        path === "/" ||
        /^\/(services|about|contact|our-work|portfolio|packages|pricing|solutions|company)\b/.test(path)
      ) {
        // Allow only if the snippet clearly reads like a buyer asking a question
        const hasBuyerQuestion = /\b(i need|i am looking|looking for|anyone know|can anyone recommend|how much|where can i find)\b/.test(snippet) || snippet.includes("?");
        if (!hasBuyerQuestion) return true;
      }
    } catch (_) {}
  }

  return false;
}

function scoreBuyerIntent(item, svc, loc) {
  const text = `${item.title || ""} ${item.req || item.snippet || ""}`.toLowerCase();
  const url = String(item.url || "").toLowerCase();
  let score = 74;

  if (isDiscussionUrl(url)) score += 10;
  if (text.includes("?")) score += 5;
  if (/\b(looking for|need|recommend|recommendation|anyone know|suggest|quote|cost|price|budget|hire|want to)\b/.test(text)) {
    score += 7;
  }
  if (svc && text.includes(svc.toLowerCase())) score += 3;
  if (loc && text.includes(loc.toLowerCase())) score += 3;

  return Math.min(98, Math.max(62, score));
}

function buildBuyerWhy(platform, text, svc, loc) {
  const t = text.toLowerCase();
  const place = loc && loc !== "Global" ? ` in ${loc}` : "";
  if (t.includes("recommend") || t.includes("suggest") || t.includes("anyone know")) {
    return `Buyer asking for ${svc} recommendations${place} on ${platform}.`;
  }
  if (t.includes("cost") || t.includes("price") || t.includes("quote") || t.includes("budget") || t.includes("how much")) {
    return `Active buyer comparing ${svc} pricing or requesting quotes${place} on ${platform}.`;
  }
  if (t.includes("?")) {
    return `Public buyer question about ${svc}${place} posted on ${platform}.`;
  }
  return `Public post expressing buyer intent for ${svc}${place} on ${platform}.`;
}

function normalizeLeads(rawList, fallbackSvc, fallbackLoc, { filterCompetitors = true } = {}) {
  if (!Array.isArray(rawList)) return [];

  const filtered = filterCompetitors
    ? rawList.filter(item => item && !isCompetitorOrPromo(item))
    : rawList.filter(Boolean);

  return filtered
    .filter(item => item.req || item.request || item.title || item.snippet || item.description)
    .map((item, idx) => {
      const title = String(item.title || "").trim();
      const snippet = String(item.req || item.request || item.snippet || item.description || "").trim();
      const reqText = title && snippet && !snippet.toLowerCase().startsWith(title.toLowerCase().slice(0, 25))
        ? `${title} — ${snippet}`.slice(0, 260)
        : (snippet || title);

      const url = typeof item.url === "string" && item.url.startsWith("http") ? item.url.trim() : "";
      const platform = inferPlatform(url, String(item.platform || item.source || "").trim());
      const loc = String(item.loc || item.location || fallbackLoc || "Global").trim();
      const ageMin = Math.max(5, Number(item.ageMin ?? item.age_minutes ?? (30 + idx * 40)) || 55);
      const computedRel = scoreBuyerIntent({ title, req: reqText, url }, fallbackSvc, loc) - idx;
      const rel = Math.min(99, Math.max(60, Number(item.rel ?? item.relevance ?? computedRel) || 85));
      const why = String(
        item.why ||
        item.reason ||
        buildBuyerWhy(platform, reqText, fallbackSvc, loc)
      ).trim();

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

async function callTinyFishQuery(tfKey, baseUrl, query, loc) {
  const params = new URLSearchParams({
    query,
    language: "en"
  });
  if (loc && /^[A-Za-z]{2}$/.test(loc.trim())) {
    params.set("location", loc.trim().toUpperCase());
  }

  const headers = {
    "X-API-Key": tfKey,
    "X-TF-Request-Origin": "api",
    "X-TF-API-Source": "api-keys",
    "X-TF-Connect-Source": "setup_page",
    "X-TF-Connect-Client": "node-fetch"
  };
  const attemptId = process.env.TINYFISH_RUNTIME_ATTEMPT_ID || "a87f4e81-eb73-479d-bc8a-a854d0d4b626";
  if (attemptId) {
    headers["X-TF-Connect-Attempt-Id"] = attemptId;
  }

  const resp = await fetch(`${baseUrl}?${params.toString()}`, {
    method: "GET",
    headers
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`TinyFish Search API error (${resp.status}): ${errText.slice(0, 140)}`);
  }

  const data = await resp.json();
  return data.results || data.leads || data.items || [];
}

async function searchWithTinyFish({ svc, loc, limit, page, filters }) {
  const tfKey = (process.env.TINYFISH_API_KEY || "").trim();
  if (!tfKey || tfKey.includes("...")) return null;

  const baseUrl = (process.env.TINYFISH_API_URL || "https://api.search.tinyfish.ai").replace(/\/+$/, "");
  const srcKey = String(filters?.src || "Any").toLowerCase().trim();
  const specificDomain = PLATFORM_DOMAINS[srcKey] || "";

  const intentTerms = `("looking for" OR "need" OR "recommend" OR "anyone know" OR "quote" OR "cost")`;
  const locPart = loc ? ` "${loc}"` : "";

  const queries = specificDomain
    ? [
        `${intentTerms} "${svc}"${locPart} site:${specificDomain}`,
        `"${svc}"${locPart} site:${specificDomain}`
      ]
    : [
        `${intentTerms} "${svc}"${locPart} (site:reddit.com OR site:quora.com OR site:facebook.com OR site:x.com OR site:linkedin.com)`,
        `"looking for" "${svc}"${locPart} -intitle:"best ${svc} company" -intitle:"top 10"`
      ];

  const settled = await Promise.allSettled(
    queries.map(q => callTinyFishQuery(tfKey, baseUrl, q, loc))
  );

  const combinedRaw = [];
  const seenUrls = new Set();
  for (const res of settled) {
    if (res.status !== "fulfilled" || !Array.isArray(res.value)) continue;
    for (const item of res.value) {
      const u = String(item?.url || "").trim();
      if (u && seenUrls.has(u)) continue;
      if (u) seenUrls.add(u);
      combinedRaw.push(item);
    }
  }

  if (!combinedRaw.length) {
    const firstErr = settled.find(r => r.status === "rejected");
    if (firstErr) throw firstErr.reason;
    return [];
  }

  const cleanLeads = normalizeLeads(combinedRaw, svc, loc, { filterCompetitors: true });
  cleanLeads.sort((a, b) => b.rel - a.rel);

  const offset = page * limit;
  const sliced = cleanLeads.slice(offset, offset + limit);
  return sliced.length ? sliced : cleanLeads.slice(0, limit);
}

async function searchWithGeminiGround({ svc, loc, limit, page, filters }) {
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!geminiKey) {
    throw new Error("Neither TINYFISH_API_KEY nor GEMINI_API_KEY is configured on the server.");
  }

  const locationHint = loc ? `in or near "${loc}"` : "globally or in relevant local communities";
  const sourceHint = filters?.src && filters.src !== "Any"
    ? `Focus specifically on ${filters.src}.`
    : "Focus on community and social platforms such as Reddit, Facebook Groups, X, Quora, LinkedIn, or local forums.";

  const prompt = `Find ${limit} real, public buyer requests, questions, or discussions from individuals or businesses actively looking to hire or buy "${svc}" ${locationHint} (page ${page + 1}). ${sourceHint}

CRITICAL RULES:
- ONLY include posts where a person or buyer is asking for recommendations, quotes, help, or providers.
- NEVER include service provider homepages, agency ads, "Best ${svc} Company" listicles, or promotional pages selling ${svc}.

Use Google Search grounding to verify real discussions and URLs. Return ONLY valid JSON with this exact schema (no markdown fences, no commentary):
{
  "leads": [
    {
      "platform": "Reddit | Facebook Groups | X | Quora | LinkedIn | Forum",
      "loc": "${loc || "Global"}",
      "ageMin": 90,
      "rel": 92,
      "req": "Clear summary of what the buyer posted or asked for",
      "why": "Specific reason why this post shows active buyer intent for ${svc}",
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
        temperature: 0.3,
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

  return normalizeLeads(parsed.leads || [], svc, loc, { filterCompetitors: true }).slice(0, limit);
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

    let leads = [];
    try {
      const tfLeads = await searchWithTinyFish({ svc, loc, limit, page, filters });
      if (Array.isArray(tfLeads)) leads.push(...tfLeads);
    } catch (tfErr) {
      console.warn("[TinyFish fallback]", tfErr.message);
    }

    // If TinyFish returned fewer buyer leads than requested after filtering out competitors,
    // supplement remaining slots with Gemini Search grounding
    if (leads.length < limit) {
      try {
        const extra = await searchWithGeminiGround({
          svc,
          loc,
          limit: limit - leads.length,
          page,
          filters
        });
        const seen = new Set(leads.map(l => l.url).filter(Boolean));
        for (const item of extra) {
          if (item.url && seen.has(item.url)) continue;
          if (item.url) seen.add(item.url);
          leads.push(item);
        }
      } catch (gemErr) {
        if (!leads.length) throw gemErr;
        console.warn("[Gemini top-up skipped]", gemErr.message);
      }
    }

    return res.status(200).json({ leads: leads.slice(0, limit) });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Unexpected server error in /api/leads" });
  }
};