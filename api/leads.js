'use strict';
const dpServer = require('../lib/supabase-server');

/**
 * Dealping — Buyer-Intent Lead Discovery API
 *
 * Compatible request body:
 *   { svc: string, loc?: string, limit?: number, page?: number,
 *     filters?: { src?: string } }
 *
 * Compatible response shape (additive fields only):
 *   { leads: Lead[], meta: Metadata }
 *
 * Important integrity rules:
 * - Never invent a post date, age, location, or source URL.
 * - A lead must contain a valid public URL and observable buyer-intent language.
 * - Gemini results are accepted only when their URL is present in Google's
 *   grounding sources for that response.
 * - Scores are transparent heuristics, not purchase/conversion probabilities.
 */

const crypto = require('node:crypto');

const PLATFORM_DOMAINS = {
  reddit: 'reddit.com',
  'facebook groups': 'facebook.com',
  facebook: 'facebook.com',
  x: 'x.com',
  twitter: 'twitter.com',
  quora: 'quora.com',
  linkedin: 'linkedin.com',
  classifieds: 'olx.com.pk'
};

const PLATFORM_LABELS = {
  reddit: 'Reddit',
  'facebook groups': 'Facebook Groups',
  facebook: 'Facebook',
  x: 'X',
  twitter: 'X',
  quora: 'Quora',
  linkedin: 'LinkedIn',
  classifieds: 'Classifieds',
  forum: 'Forum',
  web: 'Web'
};

const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'msclkid', 'ref', 'ref_src',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'utm_id', 'igshid', 'mc_cid', 'mc_eid'
]);

const PROMO_PATTERNS = [
  /\bwe specialize in\b/i,
  /\bwe offer\b/i,
  /\bwe provide\b/i,
  /\bour services\b/i,
  /\bserving customers (?:in|across)\b/i,
  /\bcontact us (?:today|now|for)\b/i,
  /\bget a free quote\b/i,
  /\bcall\s*\+?\d[\d\s().-]{6,}/i,
  /\bbest\s+[a-z0-9\s-]{1,45}\s+company\b/i,
  /\btop\s+\d+\s+[a-z0-9\s-]{1,45}\s+(?:companies|agencies|providers)\b/i,
  /\bleading\s+[a-z0-9\s-]{1,45}\s+(?:company|provider|agency)\b/i,
  /\bofficial website\b/i,
  /\bbook (?:an appointment|now|online)\b/i,
  /\btrusted by \d+/i,
  /\byears of experience\b/i,
  /\baward[- ]winning (?:agency|company|provider)\b/i
];

const BUYER_PATTERNS = {
  hire: [
    /\b(?:i am |i'm )?(?:currently )?looking for\b/i,
    /\b(?:i |we |my business |our business )need\b/i,
    /\b(?:i |we )need (?:a |an |the )?(?:freelancer|designer|developer|agency|company|provider|service|help|someone)\b/i,
    /\bseeking (?:a |an )?(?:freelancer|designer|developer|agency|company|provider|professional)\b/i,
    /\b(?:want|need) to hire\b/i,
    /\bhiring (?:a |an )?(?:freelancer|designer|developer|agency|professional)\b/i,
    /\banyone available to (?:build|design|develop|repair|install|provide|create)\b/i,
    /\bcan someone (?:build|design|develop|repair|install|provide|create)\b/i
  ],
  recommendation: [
    /\bcan anyone recommend\b/i,
    /\bany recommendations\b/i,
    /\b(?:anyone|does anyone) know (?:a |an |any |of a |of an )\b/i,
    /\bplease recommend\b/i,
    /\brecommendations for\b/i,
    /\bsuggest (?:a |an |any )?(?:good|reliable|affordable)?\s*[a-z -]{0,35}\b/i
  ],
  pricing: [
    /\b(?:requesting|looking for|need) (?:a )?(?:quote|quotation|estimate)\b/i,
    /\bhow much (?:does|would|do|is|are)\b/i,
    /\b(?:what is|what's) the (?:cost|price|rate)\b/i,
    /\bpricing for\b/i,
    /\b(?:cost|price|budget) (?:of|for)\b/i,
    /\bwhat (?:do you|would you) charge for\b/i,
    /\brequesting quotes? for\b/i,
    /\banyone know the price\b/i
  ],
  problem: [
    /\bneed help with\b/i,
    /\blooking to get (?:this|it|my|our)\b/i,
    /\bwho can (?:help|fix|install|build|design|develop)\b/i,
    /\bcan someone help me (?:find|get|hire)\b/i
  ]
};

function asText(value, maxLength = 2000) {
  if (value === null || value === undefined) return '';
  return String(value).slice(0, maxLength);
}

function decodeBasicEntities(value) {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function cleanText(value, maxLength = 600) {
  let text = decodeBasicEntities(decodeBasicEntities(asText(value, 10000)));
  text = text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  text = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\((?:https?:\/\/[^)]+)\)/g, '$1')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/`+/g, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/(^|\s)\*(?=\S)|(?<=\S)\*(?=\s|$)/g, '$1')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength - 1).trimEnd()}…`;
  }
  return text;
}

