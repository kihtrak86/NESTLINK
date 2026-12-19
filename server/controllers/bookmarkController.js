const mongoose = require("mongoose");
const Bookmark = require("../models/Bookmark");
const Folder = require("../models/Folder");
const { validateUrlSyntax, UrlSecurityError } = require("../utils/urlSecurity");
const {
  normalizeText,
  buildBookmarkEmbeddingText,
  computeContentHash,
  isValidEmbedding,
} = require("../utils/embeddingText");
const {
  EmbeddingServiceError,
  generateEmbedding,
  generateBookmarkEmbeddingData,
} = require("../services/embeddingService");
const { defaultProcessingQueue } = require("../services/bookmarkProcessingQueue");

const DEFAULT_VECTOR_INDEX_NAME = process.env.ATLAS_VECTOR_INDEX_NAME || "bookmark_vector_index";
const MAX_SEMANTIC_QUERY_LENGTH = 500;
const DEFAULT_SEMANTIC_LIMIT = 10;
const MAX_SEMANTIC_LIMIT = 50;

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

// Escapes special regex characters for safe keyword search
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Strips internal embedding/hash fields before returning any bookmark to the client
const sanitizeBookmark = (doc) => {
  if (!doc) return doc;
  const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  delete obj.embedding;
  delete obj.embeddingModel;
  delete obj.embeddingContentHash;
  delete obj.embeddingUpdatedAt;
  delete obj.contentHash;
  return obj;
};

// Ensures a Folder document exists for this user/name so it shows up in the folder list
const ensureFolderExists = async (userId, folderName) => {
  if (!folderName) return;
  try {
    await Folder.updateOne(
      { user: userId, name: folderName },
      { $setOnInsert: { user: userId, name: folderName } },
      { upsert: true, collation: { locale: "en", strength: 2 } }
    );
  } catch (error) {
    // Ignore duplicate key races; not critical to the bookmark save itself
  }
};

// Schedules async AI processing only when DB is connected and auto-processing is enabled
const scheduleBackgroundAiProcessing = (bookmarkId, userId, options = {}) => {
  if (
    process.env.AI_AUTO_PROCESS === "false" ||
    !bookmarkId ||
    mongoose.connection.readyState !== 1
  ) {
    return { queued: false, deduplicated: false };
  }
  return defaultProcessingQueue.enqueue(bookmarkId, userId, options);
};

// @desc  Get all bookmarks for logged-in user
//        Supports ?search= ?folder= ?tag= ?status= ?pinned= ?sort= ?page= ?limit=
// @route GET /api/bookmarks
const getBookmarks = async (req, res) => {
  try {
    const { search, folder, tag, status, pinned, sort } = req.query;
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 9, 1), 100);
    const skip = (page - 1) * limit;

    const query = { user: req.user._id };

    if (folder && folder !== "All") {
      query.folder = folder;
    }

    if (tag && tag !== "All") {
      query.tags = tag;
    }

    if (pinned === "true") {
      query.isPinned = true;
    }

    if (status && status !== "All") {
      if (status === "needs_review") {
        query.$and = [
          ...(query.$and || []),
          {
            $or: [
              { "suggestedTags.status": "pending" },
              { "suggestedFolder.status": "pending" },
            ],
          },
        ];
      } else {
        query.processingStatus = status;
      }
    }

    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      query.$and = [
        ...(query.$and || []),
        {
          $or: [
            { title: regex },
            { description: regex },
            { folder: regex },
            { tags: regex },
            { "aiSummary.text": regex },
          ],
        },
      ];
    }

    let sortSpec = { createdAt: -1 };
    if (sort === "oldest") sortSpec = { createdAt: 1 };
    else if (sort === "title_asc") sortSpec = { title: 1 };
    else if (sort === "title_desc") sortSpec = { title: -1 };
    else if (sort === "recently_accessed") sortSpec = { lastAccessedAt: -1, createdAt: -1 };
    else if (sort === "pinned_first") sortSpec = { isPinned: -1, createdAt: -1 };

    const [bookmarks, total] = await Promise.all([
      Bookmark.find(query).sort(sortSpec).skip(skip).limit(limit),
      Bookmark.countDocuments(query),
    ]);

    res.status(200).json({
      bookmarks: bookmarks.map(sanitizeBookmark),
      pagination: {
        total,
        page,
        limit,
        pages: Math.max(Math.ceil(total / limit), 1),
      },
    });
  } catch (error) {
    res.status(500).json({ message: "Failed to fetch bookmarks" });
  }
};

