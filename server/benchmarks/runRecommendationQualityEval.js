require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");

const { CURATED_WEBSITES } = require("../data/curatedWebsites");
const { rankCandidates, canonicalizeUrl } = require("../services/recommendationService");
const { generateEmbedding } = require("../services/embeddingService");
const { validateUrlSyntax } = require("../utils/urlSecurity");
const { getEnvironmentMetadata, saveBenchmarkReport } = require("./benchmarkUtils");

function extractDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

async function run() {
  const datasetPath = path.join(__dirname, "groundTruthDataset.json");
  const dataset = JSON.parse(fs.readFileSync(datasetPath, "utf8"));

  let embeddingMode = "semantic+metadata";
  const catalogWithEmbeddings = [];

  for (const site of CURATED_WEBSITES) {
    let embedding = site.embedding;
    if (!embedding && embeddingMode === "semantic+metadata") {
      try {
        const text = [site.title, site.description, ...(site.topics || []), ...(site.tags || [])]
          .filter(Boolean)
          .join(" ");
        const res = await generateEmbedding(text);
        embedding = res.embedding;
      } catch {
        embeddingMode = "metadata-fallback (embedding service unreachable)";
      }
    }
    catalogWithEmbeddings.push({
      ...site,
      canonicalUrl: canonicalizeUrl(site.url),
      embedding,
    });
  }

  let inDomainCount = 0;
  let coveredCount = 0;
  let sumP3 = 0;
  let sumP5 = 0;
  let sumR3 = 0;
  let sumR5 = 0;
  let totalReturned = 0;
  let validUrlCount = 0;
  let duplicateCount = 0;
  let negControlCount = 0;
  let negControlFalsePositives = 0;
  const perCase = [];

  for (const entry of dataset) {
    let sourceEmbedding = null;
    if (embeddingMode === "semantic+metadata") {
      try {
        const text = [
          entry.bookmark.title,
          entry.bookmark.description,
          ...(entry.bookmark.tags || []),
        ].join(" ");
        sourceEmbedding = (await generateEmbedding(text)).embedding;
      } catch {
        sourceEmbedding = null;
      }
    }

    const start = performance.now();
    const ranked = rankCandidates({
      sourceBookmark: entry.bookmark,
      candidates: catalogWithEmbeddings,
      sourceEmbedding,
      excludedCanonicalUrls: new Set([canonicalizeUrl(entry.bookmark.url)]),
      maxResults: 5,
    });
    const rankingMs = Number((performance.now() - start).toFixed(2));

    const seen = new Set();
    for (const r of ranked) {
      totalReturned += 1;
      const canon = canonicalizeUrl(r.url);
      if (seen.has(canon)) duplicateCount += 1;
      seen.add(canon);

      try {
        validateUrlSyntax(r.url);
        validUrlCount += 1;
      } catch {
        // invalid URL
      }
    }

    if (entry.inDomain) {
      inDomainCount += 1;
      if (ranked.length > 0) coveredCount += 1;

      const relevantSet = new Set(entry.relevantDomains.map((d) => d.toLowerCase()));
      const top3Hits = ranked.slice(0, 3).filter((r) => relevantSet.has(extractDomain(r.url))).length;
      const top5Hits = ranked.slice(0, 5).filter((r) => relevantSet.has(extractDomain(r.url))).length;

      const p3 = ranked.length ? top3Hits / Math.min(3, ranked.length) : 0;
      const p5 = ranked.length ? top5Hits / Math.min(5, ranked.length) : 0;
      const r3 = relevantSet.size ? top3Hits / relevantSet.size : 0;
      const r5 = relevantSet.size ? top5Hits / relevantSet.size : 0;

      sumP3 += p3;
      sumP5 += p5;
      sumR3 += r3;
      sumR5 += r5;

      perCase.push({
        id: entry.id,
        returned: ranked.length,
        pAt3: Number(p3.toFixed(3)),
        pAt5: Number(p5.toFixed(3)),
        rAt3: Number(r3.toFixed(3)),
        rAt5: Number(r5.toFixed(3)),
        rankingMs,
        topDomains: ranked.map((r) => extractDomain(r.url)),
      });
    } else {
      negControlCount += 1;
      if (ranked.length > 0) negControlFalsePositives += 1;
      perCase.push({
        id: entry.id,
        inDomain: false,
        returned: ranked.length,
        rankingMs,
        topDomains: ranked.map((r) => extractDomain(r.url)),
      });
    }
  }

  const summary = {
    embeddingMode,
    precisionAt3: Number((sumP3 / Math.max(inDomainCount, 1)).toFixed(4)),
    precisionAt5: Number((sumP5 / Math.max(inDomainCount, 1)).toFixed(4)),
    recallAt3: Number((sumR3 / Math.max(inDomainCount, 1)).toFixed(4)),
    recallAt5: Number((sumR5 / Math.max(inDomainCount, 1)).toFixed(4)),
    recommendationCoverage: Number((coveredCount / Math.max(inDomainCount, 1)).toFixed(4)),
    urlValidityRate: totalReturned ? Number((validUrlCount / totalReturned).toFixed(4)) : 1,
    duplicateRate: totalReturned ? Number((duplicateCount / totalReturned).toFixed(4)) : 0,
    negativeControlFalsePositiveRate: Number(
      (negControlFalsePositives / Math.max(negControlCount, 1)).toFixed(4)
    ),
  };

  const outFile = saveBenchmarkReport(`recommendation-quality-${Date.now()}.json`, {
    environment: getEnvironmentMetadata(),
    summary,
    perCase,
  });

  console.log("Recommendation Quality Evaluation complete. Saved report to:", outFile);
  console.log(summary);
}

run().catch((err) => {
  console.error("Evaluation failed:", err);
  process.exit(1);
});
