const WebsiteCatalog = require("../models/WebsiteCatalog");
const Recommendation = require("../models/Recommendation");
const Bookmark = require("../models/Bookmark");
const { CURATED_WEBSITES } = require("../data/curatedWebsites");
const { validateUrlSyntax, validatePublicUrl } = require("../utils/urlSecurity");
const { isValidEmbedding } = require("../utils/embeddingText");
const { generateEmbedding } = require("./embeddingService");
const {
  discoverOpenWebCandidates,
  isAllowedDiscoveryDomain,
  isListicleOrSpamCandidate,
} = require("./webDiscoveryService");
const logger = require("../utils/logger");

const DEFAULT_MIN_SCORE = parseFloat(process.env.RECOMMENDATION_MIN_SCORE || "0.35");
const MIN_SEMANTIC_SIGNAL = parseFloat(process.env.RECOMMENDATION_MIN_SEMANTIC_SCORE || "0.32");
const MIN_METADATA_SIGNAL = parseFloat(process.env.RECOMMENDATION_MIN_METADATA_SCORE || "0.22");
const DEFAULT_MAX_RESULTS = parseInt(process.env.RECOMMENDATION_MAX_RESULTS || "5", 10) || 5;
const DEFAULT_MAX_PER_DOMAIN = parseInt(process.env.RECOMMENDATION_MAX_PER_DOMAIN || "1", 10) || 1;
const ATLAS_CATALOG_VECTOR_INDEX =
  process.env.ATLAS_CATALOG_VECTOR_INDEX_NAME || "website_catalog_vector_index";

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "ref",
  "source",
  "mc_cid",
  "mc_eid",
]);

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "into", "about",
  "using", "guide", "docs", "official", "web", "app", "apps", "modern", "best",
  "how", "what", "why", "are", "was", "were", "can", "will", "not", "all", "new",
  "general", "personal", "uncategorized", "home", "page", "site", "website", "online",
]);

/**
 * Normalizes a URL for reliable deduplication (lowercases host, strips tracking params & trailing slash).
 */
function canonicalizeUrl(rawUrl) {
  const parsed = validateUrlSyntax(rawUrl);
  parsed.hash = "";
  parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");

  for (const key of Array.from(parsed.searchParams.keys())) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) {
      parsed.searchParams.delete(key);
    }
  }
  parsed.searchParams.sort();

  let pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  parsed.pathname = pathname;

  const query = parsed.searchParams.toString();
  const port = parsed.port ? `:${parsed.port}` : "";
  return `${parsed.protocol}//${parsed.hostname}${port}${pathname}${query ? `?${query}` : ""}`;
}

