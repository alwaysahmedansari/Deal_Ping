'use strict';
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

// Only allow direct public post URLs on known platforms; no arbitrary URL fetch,
// private groups, login, redirects to a different post, or collection of contact details.
function sourceUrl(value){
 if(typeof value!=='string'||value.length>2048)return null;
 try{const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.port)return null;const h=u.hostname.toLowerCase().replace(/^www\./,'');const p=u.pathname;
 const direct=(h==='reddit.com'&&/^\/r\/[\w-]+\/comments\/[a-z0-9]+(?:\/[^/]+)?\/?$/i.test(p))||(['x.com','twitter.com'].includes(h)&&/^\/[\w]+\/status\/\d+\/?$/.test(p))||(h==='linkedin.com'&&/^\/posts\/[^/]+\/?$/.test(p))||(h==='facebook.com'&&/^\/groups\/[\w.-]+\/posts\/\d+\/?$/.test(p));if(!direct)return null;u.hostname=h;u.search='';u.hash='';u.pathname=p.replace(/\/$/,'');return u.toString();}catch(_){return null;}
}
function matchesPlatform(url,source){const h=new URL(url).hostname;const bySource={Reddit:['reddit.com'],'Facebook Groups':['facebook.com'],Facebook:['facebook.com'],LinkedIn:['linkedin.com'],X:['x.com','twitter.com'],Twitter:['x.com','twitter.com']};return !source||source==='Any'||Boolean(bySource[source]?.includes(h));}
function comparable(s){return cleanText(s,60000).normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,' ').trim();}
function verifyPage(row,doc,plan){
 const u=sourceUrl(row?.url||row?.link);if(!u||!matchesPlatform(u,plan.source))return{reason:'unsupported_source'};
 if(!doc||sourceUrl(doc.url)!==u||sourceUrl(doc.final_url||doc.url)!==u||typeof doc.text!=='string'||!doc.text.trim()||doc.status&&Number(doc.status)!==200)return{reason:'source_unavailable'};
 const rawDate=doc.published_date;if(typeof rawDate!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(rawDate)||(plan.maxAgeHours<=24&&!rawDate.includes('T')))return{reason:'missing_date'};
 const date=parsePublishedDate({publishedAt:rawDate});if(!date)return{reason:'invalid_date'};
 if(Date.now()-Date.parse(date)>plan.maxAgeHours*3600000)return{reason:'stale'};
 // Search excerpt must occur in retrieved page; retain the matching excerpt only,
 // rather than treating comments or an unrelated answer as original buyer evidence.
 const snippet=cleanText(row.snippet||row.description||row.excerpt||'',500);const evidence=comparable(snippet);const pageText=comparable(doc.text.slice(0,100000));
 if(evidence.length<18||!pageText.slice(0,2500).includes(evidence))return{reason:'excerpt_mismatch'};
 if(isSellerOrClosed(snippet))return{reason:'seller_or_closed'};
 if(!directBuyerEvidence(snippet))return{reason:'no_buyer_intent'};
 if(!matchesService(snippet,plan.service))return{reason:'service_mismatch'};
 if(!hasLocation(snippet,plan.location))return{reason:'location_mismatch'};
 const result=normalizeLeads([{url:u,title:doc.title||row.title,snippet,publishedAt:date}],plan.service,plan.location,{discoveryProvider:'TinyFish'})[0];
 if(!result)return{reason:'verification_rejected'};
 delete result.discoveryProvider;delete result.pitch;result.grounding='Public page retrieved; excerpt and published-date metadata matched. Author intent and current availability are not independently guaranteed.';
 return{lead:result};
}
module.exports={sourceUrl,matchesPlatform,verifyPage,normalizeLeads,sortLeads,deduplicateLeads,cleanText,MAX_AGE_DAYS};
