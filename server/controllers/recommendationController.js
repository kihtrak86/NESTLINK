const mongoose = require("mongoose");
const Bookmark = require("../models/Bookmark");
const Recommendation = require("../models/Recommendation");
const { sanitizeBookmark } = require("./bookmarkController");
const { discoverRecommendationsForBookmark, canonicalizeUrl } = require("../services/recommendationService");
const { defaultProcessingQueue } = require("../services/bookmarkProcessingQueue");
const logger = require("../utils/logger");

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

// @desc  Get similar website recommendations for a specific bookmark
// @route GET /api/bookmarks/:id/recommendations
const getBookmarkRecommendations = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid bookmark ID" });
    }

    const bookmark = await Bookmark.findOne({
      _id: req.params.id,
      user: req.user._id,
    }).select("_id");

    if (!bookmark) {
      return res.status(404).json({ message: "Bookmark not found" });
    }

    const includeDismissed = req.query.includeDismissed === "true";
    const filter = {
      user: req.user._id,
      sourceBookmark: bookmark._id,
      ...(includeDismissed ? {} : { status: { $ne: "dismissed" } }),
    };

    const recommendations = await Recommendation.find(filter)
      .sort({ finalScore: -1, createdAt: -1 })
      .lean();

    return res.status(200).json({
      bookmarkId: bookmark._id,
      count: recommendations.length,
      recommendations,
    });
  } catch (error) {
    logger.error("recommendations.get_for_bookmark_failed", { message: error?.message });
    return res.status(500).json({ message: "Failed to fetch bookmark recommendations" });
  }
};

// @desc  Trigger on-demand similar website discovery for a specific bookmark
// @route POST /api/bookmarks/:id/recommendations/discover
const discoverBookmarkRecommendations = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid bookmark ID" });
    }

    const bookmark = await Bookmark.findOne({
      _id: req.params.id,
      user: req.user._id,
    }).select("+embedding");

    if (!bookmark) {
      return res.status(404).json({ message: "Bookmark not found" });
    }

    // Clear old pending recommendations for this bookmark before refreshing
    // (preserves 'saved' and 'dismissed' history)
    await Recommendation.deleteMany({
      user: req.user._id,
      sourceBookmark: bookmark._id,
      status: "pending",
    });

    const maxResults = Math.min(Math.max(parseInt(req.body?.limit, 10) || 5, 1), 10);
    const recommendations = await discoverRecommendationsForBookmark(bookmark, { maxResults, forceOpenWeb: true });

    return res.status(200).json({
      bookmarkId: bookmark._id,
      count: recommendations.length,
      recommendations,
    });
  } catch (error) {
    logger.error("recommendations.discover_failed", { message: error?.message });
    return res.status(500).json({ message: "Failed to discover similar websites" });
  }
};

// @desc  Get cross-library Discover feed of recommended websites for the logged-in user
//        Deduplicates identical canonical URLs across multiple source bookmarks, keeping the highest score.
// @route GET /api/recommendations
const getUserRecommendations = async (req, res) => {
  try {
    const status = req.query.status || "pending";
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 12, 1), 50);
    const skip = (page - 1) * limit;

    const query = { user: req.user._id };
    if (status !== "all") {
      query.status = status;
    }

    const rawItems = await Recommendation.find(query)
      .populate("sourceBookmark", "title url folder extractedMetadata.domain extractedMetadata.favicon")
      .sort({ finalScore: -1, createdAt: -1 })
      .limit(300)
      .lean();

    // Deduplicate by canonicalUrl (keeping highest-scoring match) so identical websites
    // triggered by different bookmarks do not clutter the Discover feed.
    const seenUrls = new Set();
    const deduplicated = [];
    for (const item of rawItems) {
      const key = item.canonicalUrl || item.url;
      if (!key || seenUrls.has(key)) continue;
      seenUrls.add(key);
      deduplicated.push(item);
    }

    const total = deduplicated.length;
    const items = deduplicated.slice(skip, skip + limit);

    return res.status(200).json({
      recommendations: items,
      pagination: {
        total,
        page,
        limit,
        pages: Math.max(Math.ceil(total / limit), 1),
      },
    });
  } catch (error) {
    logger.error("recommendations.list_failed", { message: error?.message });
    return res.status(500).json({ message: "Failed to fetch recommendations" });
  }
};