function normalizeUrl(value) {
  const raw = asText(value, 3000).trim();
  if (!raw) return null;

  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname || !parsed.hostname.includes('.')) return null;
    if (parsed.hostname === 'localhost' || parsed.hostname.endsWith('.local')) return null;

    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    parsed.hash = '';

    for (const key of [...parsed.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) parsed.searchParams.delete(key);
    }

    parsed.searchParams.sort();
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    }
    return parsed.toString();
  } catch (_) {
    return null;
  }
}

function urlIdentity(value) {
  const normalized = normalizeUrl(value);
  if (!normalized) return '';

  const parsed = new URL(normalized);
  return `${parsed.hostname.toLowerCase()}${parsed.pathname}${parsed.search}`;
}

function isDiscussionUrl(value) {
  if (!value) return false;
  let parsed;
  try {
    parsed = new URL(value);
  } catch (_) {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname.toLowerCase();
  return (
    host === 'reddit.com' || host.endsWith('.reddit.com') ||
    host === 'quora.com' || host.endsWith('.quora.com') ||
    host === 'x.com' || host.endsWith('.x.com') ||
    host === 'twitter.com' || host.endsWith('.twitter.com') ||
    ((host==='facebook.com'||host.endsWith('.facebook.com')) && /\/(?:groups|permalink|share|posts|questions)\b/.test(path)) ||
    ((host==='linkedin.com'||host.endsWith('.linkedin.com')) && /\/(?:posts|feed|pulse)\b/.test(path)) ||
    /\/(?:forum|forums|thread|threads|topic|topics|question|questions|discussion|discussions)\b/.test(path)
  );
}

function isPromotional(url, combinedText, buyerSignals) {
  // A page can be a community thread and still contain a service-provider advert.
  // Direct promotional language wins; a normal buyer request does not trigger it.
  const hasHardPromo = PROMO_PATTERNS.some(pattern => pattern.test(combinedText));
  if (hasHardPromo && /\b(?:we offer|we provide|our services|contact us|free quote)\b/i.test(combinedText)) {
    return true;
  }

  if (!url || isDiscussionUrl(url)) return false;

  try {
    const parsed = new URL(url);
    const path = parsed.pathname.toLowerCase();
    const corporatePath =
      path === '/' ||
      /^\/(?:services|about|contact|our-work|portfolio|packages|pricing|solutions|company|home)(?:\/|$)/.test(path);
    if (!corporatePath) return false;

    const buyerQuestion = /\b(?:i need|i am looking|looking for|anyone know|can anyone recommend|how much|where can i find|need help|seeking)\b/i.test(combinedText) || combinedText.includes('?');
    return !buyerQuestion;
  } catch (_) {
    return false;
  }
}

function findIntentSignals(text) {
  const signals = [];
  for (const [kind, patterns] of Object.entries(BUYER_PATTERNS)) {
    if (patterns.some(pattern => pattern.test(text))) signals.push(kind);
  }
  return signals;
}

function classifyIntent(signals) {
  if (signals.includes('hire')) return 'Hiring / service request';
  if (signals.includes('recommendation')) return 'Recommendation request';
  if (signals.includes('pricing')) return 'Pricing / quote request';
  if (signals.includes('problem')) return 'Help / problem request';
  return null;
}

function parsePublishedDate(item) {
  const possible = [
    item.publishedAt,
    item.published_at,
    item.createdAt,
    item.created_at,
    item.datePublished,
    item.date_published,
    item.published,
    item.published_date,
    item.date // TinyFish Search publication-date field (provider reported)
  ];

  for (const value of possible) {
    if (value === null || value === undefined || value === '') continue;

    let parsedDate;
    if (typeof value === 'number' || /^\d{10,13}$/.test(String(value).trim())) {
      const number = Number(value);
      const milliseconds = number < 1e12 ? number * 1000 : number;
      parsedDate = new Date(milliseconds);
    } else {
      parsedDate = new Date(value);
    }

    if (!Number.isNaN(parsedDate.getTime())) {
      const now = Date.now();
      const timestamp = parsedDate.getTime();
      // Reject implausible/future dates instead of displaying a false age.
      if (timestamp < Date.UTC(2000, 0, 1) || timestamp > now + 5 * 60 * 1000) continue;
      return parsedDate.toISOString();
    }
  }
  return null;
}

function getAge(publishedAt) {
  if (!publishedAt) return { ageMin: null, ageLabel: 'Date not verified' };
  const ageMin = Math.max(0, Math.floor((Date.now() - new Date(publishedAt).getTime()) / 60000));

  let ageLabel;
  if (ageMin < 60) ageLabel = `${ageMin}m ago`;
  else if (ageMin < 1440) ageLabel = `${Math.floor(ageMin / 60)}h ago`;
  else if (ageMin < 43200) ageLabel = `${Math.floor(ageMin / 1440)}d ago`;
  else ageLabel = `${Math.floor(ageMin / 43200)}mo ago`;

  return { ageMin, ageLabel };
}

function normalizePlatform(url, suppliedPlatform) {
  const supplied = cleanText(suppliedPlatform, 50).toLowerCase();
  if (supplied && supplied !== 'web' && supplied !== 'unknown') {
    if (PLATFORM_LABELS[supplied]) return PLATFORM_LABELS[supplied];
    if (supplied.includes('facebook')) return 'Facebook Groups';
    if (supplied.includes('reddit')) return 'Reddit';
    if (supplied.includes('linkedin')) return 'LinkedIn';
    if (supplied === 'twitter') return 'X';
  }

  if (!url) return 'Web';
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch (_) {
    return 'Web';
  }

  if (host.endsWith('reddit.com')) return 'Reddit';
  if ((host==='facebook.com'||host.endsWith('.facebook.com')) || host === 'fb.com') return 'Facebook Groups';
  if (host === 'x.com' || host.endsWith('.x.com') || host.endsWith('twitter.com')) return 'X';
  if (host.endsWith('quora.com')) return 'Quora';
  if ((host==='linkedin.com'||host.endsWith('.linkedin.com'))) return 'LinkedIn';
  if (host.endsWith('olx.com.pk') || host.includes('classified')) return 'Classifieds';
  if (/forum|community|discussion/.test(host)) return 'Forum';
  return host;
}

function scoreBuyerIntent({ text, service, url, signals, publishedAt }) {
  let score = 24;
  const explanations = [];

  if (signals.includes('hire')) {
    score += 25;
    explanations.push('direct request to find or hire a provider');
  }
  if (signals.includes('recommendation')) {
    score += 22;
    explanations.push('asks for provider recommendations');
  }
  if (signals.includes('pricing')) {
    score += 20;
    explanations.push('asks about price, cost, or a quote');
  }
  if (signals.includes('problem')) {
    score += 16;
    explanations.push('asks for help with a service need');
  }

  const serviceWords = cleanText(service, 120).toLowerCase().split(/\s+/).filter(word => word.length > 2);
  const textLower = text.toLowerCase();
  const serviceMatch = serviceWords.length > 0 && serviceWords.some(word => textLower.includes(word));
  if (serviceMatch) {
    score += 12;
    explanations.push('mentions the requested service');
  }
  if (text.includes('?')) score += 4;
  if (isDiscussionUrl(url)) {
    score += 8;
    explanations.push('appears on a discussion/community URL');
  }

  if (publishedAt) {
    const ageDays = (Date.now() - new Date(publishedAt).getTime()) / 86400000;
    if (ageDays <= 30) score += 5;
    else if (ageDays > 180) score -= 8;
  }

  return {
    score: Math.max(0, Math.min(99, Math.round(score))),
    explanations,
    serviceMatch
  };
}

function buildWhy(signals, service, platform, scoreInfo) {
  const serviceName = cleanText(service, 100) || 'the requested service';
  const reason = scoreInfo.explanations.slice(0, 3).join(', ');
  if (reason) return `Buyer-intent signals: ${reason}. Source: ${platform}.`;
  return `The post contains a public request related to ${serviceName}. Source: ${platform}.`;
}

function stableId(identity, text) {
  return `lead_${crypto.createHash('sha256').update(identity || text).digest('hex').slice(0, 16)}`;
}

function getCandidateText(item) {
  const title = cleanText(item.title || item.name || '', 180);
  const snippet = cleanText(
    item.req || item.request || item.snippet || item.description || item.content || item.text || '',
    600
  );
  const combined = [title, snippet].filter(Boolean).join(' — ');
  return { title, snippet, combined: cleanText(combined, 700) };
}

// Conservative screening: dates supplied by a search provider are not independent
// verification. Exclude undated, stale, answer pages, and generated summaries.
const MAX_AGE_DAYS=30;
function directBuyerEvidence(text){
  return /\b(?:i|we)\s+(?:(?:am|are)\s+)?(?:need|want|(?:currently\s+)?looking for|seeking|plan to hire|would like to hire)\b|\b(?:can anyone recommend|does anyone know|any recommendations for|requesting (?:a )?quote|can someone help me find)\b|\b(?:i'm|we're)\s+(?:looking for|seeking)\b/i.test(text);
}
function isSellerOrClosed(text){return /\b(?:i (?:personally )?charge|my (?:rates|services|clients|portfolio)|i (?:offer|provide|specialize in)|i can (?:write|design|build|install|help you)|we (?:offer|provide|specialize in)|hire me|available for hire|dm me for|contact (?:me|us)|already (?:hired|found|solved)|no longer looking|position (?:filled|closed))\b/i.test(text);}
function matchesService(text,service){const tokens=service.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];const words=tokens.filter(x=>x.length>2&&!['the','for','and','with','need','want','who','looking','people','customers','clients','services','service','find','search','get','help','hire','buy','please'].includes(x));const content=(text.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]);const meaningful=words.length?words:tokens.filter(x=>x.length>2);return meaningful.length>0&&meaningful.filter(w=>content.some(x=>x===w||x===w+'s'||w===x+'s')).length>=Math.ceil(meaningful.length*0.6);}
function hasLocation(text,location){if(!location||/^(global|anywhere|worldwide)$/i.test(location))return true;return text.toLowerCase().includes(location.toLowerCase().trim());}
function normalizeLeads(rawList, service, location, options = {}) {
  if (!Array.isArray(rawList)) return [];

  const {
    discoveryProvider = 'TinyFish',
    groundedUrlIdentities = null
  } = options;

  const output = [];
  const seen = new Set();

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;

    const { title, snippet, combined } = getCandidateText(item);
    if (!combined || !snippet) continue;

    const url = normalizeUrl(item.url || item.link || item.sourceUrl || item.source_url);
    if (!url) continue;

    const identity = urlIdentity(url);
    if (!identity || seen.has(identity)) continue;

    if (groundedUrlIdentities && !groundedUrlIdentities.has(identity)) continue;
    // Google grounding verifies a link, not the author, excerpt or timestamp.
    // Generated Gemini candidates cannot qualify without source-level evidence.
    if(discoveryProvider==='Gemini')continue;
    const host=new URL(url).hostname;
    if(host==='quora.com'||host.endsWith('.quora.com'))continue;
    if(!isDiscussionUrl(url)||!directBuyerEvidence(snippet)||isSellerOrClosed(combined)||!matchesService(snippet,service)||!hasLocation(snippet,location))continue;

    const signals = findIntentSignals(snippet);
    if (!signals.length) continue;
    if (isPromotional(url, combined, signals)) continue;

    const publishedAt = parsePublishedDate(item);
    const age = getAge(publishedAt);
    if(!publishedAt||age.ageMin>MAX_AGE_DAYS*1440||/\b(?:[2-9]|[1-9]\d+)\s*(?:years? ago|yrs? ago|y ago|months? ago|mos? ago)\b/i.test(combined))continue;
    const platform = normalizePlatform(url, item.platform || item.source);
    const scoreInfo = scoreBuyerIntent({
      text: combined,
      service,
      url,
      signals,
      publishedAt
    });

    // Do not let a generic phrase alone qualify as a lead when the requested
    // service is absent and no service-specific question is visible.
    if (!scoreInfo.serviceMatch && signals.length === 1 && signals[0] === 'pricing') continue;

    const intentType = classifyIntent(signals);
    const requestText = snippet || title;
    if (!requestText) continue;

    const explicitLocation = cleanText(item.loc || item.location || item.city || '', 100);
    const displayLocation = (explicitLocation&&hasLocation(snippet,explicitLocation)?explicitLocation:cleanText(location,100)) || 'Not stated';
    const locationVerified = false; // search excerpt is not independent location verification
    const textForId = `${title} ${requestText}`.toLowerCase();
    const id = stableId(identity, textForId);
    const level = scoreInfo.score >= 75 ? 'High' : scoreInfo.score >= 55 ? 'Medium' : 'Low';

    output.push({
      id,
      title: title || cleanText(requestText, 120),
      svc: cleanText(item.svc || service, 120),
      loc: displayLocation,
      locationVerified,
      locationBasis: displayLocation==='Not stated'?'Not provided':'Search excerpt mentions area (unverified)',
      platform,
      ageMin: age.ageMin,
      ageLabel: age.ageLabel,
      publishedAt,
      rel: scoreInfo.score,
      intentScore: scoreInfo.score,
      intentLevel: level,
      intentType,
      req: cleanText(requestText, 500),
      why: buildWhy(signals, service, platform, scoreInfo),
      url,
      discoveryProvider,
      grounding: 'Search-provider excerpt and date; original post not independently verified',
      evidence: {
        buyerSignals: signals,
        scoreFactors: scoreInfo.explanations,
        serviceMentionFound: scoreInfo.serviceMatch
      },
      ...(item.pitch ? { pitch: cleanText(item.pitch, 400) } : {})
    });

    seen.add(identity);
  }

  return output;
}

