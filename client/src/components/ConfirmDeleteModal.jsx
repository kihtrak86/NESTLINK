export default function ConfirmDeleteModal({
  isOpen,
  title = "Delete item?",
  description = "This action cannot be undone.",
  confirmLabel = "Delete",
  busy = false,
  onConfirm,
  onCancel,
}) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm px-4 animate-fade-in"
      onClick={onCancel}
    >
      <div
        className="surface bg-white dark:bg-[#0a0a0a] w-full max-w-sm p-6 shadow-pop dark:shadow-none animate-scale-in"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-delete-title"
      >
        <h3 id="confirm-delete-title" className="text-lg font-semibold tracking-tight">
          {title}
        </h3>
        <p className="text-sm text-[#666] dark:text-[#a1a1a1] mt-2 leading-relaxed">
          {description}
        </p>

        <div className="flex items-center justify-end gap-2.5 mt-6">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="btn-secondary btn-sm h-9 px-4"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="btn btn-sm h-9 px-4 bg-[#e5484d] text-white hover:bg-[#cd2b31]"
          >
            {busy ? "Deleting..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
