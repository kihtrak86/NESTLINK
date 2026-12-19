const mongoose = require("mongoose");
const Folder = require("../models/Folder");
const Bookmark = require("../models/Bookmark");

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

// @desc  Get all folders for the logged-in user (with bookmark counts)
// @route GET /api/folders
const getFolders = async (req, res) => {
  try {
    const [folders, counts] = await Promise.all([
      Folder.find({ user: req.user._id }).sort({ name: 1 }).lean(),
      Bookmark.aggregate([
        { $match: { user: req.user._id } },
        { $group: { _id: "$folder", count: { $sum: 1 } } },
      ]),
    ]);

    const countMap = new Map(counts.map((c) => [c._id, c.count]));
    const enriched = folders.map((folder) => ({
      ...folder,
      bookmarkCount: countMap.get(folder.name) || 0,
    }));

    res.status(200).json(enriched);
  } catch (error) {
    res.status(500).json({ message: "Failed to fetch folders" });
  }
};

// @desc  Create a new folder
// @route POST /api/folders
const createFolder = async (req, res) => {
  try {
    const { name, description = "" } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ message: "Folder name is required" });
    }

    const folder = await Folder.create({
      name: name.trim(),
      description: typeof description === "string" ? description.trim().slice(0, 300) : "",
      user: req.user._id,
    });
    res.status(201).json(folder);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ message: "A folder with this name already exists" });
    }
    if (error.name === "ValidationError") {
      const messages = Object.values(error.errors).map((e) => e.message);
      return res.status(400).json({ message: messages.join(", ") });
    }
    res.status(500).json({ message: "Failed to create folder" });
  }
};

// @desc  Update a folder name or description (syncs bookmark folder references on rename)
// @route PUT /api/folders/:id
const updateFolder = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid folder ID" });
    }

    const folder = await Folder.findOne({ _id: req.params.id, user: req.user._id });
    if (!folder) {
      return res.status(404).json({ message: "Folder not found" });
    }

    const previousName = folder.name;
    const { name, description } = req.body || {};

    if (name !== undefined) {
      const trimmed = String(name).trim();
      if (!trimmed) {
        return res.status(400).json({ message: "Folder name cannot be empty" });
      }
      folder.name = trimmed;
    }

    if (description !== undefined) {
      folder.description = typeof description === "string" ? description.trim().slice(0, 300) : "";
    }

    const updated = await folder.save();
    if (updated.name !== previousName) {
      await Bookmark.updateMany(
        { user: req.user._id, folder: previousName },
        { $set: { folder: updated.name } }
      );
    }

    res.status(200).json(updated);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ message: "A folder with this name already exists" });
    }
    if (error.name === "ValidationError") {
      const messages = Object.values(error.errors).map((e) => e.message);
      return res.status(400).json({ message: messages.join(", ") });
    }
    res.status(500).json({ message: "Failed to update folder" });
  }
};

// @desc  Delete a folder (bookmarks inside are moved to "Uncategorized")
// @route DELETE /api/folders/:id
const deleteFolder = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: "Invalid folder ID" });
    }

    const folder = await Folder.findOne({ _id: req.params.id, user: req.user._id });
    if (!folder) {
      return res.status(404).json({ message: "Folder not found" });
    }

    await Bookmark.updateMany(
      { user: req.user._id, folder: folder.name },
      { folder: "Uncategorized" }
    );
    await folder.deleteOne();

    res.status(200).json({ message: "Folder deleted", id: req.params.id });
  } catch (error) {
    res.status(500).json({ message: "Failed to delete folder" });
  }
};

module.exports = { getFolders, createFolder, updateFolder, deleteFolder };
