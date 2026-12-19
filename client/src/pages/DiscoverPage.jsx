import { useState, useEffect, useCallback } from "react";
import { Link } from "react-router-dom";
import Navbar from "../components/Navbar";
import RecommendationCard from "../components/RecommendationCard";
import Pagination from "../components/Pagination";
import {
  getUserRecommendations,
  saveRecommendationAsBookmark,
  dismissRecommendation,
} from "../services/api";

const STATUS_TABS = [
  { key: "pending", label: "For You" },
  { key: "saved", label: "Saved" },
  { key: "all", label: "All History" },
];

export default function DiscoverPage() {
  const [recommendations, setRecommendations] = useState([]);
  const [statusFilter, setStatusFilter] = useState("pending");
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");

  const fetchFeed = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const data = await getUserRecommendations({
        status: statusFilter,
        page,
        limit: 12,
      });
      setRecommendations(data.recommendations || []);
      setPagination(data.pagination || { total: 0, page: 1, pages: 1 });
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load discovered websites.");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, page]);

  useEffect(() => {
    fetchFeed();
  }, [fetchFeed]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter]);

  const handleSave = async (recId) => {
    const data = await saveRecommendationAsBookmark(recId);
    setRecommendations((prev) =>
      statusFilter === "pending"
        ? prev.filter((r) => r._id !== recId)
        : prev.map((r) => (r._id === recId ? { ...r, status: "saved" } : r))
    );
    setToast(
      data?.alreadySaved
        ? "Website was already in your bookmarks."
        : "Saved to your bookmarks and queued for AI analysis."
    );
    setTimeout(() => setToast(""), 3500);
  };

  const handleDismiss = async (recId) => {
    const prev = recommendations;
    setRecommendations((curr) => curr.filter((r) => r._id !== recId));
    try {
      await dismissRecommendation(recId);
    } catch {
      setRecommendations(prev);
      setError("Could not dismiss recommendation. Please try again.");
    }
  };

  return (
    <div className="min-h-screen">
      <Navbar pendingDiscoverCount={statusFilter === "pending" ? pagination.total : 0} />

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-10">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
          <div>
            <span className="eyebrow">AI Website Discovery Engine</span>
            <h1 className="text-3xl sm:text-4xl font-semibold tracking-[-0.04em] mt-1">
              Discover related websites
            </h1>
            <p className="text-sm text-[#666] dark:text-[#a1a1a1] mt-2">
              Verified resources matched to your saved bookmarks using semantic similarity and topic overlap.
            </p>
          </div>

          <div className="inline-flex rounded-lg border border-[#ebebeb] dark:border-[#242424] bg-white dark:bg-[#0a0a0a] p-1">
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setStatusFilter(tab.key)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  statusFilter === tab.key
                    ? "bg-[#171717] text-white dark:bg-[#ededed] dark:text-black"
                    : "text-[#666] dark:text-[#a1a1a1] hover:text-[#171717] dark:hover:text-white"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {toast && (
          <div className="mb-6 rounded-lg border border-[#30a46c]/30 bg-[#30a46c]/10 px-4 py-3 text-xs font-medium text-[#18794e] dark:text-[#4cc38a]">
            {toast}
          </div>
        )}

        {error && <div className="notice mb-6">{error}</div>}

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="h-56 rounded-xl border border-[#ebebeb] dark:border-[#242424] bg-white dark:bg-[#0a0a0a] animate-pulse"
              />
            ))}
          </div>
        ) : recommendations.length === 0 ? (
          <div className="surface p-10 text-center max-w-lg mx-auto">
            <h2 className="text-lg font-semibold">No recommendations in this view</h2>
            <p className="text-sm text-[#666] dark:text-[#a1a1a1] mt-2 leading-relaxed">
              Save a bookmark or open any bookmark&apos;s details page and click{" "}
              <span className="font-medium text-[#171717] dark:text-white">Discover now</span> to
              generate similar website suggestions.
            </p>
            <Link to="/bookmarks" className="btn-primary btn-sm mt-5">
              Go to Bookmarks
            </Link>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {recommendations.map((rec) => (
                <RecommendationCard
                  key={rec._id}
                  recommendation={rec}
                  onSave={handleSave}
                  onDismiss={handleDismiss}
                  showSource
                />
              ))}
            </div>
            <Pagination
              page={pagination.page}
              pages={pagination.pages}
              total={pagination.total}
              onPageChange={setPage}
            />
          </>
        )}
      </main>
    </div>
  );
}
