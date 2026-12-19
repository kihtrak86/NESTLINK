const test = require("node:test");
const assert = require("node:assert/strict");

const {
  isListicleOrSpamCandidate,
  buildFallbackDiscoveryPlan,
  unwrapDuckDuckGoHref,
  parseDuckDuckGoHtml,
  synthesizeDiscoveryQueries,
  enrichAndIndexCandidates,
} = require("../services/webDiscoveryService");
const { discoverRecommendationsForBookmark } = require("../services/recommendationService");

test("unwrapDuckDuckGoHref decodes uddg redirect links and handles direct URLs", () => {
  const decoded = unwrapDuckDuckGoHref(
    "//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.flashscore.com%2Ffootball%2F&rut=abc"
  );
  assert.equal(decoded, "https://www.flashscore.com/football/");
  assert.equal(unwrapDuckDuckGoHref("https://www.espn.com/soccer/"), "https://www.espn.com/soccer/");
});

test("parseDuckDuckGoHtml extracts real links/snippets and blocks ads & SSRF URLs", () => {
  const sampleHtml = `
    <div class="result">
      <a class="result__a" href="/l/?uddg=https%3A%2F%2Fwww.flashscore.com%2F">Flashscore - Live Football Scores</a>
      <a class="result__snippet">Live soccer scores, match stats, and league tables.</a>
    </div>
    <div class="result">
      <a class="result__a" href="https://duckduckgo.com/y.js?ad_provider=bing">Sponsored Ad</a>
      <a class="result__snippet">Ad snippet</a>
    </div>
    <div class="result">
      <a class="result__a" href="/l/?uddg=http%3A%2F%2F127.0.0.1%3A8080%2Fadmin">Localhost SSRF</a>
      <a class="result__snippet">Internal server</a>
    </div>
    <div class="result">
      <a class="result__a" href="/l/?uddg=https%3A%2F%2Fwww.fotmob.com%2F">FotMob - Football Live Scores</a>
      <a class="result__snippet">Detailed football stats, lineups, and live commentary.</a>
    </div>
  `;

  const parsed = parseDuckDuckGoHtml(sampleHtml, 5);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].domain, "flashscore.com");
  assert.equal(parsed[1].domain, "fotmob.com");
  assert.ok(parsed[0].snippet.includes("Live soccer scores"));
});

test("synthesizeDiscoveryQueries uses LLM JSON output and falls back deterministically when unconfigured", async () => {
  const mockLlm = {
    isConfigured: () => true,
    async generate() {
      return {
        text: JSON.stringify({
          queries: [
            "live football scores and match statistics websites",
            "real time sports analytics platforms",
          ],
          category: "Sports & Live Scores",
          topics: ["sports", "football", "live-scores", "statistics"],
        }),
      };
    },
  };

  const bookmark = {
    url: "https://www.sofascore.com/",
    title: "Sofascore - Live Sports Scores",
    description: "Real-time football, basketball, and tennis scores",
  };

  const plan = await synthesizeDiscoveryQueries(bookmark, { llmProvider: mockLlm });
  assert.equal(plan.queries.length, 2);
  assert.equal(plan.category, "Sports & Live Scores");
  assert.ok(plan.topics.includes("live-scores"));

  // Deterministic fallback when LLM is not configured
  const fallbackPlan = await synthesizeDiscoveryQueries(bookmark, {
    llmProvider: { isConfigured: () => false },
  });
  assert.ok(fallbackPlan.queries.length >= 1);
});

test("enrichAndIndexCandidates rejects SSRF targets and indexes verified open-web sites into WebsiteCatalog", async () => {
  const upserted = [];
  const fakeCatalogModel = {
    findOneAndUpdate(filter, update) {
      upserted.push({ filter, doc: update.$set });
      const result = { _id: `cat_${upserted.length}`, ...update.$set };
      return {
        lean: async () => result,
      };
    },
  };

  const indexed = await enrichAndIndexCandidates(
    [
      {
        url: "https://www.flashscore.com/",
        canonicalUrl: "https://flashscore.com/",
        domain: "flashscore.com",
        title: "Flashscore",
        snippet: "Live sports scores and results",
      },
      {
        url: "http://169.254.169.254/latest/meta-data/",
        canonicalUrl: "http://169.254.169.254/latest/meta-data",
        domain: "169.254.169.254",
        title: "Cloud Metadata",
        snippet: "Should be blocked",
      },
    ],
    {
      category: "Sports & Live Scores",
      topics: ["sports", "live-scores"],
      deps: {
        WebsiteCatalogModel: fakeCatalogModel,
        validateExternalUrl: async (u) => {
          if (u.includes("169.254")) throw new Error("SSRF blocked");
        },
        extractWebpageMetadata: async () => ({
          metadata: {
            title: "Flashscore: Live Football Scores & Stats",
            description: "Real-time football and sports scores worldwide.",
            favicon: "https://flashscore.com/favicon.ico",
          },
        }),
        generateEmbedding: async () => ({
          embedding: [0.9, 0.1, 0],
          model: "all-MiniLM-L6-v2",
        }),
      },
    }
  );

  assert.equal(indexed.length, 1);
  assert.equal(indexed[0].domain, "flashscore.com");
  assert.equal(indexed[0].source, "open_web");
  assert.equal(upserted.length, 1);
});