function deduplicateLeads(leads) {
  const unique = new Map();
  for (const lead of leads) {
    const identity = urlIdentity(lead.url);
    if (!identity) continue;

    const previous = unique.get(identity);
    if (!previous || lead.intentScore > previous.intentScore) {
      unique.set(identity, lead);
    }
  }
  return [...unique.values()];
}

function sortLeads(leads) {
  return leads.sort((a, b) => {
    const tier=x=>x.ageMin<=1440?0:x.ageMin<=10080?1:2;
    if(tier(a)!==tier(b))return tier(a)-tier(b);
    if (b.intentScore !== a.intentScore) return b.intentScore - a.intentScore;
    if (a.publishedAt && b.publishedAt) return new Date(b.publishedAt) - new Date(a.publishedAt);
    if (a.publishedAt) return -1;
    if (b.publishedAt) return 1;
    return a.title.localeCompare(b.title);
  });
}

// The platform hard limit is 60s. Reserve time for the credit settlement RPC.
function providerBudget(deadline,cap){const ms=Math.min(cap,deadline-Date.now()-12000);if(ms<1000)throw new Error('Provider time budget exhausted');return ms;}
async function fetchProviderJson(url,options,deadline,cap){
  const response=await fetch(url,{...options,signal:AbortSignal.timeout(providerBudget(deadline,cap))});
  if(!response.ok)throw new Error(`Provider returned HTTP ${response.status}`);
  return response.json();
}

