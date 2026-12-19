import { useState, useEffect, useCallback } from "react";
import RecommendationCard from "./RecommendationCard";
import {
  getBookmarkRecommendations,
  discoverBookmarkRecommendations,
  saveRecommendationAsBookmark,
  dismissRecommendation,
} from "../services/api";

export default function SimilarWebsitesPanel({
  bookmarkId,
  processingStatus,
  onBookmarkSaved,
}) {
  const [recommendations, setRecommendations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [discovering, setDiscovering] = useState(false);
  const [error, setError] = useState("");

  const fetchRecs = useCallback(async () => {
    if (!bookmarkId) return;
    try {
      setLoading(true);
      setError("");
      const data = await getBookmarkRecommendations(bookmarkId);
      setRecommendations(data.recommendations || []);
    } catch (err) {
      setError(err?.response?.data?.message || "Unable to load similar websites.");
    } finally {
      setLoading(false);
    }
  }, [bookmarkId]);

  useEffect(() => {
    fetchRecs();
  }, [fetchRecs, processingStatus]);

  const handleDiscover = async () => {
    if (!bookmarkId || discovering) return;
    try {
      setDiscovering(true);
      setError("");
      const data = await discoverBookmarkRecommendations(bookmarkId, { limit: 5 });
      setRecommendations(data.recommendations || []);
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to discover similar websites.");
    } finally {
      setDiscovering(false);
    }
  };

  const handleSave = async (recId) => {
    const data = await saveRecommendationAsBookmark(recId);
    setRecommendations((prev) =>
      prev.map((r) => (r._id === recId ? { ...r, status: "saved" } : r))
    );
    if (data?.bookmark && onBookmarkSaved) {
      onBookmarkSaved(data.bookmark);
    }
  };

  const handleDismiss = async (recId) => {
    const prev = recommendations;
    setRecommendations((curr) => curr.filter((r) => r._id !== recId));
    try {
      await dismissRecommendation(recId);
    } catch (err) {
      setRecommendations(prev);
      setError("Failed to dismiss recommendation.");
    }
  };

  return (
    <section className="rounded-xl border border-[#0070f3]/25 bg-[#0070f3]/[0.02] dark:bg-[#0070f3]/[0.05] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-[#0070f3] dark:text-[#52a8ff]">
            Similar &amp; Related Websites
          </h4>
          <p className="text-xs text-[#666] dark:text-[#a1a1a1] mt-0.5">
            AI-discovered resources ranked by semantic meaning and topic overlap
          </p>
        </div>

        <button
          type="button"
          onClick={handleDiscover}
          disabled={discovering || loading}
          className="btn-secondary btn-sm"
        >
          {discovering ? "Discovering..." : recommendations.length > 0 ? "Refresh" : "Discover now"}
        </button>
      </div>

      {error && <div className="notice mb-3 text-xs">{error}</div>}

      {loading ? (
        <div className="grid grid-cols-1 gap-3">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="h-28 rounded-xl border border-[#ebebeb] dark:border-[#242424] bg-white dark:bg-[#0a0a0a] animate-pulse"
            />
          ))}
        </div>
      ) : recommendations.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[#d4d4d4] dark:border-[#2e2e2e] p-4 text-center">
          <p className="text-xs text-[#666] dark:text-[#a1a1a1]">
            No similar website recommendations yet for this bookmark.
          </p>
          <button
            type="button"
            onClick={handleDiscover}
            disabled={discovering}
            className="mt-2 text-xs font-medium text-[#0070f3] dark:text-[#52a8ff] hover:underline"
          >
            {discovering ? "Searching catalog..." : "Find related websites"}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {recommendations.map((rec) => (
            <RecommendationCard
              key={rec._id}
              recommendation={rec}
              onSave={handleSave}
              onDismiss={handleDismiss}
              compact
            />
          ))}
        </div>
      )}
    </section>
  );
}
