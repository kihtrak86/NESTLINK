import { useState } from "react";
import { Link } from "react-router-dom";

const STRENGTH_STYLES = {
  high: {
    label: "High Match",
    cls: "bg-[#30a46c]/10 text-[#18794e] dark:text-[#4cc38a] border-[#30a46c]/30",
  },
  good: {
    label: "Strong Match",
    cls: "bg-[#0070f3]/10 text-[#0070f3] dark:text-[#52a8ff] border-[#0070f3]/30",
  },
  related: {
    label: "Related",
    cls: "bg-[#8e4ec6]/10 text-[#8e4ec6] dark:text-[#bf7af0] border-[#8e4ec6]/30",
  },
};

export default function RecommendationCard({
  recommendation,
  onSave,
  onDismiss,
  showSource = false,
  compact = false,
}) {
  const [busy, setBusy] = useState("");
  const {
    _id,
    title,
    url,
    domain,
    description,
    favicon,
    category,
    topics = [],
    reason,
    matchStrength = "related",
    finalScore,
    status = "pending",
    sourceBookmark,
  } = recommendation;

  const badge = STRENGTH_STYLES[matchStrength] || STRENGTH_STYLES.related;
  const scorePct =
    typeof finalScore === "number" && Number.isFinite(finalScore)
      ? Math.max(0, Math.min(100, Math.round(finalScore * 100)))
      : null;

  const fallbackFavicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(
    domain || ""
  )}&sz=64`;

  const handleSave = async () => {
    if (!onSave || busy || status === "saved") return;
    setBusy("save");
    try {
      await onSave(_id);
    } finally {
      setBusy("");
    }
  };

  const handleDismiss = async () => {
    if (!onDismiss || busy) return;
    setBusy("dismiss");
    try {
      await onDismiss(_id);
    } finally {
      setBusy("");
    }
  };

  return (
    <article className="surface p-4 sm:p-5 flex flex-col gap-3 hover:border-[#c9c9c9] dark:hover:border-[#454545] transition-colors">
      {/* Top row: favicon, title, domain, match badge */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <img
            src={favicon || fallbackFavicon}
            alt=""
            className="w-8 h-8 p-1.5 rounded-lg mt-0.5 flex-shrink-0 bg-white border border-black/10 dark:border-white/10 object-contain"
            onError={(e) => {
              if (e.target.src !== fallbackFavicon) {
                e.target.src = fallbackFavicon;
              } else {
                e.target.style.visibility = "hidden";
              }
            }}
          />
          <div className="min-w-0">
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-[14.5px] tracking-tight hover:text-[#0070f3] dark:hover:text-[#52a8ff] line-clamp-1"
            >
              {title}
            </a>
            <div className="flex flex-wrap items-center gap-2 mt-0.5 text-xs text-[#666] dark:text-[#a1a1a1]">
              <span className="truncate">{domain}</span>
              {category && (
                <>
                  <span>&middot;</span>
                  <span className="truncate">{category}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <span
          title={scorePct !== null ? `Relevance score: ${scorePct}%` : badge.label}
          className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border whitespace-nowrap flex-shrink-0 ${badge.cls}`}
        >
          {badge.label}
        </span>
      </div>

      {/* Source bookmark attribution for cross-library Discover / Dashboard */}
      {showSource && sourceBookmark && (
        <div className="text-[11.5px] text-[#666] dark:text-[#a1a1a1] flex items-center gap-1.5 truncate">
          <span>Because you saved</span>
          <Link
            to={`/bookmarks/${sourceBookmark._id}`}
            className="font-medium text-[#171717] dark:text-[#ededed] hover:underline truncate"
          >
            {sourceBookmark.title}
          </Link>
        </div>
      )}

      {/* Grounded 1-sentence recommendation explanation */}
      {reason && (
        <p className="text-xs leading-relaxed text-[#333] dark:text-[#d4d4d4] rounded-lg bg-[#fafafa] dark:bg-[#111] border border-[#ebebeb] dark:border-[#242424] px-3 py-2">
          {reason}
        </p>
      )}

      {/* Optional description on full cards */}
      {!compact && description && (
        <p className="text-xs text-[#666] dark:text-[#a1a1a1] line-clamp-2 leading-relaxed">
          {description}
        </p>
      )}

      {/* Topics */}
      {!compact && topics.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {topics.slice(0, 4).map((topic) => (
            <span key={topic} className="chip text-[11px]">
              #{topic}
            </span>
          ))}
        </div>
      )}

      {/* Actions */}
      <div className="flex items-center gap-2 pt-3 mt-auto border-t border-[#ebebeb] dark:border-[#242424]">
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-secondary btn-sm flex-1"
        >
          Open
        </a>

        {status === "saved" ? (
          <span className="inline-flex items-center justify-center gap-1 h-8 px-3 rounded-md text-xs font-medium bg-[#30a46c]/10 text-[#18794e] dark:text-[#4cc38a] border border-[#30a46c]/30 flex-1">
            Saved
          </span>
        ) : (
          onSave && (
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={handleSave}
              className="btn-primary btn-sm flex-1"
            >
              {busy === "save" ? "Saving..." : "Save"}
            </button>
          )
        )}

        {onDismiss && status !== "saved" && (
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={handleDismiss}
            title="Dismiss recommendation"
            aria-label={`Dismiss ${title}`}
            className="btn-ghost btn-sm px-2.5 text-xs"
          >
            {busy === "dismiss" ? "..." : "Dismiss"}
          </button>
        )}
      </div>
    </article>
  );
}