function buildSearchQueries(service, location, sourceFilter) {
  const domain = PLATFORM_DOMAINS[sourceFilter] || '';
  const quotedService = `"${service.replace(/["\\]/g, ' ').trim()}"`;
  const quotedLocation = location ? ` "${location.replace(/["\\]/g, ' ').trim()}"` : '';
  const cutoff=' after:'+new Date(Date.now()-MAX_AGE_DAYS*86400000).toISOString().slice(0,10);
  const intentTerms = '("looking for" OR "need" OR "recommend" OR "anyone know" OR "quote" OR "cost" OR "hire")';

  if (domain) {
    return [
      `${intentTerms} ${quotedService}${quotedLocation} site:${domain}${cutoff}`,
      `${quotedService}${quotedLocation} ("looking for" OR "need a" OR "recommend" OR "how much") site:${domain}${cutoff}`
    ];
  }

  return [
    `${intentTerms} ${quotedService}${quotedLocation} (site:reddit.com OR site:facebook.com OR site:x.com OR site:linkedin.com OR forum)${cutoff}`,
    `${quotedService}${quotedLocation} ("looking for" OR "need a" OR "can anyone recommend" OR "requesting a quote") -intitle:"best company" -intitle:"top 10" -site:quora.com${cutoff}`
  ];
}

