const mongoose = require("mongoose");

const websiteCatalogSchema = new mongoose.Schema(
  {
    url: {
      type: String,
      required: [true, "Catalog URL is required"],
      trim: true,
    },
    canonicalUrl: {
      type: String,
      required: [true, "Canonical URL is required"],
      trim: true,
      unique: true,
      index: true,
    },
    domain: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    title: {
      type: String,
      required: [true, "Title is required"],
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
      default: "General",
      maxlength: 80,
      index: true,
    },
    topics: {
      type: [String],
      default: [],
      index: true,
    },
    tags: {
      type: [String],
      default: [],
    },
    qualityScore: {
      type: Number,
      default: 0.85,
      min: 0,
      max: 1,
    },
    source: {
      type: String,
      enum: ["curated", "open_web"],
      default: "curated",
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    // 384-dimensional vector from sentence-transformers/all-MiniLM-L6-v2
    embedding: {
      type: [Number],
      default: undefined,
      select: false,
    },
    embeddingModel: {
      type: String,
      default: undefined,
      select: false,
    },
    embeddingContentHash: {
      type: String,
      default: undefined,
      select: false,
    },
    embeddingUpdatedAt: {
      type: Date,
      default: undefined,
      select: false,
    },
  },
  { timestamps: true }
);

websiteCatalogSchema.index({ isActive: 1, category: 1 });

module.exports = mongoose.model("WebsiteCatalog", websiteCatalogSchema);
