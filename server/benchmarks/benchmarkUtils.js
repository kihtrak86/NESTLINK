const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");

function percentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  const idx = Math.ceil((p / 100) * sortedValues.length) - 1;
  return sortedValues[Math.max(0, Math.min(idx, sortedValues.length - 1))];
}

function summarizeLatencies(samplesMs) {
  if (!samplesMs.length) {
    return { count: 0, minMs: 0, meanMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const round = (n) => Number(n.toFixed(2));

  return {
    count: sorted.length,
    minMs: round(sorted[0]),
    meanMs: round(sum / sorted.length),
    p50Ms: round(percentile(sorted, 50)),
    p95Ms: round(percentile(sorted, 95)),
    p99Ms: round(percentile(sorted, 99)),
    maxMs: round(sorted[sorted.length - 1]),
  };
}

function getEnvironmentMetadata() {
  const cpus = os.cpus() || [];
  return {
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${os.platform()} ${os.release()} (${os.arch()})`,
    cpuModel: cpus[0]?.model || "unknown",
    cpuCores: cpus.length,
    totalMemoryGB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
  };
}

function saveBenchmarkReport(filename, payload) {
  const outDir = path.join(__dirname, "results");
  fs.mkdirSync(outDir, { recursive: true });
  const fullPath = path.join(outDir, filename);
  fs.writeFileSync(fullPath, JSON.stringify(payload, null, 2), "utf8");
  return fullPath;
}

module.exports = {
  summarizeLatencies,
  getEnvironmentMetadata,
  saveBenchmarkReport,
};