async function callTinyFishQuery(apiKey, baseUrl, query, location, deadline) {
  const params = new URLSearchParams({ query, language: 'en' });
  if (location && /^[A-Za-z]{2}$/.test(location.trim())) {
    params.set('location', location.trim().toUpperCase());
  }

  const headers = {
    'X-API-Key': apiKey,
    'X-TF-Request-Origin': 'api',
    'X-TF-API-Source': 'api-keys',
    'X-TF-Connect-Source': 'setup_page',
    'X-TF-Connect-Client': 'node-fetch'
  };

  const attemptId = cleanText(process.env.TINYFISH_RUNTIME_ATTEMPT_ID, 120);
  if (attemptId) headers['X-TF-Connect-Attempt-Id'] = attemptId;

  const data = await fetchProviderJson(`${baseUrl}?${params.toString()}`, {method:'GET',headers},deadline,10000);
  if(!data||typeof data!=='object')throw new Error('Invalid provider response');
  const results=data.results??data.leads??data.items??data.data;
  if(!Array.isArray(results))throw new Error('Invalid provider results');
  return results;
}

async function searchWithTinyFish({ service, location, filters, deadline }) {
  const apiKey = cleanText(process.env.TINYFISH_API_KEY, 500);
  if (!apiKey || apiKey.includes('...')) return { status: 'not_configured', leads: [] };

  const baseUrl = (process.env.TINYFISH_API_URL || 'https://api.search.tinyfish.ai').replace(/\/+$/, '');
  const sourceFilter = cleanText(filters?.src || 'Any', 60).toLowerCase();
  const queries = buildSearchQueries(service, location, sourceFilter);

  const settled = await Promise.allSettled(
    queries.map(query => callTinyFishQuery(apiKey, baseUrl, query, location, deadline))
  );

  const raw = [];
  for (const result of settled) {
    if (result.status === 'fulfilled') raw.push(...result.value);
  }

  if (!raw.length && settled.every(result => result.status === 'rejected')) {
    throw settled[0].reason || new Error('TinyFish search failed.');
  }

  return {
    status: settled.some(result => result.status === 'fulfilled') ? 'ok' : 'error',
    leads: normalizeLeads(raw, service, location, { discoveryProvider: 'TinyFish' })
  };
}

