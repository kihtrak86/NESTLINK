const WebsiteCatalog = require("../models/WebsiteCatalog");
const { getLlmProvider } = require("./llm/llmProvider");
const {
  SYSTEM_SAFETY_PREAMBLE,
  buildUntrustedBookmarkContext,
  extractJsonObject,
} = require("./aiInsightsService");
const { extractWebpageMetadata } = require("./metadataExtractorService");
const { generateEmbedding } = require("./embeddingService");
const { validateUrlSyntax, validateExternalUrl } = require("../utils/urlSecurity");
const { computeContentHash, isValidEmbedding } = require("../utils/embeddingText");
const logger = require("../utils/logger");

const DEFAULT_SEARCH_TIMEOUT_MS = parseInt(process.env.WEB_DISCOVERY_TIMEOUT_MS || "8000", 10) || 8000;
const DEFAULT_MAX_ENRICH = parseInt(process.env.WEB_DISCOVERY_MAX_ENRICH || "6", 10) || 6;

const BLOCKED_DISCOVERY_DOMAINS = new Set([
  // Search engines & social networks
  "duckduckgo.com",
  "google.com",
  "bing.com",
  "yahoo.com",
  "facebook.com",
  "instagram.com",
  "tiktok.com",
  "pinterest.com",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "youtube.com",
  "youtu.be",
  "amazon.com",
  "ebay.com",
  // Forums & Q&A aggregators
  "reddit.com",
  "quora.com",
  // SEO competitor / "alternatives to X" listicle directories
  "semrush.com",
  "similarweb.com",
  "similarsites.com",
  "sitelike.org",
  "alternativeto.net",
  "topalternatives.com",
  "moreofit.com",
  "slant.co",
  "g2.com",
  "capterra.com",
  "trustpilot.com",
  "saasworthy.com",
  "getapp.com",
  "softwareadvice.com",
  "sourceforge.net",
  // APK mirrors & app stores
  "uptodown.com",
  "softonic.com",
  "apkpure.com",
  "apkmirror.com",
  "apkcombo.com",
  "play.google.com",
  "apps.apple.com",
]);

const LISTICLE_TITLE_PATTERN =
  /(\b(alternatives?|competitors?|apps?\s+like|sites?\s+like|websites?\s+like|platforms?\s+like)\b|\b(top|best)\s+\d+\b|^\d+\s+(best|top)\b|\bin\s+20\d{2}\b)/i;