test("discoverRecommendationsForBookmark triggers generalized open-web discovery when catalog has no domain matches", async () => {
  const savedRecs = [];
  const fakeBookmarkModel = {
    find: () => ({ select: () => ({ lean: async () => [{ url: "https://www.sofascore.com/" }] }) }),
  };
  const fakeRecModel = {
    find: () => ({ select: () => ({ lean: async () => [] }) }),
    findOneAndUpdate: async (_filter, update) => {
      const rec = { _id: `rec_${savedRecs.length + 1}`, status: "pending", ...update.$set };
      savedRecs.push(rec);
      return rec;
    },
  };
  const fakeCatalogModel = {
    find: () => ({ select: () => ({ limit: () => ({ lean: async () => [] }) }) }),
  };

  const results = await discoverRecommendationsForBookmark(
    {
      _id: "507f1f77bcf86cd799439011",
      user: "507f1f77bcf86cd799439012",
      url: "https://www.sofascore.com/",
      title: "Sofascore - Live Sports Scores",
      description: "Live football and tennis scores",
      embedding: [1, 0, 0],
    },
    {
      verifyLive: false,
      deps: {
        BookmarkModel: fakeBookmarkModel,
        RecommendationModel: fakeRecModel,
        WebsiteCatalogModel: fakeCatalogModel,
        discoverOpenWebCandidates: async () => ({
          plan: {
            queries: ["live football scores websites"],
            category: "Sports & Live Scores",
            topics: ["sports", "football", "live-scores"],
          },
          candidates: [
            {
              url: "https://www.flashscore.com/",
              canonicalUrl: "https://flashscore.com/",
              domain: "flashscore.com",
              title: "Flashscore - Live Football Scores",
              description: "Live football, tennis, and basketball scores.",
              category: "Sports & Live Scores",
              topics: ["sports", "football", "live-scores"],
              embedding: [0.95, 0.05, 0],
              qualityScore: 0.85,
            },
            {
              url: "https://www.fotmob.com/",
              canonicalUrl: "https://fotmob.com/",
              domain: "fotmob.com",
              title: "FotMob - Football Scores & Stats",
              description: "Detailed football statistics and live match trackers.",
              category: "Sports & Live Scores",
              topics: ["sports", "football", "live-scores"],
              embedding: [0.91, 0.09, 0],
              qualityScore: 0.85,
            },
          ],
        }),
      },
    }
  );

  assert.equal(results.length, 2);
  assert.equal(results[0].domain, "flashscore.com");
  assert.equal(results[1].domain, "fotmob.com");
});

test("isListicleOrSpamCandidate blocks alternatives listicles and brand-mirror APK subdomains", () => {
  assert.equal(
    isListicleOrSpamCandidate({
      title: "Top 7 sofascore.com Alternatives & Competitors",
      url: "https://semrush.com/website/sofascore.com/competitors/",
      domain: "semrush.com",
      sourceDomain: "sofascore.com",
    }),
    true
  );
  assert.equal(
    isListicleOrSpamCandidate({
      title: "Best alternatives to SofaScore for Android",
      url: "https://sofascore.en.uptodown.com/android/alternatives",
      domain: "sofascore.en.uptodown.com",
      sourceDomain: "sofascore.com",
    }),
    true
  );
  assert.equal(
    isListicleOrSpamCandidate({
      title: "Flashscore: Live Football Scores & Stats",
      url: "https://www.flashscore.com/",
      domain: "flashscore.com",
      sourceDomain: "sofascore.com",
    }),
    false
  );
});

test("buildFallbackDiscoveryPlan generates topic queries without 'alternatives to' or 'similar to'", () => {
  const plan = buildFallbackDiscoveryPlan({
    url: "https://www.sofascore.com/",
    title: "Sofascore",
    extractedMetadata: {
      title: "Sofascore - Live Football Scores, Fixtures & Match Statistics",
      description: "Live football, basketball, and tennis scores with real-time stats.",
    },
    tags: ["football", "live scores"],
  });

  assert.ok(plan.queries.length >= 1);
  for (const q of plan.queries) {
    assert.doesNotMatch(q, /alternatives?\s+to|similar\s+to/i);
  }
});

test("discoverRecommendationsForBookmark preserves Mongoose document title in grounded reason", async () => {
  const fakeBookmarkDoc = {
    _id: "507f1f77bcf86cd799439011",
    user: "507f1f77bcf86cd799439012",
    toObject() {
      return {
        _id: "507f1f77bcf86cd799439011",
        user: "507f1f77bcf86cd799439012",
        url: "https://www.sofascore.com/",
        title: "Sofascore",
        description: "Live football scores and match stats",
        embedding: [1, 0, 0],
      };
    },
  };

  const results = await discoverRecommendationsForBookmark(fakeBookmarkDoc, {
    verifyLive: false,
    deps: {
      BookmarkModel: { find: () => ({ select: () => ({ lean: async () => [] }) }) },
      RecommendationModel: {
        find: () => ({ select: () => ({ lean: async () => [] }) }),
        findOneAndUpdate: async (_f, u) => ({ _id: "rec_1", status: "pending", ...u.$set }),
      },
      WebsiteCatalogModel: { find: () => ({ select: () => ({ limit: () => ({ lean: async () => [] }) }) }) },
      discoverOpenWebCandidates: async () => ({
        plan: { queries: ["live football scores"], category: "Sports", topics: ["football", "scores"] },
        candidates: [
          {
            url: "https://www.flashscore.com/",
            canonicalUrl: "https://flashscore.com/",
            domain: "flashscore.com",
            title: "Flashscore - Live Football Scores",
            description: "Live football scores and fixtures",
            category: "Sports",
            topics: ["football", "scores"],
            embedding: [0.95, 0.05, 0],
            qualityScore: 0.85,
          },
        ],
      }),
    },
  });

  assert.equal(results.length, 1);
  assert.ok(results[0].reason.includes('"Sofascore"'));
  assert.ok(!results[0].reason.includes("your saved bookmark"));
});