function extractDomain(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function buildFaviconUrl(domain) {
  if (!domain) return "";
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;
}

/**
 * Computes cosine similarity between two equal-length numeric vectors, clamped to [0, 1].
 */
function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = vecA[i];
    const b = vecB[i];
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  const raw = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Math.max(0, Math.min(1, raw));
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9+#.-]+/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

/**
 * Extracts normalized topic/tag/keyword sets from a bookmark or catalog candidate.
 * Note: default generic folder names ("Personal", "Uncategorized") are excluded so they
 * do not trigger false topic overlap.
 */
function extractSignalTokens(item = {}) {
  const folderOrCategory =
    item.folder && !["personal", "uncategorized", "general"].includes(item.folder.toLowerCase())
      ? item.folder
      : item.category || "";

  const tags = [
    ...(Array.isArray(item.tags) ? item.tags : []),
    ...(Array.isArray(item.topics) ? item.topics : []),
    ...(Array.isArray(item.suggestedTags)
      ? item.suggestedTags.filter((t) => t && t.status !== "rejected").map((t) => t.name)
      : []),
    folderOrCategory,
  ];

  const tagTokens = new Set();
  for (const tag of tags) {
    for (const tok of tokenize(tag)) {
      tagTokens.add(tok);
    }
  }

  const textTokens = new Set([
    ...tokenize(item.title),
    ...tokenize(item.description),
    ...tokenize(item.aiSummary?.text || ""),
    ...tokenize(item.extractedMetadata?.title || ""),
    ...tokenize(item.extractedMetadata?.description || ""),
  ]);

  return { tagTokens, textTokens };
}

/**
 * Computes metadata & topic overlap score in [0, 1] along with matched topics for grounded explanations.
 */
function computeMetadataOverlap(sourceBookmark, candidate) {
  const src = extractSignalTokens(sourceBookmark);
  const cand = extractSignalTokens(candidate);

  const srcAll = new Set([...src.tagTokens, ...src.textTokens]);
  const candAll = new Set([...cand.tagTokens, ...cand.textTokens]);

  if (srcAll.size === 0 || candAll.size === 0) {
    return { metadataScore: 0, matchedTopics: [] };
  }

  const matchedTopics = [];
  let weightedHits = 0;
  for (const token of cand.tagTokens) {
    if (src.tagTokens.has(token)) {
      weightedHits += 2.0;
      matchedTopics.push(token);
    } else if (src.textTokens.has(token)) {
      weightedHits += 1.25;
      matchedTopics.push(token);
    }
  }

  let textHits = 0;
  for (const token of cand.textTokens) {
    if (!cand.tagTokens.has(token) && srcAll.has(token)) {
      textHits += 1;
    }
  }

  const denom = Math.max(4, Math.min(srcAll.size, candAll.size) + 2);
  const rawScore = (weightedHits + textHits * 0.5) / denom;
  const metadataScore = Math.max(0, Math.min(1, rawScore));

  return {
    metadataScore: Number(metadataScore.toFixed(4)),
    matchedTopics: Array.from(new Set(matchedTopics)).slice(0, 4),
  };
}

function classifyMatchStrength(finalScore) {
  if (finalScore >= 0.7) return "high";
  if (finalScore >= 0.5) return "good";
  return "related";
}

/**
 * Generates a concise, grounded 1-sentence explanation strictly from verified metadata & overlap.
 */
function buildGroundedReason({ sourceBookmark, candidate, matchedTopics, similarityScore }) {
  const sourceTitle = (sourceBookmark.title || extractDomain(sourceBookmark.url) || "your saved bookmark").trim();
  const topicList = matchedTopics.slice(0, 3).join(", ");

  if (topicList && similarityScore >= 0.5) {
    return `Closely related to "${sourceTitle}" with strong semantic alignment around ${topicList}.`;
  }
  if (topicList) {
    return `Shares key topics (${topicList}) with "${sourceTitle}" and offers complementary ${candidate.category || "reference"} material.`;
  }
  if (similarityScore >= 0.45) {
    return `Semantically related to "${sourceTitle}" in ${candidate.category || "this subject area"}.`;
  }
  return `Relevant ${candidate.category || "web"} resource complementing "${sourceTitle}".`;
}

/**
 * Lightweight optional URL reachability check (SSRF-hardened).
 * Disabled by default unless RECOMMENDATION_VERIFY_URLS="true" so offline/test runs stay fast.
 */
async function verifyCandidateUrl(url, { verifyLive = process.env.RECOMMENDATION_VERIFY_URLS === "true" } = {}) {
  try {
    validateUrlSyntax(url);
    if (!verifyLive) {
      return { valid: true, verifiedAt: new Date() };
    }
    await validatePublicUrl(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(url, {
        method: "HEAD",
        redirect: "manual",
        signal: controller.signal,
      });
      const ok = res.status >= 200 && res.status < 400;
      return { valid: ok, verifiedAt: new Date() };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { valid: false, verifiedAt: new Date() };
  }
}

/**
 * Loads candidate websites from MongoDB WebsiteCatalog (with Atlas Vector Search if available,
 * falling back to in-memory cosine similarity and curated seed entries).
 */
async function retrieveCandidates({ queryEmbedding, limit = 30, deps = {} } = {}) {
  const CatalogModel = deps.WebsiteCatalogModel || WebsiteCatalog;

  // 1. Try MongoDB Atlas Vector Search on WebsiteCatalog if queryEmbedding is valid
  if (isValidEmbedding(queryEmbedding) && typeof CatalogModel.aggregate === "function" && process.env.USE_CATALOG_VECTOR_SEARCH === "true") {
    try {
      const vectorResults = await CatalogModel.aggregate([
        {
          $vectorSearch: {
            index: ATLAS_CATALOG_VECTOR_INDEX,
            path: "embedding",
            queryVector: queryEmbedding,
            numCandidates: Math.min(limit * 5, 200),
            limit,
            filter: { isActive: true },
          },
        },
        {
          $addFields: {
            _vectorScore: { $meta: "vectorSearchScore" },
          },
        },
        {
          $project: {
            embedding: 0,
            embeddingModel: 0,
            embeddingContentHash: 0,
          },
        },
      ]);
      if (Array.isArray(vectorResults) && vectorResults.length > 0) {
        return vectorResults;
      }
    } catch (err) {
      logger.warn("recommendations.vector_search_fallback", { message: err?.message });
    }
  }

  // 2. Fallback: load active WebsiteCatalog entries from MongoDB
  try {
    if (typeof CatalogModel.find === "function") {
      const dbEntries = await CatalogModel.find({ isActive: true })
        .select("+embedding")
        .limit(200)
        .lean();
      if (Array.isArray(dbEntries) && dbEntries.length > 0) {
        return dbEntries;
      }
    }
  } catch (err) {
    logger.warn("recommendations.catalog_find_fallback", { message: err?.message });
  }

  // 3. Cold-start fallback: curated in-memory seed list
  return CURATED_WEBSITES.map((item) => {
    const canonicalUrl = canonicalizeUrl(item.url);
    const domain = extractDomain(canonicalUrl);
    return {
      ...item,
      canonicalUrl,
      domain,
      favicon: item.favicon || buildFaviconUrl(domain),
      isActive: true,
    };
  });
}

/**
 * Pure ranking function that scores, filters, deduplicates, enforces domain diversity,
 * and attaches grounded explanations.
 *
 * Relevance Gate:
 * A candidate must demonstrate genuine semantic similarity (>= minSemanticScore) OR
 * meaningful topic/metadata overlap (>= minMetadataScore) BEFORE qualityScore is factored in,
 * ensuring unrelated bookmarks (e.g., sports or shopping sites) are not matched to unrelated tech docs.
 */
function rankCandidates({
  sourceBookmark,
  candidates = [],
  sourceEmbedding = null,
  excludedCanonicalUrls = new Set(),
  excludedDomains = new Set(),
  maxResults = DEFAULT_MAX_RESULTS,
  minScore = DEFAULT_MIN_SCORE,
  minSemanticScore = MIN_SEMANTIC_SIGNAL,
  minMetadataScore = MIN_METADATA_SIGNAL,
  maxPerDomain = DEFAULT_MAX_PER_DOMAIN,
} = {}) {
  const sourceCanonical = (() => {
    try {
      return canonicalizeUrl(sourceBookmark.url);
    } catch {
      return "";
    }
  })();
  const sourceDomain = extractDomain(sourceBookmark.url);

  const scored = [];
  const seenCanonical = new Set();

  for (const cand of candidates) {
    if (!cand || !cand.url) continue;

    let canonicalUrl = cand.canonicalUrl;
    try {
      canonicalUrl = canonicalUrl ? canonicalizeUrl(canonicalUrl) : canonicalizeUrl(cand.url);
    } catch {
      continue;
    }

    const domain = (cand.domain || extractDomain(canonicalUrl)).toLowerCase();

    const sourceBrand = sourceDomain ? sourceDomain.split(".")[0] : "";
    const isBrandMirrorSubdomain =
      Boolean(sourceBrand && sourceBrand.length >= 4 && domain.startsWith(`${sourceBrand}.`));

    // Exclude source bookmark itself, same domain/mirror subdomain, blocked/listicle spam,
    // already-saved, dismissed, or duplicates (also filters stale spam already in WebsiteCatalog)
    if (
      canonicalUrl === sourceCanonical ||
      (sourceDomain && domain === sourceDomain) ||
      isBrandMirrorSubdomain ||
      !isAllowedDiscoveryDomain(domain) ||
      isListicleOrSpamCandidate({
        title: cand.title,
        url: canonicalUrl,
        domain,
        sourceDomain,
      }) ||
      excludedCanonicalUrls.has(canonicalUrl) ||
      excludedDomains.has(domain) ||
      seenCanonical.has(canonicalUrl)
    ) {
      continue;
    }
    seenCanonical.add(canonicalUrl);

    const hasVectorScore = typeof cand._vectorScore === "number";
    const hasBothEmbeddings = isValidEmbedding(sourceEmbedding) && isValidEmbedding(cand.embedding);

    const similarityScore = hasVectorScore
      ? Math.max(0, Math.min(1, cand._vectorScore))
      : hasBothEmbeddings
      ? cosineSimilarity(sourceEmbedding, cand.embedding)
      : 0;

    const { metadataScore, matchedTopics } = computeMetadataOverlap(sourceBookmark, cand);
    const qualityScore = typeof cand.qualityScore === "number" ? Math.max(0, Math.min(1, cand.qualityScore)) : 0.8;

    const usedSemantic = hasVectorScore || hasBothEmbeddings;

    // Relevance gate: require real semantic or topic alignment before adding qualityScore boost
    const hasRelevantSignal = usedSemantic
      ? similarityScore >= minSemanticScore || metadataScore >= minMetadataScore
      : metadataScore >= minMetadataScore;

    if (!hasRelevantSignal) {
      continue;
    }

    const finalScore = usedSemantic
      ? 0.65 * similarityScore + 0.25 * metadataScore + 0.10 * qualityScore
      : 0.80 * metadataScore + 0.20 * qualityScore;

    if (finalScore < minScore) {
      continue;
    }

    const roundedSim = Number(similarityScore.toFixed(4));
    const roundedMeta = Number(metadataScore.toFixed(4));
    const roundedFinal = Number(finalScore.toFixed(4));

    scored.push({
      catalogEntry: cand._id || null,
      url: cand.url,
      canonicalUrl,
      domain,
      title: cand.title,
      description: cand.description || "",
      favicon: cand.favicon || buildFaviconUrl(domain),
      category: cand.category || "",
      topics: Array.isArray(cand.topics) ? cand.topics : [],
      similarityScore: roundedSim,
      metadataScore: roundedMeta,
      finalScore: roundedFinal,
      matchStrength: classifyMatchStrength(roundedFinal),
      reason: buildGroundedReason({
        sourceBookmark,
        candidate: cand,
        matchedTopics,
        similarityScore: roundedSim,
      }),
    });
  }

  scored.sort((a, b) => b.finalScore - a.finalScore);

  // Enforce domain diversity
  const domainCounts = new Map();
  const diversified = [];
  for (const item of scored) {
    const count = domainCounts.get(item.domain) || 0;
    if (count >= maxPerDomain) continue;
    domainCounts.set(item.domain, count + 1);
    diversified.push(item);
    if (diversified.length >= maxResults) break;
  }

  return diversified;
}

/**
 * End-to-end discovery workflow for a single user-owned bookmark.
 * Persists new recommendations to MongoDB while preserving previously saved/dismissed statuses.
 */
async function discoverRecommendationsForBookmark(
  bookmark,
  {
    maxResults = DEFAULT_MAX_RESULTS,
    minScore = DEFAULT_MIN_SCORE,
    verifyLive,
    forceOpenWeb = false,
    minCatalogMatches = 3,
    deps = {},
  } = {}
) {
  if (!bookmark || !bookmark._id || !bookmark.user) {
    return [];
  }

  // Convert Mongoose document to a plain object so spreading never drops title/url/tags
  const plainBookmark =
    typeof bookmark.toObject === "function" ? bookmark.toObject() : { ...bookmark };

  const BookmarkModel = deps.BookmarkModel || Bookmark;
  const RecommendationModel = deps.RecommendationModel || Recommendation;
  const embedFn = deps.generateEmbedding || generateEmbedding;

  // 1. Gather user's existing bookmarks & dismissed/saved recommendations for deduplication
  const [userBookmarks, existingRecs] = await Promise.all([
    BookmarkModel.find({ user: bookmark.user }).select("url").lean(),
    RecommendationModel.find({
      user: bookmark.user,
      status: { $in: ["dismissed", "saved"] },
    })
      .select("canonicalUrl")
      .lean(),
  ]);

  const excludedCanonicalUrls = new Set();
  for (const b of userBookmarks) {
    try {
      excludedCanonicalUrls.add(canonicalizeUrl(b.url));
    } catch {
      // ignore invalid legacy URLs
    }
  }
  for (const r of existingRecs) {
    if (r.canonicalUrl) excludedCanonicalUrls.add(r.canonicalUrl);
  }

  // 2. Obtain source embedding (reuse stored embedding or generate on-demand if missing)
  let sourceEmbedding = isValidEmbedding(plainBookmark.embedding) ? plainBookmark.embedding : null;
  if (!sourceEmbedding) {
    try {
      const queryText = [
        plainBookmark.title,
        plainBookmark.description,
        plainBookmark.aiSummary?.text,
        Array.isArray(plainBookmark.tags) ? plainBookmark.tags.join(" ") : "",
      ]
        .filter(Boolean)
        .join(" ")
        .slice(0, 1000);
      if (queryText.trim()) {
        const res = await embedFn(queryText);
        if (isValidEmbedding(res?.embedding)) {
          sourceEmbedding = res.embedding;
        }
      }
    } catch (err) {
      logger.warn("recommendations.source_embedding_fallback", {
        bookmarkId: String(bookmark._id),
        message: err?.message,
      });
    }
  }

  // 3. Retrieve & rank candidates from WebsiteCatalog first
  const catalogCandidates = await retrieveCandidates({
    queryEmbedding: sourceEmbedding,
    limit: Math.max(maxResults * 6, 30),
    deps,
  });

  let ranked = rankCandidates({
    sourceBookmark: plainBookmark,
    candidates: catalogCandidates,
    sourceEmbedding,
    excludedCanonicalUrls,
    maxResults,
    minScore,
  });

  // 3B. Generalized Open-Web Discovery:
  // If catalog returned fewer than minCatalogMatches (e.g., sports, finance, cooking, niche topics)
  // or user explicitly clicked Refresh (forceOpenWeb), synthesize queries via Gemini, search the
  // open web, SSRF-verify + extract metadata + embed + index into WebsiteCatalog, and re-rank.
  const openWebEnabled =
    deps.discoverOpenWebCandidates !== undefined ||
    process.env.RECOMMENDATIONS_OPEN_WEB !== "false";

  if (openWebEnabled && (forceOpenWeb || ranked.length < minCatalogMatches)) {
    try {
      const openWebFn = deps.discoverOpenWebCandidates || discoverOpenWebCandidates;
      const { candidates: openWebCandidates, plan } = await openWebFn(plainBookmark, {
        sourceDomain: extractDomain(plainBookmark.url),
        excludedCanonicalUrls,
        canonicalizeUrl,
        deps,
      });

      if (Array.isArray(openWebCandidates) && openWebCandidates.length > 0) {
        const enrichedSource = {
          ...plainBookmark,
          topics: Array.from(
            new Set([...(Array.isArray(plainBookmark.topics) ? plainBookmark.topics : []), ...(plan?.topics || [])])
          ),
        };
        const combinedPool = [...catalogCandidates, ...openWebCandidates];
        ranked = rankCandidates({
          sourceBookmark: enrichedSource,
          candidates: combinedPool,
          sourceEmbedding,
          excludedCanonicalUrls,
          maxResults,
          minScore,
        });
      }
    } catch (openWebErr) {
      logger.warn("recommendations.open_web_discovery_failed", {
        bookmarkId: String(bookmark._id),
        message: openWebErr?.message,
      });
    }
  }

  // 4. Verify URLs & upsert recommendations
  const persisted = [];
  for (const item of ranked) {
    const check = await verifyCandidateUrl(item.url, { verifyLive });
    if (!check.valid) continue;

    try {
      const doc = await RecommendationModel.findOneAndUpdate(
        {
          user: bookmark.user,
          sourceBookmark: bookmark._id,
          canonicalUrl: item.canonicalUrl,
        },
        {
          $setOnInsert: {
            user: bookmark.user,
            sourceBookmark: bookmark._id,
            canonicalUrl: item.canonicalUrl,
            status: "pending",
          },
          $set: {
            catalogEntry: item.catalogEntry,
            url: item.url,
            domain: item.domain,
            title: item.title,
            description: item.description,
            favicon: item.favicon,
            category: item.category,
            topics: item.topics,
            reason: item.reason,
            similarityScore: item.similarityScore,
            metadataScore: item.metadataScore,
            finalScore: item.finalScore,
            matchStrength: item.matchStrength,
            verified: true,
            verifiedAt: check.verifiedAt,
          },
        },
        { upsert: true, new: true }
      );
      if (doc && doc.status !== "dismissed") {
        persisted.push(doc);
      }
    } catch (err) {
      logger.warn("recommendations.upsert_failed", {
        bookmarkId: String(bookmark._id),
        url: item.canonicalUrl,
        message: err?.message,
      });
    }
  }

  return persisted;
}

module.exports = {
  canonicalizeUrl,
  extractDomain,
  cosineSimilarity,
  computeMetadataOverlap,
  classifyMatchStrength,
  buildGroundedReason,
  verifyCandidateUrl,
  retrieveCandidates,
  rankCandidates,
  discoverRecommendationsForBookmark,
};
