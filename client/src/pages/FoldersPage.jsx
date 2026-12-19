import { useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import Navbar from "../components/Navbar";
import ConfirmDeleteModal from "../components/ConfirmDeleteModal";
import { colorFor } from "../utils/colors";
import { getFolders, createFolder, updateFolder, deleteFolder } from "../services/api";

export default function FoldersPage() {
  const navigate = useNavigate();
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState("");
  const [editName, setEditName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const loadFolders = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const data = await getFolders();
      setFolders(data || []);
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load folders.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadFolders();
  }, [loadFolders]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newName.trim() || creating) return;
    try {
      setCreating(true);
      setError("");
      await createFolder(newName.trim(), newDesc.trim());
      setNewName("");
      setNewDesc("");
      await loadFolders();
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to create folder.");
    } finally {
      setCreating(false);
    }
  };

  const handleSaveRename = async (folderId) => {
    if (!editName.trim()) return;
    try {
      setError("");
      await updateFolder(folderId, { name: editName.trim() });
      setEditingId("");
      await loadFolders();
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to rename folder.");
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      await deleteFolder(deleteTarget._id);
      setDeleteTarget(null);
      await loadFolders();
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to delete folder.");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen">
      <Navbar />

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-10">
        <div className="mb-8">
          <h1 className="text-3xl sm:text-4xl font-semibold tracking-[-0.04em]">Folders</h1>
          <p className="text-sm text-[#666] dark:text-[#a1a1a1] mt-2">
            Organize bookmarks into collections. Renaming a folder automatically updates all bookmarks inside it.
          </p>
        </div>

        {/* Create Folder Bar */}
        <form
          onSubmit={handleCreate}
          className="surface p-4 sm:p-5 mb-8 flex flex-col sm:flex-row gap-3 items-stretch sm:items-end"
        >
          <div className="flex-1">
            <label className="field-label">Folder name</label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Frontend Engineering"
              className="field"
              required
            />
          </div>
          <div className="flex-1">
            <label className="field-label">Description (optional)</label>
            <input
              type="text"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Guides, docs, and performance articles"
              className="field"
            />
          </div>
          <button type="submit" disabled={creating || !newName.trim()} className="btn-primary btn-md">
            {creating ? "Creating..." : "Create folder"}
          </button>
        </form>

        {error && <div className="notice mb-6">{error}</div>}

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-32 rounded-xl border border-[#ebebeb] dark:border-[#242424] bg-white dark:bg-[#0a0a0a] animate-pulse"
              />
            ))}
          </div>
        ) : folders.length === 0 ? (
          <div className="surface p-10 text-center">
            <p className="text-sm text-[#666] dark:text-[#a1a1a1]">
              No custom folders yet. Create your first folder above.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {folders.map((folder) => {
              const isEditing = editingId === folder._id;
              return (
                <div key={folder._id} className="surface p-5 flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                        style={{ backgroundColor: colorFor(folder.name) }}
                      />
                      <span className="chip text-[11px] ml-auto">
                        {folder.bookmarkCount ?? 0} bookmark
                        {(folder.bookmarkCount ?? 0) === 1 ? "" : "s"}
                      </span>
                    </div>

                    {isEditing ? (
                      <div className="mt-3 flex items-center gap-1.5">
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="field h-8 text-xs"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveRename(folder._id)}
                          className="btn-primary btn-sm"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId("")}
                          className="btn-secondary btn-sm"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          navigate(`/bookmarks?folder=${encodeURIComponent(folder.name)}`)
                        }
                        className="text-left mt-3 block group"
                      >
                        <h2 className="font-semibold text-base group-hover:text-[#0070f3] dark:group-hover:text-[#52a8ff]">
                          {folder.name}
                        </h2>
                        {folder.description && (
                          <p className="text-xs text-[#666] dark:text-[#a1a1a1] mt-1 line-clamp-2">
                            {folder.description}
                          </p>
                        )}
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2 pt-3 border-t border-[#ebebeb] dark:border-[#242424]">
                    <button
                      type="button"
                      onClick={() =>
                        navigate(`/bookmarks?folder=${encodeURIComponent(folder.name)}`)
                      }
                      className="btn-secondary btn-sm flex-1"
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(folder._id);
                        setEditName(folder.name);
                      }}
                      className="btn-ghost btn-sm"
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(folder)}
                      className="btn-danger btn-sm"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      <ConfirmDeleteModal
        isOpen={Boolean(deleteTarget)}
        title={`Delete "${deleteTarget?.name || ""}"?`}
        description='Bookmarks inside this folder will move to "Uncategorized", not be deleted.'
        busy={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
