const test = require("node:test");
const assert = require("node:assert/strict");

const {
  canonicalizeUrl,
  cosineSimilarity,
  computeMetadataOverlap,
  rankCandidates,
} = require("../services/recommendationService");
const {
  getBookmarkRecommendations,
  discoverBookmarkRecommendations,
  saveRecommendationAsBookmark,
  dismissRecommendation,
} = require("../controllers/recommendationController");

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test("canonicalizeUrl strips www, tracking params, hash, and trailing slashes", () => {
  const a = canonicalizeUrl("https://www.React.dev/learn/?utm_source=twitter&ref=hn#hooks");
  const b = canonicalizeUrl("https://react.dev/learn");
  assert.equal(a, b);
  assert.equal(a, "https://react.dev/learn");
});

test("cosineSimilarity computes exact similarity for identical, orthogonal, and similar vectors", () => {
  assert.equal(cosineSimilarity([1, 0, 0], [1, 0, 0]), 1);
  assert.equal(cosineSimilarity([1, 0, 0], [0, 1, 0]), 0);
  const sim = cosineSimilarity([1, 1, 0], [1, 0.9, 0]);
  assert.ok(sim > 0.99 && sim <= 1);
});

test("rankCandidates combines semantic + metadata scores, excludes duplicates/same-domain, and enforces domain diversity", () => {
  const sourceBookmark = {
    url: "https://myblog.dev/react-performance",
    title: "React Performance Optimization Guide",
    description: "Code splitting, memoization, and rendering performance in React apps.",
    tags: ["React", "Performance", "Frontend"],
  };

  const candidates = [
    {
      url: "https://myblog.dev/other-post",
      title: "Same Domain Post",
      topics: ["react", "performance"],
      embedding: [1, 0, 0],
      qualityScore: 0.95,
    },
    {
      url: "https://already-saved.com/guide",
      title: "Already Saved Guide",
      topics: ["react", "performance"],
      embedding: [1, 0, 0],
      qualityScore: 0.95,
    },
    {
      url: "https://patterns.dev/react",
      title: "Patterns.dev React Performance",
      description: "Rendering patterns and code splitting for React",
      category: "Frontend Engineering",
      topics: ["react", "performance", "rendering"],
      embedding: [0.95, 0.05, 0],
      qualityScore: 0.95,
    },
    {
      url: "https://patterns.dev/another",
      title: "Patterns.dev Second Page",
      category: "Frontend Engineering",
      topics: ["react", "performance"],
      embedding: [0.94, 0.06, 0],
      qualityScore: 0.95,
    },
    {
      url: "https://web.dev/explore/fast",
      title: "web.dev Fast Load Times",
      description: "Bundle optimization and caching",
      category: "Frontend Engineering",
      topics: ["performance", "caching", "frontend"],
      embedding: [0.85, 0.2, 0],
      qualityScore: 0.96,
    },
    {
      url: "https://cooking.example.org/pasta",
      title: "Homemade Pasta Recipe",
      description: "Flour, eggs, and olive oil",
      category: "Cooking",
      topics: ["cooking", "pasta"],
      embedding: [0, 0, 1],
      qualityScore: 0.9,
    },
  ];

  const ranked = rankCandidates({
    sourceBookmark,
    candidates,
    sourceEmbedding: [1, 0, 0],
    excludedCanonicalUrls: new Set(["https://already-saved.com/guide"]),
    maxResults: 5,
    minScore: 0.25,
    maxPerDomain: 1,
  });

  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].domain, "patterns.dev");
  assert.equal(ranked[1].domain, "web.dev");
  assert.ok(ranked[0].finalScore > ranked[1].finalScore);
  assert.ok(ranked[0].reason.includes("React Performance Optimization Guide"));
});

test("computeMetadataOverlap identifies shared topics cleanly", () => {
  const { metadataScore, matchedTopics } = computeMetadataOverlap(
    { title: "FastAPI Async Microservices", tags: ["FastAPI", "Python"] },
    { title: "FastAPI Official Docs", topics: ["fastapi", "python", "async"] }
  );
  assert.ok(metadataScore > 0.4);
  assert.ok(matchedTopics.includes("fastapi"));
  assert.ok(matchedTopics.includes("python"));
});

test("recommendation controller :id endpoints reject malformed ObjectId with 400", async () => {
  const req = { params: { id: "bad-id" }, user: { _id: "507f1f77bcf86cd799439011" }, body: {}, query: {} };
  for (const handler of [
    getBookmarkRecommendations,
    discoverBookmarkRecommendations,
    saveRecommendationAsBookmark,
    dismissRecommendation,
  ]) {
    const res = createMockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 400);
  }
});

test("rankCandidates returns empty list for unrelated bookmarks (e.g., sports sites) without qualityScore inflation", () => {
  const unrelatedBookmark = {
    url: "https://www.sofascore.com/",
    title: "Sofascore - Live Sports Scores",
    description: "Football, basketball, and tennis live scores and standings.",
    folder: "Personal",
    tags: [],
  };

  const candidates = [
    {
      url: "https://huggingface.co/docs",
      title: "Hugging Face Documentation",
      description: "Transformers, NLP, and LLM deployment",
      category: "AI & Machine Learning",
      topics: ["transformers", "nlp", "llm", "ai"],
      embedding: [0, 1, 0],
      qualityScore: 0.99,
    },
    {
      url: "https://roadmap.sh/",
      title: "roadmap.sh - Developer Roadmaps",
      description: "Frontend and backend engineering roadmaps",
      category: "Career & Learning",
      topics: ["roadmap", "frontend", "backend", "ai"],
      embedding: [0, 0.9, 0.1],
      qualityScore: 0.98,
    },
  ];

  const ranked = rankCandidates({
    sourceBookmark: unrelatedBookmark,
    candidates,
    sourceEmbedding: [1, 0, 0],
  });

  assert.equal(ranked.length, 0);
});
