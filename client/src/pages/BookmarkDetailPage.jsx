import { useState, useEffect, useCallback } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import Navbar from "../components/Navbar";
import ProcessingStatusBadge from "../components/ProcessingStatusBadge";
import SimilarWebsitesPanel from "../components/SimilarWebsitesPanel";
import BookmarkModal from "../components/BookmarkModal";
import ConfirmDeleteModal from "../components/ConfirmDeleteModal";
import { badgeStyle, colorFor } from "../utils/colors";
import {
  getBookmarkById,
  updateBookmark,
  deleteBookmark,
  getFolders,
  recordBookmarkAccess,
  triggerBookmarkProcessing,
  regenerateBookmarkSummary,
  suggestBookmarkTags,
  respondToTagSuggestions,
  recommendBookmarkFolder,
  respondToFolderRecommendation,
  getBookmarkAiInsights,
} from "../services/api";
import {
  getDisplaySummary,
  getPendingSuggestedTags,
  isProcessingActive,
} from "../utils/aiInsightsHelpers";

function formatDateTime(dateStr) {
  if (!dateStr) return "";
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

export default function BookmarkDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [bookmark, setBookmark] = useState(null);
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyAction, setBusyAction] = useState("");
  const [actionError, setActionError] = useState("");
  const [editingTagKey, setEditingTagKey] = useState("");
  const [editedTagValue, setEditedTagValue] = useState("");
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);

  const loadBookmark = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const [bm, folderList] = await Promise.all([
        getBookmarkById(id),
        getFolders().catch(() => []),
      ]);
      setBookmark(bm);
      setFolders(folderList.map((f) => f.name));
    } catch (err) {
      setError(err?.response?.data?.message || "Bookmark not found.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadBookmark();
  }, [loadBookmark]);

  // Bounded polling while active
  useEffect(() => {
    if (!bookmark || !isProcessingActive(bookmark.processingStatus)) return undefined;
    const interval = setInterval(async () => {
      try {
        const insight = await getBookmarkAiInsights(bookmark._id);
        setBookmark((prev) =>
          prev
            ? {
                ...prev,
                processingStatus: insight.processingStatus,
                lastProcessedAt: insight.lastProcessedAt,
                extractedMetadata: insight.extractedMetadata,
                aiSummary: insight.aiSummary,
                suggestedTags: insight.suggestedTags,
                suggestedFolder: insight.suggestedFolder,
                aiProcessingError: insight.aiProcessingError,
              }
            : prev
        );
      } catch {
        // ignore transient polling error
      }
    }, 3500);
    return () => clearInterval(interval);
  }, [bookmark]);

  const runAction = async (key, fn) => {
    setBusyAction(key);
    setActionError("");
    try {
      await fn();
    } catch (err) {
      setActionError(err?.response?.data?.message || "Action failed. Please try again.");
    } finally {
      setBusyAction("");
    }
  };

  const handleTogglePin = () =>
    runAction("pin", async () => {
      const updated = await updateBookmark(bookmark._id, { isPinned: !bookmark.isPinned });
      setBookmark(updated);
    });

  const handleSaveEdit = async (payload) => {
    const updated = await updateBookmark(bookmark._id, payload);
    setBookmark(updated);
  };

  const handleConfirmDelete = async () => {
    setBusyAction("delete");
    try {
      await deleteBookmark(bookmark._id);
      navigate("/bookmarks", { replace: true });
    } catch (err) {
      setActionError(err?.response?.data?.message || "Failed to delete bookmark.");
      setIsDeleteOpen(false);
    } finally {
      setBusyAction("");
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen">
        <Navbar />
        <main className="max-w-6xl mx-auto px-4 sm:px-6 py-10">
          <div className="h-64 rounded-xl border border-[#ebebeb] dark:border-[#242424] bg-white dark:bg-[#0a0a0a] animate-pulse" />
        </main>
      </div>
    );
  }

  if (error || !bookmark) {
    return (
      <div className="min-h-screen">
        <Navbar />
        <main className="max-w-4xl mx-auto px-4 sm:px-6 py-12">
          <div className="notice mb-4">{error || "Bookmark not found."}</div>
          <Link to="/bookmarks" className="btn-secondary btn-sm">
            &larr; Back to bookmarks
          </Link>
        </main>
      </div>
    );
  }

  const meta = bookmark.extractedMetadata || {};
  const summary = getDisplaySummary(bookmark);
  const pendingTags = getPendingSuggestedTags(bookmark);
  const suggestedFolder = bookmark.suggestedFolder || {};
  const processing = isProcessingActive(bookmark.processingStatus);

  return (
    <div className="min-h-screen">
      <Navbar />

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
        {/* Breadcrumb & Top Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div className="flex items-center gap-2 text-xs text-[#666] dark:text-[#a1a1a1]">
            <Link to="/bookmarks" className="hover:text-[#171717] dark:hover:text-white">
              Bookmarks
            </Link>
            <span>/</span>
            <span className="truncate max-w-[240px]">{bookmark.title}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={bookmark.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => recordBookmarkAccess(bookmark._id).catch(() => {})}
              className="btn-primary btn-sm"
            >
              Open website
            </a>
            <button
              type="button"
              onClick={handleTogglePin}
              disabled={Boolean(busyAction)}
              className="btn-secondary btn-sm"
            >
              {bookmark.isPinned ? "Pinned" : "Pin"}
            </button>
            <button
              type="button"
              onClick={() => setIsEditOpen(true)}
              className="btn-secondary btn-sm"
            >
              Edit
            </button>
            <button
              type="button"
              onClick={() => setIsDeleteOpen(true)}
              className="btn-danger btn-sm"
            >
              Delete
            </button>
          </div>
        </div>

        {actionError && <div className="notice mb-5">{actionError}</div>}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column: Knowledge & Similar Website Discovery (8 cols) */}
          <div className="lg:col-span-8 flex flex-col gap-5">
            {/* Header Card */}
            <section className="surface p-6">
              <div className="flex flex-wrap items-center gap-2 mb-2.5">
                <span className="chip">
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: colorFor(bookmark.folder) }}
                  />
                  {bookmark.folder}
                </span>
                <ProcessingStatusBadge status={bookmark.processingStatus} showIdle showCompleted />
              </div>

              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight break-words">
                {bookmark.title}
              </h1>
              <a
                href={bookmark.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs sm:text-sm text-[#0070f3] dark:text-[#52a8ff] hover:underline break-all mt-1.5 inline-block"
              >
                {bookmark.url}
              </a>

              {bookmark.description && (
                <p className="text-sm text-[#444] dark:text-[#c7c7c7] mt-4 leading-relaxed">
                  {bookmark.description}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 mt-5 pt-4 border-t border-[#ebebeb] dark:border-[#242424]">
                <span className="text-xs text-[#666] dark:text-[#a1a1a1]">
                  {bookmark.lastProcessedAt
                    ? `Last analyzed ${formatDateTime(bookmark.lastProcessedAt)}`
                    : "Not analyzed yet"}
                </span>
                <button
                  type="button"
                  disabled={Boolean(busyAction) || processing}
                  onClick={() =>
                    runAction("reprocess", async () => {
                      await triggerBookmarkProcessing(bookmark._id, {
                        force: true,
                        bypassCache: true,
                      });
                      setBookmark((prev) => ({
                        ...prev,
                        processingStatus: "pending",
                        aiProcessingError: null,
                      }));
                    })
                  }
                  className="btn-secondary btn-sm"
                >
                  {busyAction === "reprocess" || processing ? "Processing..." : "Re-analyze page"}
                </button>
              </div>
            </section>

            {/* AI Summary */}
            <section className="rounded-xl border border-[#8e4ec6]/25 bg-[#8e4ec6]/[0.03] dark:bg-[#8e4ec6]/[0.07] p-5">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-[#8e4ec6] dark:text-[#bf7af0]">
                  AI Summary
                </h2>
                <button
                  type="button"
                  disabled={Boolean(busyAction) || processing}
                  onClick={() =>
                    runAction("summary", async () => {
                      const data = await regenerateBookmarkSummary(bookmark._id);
                      if (data?.bookmark) setBookmark(data.bookmark);
                    })
                  }
                  className="text-xs font-medium text-[#8e4ec6] dark:text-[#bf7af0] hover:underline disabled:opacity-40"
                >
                  {busyAction === "summary" ? "Regenerating..." : "Regenerate"}
                </button>
              </div>
              {summary ? (
                <p className="text-sm leading-relaxed text-[#222] dark:text-[#e5e5e5]">
                  {summary.text}
                </p>
              ) : (
                <p className="text-xs text-[#666] dark:text-[#a1a1a1]">
                  {processing
                    ? "Generating grounded summary..."
                    : "No AI summary yet. Click Regenerate or Re-analyze page."}
                </p>
              )}
            </section>

            {/* AI Tag & Folder Organization */}
            <section className="surface p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-[#666] dark:text-[#a1a1a1]">
                  AI Tag &amp; Folder Organization
                </h2>
                <div className="flex items-center gap-3">
                  {pendingTags.length > 1 && (
                    <button
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() =>
                        runAction("accept_all", async () => {
                          const data = await respondToTagSuggestions(bookmark._id, {
                            action: "accept_all",
                          });
                          if (data?.bookmark) setBookmark(data.bookmark);
                        })
                      }
                      className="text-xs font-medium text-[#30a46c] hover:underline"
                    >
                      Accept all tags
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(busyAction) || processing}
                    onClick={() =>
                      runAction("tags", async () => {
                        const data = await suggestBookmarkTags(bookmark._id);
                        if (data?.bookmark) setBookmark(data.bookmark);
                      })
                    }
                    className="text-xs font-medium text-[#0070f3] dark:text-[#52a8ff] hover:underline"
                  >
                    Refresh tags
                  </button>
                </div>
              </div>

              {pendingTags.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {pendingTags.map((item) => {
                    const key = item.normalized || item.name;
                    const isEditing = editingTagKey === key;
                    return isEditing ? (
                      <div key={key} className="inline-flex items-center gap-1">
                        <input
                          type="text"
                          value={editedTagValue}
                          onChange={(e) => setEditedTagValue(e.target.value)}
                          className="field h-7 w-32 text-xs px-2"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={() =>
                            runAction(`accept:${key}`, async () => {
                              const data = await respondToTagSuggestions(bookmark._id, {
                                action: "accept",
                                tag: item.name,
                                editedTag: editedTagValue,
                              });
                              if (data?.bookmark) setBookmark(data.bookmark);
                              setEditingTagKey("");
                            })
                          }
                          className="btn-primary h-7 px-2 text-xs"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingTagKey("")}
                          className="btn-secondary h-7 px-2 text-xs"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <span
                        key={key}
                        className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-[#8e4ec6]/45 bg-[#8e4ec6]/[0.06] px-2.5 py-1 text-xs font-medium text-[#6e2eb8] dark:text-[#d8a6ff]"
                      >
                        <span>{item.name}</span>
                        <button
                          type="button"
                          onClick={() =>
                            runAction(`accept:${key}`, async () => {
                              const data = await respondToTagSuggestions(bookmark._id, {
                                action: "accept",
                                tag: item.name,
                              });
                              if (data?.bookmark) setBookmark(data.bookmark);
                            })
                          }
                          className="hover:text-[#30a46c] font-bold"
                        >
                          +
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTagKey(key);
                            setEditedTagValue(item.name);
                          }}
                          className="hover:text-[#0070f3] text-[11px]"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            runAction(`reject:${key}`, async () => {
                              const data = await respondToTagSuggestions(bookmark._id, {
                                action: "reject",
                                tag: item.name,
                              });
                              if (data?.bookmark) setBookmark(data.bookmark);
                            })
                          }
                          className="hover:text-[#e5484d] font-bold"
                        >
                          &times;
                        </button>
                      </span>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-[#666] dark:text-[#a1a1a1]">No pending tag suggestions.</p>
              )}

              {/* Folder Recommendation */}
              <div className="pt-3 border-t border-[#ebebeb] dark:border-[#242424] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="text-xs text-[#666] dark:text-[#a1a1a1]">
                    Folder suggestion:{" "}
                  </span>
                  {suggestedFolder?.name && suggestedFolder.status !== "none" ? (
                    <>
                      <span className="text-xs font-semibold">{suggestedFolder.name}</span>
                      {suggestedFolder.reason && (
                        <p className="text-xs text-[#666] dark:text-[#a1a1a1] mt-0.5">
                          {suggestedFolder.reason}
                        </p>
                      )}
                    </>
                  ) : (
                    <span className="text-xs text-[#666] dark:text-[#a1a1a1]">None</span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {suggestedFolder?.status === "pending" && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          runAction("accept_folder", async () => {
                            const data = await respondToFolderRecommendation(bookmark._id, {
                              action: "accept",
                            });
                            if (data?.bookmark) setBookmark(data.bookmark);
                          })
                        }
                        className="btn-primary btn-sm"
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          runAction("reject_folder", async () => {
                            const data = await respondToFolderRecommendation(bookmark._id, {
                              action: "reject",
                            });
                            if (data?.bookmark) setBookmark(data.bookmark);
                          })
                        }
                        className="btn-secondary btn-sm"
                      >
                        Dismiss
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      runAction("refresh_folder", async () => {
                        const data = await recommendBookmarkFolder(bookmark._id);
                        if (data?.bookmark) setBookmark(data.bookmark);
                      })
                    }
                    className="btn-ghost btn-sm"
                  >
                    Re-check
                  </button>
                </div>
              </div>
            </section>

            {/* Similar Websites Panel */}
            <SimilarWebsitesPanel
              bookmarkId={bookmark._id}
              processingStatus={bookmark.processingStatus}
            />
          </div>

          {/* Right Column: Webpage Metadata & Confirmed Tags (4 cols) */}
          <aside className="lg:col-span-4 flex flex-col gap-5">
            <section className="surface p-5">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-[#666] dark:text-[#a1a1a1] mb-3">
                Confirmed Tags
              </h2>
              {bookmark.tags?.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {bookmark.tags.map((t, i) => (
                    <span key={i} className="chip" style={badgeStyle(t)}>
                      #{t}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[#666] dark:text-[#a1a1a1]">No confirmed tags yet.</p>
              )}
            </section>

            <section className="surface p-5">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-[#666] dark:text-[#a1a1a1] mb-3">
                Extracted Metadata
              </h2>
              {meta.ogImage && (
                <img
                  src={meta.ogImage}
                  alt={meta.ogTitle || bookmark.title}
                  className="w-full max-h-40 object-cover rounded-lg border border-[#ebebeb] dark:border-[#242424] mb-3"
                  onError={(e) => (e.target.style.display = "none")}
                />
              )}
              <dl className="flex flex-col gap-2.5 text-xs">
                <div>
                  <dt className="text-[#666] dark:text-[#a1a1a1]">Saved</dt>
                  <dd className="font-medium mt-0.5">{formatDateTime(bookmark.createdAt)}</dd>
                </div>
                {meta.domain && (
                  <div>
                    <dt className="text-[#666] dark:text-[#a1a1a1]">Domain</dt>
                    <dd className="font-medium mt-0.5">{meta.domain}</dd>
                  </div>
                )}
                {meta.author && (
                  <div>
                    <dt className="text-[#666] dark:text-[#a1a1a1]">Author</dt>
                    <dd className="font-medium mt-0.5">{meta.author}</dd>
                  </div>
                )}
                {meta.description && (
                  <div>
                    <dt className="text-[#666] dark:text-[#a1a1a1]">Page description</dt>
                    <dd className="mt-0.5 text-[#333] dark:text-[#d4d4d4] leading-relaxed">
                      {meta.description}
                    </dd>
                  </div>
                )}
              </dl>
            </section>
          </aside>
        </div>
      </main>

      <BookmarkModal
        isOpen={isEditOpen}
        onClose={() => setIsEditOpen(false)}
        onSave={handleSaveEdit}
        initialData={bookmark}
        folders={folders}
      />

      <ConfirmDeleteModal
        isOpen={isDeleteOpen}
        title="Delete bookmark?"
        description={`Remove "${bookmark.title}" permanently from your library?`}
        busy={busyAction === "delete"}
        onConfirm={handleConfirmDelete}
        onCancel={() => setIsDeleteOpen(false)}
      />
    </div>
  );
}
