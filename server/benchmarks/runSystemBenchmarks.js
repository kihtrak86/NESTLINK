require("dotenv").config();
const { performance } = require("node:perf_hooks");
const {
  summarizeLatencies,
  getEnvironmentMetadata,
  saveBenchmarkReport,
} = require("./benchmarkUtils");

const API_BASE = (process.env.BENCH_API_BASE_URL || "http://localhost:5000/api").replace(/\/+$/, "");
const EMBED_BASE = (process.env.EMBEDDING_SERVICE_URL || "http://localhost:8000").replace(/\/+$/, "");
const EMBED_API_KEY = process.env.EMBEDDING_API_KEY || "";
const ITERATIONS = Math.max(parseInt(process.env.BENCH_ITERATIONS || "20", 10), 5);

async function timedFetch(url, options = {}) {
  const start = performance.now();
  const res = await fetch(url, options);
  const text = await res.text();
  const elapsedMs = performance.now() - start;
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, ok: res.ok, elapsedMs, data };
}

async function measureSeries(fn, iterations) {
  const samples = [];
  let errors = 0;
  for (let i = 0; i < iterations; i++) {
    const res = await fn(i);
    if (res.ok) samples.push(res.elapsedMs);
    else errors += 1;
  }
  return { ...summarizeLatencies(samples), errors };
}

async function measureConcurrency(fn, concurrency, totalRequests) {
  const samples = [];
  let errors = 0;
  let nextIdx = 0;
  const wallStart = performance.now();

  async function worker() {
    while (nextIdx < totalRequests) {
      const idx = nextIdx++;
      const res = await fn(idx);
      if (res.ok) samples.push(res.elapsedMs);
      else errors += 1;
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const wallMs = performance.now() - wallStart;
  const throughputRps = Number(((samples.length / wallMs) * 1000).toFixed(2));

  return {
    concurrency,
    totalRequests,
    wallTimeMs: Number(wallMs.toFixed(2)),
    throughputRps,
    errors,
    ...summarizeLatencies(samples),
  };
}

async function run() {
  console.log(`Running NestLink System Benchmarks (${ITERATIONS} iterations)...`);
  const report = {
    environment: getEnvironmentMetadata(),
    config: { API_BASE, EMBED_BASE, ITERATIONS },
    results: {},
  };

  // 1. Provision isolated benchmark user
  const unique = `bench_${Date.now()}`;
  const signup = await timedFetch(`${API_BASE}/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Benchmark User",
      email: `${unique}@nestlink.test`,
      password: "BenchPassword123!",
    }),
  });
  if (!signup.ok) throw new Error(`Benchmark user signup failed: ${signup.status}`);
  const token = signup.data.token;
  const authHeaders = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };

  // Seed one bookmark for read/search/recommendation benchmarks
  const seedBookmark = await timedFetch(`${API_BASE}/bookmarks`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      title: "FastAPI Performance & Async Guide",
      description: "Building high-throughput Python APIs with FastAPI and ONNX Runtime",
      url: "https://fastapi.tiangolo.com/async/",
      folder: "Backend",
      tags: ["fastapi", "python", "async"],
      autoProcess: true,
    }),
  });
  const seedId = seedBookmark.data?._id;

  // 2. API Latency
  report.results.apiHealth = await measureSeries(
    () => timedFetch(`${API_BASE}/health`),
    ITERATIONS
  );
  report.results.apiListBookmarks = await measureSeries(
    () => timedFetch(`${API_BASE}/bookmarks?limit=10`, { headers: authHeaders }),
    ITERATIONS
  );

  // 3. FastAPI / ONNX Embedding Latency (single & batch)
  const embedHeaders = {
    "Content-Type": "application/json",
    ...(EMBED_API_KEY ? { "X-API-Key": EMBED_API_KEY } : {}),
  };
  const sampleText =
    "React rendering performance optimization with useMemo, code splitting, and browser caching";

  report.results.embeddingSingle = await measureSeries(
    () =>
      timedFetch(`${EMBED_BASE}/embed`, {
        method: "POST",
        headers: embedHeaders,
        body: JSON.stringify({ text: sampleText }),
      }),
    ITERATIONS
  );

  for (const batchSize of [8, 32]) {
    const texts = Array.from({ length: batchSize }, (_, i) => `${sampleText} #${i}`);
    report.results[`embeddingBatch_${batchSize}`] = await measureSeries(
      () =>
        timedFetch(`${EMBED_BASE}/embed/batch`, {
          method: "POST",
          headers: embedHeaders,
          body: JSON.stringify({ texts }),
        }),
      Math.max(5, Math.floor(ITERATIONS / 2))
    );
  }

  // 4. Semantic Search Latency
  report.results.semanticSearch = await measureSeries(
    () =>
      timedFetch(`${API_BASE}/bookmarks/semantic-search?q=python%20async%20api&limit=5`, {
        headers: authHeaders,
      }),
    ITERATIONS
  );

  // 5. Recommendation Retrieval & Ranking Latency
  if (seedId) {
    report.results.recommendationGet = await measureSeries(
      () =>
        timedFetch(`${API_BASE}/bookmarks/${seedId}/recommendations`, { headers: authHeaders }),
      ITERATIONS
    );

    report.results.recommendationDiscover = await measureSeries(
      () =>
        timedFetch(`${API_BASE}/bookmarks/${seedId}/recommendations/discover`, {
          method: "POST",
          headers: authHeaders,
        }),
      3
    );
  }

  // 6. AI Processing Latency (poll seed bookmark until terminal state, max 30s)
  if (seedId) {
    const aiStart = performance.now();
    let finalStatus = "timeout";
    while (performance.now() - aiStart < 30000) {
      const st = await timedFetch(`${API_BASE}/bookmarks/${seedId}/processing-status`, {
        headers: authHeaders,
      });
      if (["completed", "partial", "failed"].includes(st.data?.processingStatus)) {
        finalStatus = st.data.processingStatus;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    report.results.aiProcessingEndToEnd = {
      finalStatus,
      elapsedMs: Number((performance.now() - aiStart).toFixed(2)),
    };
  }

  // 7. Concurrent Request Handling
  report.results.concurrency = {};
  for (const level of [5, 10, 25]) {
    report.results.concurrency[`bookmarks_c${level}`] = await measureConcurrency(
      () => timedFetch(`${API_BASE}/bookmarks?limit=10`, { headers: authHeaders }),
      level,
      level * 4
    );
  }

  // Cleanup
  if (seedId) {
    await timedFetch(`${API_BASE}/bookmarks/${seedId}`, {
      method: "DELETE",
      headers: authHeaders,
    });
  }

  const outFile = saveBenchmarkReport(`system-benchmark-${Date.now()}.json`, report);
  console.log("Benchmark complete. Saved report to:", outFile);
  console.table({
    "GET /api/health": report.results.apiHealth,
    "GET /api/bookmarks": report.results.apiListBookmarks,
    "POST /embed (single)": report.results.embeddingSingle,
    "POST /embed/batch (8)": report.results.embeddingBatch_8,
    "POST /embed/batch (32)": report.results.embeddingBatch_32,
    "Semantic Search": report.results.semanticSearch,
    "GET Recommendations": report.results.recommendationGet || {},
  });
}

run().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
