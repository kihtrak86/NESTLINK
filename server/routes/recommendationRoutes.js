const express = require("express");
const router = express.Router();
const {
  getUserRecommendations,
  saveRecommendationAsBookmark,
  dismissRecommendation,
} = require("../controllers/recommendationController");
const { protect } = require("../middleware/auth");

router.use(protect);

router.get("/", getUserRecommendations);
router.post("/:id/save", saveRecommendationAsBookmark);
router.patch("/:id/dismiss", dismissRecommendation);

module.exports = router;
