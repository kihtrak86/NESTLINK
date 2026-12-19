# NestLink — AI-Powered Smart Bookmark Manager & Website Discovery Platform

NestLink is a full-stack SaaS bookmark manager and personal knowledge platform that combines **semantic vector search**, **asynchronous AI webpage understanding**, and **hybrid similar-website discovery** on a secure, user-isolated MERN + Python FastAPI architecture.

---

## Key Features

### Bookmark & Workspace Management
- **Authentication & Security:** JWT authentication, `bcrypt` password hashing, per-user sliding-window rate limiting, password recovery via Resend, HTTP security headers, and strict user-ownership isolation across all resources.
- **Full CRUD & Organization:** Create, edit, pin, filter, sort, paginate, and delete bookmarks; manage folders with atomic rename synchronization across bookmarks; track bookmark access (`lastAccessedAt`).
- **Responsive SaaS Interface:** Dedicated **Dashboard**, **Bookmarks**, **Bookmark Detail**, **Discover**, and **Folders** views with Light and Dark themes.

### Semantic Search (384-D Vector Search)
- **FastAPI + ONNX Runtime Microservice:** Runs `sentence-transformers/all-MiniLM-L6-v2` (384-dimensional embeddings) with constant-time `X-API-Key` verification and batch inference.
- **MongoDB Atlas Vector Search:** User-isolated `$vectorSearch` queries backed by a defensive post-search `$match` filter.
- **Content-Hash Deduplication:** SHA-256 content hashes ensure embeddings are regenerated only when bookmark content or AI summaries change.

### Asynchronous AI Bookmark Understanding
- **Zero-Blocking Save Workflow:** Bookmarks persist immediately (`201 Created`) while webpage extraction, summarization, tagging, folder recommendation, and discovery execute asynchronously.
- **SSRF-Hardened Extraction:** Validates URL syntax, blocks private IPv4/IPv6/link-local/cloud metadata ranges, re-validates every HTTP redirect hop, enforces response byte caps and timeouts, and uses an in-memory LRU cache.
- **Prompt-Injection Defenses:** Scraped webpage content is isolated inside `<UNTRUSTED_WEBPAGE_DATA>` delimiters with escape-tag stripping and grounded fallback handling.
- **Single-Call Gemini Analysis:** Generates a grounded summary, 3–5 normalized tags (preferring existing user tags), and a folder recommendation in one structured JSON LLM call, with boot-time stale-job recovery.

### Hybrid Similar Website Discovery
- **Two-Tier Retrieval:** Combines a curated `WebsiteCatalog` with generalized open-web discovery (LLM query synthesis, DuckDuckGo/Serper/Tavily/Brave search, SSRF verification, and spam/listicle filtering).
- **Hybrid Ranking & Grounded Explanations:** Ranks candidates using semantic similarity (`0.65`), metadata/topic overlap (`0.25`), and quality score (`0.10`) behind strict relevance gates to prevent unrelated false positives.
- **Actionable Discovery Feed:** Save recommendations directly to your library or dismiss them permanently with cross-library canonical URL deduplication.

---

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 18, Vite, Tailwind CSS, React Router, Axios (Vercel) |
| **Backend API** | Node.js, Express.js, Mongoose, JWT, bcryptjs, Resend (Render) |
| **Database** | MongoDB Atlas + MongoDB Atlas Vector Search |
| **AI & Embeddings** | Python 3.11, FastAPI, ONNX Runtime (`all-MiniLM-L6-v2`), Google Gemini API |

---

## System Architecture

### 1. Service & Request Flow
```mermaid
flowchart LR
    Client["React + Tailwind SPA (Vercel)"] -->|HTTPS + JWT| API["Node.js / Express API (Render)"]
    API -->|CRUD & $vectorSearch| DB[("MongoDB Atlas")]
    API -->|POST /embed & /embed/batch| Embed["Python FastAPI + ONNX (Render)"]
    API -->|Structured JSON| Gemini["Google Gemini API"]
    API -->|SSRF-Guarded Fetch| Web["External Webpages & Search"]
```