// @desc  Get a single user-owned bookmark by ID
// @route GET /api/bookmarks/:id
const getBookmarkById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid bookmark ID" });
    }

    const bookmark = await Bookmark.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!bookmark) {
      return res.status(404).json({ message: "Bookmark not found" });
    }

    return res.status(200).json(sanitizeBookmark(bookmark));
  } catch (error) {
    return res.status(500).json({ message: "Failed to fetch bookmark" });
  }
};

// @desc  Record that the user opened/accessed a bookmark
// @route PATCH /api/bookmarks/:id/access
const recordBookmarkAccess = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid bookmark ID" });
    }

    const bookmark = await Bookmark.findOneAndUpdate(
      { _id: req.params.id, user: req.user._id },
      { $set: { lastAccessedAt: new Date() } },
      { new: true }
    );

    if (!bookmark) {
      return res.status(404).json({ message: "Bookmark not found" });
    }

    return res.status(200).json(sanitizeBookmark(bookmark));
  } catch (error) {
    return res.status(500).json({ message: "Failed to update bookmark access timestamp" });
  }
};

// @desc  Semantic search across the logged-in user's bookmarks via MongoDB Atlas Vector Search
//        Supports ?q= ?limit= ?folder= ?tag= ?minScore=
// @route GET /api/bookmarks/semantic-search
const semanticSearchBookmarks = async (req, res) => {
  try {
    const rawQuery = typeof req.query.q === "string" ? req.query.q : "";
    const query = normalizeText(rawQuery, MAX_SEMANTIC_QUERY_LENGTH + 1);

    if (!query) {
      return res.status(400).json({
        message: "Query parameter 'q' is required and cannot be empty.",
      });
    }

    if (query.length > MAX_SEMANTIC_QUERY_LENGTH) {
      return res.status(400).json({
        message: `Query cannot exceed ${MAX_SEMANTIC_QUERY_LENGTH} characters.`,
      });
    }

    const parsedLimit = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(parsedLimit)
      ? Math.min(Math.max(parsedLimit, 1), MAX_SEMANTIC_LIMIT)
      : DEFAULT_SEMANTIC_LIMIT;

    const parsedMinScore =
      req.query.minScore !== undefined
        ? parseFloat(req.query.minScore)
        : parseFloat(process.env.SEMANTIC_MIN_SCORE || "0");
    const minScore = Number.isFinite(parsedMinScore)
      ? Math.min(Math.max(parsedMinScore, 0), 1)
      : 0;

    const folder = typeof req.query.folder === "string" ? req.query.folder.trim() : "";
    const tag = typeof req.query.tag === "string" ? req.query.tag.trim() : "";

    const userObjectId =
      req.user._id instanceof mongoose.Types.ObjectId
        ? req.user._id
        : new mongoose.Types.ObjectId(req.user._id);

    const { embedding: queryVector } = await generateEmbedding(query);

    const vectorFilter = { user: userObjectId };
    const postMatch = { user: userObjectId };
    if (folder && folder !== "All") {
      postMatch.folder = folder;
    }
    if (tag && tag !== "All") {
      postMatch.tags = tag;
    }

    const vectorLimit =
      (folder && folder !== "All") || (tag && tag !== "All")
        ? Math.min(limit * 3, 150)
        : limit;
    const numCandidates = Math.min(Math.max(vectorLimit * 10, 50), 1000);

    const pipeline = [
      {
        $vectorSearch: {
          index: process.env.ATLAS_VECTOR_INDEX_NAME || DEFAULT_VECTOR_INDEX_NAME,
          path: "embedding",
          queryVector,
          numCandidates,
          limit: vectorLimit,
          filter: vectorFilter,
        },
      },
      { $match: postMatch },
      {
        $addFields: {
          score: { $meta: "vectorSearchScore" },
        },
      },
      ...(minScore > 0 ? [{ $match: { score: { $gte: minScore } } }] : []),
      { $limit: limit },
      {
        $project: {
          embedding: 0,
          embeddingModel: 0,
          embeddingContentHash: 0,
          embeddingUpdatedAt: 0,
          contentHash: 0,
        },
      },
    ];

    const rawResults = await Bookmark.aggregate(pipeline);
    const results = rawResults.map((item) => ({
      ...sanitizeBookmark(item),
      score: typeof item.score === "number" ? Number(item.score.toFixed(4)) : 0,
    }));

    return res.status(200).json({
      query,
      results,
      count: results.length,
      limit,
    });
  } catch (error) {
    if (error instanceof EmbeddingServiceError) {
      console.error("[SemanticSearch] Embedding service error:", error.message);
      return res.status(error.statusCode).json({ message: error.publicMessage });
    }

    const msg = String(error?.message || "");
    if (
      msg.includes("$vectorSearch") ||
      msg.includes("SearchNotEnabled") ||
      msg.includes("index not found") ||
      error?.code === 40324
    ) {
      console.error("[SemanticSearch] MongoDB Atlas Vector Search error:", msg);
      return res.status(503).json({
        message:
          "AI Semantic Search requires MongoDB Atlas Vector Search to be configured. Please verify the vector index.",
      });
    }

    console.error("[SemanticSearch] Unexpected error:", msg);
    return res.status(500).json({ message: "Failed to run semantic search" });
  }
};

