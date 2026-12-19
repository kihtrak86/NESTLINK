const express = require("express");
const router = express.Router();
const {
  signup,
  login,
  getMe,
  forgotPassword,
  resetPassword,
} = require("../controllers/authController");
const { protect } = require("../middleware/auth");
const { createRateLimiter } = require("../middleware/rateLimit");

const authLimiter = createRateLimiter({
  windowMs: parseInt(process.env.AUTH_RATE_LIMIT_WINDOW_MS || "900000", 10) || 900000,
  maxRequests: parseInt(process.env.AUTH_RATE_LIMIT_MAX_REQUESTS || "30", 10) || 30,
  keyGenerator: (req) => String(req.ip || "anonymous"),
  message: "Too many authentication attempts. Please wait a few minutes and try again.",
});

const passwordResetLimiter = createRateLimiter({
  windowMs: parseInt(process.env.AUTH_RATE_LIMIT_WINDOW_MS || "900000", 10) || 900000,
  maxRequests: parseInt(process.env.PASSWORD_RESET_MAX_REQUESTS || "10", 10) || 10,
  keyGenerator: (req) => String(req.ip || "anonymous"),
  message: "Too many password reset requests. Please try again later.",
});

router.post("/signup", authLimiter, signup);
router.post("/login", authLimiter, login);
router.post("/forgot-password", passwordResetLimiter, forgotPassword);
router.put("/reset-password/:token", passwordResetLimiter, resetPassword);
router.get("/me", protect, getMe);

module.exports = router;
