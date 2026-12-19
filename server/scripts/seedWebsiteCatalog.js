require("dotenv").config();
const mongoose = require("mongoose");
const connectDB = require("../config/db");
const WebsiteCatalog = require("../models/WebsiteCatalog");
const { CURATED_WEBSITES } = require("../data/curatedWebsites");
const { canonicalizeUrl, extractDomain } = require("../services/recommendationService");
const { generateEmbedding } = require("../services/embeddingService");
const { computeContentHash } = require("../utils/embeddingText");

async function seedCatalog() {
  await connectDB();
  let upserted = 0;
  let embedded = 0;

  for (const item of CURATED_WEBSITES) {
    const canonicalUrl = canonicalizeUrl(item.url);
    const domain = extractDomain(canonicalUrl);
    const favicon = item.favicon || `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;
    const embeddingText = [item.title, item.description, item.category, ...(item.topics || []), ...(item.tags || [])]
      .filter(Boolean)
      .join(" ");
    const contentHash = computeContentHash(embeddingText);

    const existing = await WebsiteCatalog.findOne({ canonicalUrl }).select("+embedding +embeddingContentHash");
    const updateData = {
      url: item.url,
      canonicalUrl,
      domain,
      title: item.title,
      description: item.description,
      favicon,
      category: item.category,
      topics: item.topics || [],
      tags: item.tags || [],
      qualityScore: item.qualityScore ?? 0.85,
      isActive: true,
      verifiedAt: new Date(),
    };

    if (!existing || !Array.isArray(existing.embedding) || existing.embeddingContentHash !== contentHash) {
      try {
        const res = await generateEmbedding(embeddingText);
        if (res?.embedding) {
          updateData.embedding = res.embedding;
          updateData.embeddingModel = res.model;
          updateData.embeddingContentHash = contentHash;
          updateData.embeddingUpdatedAt = new Date();
          embedded += 1;
        }
      } catch (err) {
        console.warn(`[SeedCatalog] Embedding skipped for ${canonicalUrl}: ${err.message}`);
      }
    }

    await WebsiteCatalog.updateOne({ canonicalUrl }, { $set: updateData }, { upsert: true });
    upserted += 1;
  }

  console.log(`✅ Seeded ${upserted} websites into WebsiteCatalog (${embedded} embeddings generated).`);
  await mongoose.disconnect();
}

seedCatalog().catch((err) => {
  console.error("❌ Failed to seed WebsiteCatalog:", err);
  process.exit(1);
});