// @desc  Get all distinct tags for the logged-in user
// @route GET /api/bookmarks/tags
const getTags = async (req, res) => {
  try {
    const tags = await Bookmark.distinct("tags", { user: req.user._id });
    res.status(200).json(tags.filter(Boolean).sort((a, b) => a.localeCompare(b)));
  } catch (error) {
    res.status(500).json({ message: "Failed to fetch tags" });
  }
};

// @desc  Create a bookmark (validates URL/SSRF rules, generates embedding & queues async AI)
// @route POST /api/bookmarks
const createBookmark = async (req, res) => {
  try {
    const {
      title,
      description = "",
      url,
      folder,
      tags,
      isPinned = false,
      autoProcess = true,
    } = req.body;

    // Reject SSRF/localhost/malformed URLs upfront before saving or queuing
    const parsedUrl = validateUrlSyntax(url);
    const normalizedUrl = parsedUrl.toString();

    const willAutoProcess =
      autoProcess !== false &&
      process.env.AI_AUTO_PROCESS !== "false" &&
      mongoose.connection.readyState === 1;

    const bookmarkPayload = {
      title,
      description,
      url: normalizedUrl,
      folder,
      tags,
      isPinned: Boolean(isPinned),
      user: req.user._id,
      processingStatus: willAutoProcess ? "pending" : "idle",
    };

    const draftBookmark = new Bookmark(bookmarkPayload);
    await draftBookmark.validate();

    try {
      const embeddingData = await generateBookmarkEmbeddingData({
        title: draftBookmark.title,
        description: draftBookmark.description,
        url: draftBookmark.url,
        folder: draftBookmark.folder,
        tags: draftBookmark.tags,
      });
      if (embeddingData) {
        Object.assign(draftBookmark, embeddingData);
      }
    } catch (embeddingErr) {
      console.warn(
        "[CreateBookmark] Embedding generation failed; bookmark saved without embedding:",
        embeddingErr.message
      );
    }

    const bookmark = await draftBookmark.save();
    await ensureFolderExists(req.user._id, bookmark.folder);

    if (willAutoProcess) {
      scheduleBackgroundAiProcessing(bookmark._id, req.user._id);
    }

    res.status(201).json(sanitizeBookmark(bookmark));
  } catch (error) {
    if (error instanceof UrlSecurityError) {
      return res.status(error.statusCode).json({ message: error.publicMessage, code: error.code });
    }
    if (error.name === "ValidationError") {
      const messages = Object.values(error.errors).map((e) => e.message);
      return res.status(400).json({ message: messages.join(", ") });
    }
    res.status(500).json({ message: "Failed to create bookmark" });
  }
};