// @desc  Save a recommended website as a new bookmark (prevents duplicates & marks all matching recs saved)
// @route POST /api/recommendations/:id/save
const saveRecommendationAsBookmark = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid recommendation ID" });
    }

    const rec = await Recommendation.findOne({
      _id: req.params.id,
      user: req.user._id,
    }).populate("sourceBookmark", "folder tags");

    if (!rec) {
      return res.status(404).json({ message: "Recommendation not found" });
    }

    // Check if user already saved this canonical URL
    const existingBookmarks = await Bookmark.find({ user: req.user._id }).select("_id url").lean();
    const duplicate = existingBookmarks.find((b) => {
      try {
        return canonicalizeUrl(b.url) === rec.canonicalUrl;
      } catch {
        return false;
      }
    });

    if (duplicate) {
      await Recommendation.updateMany(
        { user: req.user._id, canonicalUrl: rec.canonicalUrl },
        { $set: { status: "saved", savedBookmarkId: duplicate._id } }
      );
      rec.status = "saved";
      rec.savedBookmarkId = duplicate._id;
      return res.status(200).json({
        message: "Website is already in your bookmarks",
        alreadySaved: true,
        recommendation: rec,
        bookmarkId: duplicate._id,
      });
    }

    const targetFolder =
      (typeof req.body?.folder === "string" && req.body.folder.trim()) ||
      rec.sourceBookmark?.folder ||
      rec.category ||
      "Personal";

    const targetTags =
      Array.isArray(req.body?.tags) && req.body.tags.length > 0
        ? req.body.tags
        : rec.topics?.slice(0, 4) || [];

    const willAutoProcess =
      process.env.AI_AUTO_PROCESS !== "false" && mongoose.connection.readyState === 1;

    const bookmark = await Bookmark.create({
      user: req.user._id,
      title: rec.title,
      description: rec.description || "",
      url: rec.url,
      folder: targetFolder,
      tags: targetTags,
      processingStatus: willAutoProcess ? "pending" : "idle",
    });

    await Recommendation.updateMany(
      { user: req.user._id, canonicalUrl: rec.canonicalUrl },
      { $set: { status: "saved", savedBookmarkId: bookmark._id } }
    );
    rec.status = "saved";
    rec.savedBookmarkId = bookmark._id;

    if (willAutoProcess) {
      defaultProcessingQueue.enqueue(bookmark._id, req.user._id);
    }

    return res.status(201).json({
      message: "Recommendation saved to bookmarks",
      alreadySaved: false,
      bookmark: sanitizeBookmark(bookmark),
      recommendation: rec,
    });
  } catch (error) {
    logger.error("recommendations.save_failed", { message: error?.message });
    return res.status(500).json({ message: "Failed to save recommendation as bookmark" });
  }
};

// @desc  Dismiss a recommendation across all source bookmarks so it will not be suggested again
// @route PATCH /api/recommendations/:id/dismiss
const dismissRecommendation = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid recommendation ID" });
    }

    const rec = await Recommendation.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id },
      { $set: { status: "dismissed", dismissedAt: new Date() } },
      { new: true }
    );

    if (!rec) {
      return res.status(404).json({ message: "Recommendation not found" });
    }

    await Recommendation.updateMany(
      { user: req.user._id, canonicalUrl: rec.canonicalUrl, status: "pending" },
      { $set: { status: "dismissed", dismissedAt: new Date() } }
    );

    return res.status(200).json({
      message: "Recommendation dismissed",
      recommendation: rec,
    });
  } catch (error) {
    logger.error("recommendations.dismiss_failed", { message: error?.message });
    return res.status(500).json({ message: "Failed to dismiss recommendation" });
  }
};

module.exports = {
  getBookmarkRecommendations,
  discoverBookmarkRecommendations,
  getUserRecommendations,
  saveRecommendationAsBookmark,
  dismissRecommendation,
};
