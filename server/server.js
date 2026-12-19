require("dotenv").config();

const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
const connectDB = require("./config/db");

const bookmarkRoutes = require("./routes/bookmarkRoutes");
const authRoutes = require("./routes/authRoutes");
const folderRoutes = require("./routes/folderRoutes");
const recommendationRoutes = require("./routes/recommendationRoutes");
const { defaultProcessingQueue } = require("./services/bookmarkProcessingQueue");
const logger = require("./utils/logger");

const app = express();
app.disable("x-powered-by");

// ------------------------------------
// Security Headers
// ------------------------------------
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

// ------------------------------------
// CORS Configuration
// ------------------------------------
const envOrigins = [
  process.env.CLIENT_URL,
  ...(process.env.CLIENT_URLS ? process.env.CLIENT_URLS.split(",") : []),
]
  .map((origin) => String(origin || "").trim().replace(/\/+$/, ""))
  .filter(Boolean);

const allowedOrigins = Array.from(
  new Set([
    "http://localhost:5173",
    "https://nestlink-indol.vercel.app",
    ...envOrigins,
  ])
);

app.use(
  cors({
    origin: function (origin, callback) {
      // Allow requests with no origin (curl, Postman, health checks)
      if (!origin) {
        return callback(null, true);
      }

      const normalized = origin.replace(/\/+$/, "");
      if (allowedOrigins.includes(normalized)) {
        return callback(null, true);
      }

      const corsError = new Error("Not allowed by CORS");
      corsError.statusCode = 403;
      return callback(corsError);
    },
    credentials: true,
  })
);

// Middleware (bounded JSON body size to mitigate oversized payload DoS)
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || "1mb" }));

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/folders", folderRoutes);
app.use("/api/bookmarks", bookmarkRoutes);
app.use("/api/recommendations", recommendationRoutes);

// Readiness & Health check
app.get("/api/health", (req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  const statusCode = dbReady ? 200 : 503;

  res.status(statusCode).json({
    status: dbReady ? "ok" : "degraded",
    database: dbReady ? "connected" : "disconnected",
    message: dbReady ? "NestLink API is running" : "Database connection unavailable",
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    message: "Route not found",
  });
});

// Global error handler
app.use((err, req, res, next) => {
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Invalid JSON request body" });
  }
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ message: "Request payload exceeds size limit" });
  }
  if (err?.statusCode === 403 || err?.message === "Not allowed by CORS") {
    return res.status(403).json({ message: "Origin not allowed by CORS" });
  }

  logger.error("server.unhandled_error", { message: err?.message });
  return res.status(err?.statusCode || 500).json({
    message: "Something went wrong on the server",
  });
});

// Start server only when executed directly (keeps app importable for tests)
if (require.main === module) {
  const PORT = process.env.PORT || 5000;
  let server;

  connectDB()
    .then(async () => {
      if (process.env.AI_AUTO_PROCESS !== "false") {
        await defaultProcessingQueue
          .recoverStaleJobs()
          .catch((err) =>
            logger.warn("server.stale_job_recovery_failed", { message: err?.message })
          );
      }

      server = app.listen(PORT, () => {
        console.log(`NestLink server running on port ${PORT}`);
      });
    })
    .catch((err) => {
      logger.error("server.db_connect_failed", { message: err?.message });
      process.exit(1);
    });

  const gracefulShutdown = (signal) => {
    logger.info("server.shutdown_started", { signal });
    const forceExitTimer = setTimeout(() => {
      logger.error("server.shutdown_forced_timeout", { signal });
      process.exit(1);
    }, 10_000);
    if (typeof forceExitTimer.unref === "function") {
      forceExitTimer.unref();
    }

    const closeDb = () =>
      mongoose.connection
        .close(false)
        .then(() => process.exit(0))
        .catch(() => process.exit(1));

    if (server) {
      server.close(() => {
        closeDb();
      });
    } else {
      closeDb();
    }
  };

  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => gracefulShutdown("SIGINT"));
}

module.exports = app;
