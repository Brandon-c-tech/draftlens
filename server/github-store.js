import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { safeFilename } from "./export.js";
import { parseHeadings } from "./review.js";

const repoRootDir = ".draftlens-github";
const codexModel = process.env.CODEX_REVIEW_MODEL || process.env.OPENAI_DEEP_MODEL || "gpt-5.5";

export async function githubStatus({ cwd }) {
  const gh = await commandStatus("gh", ["--version"], cwd);
  if (!gh.ok) {
    return { available: false, authenticated: false, error: gh.error };
  }

  const auth = await commandStatus("gh", ["auth", "status", "-h", "github.com"], cwd);
  if (!auth.ok) {
    return { available: true, authenticated: false, error: auth.error };
  }

  const login = await commandStatus("gh", ["api", "user", "--jq", ".login"], cwd);
  return {
    available: true,
    authenticated: login.ok,
    login: login.ok ? login.stdout.trim() : "",
    error: login.ok ? "" : login.error
  };
}

export async function planGithubDocument(payload) {
  const fallback = fallbackPlan(payload);
  try {
    return {
      source: "codex",
      plan: normalizePlan(await codexPlan(payload, fallback), payload)
    };
  } catch (error) {
    return {
      source: "local",
      plan: fallback,
      warning: `Codex plan failed: ${error.message}`
    };
  }
}

export async function syncGithubDocument(payload, { cwd }) {
  if (!payload.confirmed) {
    throw new Error("GitHub sync requires explicit confirmation.");
  }
  const markdown = typeof payload.markdown === "string" ? payload.markdown : "";
  if (!markdown.trim()) throw new Error("Cannot sync an empty document.");

  const status = await githubStatus({ cwd });
  if (!status.available) throw new Error("GitHub CLI is not installed or not available in PATH.");
  if (!status.authenticated) throw new Error("GitHub CLI is not authenticated. Run `gh auth login` first.");

  const plan = normalizePlan(payload.plan || fallbackPlan(payload), payload);
  const repoSlug = sanitizeRepoSlug(plan.repoSlug, payload.documentId);
  const owner = status.login;
  const fullName = `${owner}/${repoSlug}`;
  const localBase = path.join(cwd, repoRootDir, "repos");
  const localPath = path.join(localBase, repoSlug);
  const existing = await repoExists(fullName, cwd);

  await fs.mkdir(localBase, { recursive: true });
  const hasLocalGit = await pathExists(path.join(localPath, ".git"));

  if (!hasLocalGit && existing) {
    await runProcess("gh", ["repo", "clone", fullName, localPath], "", cwd, 120000);
  } else {
    await fs.mkdir(localPath, { recursive: true });
  }

  if (!(await pathExists(path.join(localPath, ".git")))) {
    await runProcess("git", ["init", "-b", "main"], "", localPath, 30000);
  }

  if (existing) {
    await ensureRemote(localPath, fullName);
    await pullMain(localPath);
  }

  await writeDocumentRepo(localPath, {
    ...payload,
    markdown,
    plan,
    fullName,
    owner,
    repoSlug
  });

  await runProcess("git", ["add", "README.md", plan.documentPath, ".draftlens"], "", localPath, 30000);
  const statusOutput = await runProcess("git", ["status", "--porcelain"], "", localPath, 30000);
  if (!statusOutput.trim()) {
    return {
      source: "github",
      status: "unchanged",
      repo: { owner, name: repoSlug, fullName, url: `https://github.com/${fullName}`, localPath },
      commit: null
    };
  }

  await ensureGitIdentity(localPath);
  await runProcess("git", ["commit", "-m", commitMessage(plan.commitMessage)], "", localPath, 60000);

  if (!existing) {
    await runProcess(
      "gh",
      [
        "repo",
        "create",
        fullName,
        "--private",
        "--description",
        truncate(plan.description, 320),
        "--source",
        localPath,
        "--remote",
        "origin",
        "--push"
      ],
      "",
      cwd,
      120000
    );
  } else {
    await runProcess("git", ["push", "-u", "origin", "main"], "", localPath, 120000);
  }

  const commit = (await runProcess("git", ["rev-parse", "--short", "HEAD"], "", localPath, 30000)).trim();
  return {
    source: "github",
    status: "synced",
    repo: { owner, name: repoSlug, fullName, url: `https://github.com/${fullName}`, localPath },
    commit
  };
}