### 2. Asynchronous Bookmark Enrichment & Discovery Pipeline
```mermaid
sequenceDiagram
    participant U as User (Browser)
    participant API as Express API
    participant Q as BookmarkProcessingQueue
    participant DB as MongoDB Atlas
    participant AI as Gemini & FastAPI ONNX

    U->>API: POST /api/bookmarks (URL)
    API->>DB: Save bookmark (status: pending)
    API-->>U: 201 Created (Immediate response)
    API->>Q: Enqueue background job
    Q->>Q: Stage 1: SSRF-safe HTML metadata extraction
    Q->>AI: Stage 2-4: Single-call Gemini (summary, tags, folder)
    Q->>AI: Stage 5: Refresh 384-D ONNX embedding
    Q->>DB: Persist enriched insights & embedding
    Q->>DB: Stage 6: Hybrid similar-website discovery
```

---

## API Reference

| Group | Method & Endpoint | Description |
| :--- | :--- | :--- |
| **Health** | `GET /api/health` | Readiness probe (`200` connected, `503` degraded) |
| **Auth** | `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` | User registration, login, and profile |
| **Auth** | `POST /api/auth/forgot-password`, `PUT /api/auth/reset-password/:token` | Password recovery flow |
| **Bookmarks** | `GET /api/bookmarks`, `POST /api/bookmarks` | List (filter, search, sort, paginate) & create |
| **Bookmarks** | `GET /api/bookmarks/:id`, `PUT /api/bookmarks/:id`, `DELETE /api/bookmarks/:id` | Read, update, and delete bookmark |
| **Bookmarks** | `PATCH /api/bookmarks/:id/access`, `GET /api/bookmarks/tags` | Track access timestamp & list distinct tags |
| **Search** | `GET /api/bookmarks/semantic-search?q=...` | User-isolated 384-D Atlas Vector Search |
| **AI Insights** | `POST /api/bookmarks/extract-preview`, `POST /api/bookmarks/:id/process` | Pre-save metadata preview & manual re-processing |
| **AI Insights** | `GET /api/bookmarks/:id/ai-insights`, `GET /api/bookmarks/:id/processing-status` | Poll insights and background job status |
| **AI Insights** | `PATCH /api/bookmarks/:id/tags/suggestions`, `PATCH /api/bookmarks/:id/folder/recommendation` | Accept or reject AI tag and folder suggestions |
| **Discovery** | `GET /api/recommendations`, `GET /api/bookmarks/:id/recommendations` | Cross-library Discover feed & per-bookmark matches |
| **Discovery** | `POST /api/bookmarks/:id/recommendations/discover` | Trigger live open-web similar website discovery |
| **Discovery** | `POST /api/recommendations/:id/save`, `PATCH /api/recommendations/:id/dismiss` | Save recommendation as bookmark or dismiss |
| **Folders** | `GET /api/folders`, `POST /api/folders`, `PUT /api/folders/:id`, `DELETE /api/folders/:id` | Folder CRUD with atomic rename sync |

---

## Local Setup

### Prerequisites
- Node.js 18+
- Python 3.10+ (3.11 recommended)
- MongoDB Atlas cluster with Vector Search enabled

### 1. Environment Variables
Copy each `.env.example` to `.env` and populate your credentials (never commit `.env` files):
- `server/.env.example` → `server/.env`
- `client/.env.example` → `client/.env`
- `embedding-service/.env.example` → `embedding-service/.env`