// @desc  Update a bookmark (regenerates embedding only when relevant content changed or missing)
// @route PUT /api/bookmarks/:id
const updateBookmark = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid bookmark ID" });
    }

    const existing = await Bookmark.findOne({
      _id: req.params.id,
      user: req.user._id,
    }).select("+embedding +embeddingContentHash");

    if (!existing) {
      return res.status(404).json({ message: "Bookmark not found" });
    }

    const { title, description, url, folder, tags, isPinned } = req.body;
    const previousUrl = existing.url;

    if (title !== undefined) existing.title = title;
    if (description !== undefined) existing.description = description;
    if (url !== undefined) {
      const parsedUrl = validateUrlSyntax(url);
      existing.url = parsedUrl.toString();
    }
    if (folder !== undefined) existing.folder = folder;
    if (tags !== undefined) existing.tags = tags;
    if (isPinned !== undefined) existing.isPinned = Boolean(isPinned);

    await existing.validate();

    const urlChanged = url !== undefined && existing.url !== previousUrl;
    if (urlChanged) {
      existing.processingStatus =
        process.env.AI_AUTO_PROCESS !== "false" && mongoose.connection.readyState === 1
          ? "pending"
          : "idle";
      existing.aiProcessingError = null;
      existing.contentHash = "";
    }

    const aiSummaryForEmbedding =
      !urlChanged && existing.aiSummary?.status === "generated" ? existing.aiSummary.text : "";

    const nextText = buildBookmarkEmbeddingText({
      title: existing.title,
      description: existing.description,
      url: existing.url,
      folder: existing.folder,
      tags: existing.tags,
      ...(aiSummaryForEmbedding ? { aiSummary: aiSummaryForEmbedding } : {}),
    });
    const nextHash = computeContentHash(nextText);
    const needsEmbedding =
      !isValidEmbedding(existing.embedding) || existing.embeddingContentHash !== nextHash;

    if (needsEmbedding) {
      try {
        const embeddingData = await generateBookmarkEmbeddingData({
          title: existing.title,
          description: existing.description,
          url: existing.url,
          folder: existing.folder,
          tags: existing.tags,
          ...(aiSummaryForEmbedding ? { aiSummary: aiSummaryForEmbedding } : {}),
        });
        if (embeddingData) {
          existing.embedding = embeddingData.embedding;
          existing.embeddingModel = embeddingData.embeddingModel;
          existing.embeddingContentHash = embeddingData.embeddingContentHash;
          existing.embeddingUpdatedAt = embeddingData.embeddingUpdatedAt;
        }
      } catch (embeddingErr) {
        console.warn(
          "[UpdateBookmark] Embedding regeneration failed; keeping bookmark update:",
          embeddingErr.message
        );
        existing.embeddingContentHash = undefined;
      }
    }

    const updated = await existing.save();
    await ensureFolderExists(req.user._id, updated.folder);

    if (urlChanged) {
      scheduleBackgroundAiProcessing(updated._id, req.user._id, { force: true });
    }

    res.status(200).json(sanitizeBookmark(updated));
  } catch (error) {
    if (error instanceof UrlSecurityError) {
      return res.status(error.statusCode).json({ message: error.publicMessage, code: error.code });
    }
    if (error.name === "ValidationError") {
      const messages = Object.values(error.errors).map((e) => e.message);
      return res.status(400).json({ message: messages.join(", ") });
    }
    res.status(500).json({ message: "Failed to update bookmark" });
  }
};

// @desc  Delete a bookmark (cancels any in-flight background job and removes stored embedding)
// @route DELETE /api/bookmarks/:id
const deleteBookmark = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid bookmark ID" });
    }

    defaultProcessingQueue.cancelBookmark(req.params.id);

    const bookmark = await Bookmark.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!bookmark) {
      return res.status(404).json({ message: "Bookmark not found" });
    }

    res.status(200).json({ message: "Bookmark deleted", id: req.params.id });
  } catch (error) {
    res.status(500).json({ message: "Failed to delete bookmark" });
  }
};

module.exports = {
  getBookmarks,
  getBookmarkById,
  recordBookmarkAccess,
  semanticSearchBookmarks,
  getTags,
  createBookmark,
  updateBookmark,
  deleteBookmark,
  sanitizeBookmark,
};
