const mongoose = require("mongoose");

const recommendationSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    sourceBookmark: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Bookmark",
      required: true,
      index: true,
    },
    catalogEntry: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "WebsiteCatalog",
      default: null,
    },
    url: {
      type: String,
      required: true,
      trim: true,
    },
    canonicalUrl: {
      type: String,
      required: true,
      trim: true,
    },
    domain: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    description: {
      type: String,
      trim: true,
      default: "",
      maxlength: 1000,
    },
    favicon: {
      type: String,
      trim: true,
      default: "",
      maxlength: 2048,
    },
    category: {
      type: String,
      trim: true,
      default: "",
      maxlength: 80,
    },
    topics: {
      type: [String],
      default: [],
    },
    reason: {
      type: String,
      trim: true,
      default: "",
      maxlength: 400,
    },
    similarityScore: {
      type: Number,
      default: 0,
      min: 0,
      max: 1,
    },
    metadataScore: {
      type: Number,
      default: 0,
      min: 0,
      max: 1,
    },
    finalScore: {
      type: Number,
      default: 0,
      min: 0,
      max: 1,
    },
    matchStrength: {
      type: String,
      enum: ["high", "good", "related"],
      default: "related",
    },
    verified: {
      type: Boolean,
      default: true,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ["pending", "saved", "dismissed"],
      default: "pending",
      index: true,
    },
    savedBookmarkId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Bookmark",
      default: null,
    },
    dismissedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

// Prevent duplicate recommendations of the same canonical URL for the same source bookmark
recommendationSchema.index(
  { user: 1, sourceBookmark: 1, canonicalUrl: 1 },
  { unique: true }
);
recommendationSchema.index({ user: 1, status: 1, finalScore: -1, createdAt: -1 });
recommendationSchema.index({ user: 1, canonicalUrl: 1, status: 1 });

module.exports = mongoose.model("Recommendation", recommendationSchema);
