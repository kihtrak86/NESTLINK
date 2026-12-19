import { useState, useEffect, useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import Navbar from "../components/Navbar";
import SearchBar from "../components/SearchBar";
import FolderGrid from "../components/FolderGrid";
import TagFilter from "../components/TagFilter";
import Pagination from "../components/Pagination";
import BookmarkCard from "../components/BookmarkCard";
import BookmarkModal from "../components/BookmarkModal";
import BookmarkDetailsModal from "../components/BookmarkDetailsModal";
import ManageFoldersModal from "../components/ManageFoldersModal";
import ConfirmDeleteModal from "../components/ConfirmDeleteModal";
import EmptyState from "../components/EmptyState";
import {
  getBookmarks,
  semanticSearchBookmarks,
  createBookmark,
  updateBookmark,
  deleteBookmark,
  recordBookmarkAccess,
  getFolders,
  deleteFolder,
  getTags,
  respondToTagSuggestions,
  respondToFolderRecommendation,
  getBookmarkAiInsights,
} from "../services/api";
import { isProcessingActive } from "../utils/aiInsightsHelpers";

const PAGE_SIZE = 9;
const SEMANTIC_LIMIT = 12;

export default function BookmarksPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialFolder = searchParams.get("folder") || "All";

  const [bookmarks, setBookmarks] = useState([]);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pages: 1 });
  const [folderRecords, setFolderRecords] = useState([]);
  const [tags, setTags] = useState([]);
  const [folderCounts, setFolderCounts] = useState({});
  const [allCount, setAllCount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [search, setSearch] = useState("");
  const [searchMode, setSearchMode] = useState("keyword");
  const [folder, setFolder] = useState(initialFolder);
  const [tag, setTag] = useState("All");
  const [statusFilter, setStatusFilter] = useState("All");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(1);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingBookmark, setEditingBookmark] = useState(null);
  const [selectedDetailsId, setSelectedDetailsId] = useState(null);
  const [isManageFoldersOpen, setIsManageFoldersOpen] = useState(false);
  const [deletingBookmark, setDeletingBookmark] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const folderNames = useMemo(() => folderRecords.map((f) => f.name), [folderRecords]);
  const isSemanticActive = searchMode === "semantic" && Boolean(search.trim());
  const selectedDetailsBookmark = useMemo(
    () => bookmarks.find((b) => b._id === selectedDetailsId) || null,
    [bookmarks, selectedDetailsId]
  );

  useEffect(() => {
    const paramFolder = searchParams.get("folder");
    if (paramFolder && paramFolder !== folder) {
      setFolder(paramFolder);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const fetchFolders = useCallback(async () => {
    try {
      const data = await getFolders();
      setFolderRecords(data || []);
      setFolderCounts(
        Object.fromEntries((data || []).map((f) => [f.name, f.bookmarkCount ?? 0]))
      );
    } catch {
      // non-fatal
    }
  }, []);

  const fetchTags = useCallback(async () => {
    try {
      const data = await getTags();
      setTags(data || []);
    } catch {
      // non-fatal
    }
  }, []);

  const fetchBookmarks = useCallback(async () => {
    try {
      setLoading(true);
      setError("");

      if (searchMode === "semantic" && search.trim()) {
        const data = await semanticSearchBookmarks({
          q: search.trim(),
          limit: SEMANTIC_LIMIT,
          folder,
          tag,
        });
        setBookmarks(data.results || []);
        setPagination({
          total: data.count ?? (data.results ? data.results.length : 0),
          page: 1,
          pages: 1,
        });
      } else {
        const data = await getBookmarks({
          search: searchMode === "keyword" ? search : "",
          folder,
          tag,
          status: statusFilter,
          sort,
          page,
          limit: PAGE_SIZE,
        });
        setBookmarks(data.bookmarks);
        setPagination(data.pagination);
        if (folder === "All" && tag === "All" && statusFilter === "All" && !search.trim()) {
          setAllCount(data.pagination.total);
        }
      }
    } catch (err) {
      const serverMessage = err?.response?.data?.message;
      if (searchMode === "semantic" && search.trim()) {
        setError(
          serverMessage ||
            "AI Semantic Search is temporarily unavailable. Switch to Keyword Search anytime."
        );
      } else {
        setError(serverMessage || "Failed to load bookmarks.");
      }
    } finally {
      setLoading(false);
    }
  }, [search, searchMode, folder, tag, statusFilter, sort, page]);

  useEffect(() => {
    fetchFolders();
    fetchTags();
  }, [fetchFolders, fetchTags]);

  useEffect(() => {
    setPage(1);
  }, [search, searchMode, folder, tag, statusFilter, sort]);

  useEffect(() => {
    const delay = searchMode === "semantic" && search.trim() ? 400 : 250;
    const timeout = setTimeout(() => {
      fetchBookmarks();
    }, delay);
    return () => clearTimeout(timeout);
  }, [fetchBookmarks, searchMode, search]);

  const activeJobIds = useMemo(
    () =>
      bookmarks
        .filter((b) => isProcessingActive(b.processingStatus))
        .map((b) => b._id)
        .join(","),
    [bookmarks]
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
          setBookmarks((prev) =>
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
        }
      } catch {
        // ignore transient polling errors
      }
    }, 3500);

    return () => clearInterval(interval);
  }, [activeJobIds]);

  const handleFolderChange = (nextFolder) => {
    setFolder(nextFolder);
    if (nextFolder === "All") {
      searchParams.delete("folder");
      setSearchParams(searchParams, { replace: true });
    } else {
      setSearchParams({ folder: nextFolder }, { replace: true });
    }
  };

  const handleBookmarkUpdated = useCallback((updatedBookmark) => {
    if (!updatedBookmark?._id) return;
    setBookmarks((prev) =>
      prev.map((b) => (b._id === updatedBookmark._id ? { ...updatedBookmark, score: b.score } : b))
    );
  }, []);

  const handleSave = async (payload, id) => {
    if (id) {
      const updated = await updateBookmark(id, payload);
      handleBookmarkUpdated(updated);
    } else {
      await createBookmark(payload);
      fetchBookmarks();
    }
    fetchFolders();
    fetchTags();
  };

  const handleTogglePin = async (bookmark) => {
    const updated = await updateBookmark(bookmark._id, { isPinned: !bookmark.isPinned });
    handleBookmarkUpdated(updated);
  };

  const handleRespondTag = async (bookmarkId, payload) => {
    const data = await respondToTagSuggestions(bookmarkId, payload);
    if (data?.bookmark) {
      handleBookmarkUpdated(data.bookmark);
      fetchTags();
    }
  };

  const handleRespondFolder = async (bookmarkId, payload) => {
    const data = await respondToFolderRecommendation(bookmarkId, payload);
    if (data?.bookmark) {
      handleBookmarkUpdated(data.bookmark);
      fetchFolders();
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingBookmark) return;
    const id = deletingBookmark._id;
    setIsDeleting(true);
    try {
      await deleteBookmark(id);
      setBookmarks((prev) => prev.filter((b) => b._id !== id));
      if (selectedDetailsId === id) setSelectedDetailsId(null);
      setDeletingBookmark(null);
      fetchFolders();
      fetchTags();
    } catch {
      setError("Failed to delete bookmark. Please try again.");
    } finally {
      setIsDeleting(false);
    }
  };

  const handleDeleteFolder = async (folderId) => {
    const deletedFolder = folderRecords.find((f) => f._id === folderId);
    await deleteFolder(folderId);
    setFolderRecords((prev) => prev.filter((f) => f._id !== folderId));
    if (deletedFolder && folder === deletedFolder.name) {
      handleFolderChange("All");
    }
    fetchBookmarks();
  };

  const hasFilters = useMemo(
    () => Boolean(search.trim() || folder !== "All" || tag !== "All" || statusFilter !== "All"),
    [search, folder, tag, statusFilter]
  );

  return (
    <div className="relative min-h-screen text-[#171717] dark:text-[#ededed]">
      <Navbar
        onAddClick={() => {
          setEditingBookmark(null);
          setIsModalOpen(true);
        }}
      />

      <main className="relative max-w-6xl mx-auto px-4 sm:px-6 py-10">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl sm:text-4xl font-semibold tracking-[-0.04em]">
              All bookmarks
            </h1>
            <p className="text-sm text-[#666] dark:text-[#a1a1a1] mt-2">
              {isSemanticActive
                ? `${bookmarks.length} AI semantic match${bookmarks.length !== 1 ? "es" : ""}`
                : `${pagination.total} saved link${pagination.total !== 1 ? "s" : ""}`}
            </p>
          </div>
        </div>

        <FolderGrid
          value={folder}
          onChange={handleFolderChange}
          folders={folderNames}
          counts={folderCounts}
          total={allCount}
          onManage={() => setIsManageFoldersOpen(true)}
        />

        <div className="flex flex-col lg:flex-row gap-3 mb-6">
          <SearchBar
            value={search}
            onChange={setSearch}
            mode={searchMode}
            onModeChange={setSearchMode}
            onSubmit={fetchBookmarks}
            loading={loading && isSemanticActive}
          />
          <div className="flex flex-wrap sm:flex-nowrap gap-2">
            <TagFilter value={tag} onChange={setTag} tags={tags} />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by AI status"
              className="field w-full sm:w-44 text-[13px]"
            >
              <option value="All">All AI states</option>
              <option value="needs_review">Needs AI review</option>
              <option value="completed">AI completed</option>
              <option value="partial">Partial AI</option>
              <option value="failed">AI failed</option>
            </select>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              aria-label="Sort bookmarks"
              className="field w-full sm:w-44 text-[13px]"
            >
              <option value="newest">Newest first</option>
              <option value="pinned_first">Pinned first</option>
              <option value="recently_accessed">Recently opened</option>
              <option value="oldest">Oldest first</option>
              <option value="title_asc">Title A–Z</option>
            </select>
          </div>
        </div>

        {(folder !== "All" || tag !== "All" || statusFilter !== "All" || isSemanticActive) && (
          <div className="flex flex-wrap items-center gap-2 mb-6">
            {isSemanticActive && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium bg-[#8e4ec6]/10 text-[#8e4ec6] border border-[#8e4ec6]/30 px-2.5 py-1 rounded-full">
                AI ranked by meaning
              </span>
            )}
            {folder !== "All" && (
              <button onClick={() => handleFolderChange("All")} className="chip hover:border-[#8f8f8f]">
                {folder} &times;
              </button>
            )}
            {tag !== "All" && (
              <button onClick={() => setTag("All")} className="chip hover:border-[#8f8f8f]">
                #{tag} &times;
              </button>
            )}
            {statusFilter !== "All" && (
              <button onClick={() => setStatusFilter("All")} className="chip hover:border-[#8f8f8f]">
                Status: {statusFilter} &times;
              </button>
            )}
          </div>
        )}

        {error && (
          <div className="notice mb-6 flex flex-wrap items-center justify-between gap-2">
            <span>{error}</span>
            {searchMode === "semantic" && (
              <button
                type="button"
                onClick={() => setSearchMode("keyword")}
                className="text-xs font-semibold underline"
              >
                Switch to keyword search
              </button>
            )}
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="h-52 rounded-xl border border-[#ebebeb] dark:border-[#242424] bg-white dark:bg-[#0a0a0a] animate-pulse"
              />
            ))}
          </div>
        ) : bookmarks.length === 0 ? (
          <EmptyState
            hasFilters={hasFilters}
            searchMode={searchMode}
            onAddClick={() => {
              setEditingBookmark(null);
              setIsModalOpen(true);
            }}
          />
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {bookmarks.map((bookmark, i) => (
                <BookmarkCard
                  key={bookmark._id}
                  bookmark={bookmark}
                  index={i}
                  onEdit={(bm) => {
                    setEditingBookmark(bm);
                    setIsModalOpen(true);
                  }}
                  onDelete={(bm) => setDeletingBookmark(bm)}
                  onViewDetails={(bm) => setSelectedDetailsId(bm._id)}
                  onTogglePin={handleTogglePin}
                  onOpenBookmark={(id) => recordBookmarkAccess(id).catch(() => {})}
                  onRespondTag={handleRespondTag}
                  onRespondFolder={handleRespondFolder}
                />
              ))}
            </div>
            {!isSemanticActive && (
              <Pagination
                page={pagination.page}
                pages={pagination.pages}
                total={pagination.total}
                onPageChange={setPage}
              />
            )}
          </>
        )}
      </main>

      <BookmarkModal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingBookmark(null);
        }}
        onSave={handleSave}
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
        onRecommendationSaved={() => {
          fetchBookmarks();
          fetchFolders();
        }}
      />

      <ManageFoldersModal
        isOpen={isManageFoldersOpen}
        onClose={() => setIsManageFoldersOpen(false)}
        folders={folderRecords}
        onDelete={handleDeleteFolder}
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
