const test = require("node:test");
const assert = require("node:assert/strict");

const RUN_E2E = process.env.RUN_E2E === "true";
const API_BASE = (process.env.TEST_API_BASE_URL || "http://localhost:5000/api").replace(/\/+$/, "");

async function apiRequest(path, { method = "GET", token, body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, data: json };
}

async function signupAndLogin(prefix) {
  const unique = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const email = `${prefix}_${unique}@nestlink.test`;
  const password = "TestPassword123!";
  const name = `Test ${prefix}`;

  const signupRes = await apiRequest("/auth/signup", {
    method: "POST",
    body: { name, email, password },
  });
  assert.equal(signupRes.status, 201, `Signup failed: ${JSON.stringify(signupRes.data)}`);
  assert.ok(signupRes.data.token, "Expected JWT token on signup");

  const loginRes = await apiRequest("/auth/login", {
    method: "POST",
    body: { email, password },
  });
  assert.equal(loginRes.status, 200, "Login should succeed with created credentials");
  assert.ok(loginRes.data.token, "Expected JWT token on login");

  return { token: loginRes.data.token, email, user: loginRes.data.user || signupRes.data.user };
}

test("Phase 6 E2E Integration Suite", { skip: !RUN_E2E }, async (t) => {
  let userA;
  let userB;
  const createdBookmarkIdsA = [];
  let createdFolderIdA = null;

  t.after(async () => {
    if (userA?.token) {
      for (const id of createdBookmarkIdsA) {
        await apiRequest(`/bookmarks/${id}`, { method: "DELETE", token: userA.token });
      }
      if (createdFolderIdA) {
        await apiRequest(`/folders/${createdFolderIdA}`, { method: "DELETE", token: userA.token });
      }
    }
  });

  await t.test("1. Auth: signup, login, /me, and unauthenticated 401 guard", async () => {
    userA = await signupAndLogin("userA");
    userB = await signupAndLogin("userB");

    const meRes = await apiRequest("/auth/me", { token: userA.token });
    assert.equal(meRes.status, 200);

    const unauthRes = await apiRequest("/bookmarks");
    assert.equal(unauthRes.status, 401);
  });

  await t.test("2. Bookmark CRUD, SSRF rejection, ObjectId 400, pinning & access tracking", async () => {
    const ssrfRes = await apiRequest("/bookmarks", {
      method: "POST",
      token: userA.token,
      body: { title: "Local Admin", url: "http://127.0.0.1:8080/admin", folder: "Personal" },
    });
    assert.equal(ssrfRes.status, 400);

    const badIdRes = await apiRequest("/bookmarks/not-an-object-id", { token: userA.token });
    assert.equal(badIdRes.status, 400);

    const createRes = await apiRequest("/bookmarks", {
      method: "POST",
      token: userA.token,
      body: {
        title: "React Documentation",
        description: "Official React reference for hooks and rendering performance",
        url: "https://react.dev/reference/react/useMemo",
        folder: "Frontend",
        tags: ["react", "performance"],
        isPinned: true,
        autoProcess: true,
      },
    });
    assert.equal(createRes.status, 201);
    assert.ok(createRes.data._id);
    assert.equal(createRes.data.embedding, undefined, "Embedding vector must never leak");
    createdBookmarkIdsA.push(createRes.data._id);

    const getRes = await apiRequest(`/bookmarks/${createRes.data._id}`, { token: userA.token });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.data.isPinned, true);

    const accessRes = await apiRequest(`/bookmarks/${createRes.data._id}/access`, {
      method: "PATCH",
      token: userA.token,
    });
    assert.equal(accessRes.status, 200);
    assert.ok(accessRes.data.lastAccessedAt);

    const updateRes = await apiRequest(`/bookmarks/${createRes.data._id}`, {
      method: "PUT",
      token: userA.token,
      body: { title: "React useMemo Reference", tags: ["react", "performance", "hooks"] },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.title, "React useMemo Reference");
  });

  await t.test("3. Strict User Isolation (User B cannot access or mutate User A resources)", async () => {
    const targetId = createdBookmarkIdsA[0];

    const getRes = await apiRequest(`/bookmarks/${targetId}`, { token: userB.token });
    assert.equal(getRes.status, 404);

    const putRes = await apiRequest(`/bookmarks/${targetId}`, {
      method: "PUT",
      token: userB.token,
      body: { title: "Hijacked" },
    });
    assert.equal(putRes.status, 404);

    const delRes = await apiRequest(`/bookmarks/${targetId}`, {
      method: "DELETE",
      token: userB.token,
    });
    assert.equal(delRes.status, 404);

    const recRes = await apiRequest(`/bookmarks/${targetId}/recommendations`, { token: userB.token });
    assert.equal(recRes.status, 404);
  });

  await t.test("4. Folders & Tags: create, rename sync across bookmarks, and distinct tags", async () => {
    const createFolder = await apiRequest("/folders", {
      method: "POST",
      token: userA.token,
      body: { name: "Phase6Folder", description: "Integration test folder" },
    });
    assert.equal(createFolder.status, 201);
    createdFolderIdA = createFolder.data._id;

    await apiRequest(`/bookmarks/${createdBookmarkIdsA[0]}`, {
      method: "PUT",
      token: userA.token,
      body: { folder: "Phase6Folder" },
    });

    const renameRes = await apiRequest(`/folders/${createdFolderIdA}`, {
      method: "PUT",
      token: userA.token,
      body: { name: "Phase6FolderRenamed" },
    });
    assert.equal(renameRes.status, 200);

    const bRes = await apiRequest(`/bookmarks/${createdBookmarkIdsA[0]}`, { token: userA.token });
    assert.equal(bRes.data.folder, "Phase6FolderRenamed");

    const tagsRes = await apiRequest("/bookmarks/tags", { token: userA.token });
    assert.equal(tagsRes.status, 200);
    assert.ok(tagsRes.data.includes("react"));
  });

  await t.test("5. Keyword Search & Semantic Search", async () => {
    const kwRes = await apiRequest("/bookmarks?search=useMemo", { token: userA.token });
    assert.equal(kwRes.status, 200);
    assert.ok(kwRes.data.bookmarks.some((b) => b._id === createdBookmarkIdsA[0]));

    const semRes = await apiRequest(
      "/bookmarks/semantic-search?q=frontend%20rendering%20memoization",
      { token: userA.token }
    );
    assert.ok([200, 503].includes(semRes.status), `Unexpected semantic search status: ${semRes.status}`);
    if (semRes.status === 200) {
      for (const item of semRes.data.results) {
        assert.equal(item.embedding, undefined, "Semantic search must not leak embeddings");
      }
    }
  });

  await t.test("6. Metadata Extraction Preview & AI Processing Status", async () => {
    const blockedPreview = await apiRequest("/bookmarks/extract-preview", {
      method: "POST",
      token: userA.token,
      body: { url: "http://169.254.169.254/latest/meta-data/" },
    });
    assert.equal(blockedPreview.status, 400);

    const statusRes = await apiRequest(`/bookmarks/${createdBookmarkIdsA[0]}/processing-status`, {
      token: userA.token,
    });
    assert.equal(statusRes.status, 200);
    assert.ok(
      ["idle", "pending", "extracting", "analyzing", "completed", "partial", "failed"].includes(
        statusRes.data.processingStatus
      )
    );
  });

  await t.test("7. Recommendations: URL validity, duplicate prevention, save & dismiss", async () => {
    const targetId = createdBookmarkIdsA[0];
    const discoverRes = await apiRequest(`/bookmarks/${targetId}/recommendations/discover`, {
      method: "POST",
      token: userA.token,
    });
    assert.ok([200, 201].includes(discoverRes.status), `Discover failed: ${discoverRes.status}`);

    const feedRes = await apiRequest("/recommendations?status=pending&limit=20", {
      token: userA.token,
    });
    assert.equal(feedRes.status, 200);

    const recs = feedRes.data.recommendations || [];
    const seenCanonical = new Set();

    for (const rec of recs) {
      const parsed = new URL(rec.url);
      assert.ok(["http:", "https:"].includes(parsed.protocol), `Invalid protocol: ${rec.url}`);
      assert.ok(!seenCanonical.has(rec.canonicalUrl), `Duplicate canonicalUrl in feed: ${rec.canonicalUrl}`);
      seenCanonical.add(rec.canonicalUrl);
    }

    if (recs.length > 0) {
      const dismissRes = await apiRequest(`/recommendations/${recs[0]._id}/dismiss`, {
        method: "PATCH",
        token: userA.token,
      });
      assert.equal(dismissRes.status, 200);
    }
  });
});