function extractJsonObject(text) {
  const source = asText(text, 50000).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const start = source.indexOf('{');
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, index + 1));
        } catch (_) {
          return null;
        }
      }
    }
  }
  return null;
}

function getGroundedUrlIdentities(candidate) {
  const chunks = candidate?.groundingMetadata?.groundingChunks || [];
  const identities = new Set();
  for (const chunk of chunks) {
    const uri = chunk?.web?.uri || chunk?.web?.url || '';
    const identity = urlIdentity(uri);
    if (identity) identities.add(identity);
  }
  return identities;
}

async function searchWithGeminiGround({ service, location, limit, page, filters, deadline }) {
  const apiKey = cleanText(process.env.GEMINI_API_KEY, 500);
  if (!apiKey) return { status: 'not_configured', leads: [] };

  const locationHint = location ? `in or near "${location}"` : 'in relevant public communities';
  const sourceHint = filters?.src && filters.src !== 'Any'
    ? `Focus on ${cleanText(filters.src, 60)}.`
    : 'Focus on public community discussions such as Reddit, Facebook Groups, X, Quora, LinkedIn, and forums.';

  const prompt = `Find up to ${limit} real, publicly accessible buyer requests or questions about "${service}" ${locationHint}. This is page ${page + 1} of a paginated search. ${sourceHint}

STRICT EVIDENCE RULES:
- Include only a person or business clearly asking to hire, buy, find a provider, request a quote, compare service pricing, or get recommendations.
- Exclude providers advertising their own services, agency homepages, service pages, directory pages, and generic listicles.
- Use Google Search grounding. Every URL must be a direct URL for the actual discussion or request, not a search page or a homepage.
- Do not invent titles, post text, dates, ages, locations, or URLs. If a date is not visible, do not include a date field.
- Summarize only what the visible search result or discussion supports. Do not claim the author is ready to buy unless the post says so.
- Prefer distinct URLs and include the original platform.

Return ONLY valid JSON in this shape:
{"leads":[{"platform":"Reddit | Facebook Groups | X | Quora | LinkedIn | Forum","title":"Short factual title","loc":"Only when the post itself states a location","publishedAt":"ISO 8601 only when explicitly available","req":"Clean one- or two-sentence summary of the buyer's request","url":"https://direct-post-url"}]}`;

  const model = cleanText(process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite', 80);
  const endpoint = new URL(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`);
  endpoint.searchParams.set('key', apiKey);

  const data = await fetchProviderJson(endpoint.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      tools: [{ googleSearch: {} }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 4096
      }
    })
  }, deadline, 25000);
  const candidate = data?.candidates?.[0];
  const rawText = (candidate?.content?.parts || []).map(part => part.text || '').join('');
  const parsed = extractJsonObject(rawText);
  const groundedUrlIdentities = getGroundedUrlIdentities(candidate);

  if (!parsed || !Array.isArray(parsed.leads)) {
    throw new Error('Invalid grounding response');
  }

  const leads = normalizeLeads(parsed.leads, service, location, {
    discoveryProvider: 'Gemini',
    groundedUrlIdentities
  }).slice(0, limit);

  return {
    status: 'ok',
    leads,
    searchSuggestions: candidate?.groundingMetadata?.searchEntryPoint?.renderedContent || null,
    model
  };
}

function parseRequestBody(body) {
  if (typeof body === 'string') {
    try {
      return JSON.parse(body || '{}');
    } catch (_) {
      throw new Error('Request body must contain valid JSON.');
    }
  }
  if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  return {};
}

function validateInput(body) {
  const service = cleanText(body.svc, 120);
  const location = cleanText(body.loc, 100);
  const limitValue = Number(body.limit);
  const pageValue = Number(body.page);

  if (!service) throw new Error('Service query (svc) is required.');
  if (service.length < 2) throw new Error('Service query must contain at least 2 characters.');

  const limit = Number.isFinite(limitValue) && limitValue > 0
    ? Math.min(30, Math.max(1, Math.floor(limitValue)))
    : 5;
  const page = Number.isFinite(pageValue) && pageValue >= 0
    ? Math.min(20, Math.floor(pageValue))
    : 0;

  const filters = body.filters && typeof body.filters === 'object' && !Array.isArray(body.filters)
    ? body.filters
    : {};
  const src = cleanText(filters.src || 'Any', 60).toLowerCase();
  const sourceLabels = new Map([
    ['any', 'Any'],
    ['reddit', 'Reddit'],
    ['facebook groups', 'Facebook Groups'],
    ['facebook', 'Facebook'],
    ['x', 'X'],
    ['twitter', 'Twitter'],
    ['quora', 'Quora'],
    ['linkedin', 'LinkedIn'],
    ['classifieds', 'Classifieds']
  ]);
  const normalizedSource = sourceLabels.get(src) || 'Any';

  return { service, location, limit, page, filters: { ...filters, src: normalizedSource } };
}

function applyCors(req, res) {
  const origin = req.headers?.origin || '';
  const allowList = (process.env.ALLOWED_ORIGINS || '*').split(',').map(value => value.trim()).filter(Boolean);
  const allowed = allowList.includes('*') || allowList.includes(origin);

  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', allowList.includes('*') ? '*' : origin);
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  return allowed;
}

function responseMeta({ service, location, limit, page, providers, candidatesCollected, shown, searchSuggestions, geminiModel }) {
  return {
    query: service,
    searchLocation: location || 'Global',
    page,
    limit,
    candidatesCollected,
    shown,
    generatedAt: new Date().toISOString(),
    providers,
    ...(geminiModel ? { geminiModel } : {}),
    ...(searchSuggestions ? { googleSearchSuggestionsHtml: searchSuggestions } : {}),
    scoreMeaning: 'Heuristic buyer-intent indicator, not a purchase probability.',
    datePolicy: 'Only search-provider publication dates within 30 days are accepted; original source not independently verified.',
    locationPolicy: 'A search-area fallback is not represented as a verified post location.'
  };
}

module.exports = async function handler(req, res) {
  const deadline=Date.now()+55000;
  let requestId;
  const corsAllowed = applyCors(req, res);

  if (!corsAllowed) {
    return res.status(403).json({ error: 'Origin is not allowed.', requestId });
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed', requestId });
  }

  let user;
  try {user=await dpServer.requireUser(req);}catch(error){return dpServer.sendError(res,error);}
  let input;
  try {
    const body = parseRequestBody(req.body);
    if(Buffer.byteLength(JSON.stringify(body),'utf8')>20000)return res.status(413).json({error:'Search request is too large.'});
    {
      if (typeof body.requestId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.requestId)) throw Error('Invalid request ID.');
      requestId = body.requestId.toLowerCase();
    }
    input = validateInput(body);
  } catch (error) {
    return res.status(400).json({ error: error.message, requestId });
  }

  let reservation;
  const { service, location, page, filters } = input;
  let limit=input.limit;
  try {
    if(!process.env.TINYFISH_API_KEY && !process.env.GEMINI_API_KEY) return res.status(503).json({error:'No lead-search provider is configured.'});
    reservation=await dpServer.reserveCredits(user.id,requestId,'search',{service,location,page,filters,limit:Math.min(limit,5)});
    if(!reservation.accepted)return res.status(429).json({error:'Insufficient search credits.',requestId,remaining:reservation.balance});
    if(!reservation.new)return res.status(409).json({error:'Request already processed or reserved. Check your wallet.',requestId,remaining:reservation.balance});
    limit=Math.min(limit,5);
  }catch(error){return dpServer.sendError(res,error);}
  let completed=false;
  async function refund(){
    completed=true;
    try{return await dpServer.settleCredits(user.id,requestId,'failed');}
    catch(e){console.error('[Dealping] Refund pending',requestId,e.message);return null;}
  }
  async function failure(status,body){
    const settled=await refund();
    return res.status(status).json({...body,requestId,...(settled?{remaining:settled.balance,creditStatus:'refunded'}:{creditStatus:'pending_review'})});
  }
  const offset = page * limit;
  const targetPoolSize = offset + limit;
  const providers = { tinyfish: 'not_configured', gemini: 'not_configured' };
  let tinyFishResult = { status: 'not_configured', leads: [] };
  let geminiResult = { status: 'not_configured', leads: [] };

  try {
    try {
      tinyFishResult = await searchWithTinyFish({ service, location, filters, deadline });
      providers.tinyfish = tinyFishResult.status;
    } catch (error) {
      providers.tinyfish = 'error';
      console.warn(`[Dealping ${requestId}] TinyFish search failed:`, error.message);
    }

    let allLeads = deduplicateLeads(tinyFishResult.leads || []);

    // Fill enough unique candidates to serve the requested page. Never fall back
    // to page zero: an empty later page remains empty instead of repeating leads.
    if (allLeads.length < targetPoolSize) {
      const missing = Math.min(30, Math.max(limit, targetPoolSize - allLeads.length));
      try {
        geminiResult = await searchWithGeminiGround({
          service,
          location,
          limit: missing,
          page,
          filters, deadline
        });
        providers.gemini = geminiResult.status;
      } catch (error) {
        providers.gemini = 'error';
        console.warn(`[Dealping ${requestId}] Gemini grounding failed:`, error.message);
      }
      allLeads = deduplicateLeads([...allLeads, ...(geminiResult.leads || [])]);
    }

    sortLeads(allLeads);
    const pageLeads = allLeads.slice(offset, offset + limit);
    const configuredProviders = Object.values(providers).filter(status => status !== 'not_configured');

    if (!configuredProviders.length) {
      return await failure(503,{
        error: 'No lead-search provider is configured. Add TINYFISH_API_KEY or GEMINI_API_KEY.',
        requestId
      });
    }

    if (!pageLeads.length && configuredProviders.every(status => status === 'error')) {
      return await failure(502,{
        error: 'Opportunity search providers are temporarily unavailable. Please retry.',
        requestId,
        meta: responseMeta({ service, location, limit, page, providers, candidatesCollected: 0, shown: 0 })
      });
    }

    if(!pageLeads.length){const settled=await refund();return res.status(200).json({leads:[],requestId,...(settled?{remaining:settled.balance,creditStatus:'refunded'}:{creditStatus:'pending_review'}),meta:responseMeta({service,location,limit,page,providers,candidatesCollected:allLeads.length,shown:0})});}
    // Once settlement starts, an uncertain response must not trigger a conflicting refund.
    completed=true;
    const settled=await dpServer.settleCredits(user.id,requestId,'succeeded');
    return res.status(200).json({
      leads: pageLeads,
      remaining: settled.balance,
      meta: responseMeta({
        service,
        location,
        limit,
        page,
        providers,
        candidatesCollected: allLeads.length,
        shown: pageLeads.length,
        searchSuggestions: geminiResult.searchSuggestions,
        geminiModel: geminiResult.model
      })
    });
  } catch (error) {
    console.error(`[Dealping ${requestId}] Unexpected lead API error:`, error.message);
    if(!completed)return await failure(500,{error:'Opportunity search failed.'});
    return res.status(503).json({error:'Credit settlement could not be confirmed. Check your wallet before retrying.',requestId,creditStatus:'pending_review'});
  }
};
