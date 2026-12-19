import { useState, useEffect, useCallback, useMemo } from "react";
import { Link } from "react-router-dom";
import Navbar from "../components/Navbar";
import BookmarkCard from "../components/BookmarkCard";
import RecommendationCard from "../components/RecommendationCard";
import BookmarkModal from "../components/BookmarkModal";
import BookmarkDetailsModal from "../components/BookmarkDetailsModal";
import ConfirmDeleteModal from "../components/ConfirmDeleteModal";
import { colorFor } from "../utils/colors";
import {
  getBookmarks,
  createBookmark,
  updateBookmark,
  deleteBookmark,
  recordBookmarkAccess,
  getFolders,
  getTags,
  respondToTagSuggestions,
  respondToFolderRecommendation,
  getBookmarkAiInsights,
  getUserRecommendations,
  saveRecommendationAsBookmark,
  dismissRecommendation,
} from "../services/api";
import { isProcessingActive } from "../utils/aiInsightsHelpers";

function getHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export default function Dashboard() {
  const [recentBookmarks, setRecentBookmarks] = useState([]);
  const [pinnedBookmarks, setPinnedBookmarks] = useState([]);
  const [recommendations, setRecommendations] = useState([]);
  const [pendingRecTotal, setPendingRecTotal] = useState(0);
  const [folderRecords, setFolderRecords] = useState([]);
  const [totalBookmarks, setTotalBookmarks] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Quick-add bar state
  const [quickUrl, setQuickUrl] = useState("");
  const [quickTitle, setQuickTitle] = useState("");
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState("");

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingBookmark, setEditingBookmark] = useState(null);
  const [selectedDetailsId, setSelectedDetailsId] = useState(null);
  const [deletingBookmark, setDeletingBookmark] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const folderNames = useMemo(() => folderRecords.map((f) => f.name), [folderRecords]);
  const selectedDetailsBookmark = useMemo(
    () =>
      recentBookmarks.find((b) => b._id === selectedDetailsId) ||
      pinnedBookmarks.find((b) => b._id === selectedDetailsId) ||
      null,
    [recentBookmarks, pinnedBookmarks, selectedDetailsId]
  );

  const loadDashboard = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const [recentRes, pinnedRes, recRes, foldersRes] = await Promise.all([
        getBookmarks({ limit: 6, sort: "newest" }),
        getBookmarks({ pinned: "true", limit: 4 }),
        getUserRecommendations({ status: "pending", limit: 3 }).catch(() => ({
          recommendations: [],
          pagination: { total: 0 },
        })),
        getFolders().catch(() => []),
      ]);

      setRecentBookmarks(recentRes.bookmarks || []);
      setTotalBookmarks(recentRes.pagination?.total ?? 0);
      setPinnedBookmarks(pinnedRes.bookmarks || []);
      setRecommendations(recRes.recommendations || []);
      setPendingRecTotal(recRes.pagination?.total ?? 0);
      setFolderRecords(foldersRes || []);
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load dashboard.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
    getTags().catch(() => {});
  }, [loadDashboard]);

  // Bounded polling for active background AI jobs
  const activeJobIds = useMemo(
    () =>
      recentBookmarks
        .filter((b) => isProcessingActive(b.processingStatus))
        .map((b) => b._id)
        .join(","),
    [recentBookmarks]
  );

  useEffect(() => {
    if (!activeJobIds) return undefined;
    const ids = activeJobIds.split(",").filter(Boolean);

    const interval = setInterval(async () => {
      try {
        const updates = await Promise.all(
          ids.map((id) => getBookmarkAiInsights(id).catch(() => null))
        );
        const byId = new Map(updates.filter(Boolean).map((u) => [u.bookmarkId, u]));
        if (byId.size > 0) {
          setRecentBookmarks((prev) =>
            prev.map((b) => {
              const insight = byId.get(b._id);
              if (!insight) return b;
              return {
                ...b,
                processingStatus: insight.processingStatus,
                lastProcessedAt: insight.lastProcessedAt,
                extractedMetadata: insight.extractedMetadata,
                aiSummary: insight.aiSummary,
                suggestedTags: insight.suggestedTags,
                suggestedFolder: insight.suggestedFolder,
                aiProcessingError: insight.aiProcessingError,
              };
            })
          );
          // Refresh recommendations once an AI job finishes Stage 6
          const anyCompleted = updates.some(
            (u) => u && ["completed", "partial"].includes(u.processingStatus)
          );
          if (anyCompleted) {
            getUserRecommendations({ status: "pending", limit: 3 })
              .then((recRes) => {
                setRecommendations(recRes.recommendations || []);
                setPendingRecTotal(recRes.pagination?.total ?? 0);
              })
              .catch(() => {});
          }
        }
      } catch {
        // ignore transient polling error
      }
    }, 3500);

    return () => clearInterval(interval);
  }, [activeJobIds]);

  const handleQuickAdd = async (e) => {
    e.preventDefault();
    const rawUrl = quickUrl.trim();
    if (!rawUrl || quickSaving) return;

    try {
      setQuickSaving(true);
      setQuickError("");
      const normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
      const derivedTitle = quickTitle.trim() || getHostname(normalized);
      await createBookmark({
        title: derivedTitle,
        url: normalized,
        folder: folderNames[0] || "Personal",
      });
      setQuickUrl("");
      setQuickTitle("");
      await loadDashboard();
    } catch (err) {
      setQuickError(err?.response?.data?.message || "Please enter a valid http/https URL.");
    } finally {
      setQuickSaving(false);
    }
  };

  const handleBookmarkUpdated = useCallback((updated) => {
    if (!updated?._id) return;
    setRecentBookmarks((prev) => prev.map((b) => (b._id === updated._id ? updated : b)));
    setPinnedBookmarks((prev) =>
      updated.isPinned
        ? prev.some((b) => b._id === updated._id)
          ? prev.map((b) => (b._id === updated._id ? updated : b))
          : [updated, ...prev].slice(0, 4)
        : prev.filter((b) => b._id !== updated._id)
    );
  }, []);

  const handleTogglePin = async (bookmark) => {
    const updated = await updateBookmark(bookmark._id, { isPinned: !bookmark.isPinned });
    handleBookmarkUpdated(updated);
  };

  const handleSaveModal = async (payload, id) => {
    if (id) {
      const updated = await updateBookmark(id, payload);
      handleBookmarkUpdated(updated);
    } else {
      await createBookmark(payload);
      await loadDashboard();
    }
  };

  const handleRespondTag = async (bookmarkId, payload) => {
    const data = await respondToTagSuggestions(bookmarkId, payload);
    if (data?.bookmark) handleBookmarkUpdated(data.bookmark);
  };

  const handleRespondFolder = async (bookmarkId, payload) => {
    const data = await respondToFolderRecommendation(bookmarkId, payload);
    if (data?.bookmark) {
      handleBookmarkUpdated(data.bookmark);
      getFolders().then(setFolderRecords).catch(() => {});
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingBookmark) return;
    setIsDeleting(true);
    try {
      await deleteBookmark(deletingBookmark._id);
      setDeletingBookmark(null);
      await loadDashboard();
    } catch {
      setError("Failed to delete bookmark.");
    } finally {
      setIsDeleting(false);
    }
  };

  const handleSaveRecommendation = async (recId) => {
    await saveRecommendationAsBookmark(recId);
    await loadDashboard();
  };

  const handleDismissRecommendation = async (recId) => {
    setRecommendations((prev) => prev.filter((r) => r._id !== recId));
    setPendingRecTotal((n) => Math.max(0, n - 1));
    await dismissRecommendation(recId).catch(() => {});
  };

  return (
    <div className="min-h-screen text-[#171717] dark:text-[#ededed]">
      <Navbar
        onAddClick={() => {
          setEditingBookmark(null);
          setIsModalOpen(true);
        }}
        pendingDiscoverCount={pendingRecTotal}
      />

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10 flex flex-col gap-10">
        {/* Top Hero & Quick-Add Capture Bar */}
        <section className="surface p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-[-0.04em]">
                Workspace
              </h1>
              <p className="text-xs sm:text-sm text-[#666] dark:text-[#a1a1a1] mt-1">
                Paste any URL to extract metadata, generate an AI summary, and discover related websites.
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs text-[#666] dark:text-[#a1a1a1]">
              <span className="chip">{totalBookmarks} saved</span>
              <Link to="/discover" className="chip hover:border-[#0070f3] text-[#0070f3] dark:text-[#52a8ff]">
                {pendingRecTotal} discovered
              </Link>
            </div>
          </div>

          <form onSubmit={handleQuickAdd} className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={quickUrl}
              onChange={(e) => setQuickUrl(e.target.value)}
              placeholder="Paste a website URL (e.g. https://react.dev/learn)..."
              aria-label="Quick add website URL"
              className="field flex-1"
              required
            />
            <input
              type="text"
              value={quickTitle}
              onChange={(e) => setQuickTitle(e.target.value)}
              placeholder="Optional title"
              aria-label="Optional title"
              className="field sm:w-56"
            />
            <button type="submit" disabled={quickSaving || !quickUrl.trim()} className="btn-primary btn-md">
              {quickSaving ? "Saving..." : "Save & Analyze"}
            </button>
          </form>

          {quickError && <p className="text-xs text-[#e5484d] mt-2">{quickError}</p>}
        </section>

        {error && <div className="notice">{error}</div>}

        {/* Pinned Quick-Launch Strip */}
        {pinnedBookmarks.length > 0 && (
          <section>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[#666] dark:text-[#a1a1a1]">
                Pinned Quick-Access
              </h2>
              <Link to="/bookmarks" className="text-xs text-[#0070f3] dark:text-[#52a8ff] hover:underline">
                View all &rarr;
              </Link>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {pinnedBookmarks.map((bm) => (
                <a
                  key={bm._id}
                  href={bm.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => recordBookmarkAccess(bm._id).catch(() => {})}
                  className="surface p-3.5 flex items-center gap-3 hover:border-[#c9c9c9] dark:hover:border-[#454545]"
                >
                  <img
                    src={
                      bm.extractedMetadata?.favicon ||
                      `https://www.google.com/s2/favicons?domain=${getHostname(bm.url)}&sz=64`
                    }
                    alt=""
                    className="w-7 h-7 p-1 rounded-md bg-white border border-black/10 dark:border-white/10 flex-shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{bm.title}</p>
                    <p className="text-[11px] text-[#666] dark:text-[#a1a1a1] truncate">
                      {bm.extractedMetadata?.domain || getHostname(bm.url)}
                    </p>
                  </div>
                </a>
              ))}
            </div>
          </section>
        )}

        {/* Recommended Websites Discovery Rail */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-base font-semibold tracking-tight">
                Recommended Websites For You
              </h2>
              <p className="text-xs text-[#666] dark:text-[#a1a1a1]">
                Similar resources discovered from your saved bookmarks
              </p>
            </div>
            <Link to="/discover" className="btn-secondary btn-sm">
              Open Discover ({pendingRecTotal})
            </Link>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-44 rounded-xl border border-[#ebebeb] dark:border-[#242424] bg-white dark:bg-[#0a0a0a] animate-pulse"
                />
              ))}
            </div>
          ) : recommendations.length === 0 ? (
            <div className="surface p-6 text-center">
              <p className="text-sm text-[#666] dark:text-[#a1a1a1]">
                Save a bookmark above or open any bookmark&apos;s{" "}
                <span className="font-medium text-[#171717] dark:text-white">AI &amp; Similar</span>{" "}
                panel to discover related websites.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {recommendations.map((rec) => (
                <RecommendationCard
                  key={rec._id}
                  recommendation={rec}
                  onSave={handleSaveRecommendation}
                  onDismiss={handleDismissRecommendation}
                  showSource
                  compact
                />
              ))}
            </div>
          )}
        </section>

        {/* Recently Saved Bookmarks */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-base font-semibold tracking-tight">Recently Saved</h2>
              <p className="text-xs text-[#666] dark:text-[#a1a1a1]">
                Live AI extraction status, summaries, and one-click tag/folder triage
              </p>
            </div>
            <Link to="/bookmarks" className="btn-secondary btn-sm">
              All Bookmarks ({totalBookmarks})
            </Link>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-52 rounded-xl border border-[#ebebeb] dark:border-[#242424] bg-white dark:bg-[#0a0a0a] animate-pulse"
                />
              ))}
            </div>
          ) : recentBookmarks.length === 0 ? (
            <div className="surface p-8 text-center">
              <p className="text-sm text-[#666] dark:text-[#a1a1a1]">
                No bookmarks yet. Paste your first URL in the bar above to get started!
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {recentBookmarks.map((bm, idx) => (
                <BookmarkCard
                  key={bm._id}
                  bookmark={bm}
                  index={idx}
                  onEdit={(item) => {
                    setEditingBookmark(item);
                    setIsModalOpen(true);
                  }}
                  onDelete={(item) => setDeletingBookmark(item)}
                  onViewDetails={(item) => setSelectedDetailsId(item._id)}
                  onTogglePin={handleTogglePin}
                  onOpenBookmark={(id) => recordBookmarkAccess(id).catch(() => {})}
                  onRespondTag={handleRespondTag}
                  onRespondFolder={handleRespondFolder}
                />
              ))}
            </div>
          )}
        </section>

        {/* Folder Quick-Access Strip */}
        {folderRecords.length > 0 && (
          <section>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[#666] dark:text-[#a1a1a1]">
                Folders
              </h2>
              <Link to="/folders" className="text-xs text-[#0070f3] dark:text-[#52a8ff] hover:underline">
                Manage folders &rarr;
              </Link>
            </div>
            <div className="flex flex-wrap gap-2">
              {folderRecords.map((f) => (
                <Link
                  key={f._id}
                  to={`/bookmarks?folder=${encodeURIComponent(f.name)}`}
                  className="chip py-1.5 px-3 hover:border-[#8f8f8f] transition-colors"
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: colorFor(f.name) }}
                  />
                  <span>{f.name}</span>
                  <span className="opacity-60">({f.bookmarkCount ?? 0})</span>
                </Link>
              ))}
            </div>
          </section>
        )}
      </main>

      <BookmarkModal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingBookmark(null);
        }}
        onSave={handleSaveModal}
        initialData={editingBookmark}
        folders={folderNames}
      />

      <BookmarkDetailsModal
        bookmark={selectedDetailsBookmark}
        isOpen={Boolean(selectedDetailsBookmark)}
        onClose={() => setSelectedDetailsId(null)}
        onBookmarkUpdated={handleBookmarkUpdated}
        onRespondTag={handleRespondTag}
        onRespondFolder={handleRespondFolder}
        onRecommendationSaved={loadDashboard}
      />

      <ConfirmDeleteModal
        isOpen={Boolean(deletingBookmark)}
        title="Delete bookmark?"
        description={`Remove "${deletingBookmark?.title || ""}" permanently from your library?`}
        busy={isDeleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeletingBookmark(null)}
      />
    </div>
  );
}