async function codexPlan(payload, fallback) {
  const schemaPath = path.join(payload.cwd, "server", "github-plan-schema.json");
  const outFile = path.join(
    os.tmpdir(),
    `draftlens-github-plan-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
  );
  const prompt = [
    "你是 DraftLens 的文档库规划 agent。",
    "用户希望把当前 Markdown 文档同步到一个 GitHub private repo，把 GitHub 当作文档数据库。",
    "请只规划 repo 结构和 commit 意图，不要执行 git，不要声称已经创建仓库。",
    "repoSlug 必须是 GitHub repo name 兼容的小写 ASCII，建议包含文档主题和短 documentId。",
    "documentPath 建议是 document.md，或 docs/<safe-name>.md。不要使用空格和中文路径。",
    "README 只描述这个文档 repo 的用途和当前文档摘要，不要暴露你无法确认的私人信息。",
    "commitMessage 要短，像 git commit message。",
    "",
    JSON.stringify(
      {
        fallback,
        documentId: payload.documentId,
        existingRepo: payload.existingRepo || null,
        markdown: payload.markdown,
        headings: payload.headings?.length ? payload.headings : parseHeadings(payload.markdown || ""),
        comments: payload.comments || [],
        historyChanges: (payload.historyChanges || []).slice(-80),
        commits: (payload.commits || []).slice(-20)
      },
      null,
      2
    )
  ].join("\n");

  await runProcess(
    "codex",
    [
      "exec",
      "--skip-git-repo-check",
      "--ephemeral",
      "--sandbox",
      "read-only",
      "--model",
      codexModel,
      "--output-schema",
      schemaPath,
      "--output-last-message",
      outFile,
      "-"
    ],
    prompt,
    payload.cwd,
    180000
  );

  const raw = await fs.readFile(outFile, "utf8");
  await fs.rm(outFile, { force: true });
  return JSON.parse(raw);
}

async function writeDocumentRepo(localPath, payload) {
  const documentPath = payload.plan.documentPath;
  const metadataDir = path.join(localPath, ".draftlens");
  await fs.mkdir(path.dirname(path.join(localPath, documentPath)), { recursive: true });
  await fs.mkdir(metadataDir, { recursive: true });

  await fs.writeFile(path.join(localPath, "README.md"), normalizeReadme(payload.plan), "utf8");
  await fs.writeFile(path.join(localPath, documentPath), `${payload.markdown.trimEnd()}\n`, "utf8");
  await fs.writeFile(
    path.join(metadataDir, "metadata.json"),
    `${JSON.stringify(buildMetadata(payload), null, 2)}\n`,
    "utf8"
  );
  await fs.writeFile(
    path.join(metadataDir, "history.json"),
    `${JSON.stringify(payload.historyChanges || [], null, 2)}\n`,
    "utf8"
  );
  await fs.writeFile(
    path.join(metadataDir, "comments.json"),
    `${JSON.stringify(payload.comments || [], null, 2)}\n`,
    "utf8"
  );
}

function buildMetadata(payload) {
  return {
    app: "DraftLens",
    documentId: payload.documentId || "",
    title: payload.plan.title,
    repo: payload.fullName,
    documentPath: payload.plan.documentPath,
    syncedAt: new Date().toISOString(),
    headings: payload.headings || parseHeadings(payload.markdown || ""),
    commits: payload.commits || [],
    planMetadata: payload.plan.metadata || {}
  };
}

function fallbackPlan(payload) {
  const markdown = typeof payload.markdown === "string" ? payload.markdown : "";
  const headings = payload.headings?.length ? payload.headings : parseHeadings(markdown);
  const title = headings[0]?.text || firstLine(markdown) || "DraftLens document";
  const id = shortId(payload.documentId || markdown || title);
  const titleSlug = asciiSlug(title);
  const repoSlug = sanitizeRepoSlug(
    payload.existingRepo?.name || (titleSlug ? `draftlens-${titleSlug}-${id}` : `draftlens-doc-${id}`),
    payload.documentId
  );
  const documentPath = "document.md";

  return {
    title,
    repoSlug,
    description: truncate(`DraftLens private document repo: ${title}`, 320),
    documentPath,
    readme: [
      `# ${title}`,
      "",
      "This is a private DraftLens document repository.",
      "",
      `- Document: \`${documentPath}\``,
      "- Structured metadata: `.draftlens/`",
      "- Intended storage: private GitHub repo"
    ].join("\n"),
    commitMessage: payload.commits?.[0]?.message || "Sync DraftLens document",
    metadata: {
      summary: firstLine(markdown, 180) || title,
      tags: [],
      privacyNote: "Private document repo generated locally by DraftLens."
    }
  };
}