function isListicleOrSpamCandidate({ title = "", url = "", domain = "", sourceDomain = "" }) {
  if (LISTICLE_TITLE_PATTERN.test(title)) {
    return true;
  }
  const lowerUrl = String(url || "").toLowerCase();
  if (/\/(alternatives?|competitors?|similar-sites?|apps-like|sites-like|best-|top-\d+)/.test(lowerUrl)) {
    return true;
  }
  // Reject spam subdomains that mirror the source brand (e.g., sofascore.en.softonic.com)
  if (sourceDomain) {
    const brand = sourceDomain.split(".")[0];
    if (brand && brand.length >= 4 && domain.startsWith(`${brand}.`) && domain !== sourceDomain) {
      return true;
    }
  }
  return false;
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripHtmlTags(str) {
  return decodeHtmlEntities(String(str || "").replace(/<[^>]*>/g, " "));
}

function extractDomainSafe(rawUrl) {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function isAllowedDiscoveryDomain(domain) {
  if (!domain) return false;
  if (BLOCKED_DISCOVERY_DOMAINS.has(domain)) return false;
  for (const blocked of BLOCKED_DISCOVERY_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) return false;
  }
  return true;
}

/**
 * Deterministic fallback query builder when LLM is unavailable or unconfigured.
 */
function buildFallbackDiscoveryPlan(bookmark = {}) {
  const plain = typeof bookmark.toObject === "function" ? bookmark.toObject() : bookmark;
  const meta = plain.extractedMetadata || {};
  const domain = extractDomainSafe(plain.url || "");
  const brand = domain ? domain.split(".")[0] : "";

  // Prefer descriptive page title or meta description over bare brand name
  const rawTitle = String(meta.title || plain.title || "")
    .replace(/[|–—:-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Strip the exact brand word from the query when possible so search engines return
  // peer websites in the same topic rather than "alternatives to <brand>" listicles
  const titleWithoutBrand = brand && brand.length >= 4
    ? rawTitle.replace(new RegExp(`\\b${brand}\\b`, "gi"), "").replace(/\s+/g, " ").trim()
    : rawTitle;

  const tags = [
    ...(Array.isArray(plain.tags) ? plain.tags : []),
    ...(Array.isArray(plain.suggestedTags)
      ? plain.suggestedTags.filter((t) => t && t.status !== "rejected").map((t) => t.name)
      : []),
  ]
    .filter(Boolean)
    .slice(0, 4);

  const summarySnippet = String(
    plain.aiSummary?.text || plain.description || meta.description || ""
  )
    .split(/[.!?]/)[0]
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);

  const queries = [];
  if (titleWithoutBrand && titleWithoutBrand.length >= 6) {
    queries.push(titleWithoutBrand);
  }
  if (tags.length >= 2) {
    queries.push(`${tags.slice(0, 3).join(" ")} platform website`);
  }
  if (summarySnippet && summarySnippet.length >= 12) {
    queries.push(summarySnippet);
  }
  if (queries.length === 0 && rawTitle) {
    queries.push(`${rawTitle} official site`);
  }

  return {
    queries: Array.from(new Set(queries.map((q) => q.trim()).filter(Boolean))).slice(0, 3),
    category:
      plain.folder && !["Personal", "Uncategorized", "General"].includes(plain.folder)
        ? plain.folder
        : "Web Resources",
    topics: Array.from(new Set(tags.map((t) => t.toLowerCase()))),
  };
}

/**
 * Uses Gemini (via provider-independent LLM interface) to synthesize 3 targeted open-web
 * search queries + inferred category & topics for ANY bookmark domain.
 * Strictly never asks the LLM to invent URLs.
 */
async function synthesizeDiscoveryQueries(bookmark = {}, { llmProvider } = {}) {
  const fallback = buildFallbackDiscoveryPlan(bookmark);

  let provider = llmProvider;
  if (!provider) {
    try {
      provider = getLlmProvider();
    } catch {
      return fallback;
    }
  }

  if (!provider || (typeof provider.isConfigured === "function" && !provider.isConfigured())) {
    return fallback;
  }

  const extractedMetadata = bookmark.extractedMetadata?.toObject?.() || bookmark.extractedMetadata || {};
  const { contextBlock } = buildUntrustedBookmarkContext({
    bookmark,
    extractedMetadata,
    extractedText: extractedMetadata.textPreview || "",
  });

  const prompt = [
    "You are helping a bookmark manager discover OTHER similar, high-quality websites across the open web.",
    "Analyze the saved bookmark below and generate 3 concise web search queries that will find genuine alternative, companion, or deeper websites in the exact same domain/subject.",
    "Rules:",
    "- NEVER output URLs or domain guesses.",
    "- NEVER use words like 'alternatives to', 'similar to', 'competitors', or 'apps like' in your queries (those return SEO listicles and APK spam sites instead of real peer websites).",
    "- Instead, write topic-focused queries that directly surface peer websites in the same domain (e.g., for Sofascore, output 'live football scores fixtures match stats' and 'real-time soccer statistics tracker'; for a React guide, output 'React rendering performance optimization documentation').",
    "- Provide a concise 2-3 word category name and 3 to 5 lowercase topic keywords.",
    '- Return STRICT JSON only with schema: { "queries": ["query 1", "query 2", "query 3"], "category": "Category Name", "topics": ["topic1", "topic2", "topic3"] }',
    ...(bookmark.aiSummary?.text ? [`AI Summary: ${bookmark.aiSummary.text}`] : []),
    ...(Array.isArray(bookmark.tags) && bookmark.tags.length > 0
      ? [`User Tags: ${JSON.stringify(bookmark.tags)}`]
      : []),
    "",
    contextBlock,
  ].join("\n");

  try {
    const response = await provider.generate({
      systemInstruction: SYSTEM_SAFETY_PREAMBLE,
      userPrompt: prompt,
      responseMimeType: "application/json",
      temperature: 0.2,
      maxOutputTokens: 260,
    });

    const parsed = extractJsonObject(response.text);
    const queries = Array.isArray(parsed?.queries)
      ? parsed.queries
          .map((q) => String(q || "").replace(/\s+/g, " ").trim())
          .filter((q) => q.length >= 4 && q.length <= 120)
          .slice(0, 3)
      : [];

    if (queries.length === 0) {
      return fallback;
    }

    const category =
      typeof parsed?.category === "string" && parsed.category.trim()
        ? parsed.category.trim().slice(0, 80)
        : fallback.category;

    const topics = Array.isArray(parsed?.topics)
      ? parsed.topics
          .map((t) => String(t || "").toLowerCase().trim())
          .filter((t) => t.length >= 2 && t.length <= 40)
          .slice(0, 6)
      : fallback.topics;

    return { queries, category, topics };
  } catch (err) {
    logger.warn("web_discovery.query_synthesis_fallback", { message: err?.message });
    return fallback;
  }
}

/**
 * Unwraps DuckDuckGo redirect links (/l/?uddg=https%3A%2F%2F...) into clean target URLs.
 */
function unwrapDuckDuckGoHref(rawHref) {
  if (!rawHref) return null;
  const decoded = decodeHtmlEntities(rawHref).trim();

  if (decoded.startsWith("http://") || decoded.startsWith("https://")) {
    try {
      const u = new URL(decoded);
      const uddg = u.searchParams.get("uddg");
      if (uddg) return uddg;
      return decoded;
    } catch {
      return null;
    }
  }

  if (decoded.startsWith("//")) {
    return unwrapDuckDuckGoHref(`https:${decoded}`);
  }

  if (decoded.startsWith("/l/?")) {
    try {
      const u = new URL(`https://duckduckgo.com${decoded}`);
      return u.searchParams.get("uddg");
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Parses DuckDuckGo HTML search results into structured { url, title, snippet, domain } candidates.
 */
function parseDuckDuckGoHtml(html, maxResults = 6) {
  const results = [];
  if (!html || typeof html !== "string") return results;

  // Match result anchors: <a rel="nofollow" class="result__a" href="...">Title</a>
  const linkRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex = /<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi;

  const links = [];
  let m;
  while ((m = linkRegex.exec(html)) !== null) {
    links.push({ href: m[1], title: stripHtmlTags(m[2]), index: m.index });
  }

  const snippets = [];
  while ((m = snippetRegex.exec(html)) !== null) {
    snippets.push(stripHtmlTags(m[1]));
  }

  for (let i = 0; i < links.length && results.length < maxResults; i++) {
    const unwrapped = unwrapDuckDuckGoHref(links[i].href);
    if (!unwrapped) continue;

    // Skip DuckDuckGo ad redirects
    if (unwrapped.includes("duckduckgo.com/y.js") || unwrapped.includes("ad_provider=")) {
      continue;
    }

    try {
      const parsed = validateUrlSyntax(unwrapped);
      const cleanUrl = parsed.toString();
      const domain = extractDomainSafe(cleanUrl);
      if (!isAllowedDiscoveryDomain(domain)) continue;

      results.push({
        url: cleanUrl,
        domain,
        title: links[i].title.slice(0, 260) || domain,
        snippet: (snippets[i] || "").slice(0, 500),
      });
    } catch {
      // Reject invalid / private / SSRF URLs silently
    }
  }

  return results;
}

/**
 * Executes a single web search query using the configured provider (default: zero-config DuckDuckGo HTML).
 * Also supports optional Serper, Brave, or Tavily APIs when WEB_SEARCH_PROVIDER & WEB_SEARCH_API_KEY are set.
 */
async function executeWebSearchQuery(
  query,
  {
    maxResults = 6,
    timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
    provider = (process.env.WEB_SEARCH_PROVIDER || "duckduckgo").toLowerCase(),
    apiKey = (process.env.WEB_SEARCH_API_KEY || "").trim(),
    fetchImpl = global.fetch,
  } = {}
) {
  if (!query || typeof fetchImpl !== "function") return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (provider === "serper" && apiKey) {
      const res = await fetchImpl("https://google.serper.dev/search", {
        method: "POST",
        headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ q: query, num: maxResults }),
        signal: controller.signal,
      });
      if (!res.ok) return [];
      const data = await res.json();
      return (data.organic || [])
        .map((item) => ({
          url: item.link,
          domain: extractDomainSafe(item.link),
          title: String(item.title || "").slice(0, 260),
          snippet: String(item.snippet || "").slice(0, 500),
        }))
        .filter((item) => item.url && isAllowedDiscoveryDomain(item.domain))
        .slice(0, maxResults);
    }

    if (provider === "tavily" && apiKey) {
      const res = await fetchImpl("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: apiKey, query, max_results: maxResults }),
        signal: controller.signal,
      });
      if (!res.ok) return [];
      const data = await res.json();
      return (data.results || [])
        .map((item) => ({
          url: item.url,
          domain: extractDomainSafe(item.url),
          title: String(item.title || "").slice(0, 260),
          snippet: String(item.content || "").slice(0, 500),
        }))
        .filter((item) => item.url && isAllowedDiscoveryDomain(item.domain))
        .slice(0, maxResults);
    }

    if (provider === "brave" && apiKey) {
      const res = await fetchImpl(
        `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`,
        {
          headers: { "X-Subscription-Token": apiKey, Accept: "application/json" },
          signal: controller.signal,
        }
      );
      if (!res.ok) return [];
      const data = await res.json();
      return (data.web?.results || [])
        .map((item) => ({
          url: item.url,
          domain: extractDomainSafe(item.url),
          title: String(item.title || "").slice(0, 260),
          snippet: String(item.description || "").slice(0, 500),
        }))
        .filter((item) => item.url && isAllowedDiscoveryDomain(item.domain))
        .slice(0, maxResults);
    }

    // Default: Zero-config DuckDuckGo HTML endpoint
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetchImpl(ddgUrl, {
      method: "GET",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; NestLinkBot/2.0; +https://nestlink-indol.vercel.app)",
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      logger.warn("web_discovery.search_http_error", { status: res.status, query });
      return [];
    }

    const html = await res.text();
    return parseDuckDuckGoHtml(html, maxResults);
  } catch (err) {
    logger.warn("web_discovery.search_failed", { query, message: err?.message });
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs multiple search queries and returns deduplicated, domain-diverse raw candidates.
 */
async function searchOpenWeb(
  queries = [],
  {
    sourceDomain = "",
    excludedCanonicalUrls = new Set(),
    canonicalizeUrl,
    maxPerQuery = 6,
    maxTotal = 12,
    fetchImpl = global.fetch,
  } = {}
) {
  const cleanQueries = (Array.isArray(queries) ? queries : []).filter(Boolean).slice(0, 3);
  if (cleanQueries.length === 0) return [];

  const batches = await Promise.all(
    cleanQueries.map((q) => executeWebSearchQuery(q, { maxResults: maxPerQuery, fetchImpl }))
  );

  const seenDomains = new Set(sourceDomain ? [sourceDomain.toLowerCase()] : []);
  const seenUrls = new Set(excludedCanonicalUrls);
  const candidates = [];

  for (const batch of batches) {
    for (const item of batch) {
      if (!item?.url) continue;
      let canonical = item.url;
      try {
        validateUrlSyntax(item.url);
        canonical = canonicalizeUrl ? canonicalizeUrl(item.url) : item.url;
      } catch {
        continue;
      }

      const domain = (item.domain || extractDomainSafe(canonical)).toLowerCase();
      if (!domain || !isAllowedDiscoveryDomain(domain)) continue;
      if (
        isListicleOrSpamCandidate({
          title: item.title,
          url: canonical,
          domain,
          sourceDomain: sourceDomain.toLowerCase(),
        })
      ) {
        continue;
      }
      if (seenUrls.has(canonical) || seenDomains.has(domain)) continue;

      seenUrls.add(canonical);
      seenDomains.add(domain);
      candidates.push({
        ...item,
        canonicalUrl: canonical,
        domain,
      });

      if (candidates.length >= maxTotal) {
        return candidates;
      }
    }
  }

  return candidates;
}

/**
 * Verifies, extracts real metadata, generates 384-D embeddings, and indexes discovered websites
 * into MongoDB WebsiteCatalog so the catalog grows organically across all user domains.
 */
async function enrichAndIndexCandidates(
  rawCandidates = [],
  {
    category = "Web Resources",
    topics = [],
    maxEnrich = DEFAULT_MAX_ENRICH,
    canonicalizeUrl,
    deps = {},
  } = {}
) {
  const CatalogModel = deps.WebsiteCatalogModel || WebsiteCatalog;
  const extractFn = deps.extractWebpageMetadata || extractWebpageMetadata;
  const embedFn = deps.generateEmbedding || generateEmbedding;
  const validateExternalFn = deps.validateExternalUrl || validateExternalUrl;

  const toProcess = rawCandidates.slice(0, maxEnrich);
  const indexed = [];

  // Process in small concurrent batches of 3 to stay respectful and fast
  const batchSize = 3;
  for (let i = 0; i < toProcess.length; i += batchSize) {
    const slice = toProcess.slice(i, i + batchSize);
    const settled = await Promise.all(
      slice.map(async (raw) => {
        try {
          // Strict SSRF + DNS check before touching the URL
          await validateExternalFn(raw.url);
        } catch {
          return null;
        }

        const canonicalUrl =
          raw.canonicalUrl || (canonicalizeUrl ? canonicalizeUrl(raw.url) : raw.url);
        const domain = (raw.domain || extractDomainSafe(canonicalUrl)).toLowerCase();
        const fallbackFavicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;

        let title = raw.title || domain;
        let description = raw.snippet || "";
        let favicon = fallbackFavicon;

        // Fetch real webpage metadata (gracefully degrades to search snippet on 403/429 bot walls)
        try {
          const extracted = await extractFn(raw.url);
          if (extracted?.metadata) {
            if (extracted.metadata.title) title = extracted.metadata.title;
            if (extracted.metadata.description || extracted.metadata.ogDescription) {
              description = extracted.metadata.description || extracted.metadata.ogDescription;
            }
            if (extracted.metadata.favicon) favicon = extracted.metadata.favicon;
          }
        } catch (err) {
          logger.info("web_discovery.metadata_fallback_to_snippet", {
            domain,
            message: err?.message,
          });
        }

        if (isListicleOrSpamCandidate({ title, url: raw.url, domain })) {
          return null;
        }

        const mergedTopics = Array.from(
          new Set([...(Array.isArray(topics) ? topics : []), ...domain.split(".").slice(0, 1)])
        )
          .filter((t) => t && t.length >= 2)
          .slice(0, 8);

        const embeddingText = [title, description, category, ...mergedTopics]
          .filter(Boolean)
          .join(" ")
          .slice(0, 1200);
        const contentHash = computeContentHash(embeddingText);

        let embedding;
        let embeddingModel;
        let embeddingUpdatedAt;

        try {
          const embRes = await embedFn(embeddingText);
          if (isValidEmbedding(embRes?.embedding)) {
            embedding = embRes.embedding;
            embeddingModel = embRes.model;
            embeddingUpdatedAt = new Date();
          }
        } catch (err) {
          logger.warn("web_discovery.embedding_skipped", { domain, message: err?.message });
        }

        const catalogDoc = {
          url: raw.url,
          canonicalUrl,
          domain,
          title: String(title).slice(0, 300),
          description: String(description).slice(0, 1000),
          favicon,
          category: String(category || "Web Resources").slice(0, 80),
          topics: mergedTopics,
          tags: mergedTopics.slice(0, 5),
          qualityScore: 0.84,
          source: "open_web",
          isActive: true,
          verifiedAt: new Date(),
          ...(embedding
            ? {
                embedding,
                embeddingModel,
                embeddingContentHash: contentHash,
                embeddingUpdatedAt,
              }
            : {}),
        };

        // Persist into WebsiteCatalog so the index grows organically across all domains
        try {
          if (typeof CatalogModel.findOneAndUpdate === "function") {
            const saved = await CatalogModel.findOneAndUpdate(
              { canonicalUrl },
              { $set: catalogDoc },
              { upsert: true, new: true }
            ).lean();
            return { ...catalogDoc, _id: saved?._id || null };
          }
        } catch (err) {
          logger.warn("web_discovery.catalog_upsert_failed", {
            canonicalUrl,
            message: err?.message,
          });
        }

        return catalogDoc;
      })
    );

    for (const item of settled) {
      if (item) indexed.push(item);
    }
  }

  return indexed;
}

/**
 * Full generalized open-web discovery flow for any bookmark domain.
 */
async function discoverOpenWebCandidates(
  bookmark,
  {
    sourceDomain = "",
    excludedCanonicalUrls = new Set(),
    canonicalizeUrl,
    maxEnrich = DEFAULT_MAX_ENRICH,
    deps = {},
  } = {}
) {
  const plan = await synthesizeDiscoveryQueries(bookmark, { llmProvider: deps.llmProvider });
  if (!plan.queries || plan.queries.length === 0) {
    return { candidates: [], plan };
  }

  const rawCandidates = await searchOpenWeb(plan.queries, {
    sourceDomain,
    excludedCanonicalUrls,
    canonicalizeUrl,
    fetchImpl: deps.fetchImpl || global.fetch,
  });

  if (rawCandidates.length === 0) {
    return { candidates: [], plan };
  }

  const enrichedCandidates = await enrichAndIndexCandidates(rawCandidates, {
    category: plan.category,
    topics: plan.topics,
    maxEnrich,
    canonicalizeUrl,
    deps,
  });

  return { candidates: enrichedCandidates, plan };
}

module.exports = {
  isAllowedDiscoveryDomain,
  isListicleOrSpamCandidate,
  unwrapDuckDuckGoHref,
  parseDuckDuckGoHtml,
  buildFallbackDiscoveryPlan,
  synthesizeDiscoveryQueries,
  executeWebSearchQuery,
  searchOpenWeb,
  enrichAndIndexCandidates,
  discoverOpenWebCandidates,
};