### 2. Start the Python Embedding Service
```bash
cd embedding-service
python -m venv .venv
# Windows: .venv\Scripts\activate | macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

### 3. Start the Node.js Backend
```bash
cd server
npm install
npm run dev
```

### 4. Start the React Frontend
```bash
cd client
npm install
npm run dev
```

---

## Testing & Verification

| Suite | Command | Verified Result |
| :--- | :--- | :--- |
| **Backend Unit Tests** | `cd server && npm test` | 43 passed, 0 failed (1 E2E guard skipped) |
| **Backend E2E Integration** | `cd server && RUN_E2E=true npm run test:e2e` | 8 passed, 0 failed |
| **Embedding Service Tests** | `cd embedding-service && pytest -v` | 10 passed, 0 failed |
| **Frontend Production Build** | `cd client && npm run build` | Vite production bundle verified |

---

## Benchmarks & Evaluation

Reproducible benchmark scripts are located in `server/benchmarks/` (`npm run bench:system` and `npm run bench:quality`).

### System Latency (Local Run)
| Operation | p50 (ms) | p95 (ms) | p99 (ms) | Errors |
| :--- | ---: | ---: | ---: | ---: |
| `GET /api/health` | 6.36 | 10.67 | 14.40 | 0 |
| `POST /embed` (single, ONNX) | 54.46 | 61.23 | 66.51 | 0 |
| `POST /embed/batch` (8 texts) | 309.08 | 390.23 | 390.23 | 0 |
| `POST /embed/batch` (32 texts) | 264.72 | 1117.34 | 1117.34 | 0 |
| `GET /api/bookmarks` | 216.54 | 500.44 | 548.15 | 0 |
| `GET /api/bookmarks/:id/recommendations` | 306.69 | 435.30 | 521.88 | 0 |
| Semantic Search (`$vectorSearch`) | 630.30 | 777.77 | 942.11 | 0 |

### Recommendation Quality (`groundTruthDataset.json`)
- **Precision@3:** `0.875` (87.5%) | **Precision@5:** `0.8187` (81.9%)
- **Recall@3:** `0.5313` (53.1%) | **Recall@5:** `0.5979` (59.8%)
- **Coverage:** `1.0` (100%) | **URL Validity Rate:** `1.0` (100%)
- **Duplicate Rate:** `0` | **Negative-Control False-Positive Rate:** `0`

*Limitations:* System latency was measured locally over a limited iteration count against a remote MongoDB Atlas cluster; recommendation quality was evaluated against a small curated sanity dataset (8 in-domain + 2 negative-control bookmarks).

---

## Deployment

### Frontend (Vercel)
- **Root Directory:** `client`
- **Build Command:** `npm run build` | **Output Directory:** `dist`
- **SPA Routing:** Configured in `client/vercel.json`
- **Environment Variable:** `VITE_API_URL=https://<your-render-backend>.onrender.com/api`

### Backend API (Render — Node Web Service)
- **Root Directory:** `server`
- **Build Command:** `npm install` | **Start Command:** `npm start`
- **Health Check Path:** `/api/health`
- **Environment Variables:** `NODE_ENV=production`, `MONGO_URI`, `JWT_SECRET`, `CLIENT_URL`, `CLIENT_URLS`, `GEMINI_API_KEY`, `EMBEDDING_SERVICE_URL`, `EMBEDDING_API_KEY`, `RESEND_API_KEY`

### Embedding Service (Render — Docker Web Service)
- **Root Directory:** `embedding-service`
- **Dockerfile:** `embedding-service/Dockerfile` (pre-downloads ONNX weights at build time and binds `$PORT` dynamically)
- **Health Check Path:** `/health`
- **Environment Variable:** `EMBEDDING_API_KEY` (matching backend)

### MongoDB Atlas
- Create the Atlas Vector Search index (`bookmark_vector_index`) on `bookmarks` with `embedding` (`384` dimensions, `cosine` similarity) and `user` (`filter`).

---

## Known Limitations
- **In-Process Background Queue:** `BookmarkProcessingQueue` runs in-memory inside the Node.js process with boot-time `recoverStaleJobs()` recovery from MongoDB; horizontal multi-instance scaling would require a shared broker (e.g., Redis/BullMQ).
- **Keyword Search:** Uses escaped MongoDB `$regex` queries across 5 fields; suitable for personal libraries, while large multi-thousand-bookmark libraries would benefit from MongoDB Atlas Search.
- **DNS Rebinding Window:** `validateExternalUrl` resolves DNS prior to `fetch()`; strict zero-TOCTOU compliance would require socket-level IP pinning.
- **Bot-Protected Sites:** Sites behind strict WAF/Cloudflare rules may return HTTP 403 during extraction; NestLink fails fast without retrying 4xx responses and degrades gracefully to URL/title-based AI insights.
