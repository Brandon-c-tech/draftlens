import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  codexReview,
  fallbackReview,
  normalizeResult,
  openAIReview,
  parseHeadings
} from "./review.js";
import { createPdfBuffer, safeFilename } from "./export.js";
import { githubStatus, planGithubDocument, syncGithubDocument } from "./github-store.js";
import { analyzeHistoryCommits } from "./history.js";
import { getCostSummary } from "./usage.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const app = express();
const port = Number(process.env.PORT || 8787);
const jobs = new Map();

app.use(express.json({ limit: "4mb" }));

app.get("/api/status", async (_request, response) => {
  response.json({
    openai: Boolean(process.env.OPENAI_API_KEY),
    codex: true,
    quickModel: process.env.OPENAI_QUICK_MODEL || "gpt-5.5",
    deepModel: process.env.OPENAI_DEEP_MODEL || "gpt-5.5",
    codexModel: process.env.CODEX_REVIEW_MODEL || process.env.OPENAI_DEEP_MODEL || "gpt-5.5",
    cost: await getCostSummary()
  });
});

app.get("/api/cost", async (_request, response) => {
  response.json(await getCostSummary());
});

app.get("/api/github/status", async (_request, response) => {
  response.json(await githubStatus({ cwd: rootDir }));
});

app.post("/api/export/pdf", async (request, response) => {
  const payload = normalizeExportPayload(request.body);
  try {
    const buffer = await createPdfBuffer(payload);
    response.setHeader("Content-Type", "application/pdf");
    const filename = safeFilename(payload.title || "writing-export");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="writing-export.pdf"; filename*=UTF-8''${encodeURIComponent(`${filename}.pdf`)}`
    );
    response.send(buffer);
  } catch (error) {
    response.status(500).json({ error: error.message });
  }
});

app.post("/api/history/commits", async (request, response) => {
  try {
    response.json(await analyzeHistoryCommits(normalizeHistoryPayload(request.body)));
  } catch (error) {
    response.status(500).json({ error: error.message });
  }
});

app.post("/api/github/plan", async (request, response) => {
  try {
    response.json(await planGithubDocument(normalizeGithubPayload(request.body)));
  } catch (error) {
    response.status(500).json({ error: error.message });
  }
});

app.post("/api/github/sync", async (request, response) => {
  try {
    response.json(await syncGithubDocument(normalizeGithubPayload(request.body), { cwd: rootDir }));
  } catch (error) {
    response.status(500).json({ error: error.message });
  }
});

app.post("/api/review/quick", async (request, response) => {
  const payload = normalizePayload(request.body);
  try {
    const result = await withFallback(() => openAIReview({ mode: "quick", ...payload }), payload, "quick");
    response.json(result);
  } catch (error) {
    response.status(500).json({ error: error.message });
  }
});

app.post("/api/review/deep", (request, response) => {
  const payload = normalizePayload(request.body);
  const job = createJob("deep");
  response.json(job);
  runJob(job.id, async () => {
    return withFallback(() => openAIReview({ mode: "deep", ...payload }), payload, "deep");
  });
});

app.post("/api/review/codex", (request, response) => {
  const payload = normalizePayload(request.body);
  const job = createJob("codex");
  response.json(job);
  runJob(job.id, async () => {
    try {
      return await codexReview({ ...payload, cwd: rootDir });
    } catch (error) {
      return {
        ...normalizeResult(fallbackReview(payload.markdown, payload.headings, "codex", payload.trigger), "codex", "local"),
        warning: `Codex review failed: ${error.message}`
      };
    }
  });
});

app.get("/api/jobs/:jobId", (request, response) => {
  const job = jobs.get(request.params.jobId);
  if (!job) {
    response.status(404).json({ error: "Job not found" });
    return;
  }
  response.json(job);
});

const distDir = path.join(rootDir, "dist");
app.use(express.static(distDir));
app.get(/.*/, (_request, response) => {
  response.sendFile(path.join(distDir, "index.html"));
});

app.listen(port, "127.0.0.1", () => {
  console.log(`DraftLens API running on http://127.0.0.1:${port}`);
});

function normalizePayload(body = {}) {
  const markdown = typeof body.markdown === "string" ? body.markdown : "";
  return {
    markdown,
    headings: Array.isArray(body.headings) && body.headings.length ? body.headings : parseHeadings(markdown),
    comments: Array.isArray(body.comments) ? body.comments : [],
    trigger: body.trigger === "auto" ? "auto" : "manual"
  };
}

function normalizeExportPayload(body = {}) {
  const markdown = typeof body.markdown === "string" ? body.markdown : "";
  return {
    markdown,
    comments: Array.isArray(body.comments) ? body.comments : [],
    includeComments: Boolean(body.includeComments),
    title: typeof body.title === "string" ? body.title : "writing-export"
  };
}

function normalizeHistoryPayload(body = {}) {
  return {
    markdown: typeof body.markdown === "string" ? body.markdown : "",
    changes: Array.isArray(body.changes) ? body.changes.slice(-80) : [],
    localCommits: Array.isArray(body.localCommits) ? body.localCommits.slice(-20) : []
  };
}

function normalizeGithubPayload(body = {}) {
  const markdown = typeof body.markdown === "string" ? body.markdown : "";
  return {
    cwd: rootDir,
    markdown,
    documentId: typeof body.documentId === "string" ? body.documentId : "",
    headings: Array.isArray(body.headings) && body.headings.length ? body.headings : parseHeadings(markdown),
    comments: Array.isArray(body.comments) ? body.comments : [],
    historyChanges: Array.isArray(body.historyChanges) ? body.historyChanges.slice(-300) : [],
    commits: Array.isArray(body.commits) ? body.commits.slice(-50) : [],
    existingRepo: body.existingRepo && typeof body.existingRepo === "object" ? body.existingRepo : null,
    plan: body.plan && typeof body.plan === "object" ? body.plan : null,
    confirmed: Boolean(body.confirmed)
  };
}

async function withFallback(task, payload, mode) {
  try {
    return await task();
  } catch (error) {
    return {
      ...fallbackReview(payload.markdown, payload.headings, mode, payload.trigger),
      source: "local",
      warning: error.message
    };
  }
}

function createJob(type) {
  const id = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const job = {
    id,
    type,
    status: "queued",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    result: null,
    error: null
  };
  jobs.set(id, job);
  return job;
}

async function runJob(id, task) {
  const job = jobs.get(id);
  if (!job) return;
  job.status = "running";
  job.updatedAt = new Date().toISOString();
  try {
    job.result = await task();
    job.status = "done";
  } catch (error) {
    job.error = error.message;
    job.status = "error";
  } finally {
    job.updatedAt = new Date().toISOString();
    jobs.set(id, job);
  }
}