function normalizePlan(plan, payload) {
  const fallback = fallbackPlan(payload);
  const title = cleanText(plan.title) || fallback.title;
  const documentPath = safeDocumentPath(plan.documentPath || fallback.documentPath);
  return {
    title,
    repoSlug: sanitizeRepoSlug(payload.existingRepo?.name || plan.repoSlug || fallback.repoSlug, payload.documentId),
    description: truncate(cleanText(plan.description) || fallback.description, 320),
    documentPath,
    readme: cleanText(plan.readme) || fallback.readme,
    commitMessage: commitMessage(plan.commitMessage || fallback.commitMessage),
    metadata: {
      summary: cleanText(plan.metadata?.summary) || fallback.metadata.summary,
      tags: Array.isArray(plan.metadata?.tags) ? plan.metadata.tags.map(cleanText).filter(Boolean).slice(0, 8) : [],
      privacyNote: cleanText(plan.metadata?.privacyNote) || fallback.metadata.privacyNote
    }
  };
}

function normalizeReadme(plan) {
  return `${plan.readme.trimEnd()}\n`;
}

async function repoExists(fullName, cwd) {
  const result = await commandStatus("gh", ["repo", "view", fullName, "--json", "name"], cwd);
  return result.ok;
}

async function ensureRemote(localPath, fullName) {
  const remoteUrl = `https://github.com/${fullName}.git`;
  const current = await commandStatus("git", ["remote", "get-url", "origin"], localPath);
  if (!current.ok) {
    await runProcess("git", ["remote", "add", "origin", remoteUrl], "", localPath, 30000);
    return;
  }
  if (!current.stdout.trim().includes(fullName)) {
    await runProcess("git", ["remote", "set-url", "origin", remoteUrl], "", localPath, 30000);
  }
}

async function pullMain(localPath) {
  await commandStatus("git", ["pull", "--ff-only", "origin", "main"], localPath);
}

async function ensureGitIdentity(localPath) {
  const name = await commandStatus("git", ["config", "user.name"], localPath);
  if (!name.ok || !name.stdout.trim()) {
    await runProcess("git", ["config", "user.name", "DraftLens"], "", localPath, 30000);
  }
  const email = await commandStatus("git", ["config", "user.email"], localPath);
  if (!email.ok || !email.stdout.trim()) {
    await runProcess("git", ["config", "user.email", "draftlens@local"], "", localPath, 30000);
  }
}

function safeDocumentPath(value) {
  const normalized = String(value || "document.md")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\.\./g, "")
    .trim();
  if (!normalized || !normalized.endsWith(".md")) return "document.md";
  return normalized
    .split("/")
    .map((part) => safeFilename(part).replace(/\s+/g, "-") || "document")
    .join("/");
}

function sanitizeRepoSlug(value, seed = "") {
  const cleaned = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 92);
  const fallback = `draftlens-doc-${shortId(seed || value || Date.now())}`;
  return /^[a-z0-9][a-z0-9._-]{1,90}[a-z0-9]$/.test(cleaned) ? cleaned : fallback;
}

function asciiSlug(value) {
  return String(value || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 46);
}

function commitMessage(value) {
  const message = cleanText(value).split(/\r?\n/)[0] || "Sync DraftLens document";
  return truncate(message, 72);
}

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function firstLine(value, max = 90) {
  const line = String(value || "")
    .split(/\r?\n/)
    .map((item) => item.replace(/^#+\s*/, "").trim())
    .find(Boolean);
  return line ? truncate(line, max) : "";
}

function shortId(value) {
  return crypto.createHash("sha1").update(String(value)).digest("hex").slice(0, 8);
}

function truncate(value, max) {
  const text = String(value || "").trim();
  return text.length > max ? text.slice(0, max) : text;
}

async function pathExists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function commandStatus(command, args, cwd) {
  try {
    const stdout = await runProcess(command, args, "", cwd, 30000);
    return { ok: true, stdout, error: "" };
  } catch (error) {
    return { ok: false, stdout: "", error: error.message };
  }
}

function runProcess(command, args, stdin, cwd, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(new Error(`${command} exited with ${code}\n${stderr || stdout}`));
      }
    });
    child.stdin.end(stdin);
  });
}
