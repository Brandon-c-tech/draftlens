import {
  Brain,
  Check,
  Copy,
  Download,
  FileDown,
  FileText,
  GitCommitHorizontal,
  Github,
  History,
  ListTree,
  Lock,
  Pencil,
  RefreshCw,
  Sparkles,
  TerminalSquare,
  Trash2,
  X
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  finalizePendingChange,
  groupChangesIntoCommits,
  hydrateHistoryChange,
  mergePendingChange,
  serializeChangeText
} from "./history.js";
import RichMarkdownEditor from "./RichMarkdownEditor.jsx";

const starterMarkdown = `# 一个新的想法

## 核心判断

先把你最想说明的一句话写在这里。

## 关键理由

- 理由一
- 理由二

## 下一步

把可以立刻行动的事项写清楚。`;

const quickDelayMs = 1400;
const deepIdleMs = 12000;
const minDeepDelta = 180;
const documentIdStorageKey = "draftlens.document.id.v1";
const historyStorageKey = "draftlens.history.changes.v1";
const githubRepoStorageKey = "draftlens.github.repo.v1";

export default function App() {
  const [documentId] = useState(() => getOrCreateDocumentId());
  const [markdown, setMarkdown] = useState(() => localStorage.getItem("writing-coach.md") || starterMarkdown);
  const [historyChanges, setHistoryChanges] = useState(() => loadHistoryChanges());
  const [comments, setComments] = useState([]);
  const [activeHeading, setActiveHeading] = useState("document");
  const [status, setStatus] = useState(null);
  const [quickState, setQuickState] = useState("idle");
  const [deepJob, setDeepJob] = useState(null);
  const [codexJob, setCodexJob] = useState(null);
  const [cost, setCost] = useState(null);
  const [autoDeep, setAutoDeep] = useState(true);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportIncludeComments, setExportIncludeComments] = useState(false);
  const [exportState, setExportState] = useState("idle");
  const [exportError, setExportError] = useState("");
  const [copyState, setCopyState] = useState("idle");
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [historyAiCommits, setHistoryAiCommits] = useState([]);
  const [historyAiState, setHistoryAiState] = useState("idle");
  const [historyAiError, setHistoryAiError] = useState("");
  const [githubDialogOpen, setGithubDialogOpen] = useState(false);
  const [githubAuth, setGithubAuth] = useState(null);
  const [githubPlan, setGithubPlan] = useState(null);
  const [githubPlanSource, setGithubPlanSource] = useState("");
  const [githubState, setGithubState] = useState("idle");
  const [githubError, setGithubError] = useState("");
  const [githubConfirm, setGithubConfirm] = useState(false);
  const [githubRepo, setGithubRepo] = useState(() => loadGithubRepo());
  const [lastDeepText, setLastDeepText] = useState("");
  const lastEditAt = useRef(Date.now());
  const lastQuickText = useRef("");
  const hasUserEdited = useRef(false);
  const pendingHistoryChange = useRef(null);
  const historyFlushTimer = useRef(null);

  const headings = useMemo(() => parseHeadings(markdown), [markdown]);
  const groupedComments = useMemo(() => groupComments(comments, headings), [comments, headings]);
  const metrics = useMemo(() => getMetrics(markdown), [markdown]);
  const historyCommits = useMemo(() => groupChangesIntoCommits(historyChanges), [historyChanges]);
  const visibleHistoryCommits = useMemo(
    () => materializeAiCommits(historyAiCommits, historyChanges) || historyCommits,
    [historyAiCommits, historyChanges, historyCommits]
  );

  useEffect(() => {
    localStorage.setItem("writing-coach.md", markdown);
    lastEditAt.current = Date.now();
  }, [markdown]);

  useEffect(() => {
    localStorage.setItem(historyStorageKey, JSON.stringify(historyChanges.slice(-300)));
  }, [historyChanges]);

  useEffect(() => {
    fetch("/api/status")
      .then((response) => response.json())
      .then((nextStatus) => {
        setStatus(nextStatus);
        setCost(nextStatus.cost || null);
      })
      .catch(() => setStatus({ openai: false, codex: false }));
  }, []);

  useEffect(() => {
    if (!hasUserEdited.current) return;
    if (markdown.trim().length < 20 || markdown === lastQuickText.current) return;
    const timer = window.setTimeout(() => {
      runQuickReview("auto");
    }, quickDelayMs);
    return () => window.clearTimeout(timer);
  }, [markdown]);

  useEffect(() => {
    if (!autoDeep) return;
    const timer = window.setInterval(() => {
      if (!hasUserEdited.current) return;
      const idleFor = Date.now() - lastEditAt.current;
      const changedEnough = Math.abs(markdown.length - lastDeepText.length) > minDeepDelta;
      const noRunningJob = !deepJob || ["done", "error"].includes(deepJob.status);
      if (idleFor > deepIdleMs && changedEnough && noRunningJob && markdown.trim().length > 80) {
        startDeepReview("auto");
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [autoDeep, markdown, lastDeepText, deepJob]);

  useEffect(() => {
    if (!deepJob || ["done", "error"].includes(deepJob.status)) return;
    const timer = window.setInterval(async () => {
      const next = await fetchJob(deepJob.id);
      setDeepJob(next);
      if (next.status === "done" && next.result) {
        applyReviewResult(next.result, "deep");
        updateCostFromResult(next.result);
        setLastDeepText(markdown);
      }
    }, 1600);
    return () => window.clearInterval(timer);
  }, [deepJob, markdown]);

  useEffect(() => {
    if (!codexJob || ["done", "error"].includes(codexJob.status)) return;
    const timer = window.setInterval(async () => {
      const next = await fetchJob(codexJob.id);
      setCodexJob(next);
      if (next.status === "done" && next.result) {
        applyReviewResult(next.result, "codex");
        updateCostFromResult(next.result);
      }
    }, 2200);
    return () => window.clearInterval(timer);
  }, [codexJob]);

  useEffect(() => {
    if (copyState !== "copied") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 1400);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  useEffect(() => {
    return () => {
      if (historyFlushTimer.current) window.clearTimeout(historyFlushTimer.current);
    };
  }, []);

  async function runQuickReview(trigger = "manual") {
    lastQuickText.current = markdown;
    setQuickState("running");
    const result = await postJson("/api/review/quick", { trigger, markdown, headings, comments });
    applyReviewResult(result, "quick");
    updateCostFromResult(result);
    setQuickState(result.warning ? "fallback" : "idle");
  }

  function handleMarkdownChange(nextMarkdown) {
    hasUserEdited.current = true;
    recordHistoryChange(markdown, nextMarkdown);
    setMarkdown(nextMarkdown);
  }

  async function startDeepReview(trigger = "manual") {
    const job = await postJson("/api/review/deep", { trigger, markdown, headings, comments });
    setDeepJob(job);
  }

  async function startCodexReview() {
    const job = await postJson("/api/review/codex", { trigger: "manual", markdown, headings, comments });
    setCodexJob(job);
  }

  function applyReviewResult(result, mode) {
    setComments((current) => {
      const retireIds = new Set(result.retireCommentIds || []);
      const revisions = new Map((result.reviseComments || []).map((item) => [item.id, item]));
      const preserved = current
        .filter((comment) => !retireIds.has(comment.id))
        .map((comment) => {
          const revision = revisions.get(comment.id);
          return revision ? { ...comment, ...revision, updatedAt: new Date().toISOString() } : comment;
        });

      const incoming = (result.comments || []).filter((comment) => comment.comment || comment.suggestion);
      const seen = new Set(preserved.map(commentKey));
      const fresh = incoming.filter((comment) => {
        const key = commentKey(comment);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      return [...fresh, ...preserved].slice(0, 40);
    });
  }

  function removeComment(id) {
    setComments((current) => current.filter((comment) => comment.id !== id));
  }

  function clearResolved(type) {
    setComments((current) => current.filter((comment) => comment.type !== type));
  }

  async function refreshCost() {
    try {
      setCost(await fetchJson("/api/cost"));
    } catch {
      // Cost display is helpful but should never block writing.
    }
  }

  function updateCostFromResult(result) {
    if (result?.cost?.summary) {
      setCost(result.cost.summary);
    } else {
      refreshCost();
    }
  }

  async function copyFullText() {
    try {
      await writeClipboardText(markdown);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
      window.setTimeout(() => setCopyState("idle"), 1800);
    }
  }

  function recordHistoryChange(previousMarkdown, nextMarkdown) {
    const now = Date.now();
    const result = mergePendingChange(pendingHistoryChange.current, previousMarkdown, nextMarkdown, now);
    pendingHistoryChange.current = result.pending;
    if (result.flushed) appendHistoryChange(result.flushed);
    scheduleHistoryFlush();
  }

  function scheduleHistoryFlush() {
    if (historyFlushTimer.current) window.clearTimeout(historyFlushTimer.current);
    historyFlushTimer.current = window.setTimeout(() => flushHistoryChange(), 1600);
  }

  function flushHistoryChange() {
    if (historyFlushTimer.current) {
      window.clearTimeout(historyFlushTimer.current);
      historyFlushTimer.current = null;
    }
    const finalized = finalizePendingChange(pendingHistoryChange.current);
    pendingHistoryChange.current = null;
    if (finalized) appendHistoryChange(finalized);
    return finalized;
  }

  function appendHistoryChange(change) {
    setHistoryAiCommits([]);
    setHistoryChanges((current) => [...current, change].slice(-300));
  }

  function openHistoryDialog() {
    flushHistoryChange();
    setHistoryDialogOpen(true);
  }

  function clearHistory() {
    pendingHistoryChange.current = null;
    if (historyFlushTimer.current) window.clearTimeout(historyFlushTimer.current);
    historyFlushTimer.current = null;
    setHistoryAiCommits([]);
    setHistoryAiError("");
    setHistoryChanges([]);
  }

  async function analyzeHistoryCommits() {
    const finalized = flushHistoryChange();
    const changesForAnalysis = finalized ? [...historyChanges, finalized] : historyChanges;
    const localCommitsForAnalysis = groupChangesIntoCommits(changesForAnalysis);
    setHistoryAiState("running");
    setHistoryAiError("");
    try {
      const result = await postJson("/api/history/commits", {
        markdown,
        changes: changesForAnalysis,
        localCommits: localCommitsForAnalysis
      });
      setHistoryAiCommits(result.commits || []);
      updateCostFromResult(result);
      if (result.warning) setHistoryAiError(result.warning);
    } catch (error) {
      setHistoryAiError(error.message || "AI 聚合失败");
    } finally {
      setHistoryAiState("idle");
    }
  }

  async function openGithubDialog() {
    flushHistoryChange();
    setGithubDialogOpen(true);
    setGithubError("");
    setGithubState("checking");
    try {
      setGithubAuth(await fetchJson("/api/github/status"));
    } catch (error) {
      setGithubAuth({ available: false, authenticated: false, error: error.message });
    } finally {
      setGithubState("idle");
    }
  }

  async function generateGithubPlan() {
    const changesForSync = flushHistoryForRequest();
    setGithubState("planning");
    setGithubError("");
    try {
      const result = await postJson("/api/github/plan", githubPayload(changesForSync));
      setGithubPlan(result.plan || null);
      setGithubPlanSource(result.source || "");
      setGithubError(result.warning || "");
    } catch (error) {
      setGithubError(error.message || "生成 GitHub repo 计划失败");
    } finally {
      setGithubState("idle");
    }
  }

  async function syncGithubRepo() {
    if (!githubPlan) return;
    const changesForSync = flushHistoryForRequest();
    setGithubState("syncing");
    setGithubError("");
    try {
      const result = await postJson("/api/github/sync", {
        ...githubPayload(changesForSync),
        plan: githubPlan,
        confirmed: githubConfirm
      });
      setGithubRepo(result.repo || null);
      if (result.repo) localStorage.setItem(githubRepoStorageKey, JSON.stringify(result.repo));
      setGithubError(result.status === "unchanged" ? "GitHub repo 已是最新，没有新的 commit。" : "");
      setGithubConfirm(false);
    } catch (error) {
      setGithubError(error.message || "GitHub 同步失败");
    } finally {
      setGithubState("idle");
    }
  }

  function flushHistoryForRequest() {
    const finalized = flushHistoryChange();
    return finalized ? [...historyChanges, finalized] : historyChanges;
  }

  function githubPayload(changesForSync) {
    const commitsForSync =
      materializeAiCommits(historyAiCommits, changesForSync) || groupChangesIntoCommits(changesForSync);
    return {
      documentId,
      markdown,
      headings,
      comments,
      historyChanges: changesForSync,
      existingRepo: githubRepo,
      commits: commitsForSync.map((commit) => ({
        id: commit.id,
        message: commit.message,
        summary: commit.summary,
        changeIds: commit.changeIds || commit.changes?.map((change) => change.id) || [],
        source: commit.source || "local"
      }))
    };
  }

  function exportMarkdownFile() {
    const title = exportTitle(headings);
    const content = buildMarkdownExport(markdown, comments, exportIncludeComments);
    downloadBlob(new Blob([content], { type: "text/markdown;charset=utf-8" }), `${safeFilename(title)}.md`);
    setExportDialogOpen(false);
  }

  async function exportPdfFile() {
    setExportState("pdf");
    setExportError("");
    try {
      const response = await fetch("/api/export/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          markdown,
          comments,
          includeComments: exportIncludeComments,
          title: exportTitle(headings)
        })
      });
      if (!response.ok) throw new Error(await response.text());
      const blob = await response.blob();
      downloadBlob(blob, `${safeFilename(exportTitle(headings))}.pdf`);
      setExportDialogOpen(false);
    } catch (error) {
      setExportError(error.message || "PDF export failed");
    } finally {
      setExportState("idle");
    }
  }

  return (
    <>
      <main className="app-shell">
        <section className="workspace">
          <header className="topbar">
            <div>
              <div className="eyebrow">DraftLens</div>
              <h1>写作台</h1>
            </div>
            <div className="toolbar" aria-label="actions">
              <div className="mode-pill" title="Markdown 所见即所得">
                <Pencil size={16} />
                <span>实时 Markdown</span>
              </div>
              <CostPill cost={cost} openaiReady={status?.openai} />
              <IconButton
                label={copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制全文"}
                title="复制全文"
                icon={Copy}
                onClick={copyFullText}
              />
              <IconButton
                label="历史"
                title="文档历史"
                icon={History}
                onClick={openHistoryDialog}
              />
              <IconButton
                label="导出"
                title="导出"
                icon={Download}
                onClick={() => {
                  setExportError("");
                  setExportDialogOpen(true);
                }}
              />
              <IconButton
                label="GitHub"
                title="GitHub 文档库"
                icon={Github}
                onClick={openGithubDialog}
                busy={githubState === "checking" || githubState === "planning" || githubState === "syncing"}
              />
              <IconButton
                label="快评"
                title="快评"
                icon={Sparkles}
                onClick={() => runQuickReview("manual")}
                busy={quickState === "running"}
              />
              <IconButton
                label="深评"
                title="深评"
                icon={Brain}
                onClick={() => startDeepReview("manual")}
                busy={deepJob?.status === "running" || deepJob?.status === "queued"}
              />
              <IconButton
                label="Codex"
                title="Codex"
                icon={TerminalSquare}
                onClick={startCodexReview}
                busy={codexJob?.status === "running" || codexJob?.status === "queued"}
              />
              <label className="toggle" title="自动深评">
                <input type="checkbox" checked={autoDeep} onChange={(event) => setAutoDeep(event.target.checked)} />
                <span>自动深评</span>
              </label>
            </div>
          </header>

        <div className="editor-wrap">
          <RichMarkdownEditor value={markdown} onChange={handleMarkdownChange} />
        </div>

        <footer className="statusbar">
          <span>
            <FileText size={15} /> {metrics.characters} 字
          </span>
          <span>{metrics.words} tokens-ish</span>
          <span>{headings.length} 标题</span>
          <span className={status?.openai ? "ok" : "muted"}>{status?.openai ? "OpenAI ready" : "Local fallback"}</span>
          <span className={quickState === "fallback" ? "warn" : "muted"}>
            {jobLabel(deepJob, "深评")} · {jobLabel(codexJob, "Codex")}
          </span>
        </footer>
      </section>

      <aside className="sidebar">
        <section className="outline">
          <div className="panel-head">
            <h2>
              <ListTree size={16} /> 结构
            </h2>
          </div>
          <button
            className={`outline-item level-0 ${activeHeading === "document" ? "active" : ""}`}
            onClick={() => setActiveHeading("document")}
          >
            整篇文档
          </button>
          {headings.map((heading) => (
            <button
              key={heading.id}
              className={`outline-item level-${Math.min(heading.level, 4)} ${
                activeHeading === heading.id ? "active" : ""
              }`}
              onClick={() => setActiveHeading(heading.id)}
            >
              <span>{heading.text}</span>
            </button>
          ))}
        </section>

        <section className="comments">
          <div className="panel-head">
            <h2>
              <Sparkles size={16} /> 评论
            </h2>
            <div className="mini-actions">
              <button title="清除快评" onClick={() => clearResolved("quick")}>
                <Trash2 size={14} />
              </button>
              <button title="刷新快评" onClick={() => runQuickReview("manual")}>
                <RefreshCw size={14} />
              </button>
            </div>
          </div>
          <CommentList
            groups={groupedComments}
            activeHeading={activeHeading}
            onRemove={removeComment}
          />
        </section>
        </aside>
      </main>
      {exportDialogOpen ? (
        <ExportDialog
          includeComments={exportIncludeComments}
          onIncludeCommentsChange={setExportIncludeComments}
          onClose={() => setExportDialogOpen(false)}
          onExportMarkdown={exportMarkdownFile}
          onExportPdf={exportPdfFile}
          busy={exportState === "pdf"}
          error={exportError}
          commentsCount={comments.length}
        />
      ) : null}
      {historyDialogOpen ? (
        <HistoryDialog
          changes={historyChanges}
          commits={visibleHistoryCommits}
          onClose={() => setHistoryDialogOpen(false)}
          onClear={clearHistory}
          onAnalyze={analyzeHistoryCommits}
          analyzing={historyAiState === "running"}
          analyzeError={historyAiError}
          aiActive={historyAiCommits.length > 0}
        />
      ) : null}
      {githubDialogOpen ? (
        <GithubDialog
          auth={githubAuth}
          plan={githubPlan}
          planSource={githubPlanSource}
          repo={githubRepo}
          state={githubState}
          error={githubError}
          confirmed={githubConfirm}
          onConfirmedChange={setGithubConfirm}
          onClose={() => setGithubDialogOpen(false)}
          onPlan={generateGithubPlan}
          onSync={syncGithubRepo}
        />
      ) : null}
    </>
  );
}

function CommentList({ groups, activeHeading, onRemove }) {
  const visibleGroups = activeHeading === "document" ? groups : groups.filter((group) => group.id === activeHeading);

  if (visibleGroups.every((group) => group.comments.length === 0)) {
    return (
      <div className="empty-state">
        <Check size={18} />
        <span>暂无评论</span>
      </div>
    );
  }

  return (
    <div className="comment-groups">
      {visibleGroups.map((group) =>
        group.comments.length ? (
          <div className="comment-group" key={group.id}>
            <h3>{group.title}</h3>
            {group.comments.map((comment) => (
              <article className={`comment-card ${comment.type} ${comment.severity}`} key={comment.id}>
                <div className="comment-meta">
                  <span>{typeLabel(comment.type)}</span>
                  <span>{categoryLabel(comment.category)}</span>
                  <button title="删除" onClick={() => onRemove(comment.id)}>
                    <Trash2 size={14} />
                  </button>
                </div>
                {comment.quote ? <blockquote>{comment.quote}</blockquote> : null}
                <p>{comment.comment}</p>
                {comment.suggestion ? <div className="suggestion">{comment.suggestion}</div> : null}
                {comment.replaceWith ? <pre>{comment.replaceWith}</pre> : null}
              </article>
            ))}
          </div>
        ) : null
      )}
    </div>
  );
}

function IconButton({ label, title, icon: Icon, busy, onClick }) {
  return (
    <button className="icon-button" onClick={onClick} title={title} disabled={busy}>
      <Icon size={16} className={busy ? "spin" : ""} />
      <span>{label}</span>
    </button>
  );
}

function CostPill({ cost, openaiReady }) {
  const last = cost?.last?.estimatedUsd || 0;
  const today = cost?.todayEstimatedUsd || 0;
  const title = cost?.last
    ? `${cost.last.model} · ${cost.last.usage.inputTokens} in / ${cost.last.usage.outputTokens} out`
    : openaiReady
      ? "还没有 API 调用"
      : "OpenAI API 未启用";

  return (
    <div className={`cost-pill ${openaiReady ? "" : "muted-cost"}`} title={title}>
      <span>本次 {formatUsd(last)}</span>
      <span>今日 {formatUsd(today)}</span>
    </div>
  );
}

function ExportDialog({
  includeComments,
  onIncludeCommentsChange,
  onClose,
  onExportMarkdown,
  onExportPdf,
  busy,
  error,
  commentsCount
}) {
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <section
        className="export-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="导出"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="export-head">
          <h2>导出</h2>
          <button className="icon-only" title="关闭" onClick={onClose}>
            <X size={17} />
          </button>
        </header>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={includeComments}
            onChange={(event) => onIncludeCommentsChange(event.target.checked)}
          />
          <span>带 comments</span>
          <small>{commentsCount}</small>
        </label>

        <div className="export-actions">
          <button className="export-button secondary" onClick={onExportMarkdown}>
            <FileText size={17} />
            <span>.md</span>
          </button>
          <button className="export-button primary" onClick={onExportPdf} disabled={busy}>
            <FileDown size={17} className={busy ? "spin" : ""} />
            <span>PDF</span>
          </button>
        </div>

        {error ? <p className="export-error">{error}</p> : null}
      </section>
    </div>
  );
}

function HistoryDialog({ changes, commits, onClose, onClear, onAnalyze, analyzing, analyzeError, aiActive }) {
  const recentChanges = [...changes].reverse();
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <section
        className="history-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="文档历史"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="export-head">
          <div>
            <h2>文档历史</h2>
            <div className="history-counts">
              <span>{commits.length} commits</span>
              <span>{changes.length} atomic changes</span>
            </div>
          </div>
          <div className="history-head-actions">
            <button className="text-button" onClick={onAnalyze} disabled={changes.length === 0 || analyzing}>
              <Sparkles size={14} className={analyzing ? "spin" : ""} />
              {aiActive ? "重新聚合" : "AI 聚合"}
            </button>
            <button className="text-button danger" onClick={onClear} disabled={changes.length === 0}>
              清空
            </button>
            <button className="icon-only" title="关闭" onClick={onClose}>
              <X size={17} />
            </button>
          </div>
        </header>

        <div className="history-layout">
          <section className="history-section">
            <h3>
              <GitCommitHorizontal size={16} /> 聚合 commit
            </h3>
            {commits.length ? (
              <div className="history-list">
                {commits.map((commit) => (
                  <article className="history-commit" key={commit.id}>
                    <div className="history-commit-title">
                      <span>{commit.message}</span>
                      <small>{commit.changes.length}</small>
                    </div>
                    <p>{commit.summary}</p>
                    <ul>
                      {commit.changes.slice(0, 4).map((change) => (
                        <li key={change.id}>
                          {change.compactLabel || typeToChangeLabel(change.type)} · {change.headingText}
                        </li>
                      ))}
                    </ul>
                  </article>
                ))}
              </div>
            ) : (
              <div className="history-empty">暂无 commit</div>
            )}
            {analyzeError ? <p className="history-error">{analyzeError}</p> : null}
          </section>

          <section className="history-section">
            <h3>
              <History size={16} /> 原子记录
            </h3>
            {recentChanges.length ? (
              <div className="history-list">
                {recentChanges.map((change) => (
                  <article className={`history-change ${change.type}`} key={change.id}>
                    <div className="history-change-meta">
                      <span>{change.compactLabel || typeToChangeLabel(change.type)}</span>
                      <span>{change.headingText}</span>
                      <time>{formatHistoryTime(change.updatedAt || change.createdAt)}</time>
                    </div>
                    <DiffPreview change={change} />
                  </article>
                ))}
              </div>
            ) : (
              <div className="history-empty">暂无修改记录</div>
            )}
          </section>
        </div>
      </section>
    </div>
  );
}

function GithubDialog({
  auth,
  plan,
  planSource,
  repo,
  state,
  error,
  confirmed,
  onConfirmedChange,
  onClose,
  onPlan,
  onSync
}) {
  const busy = state === "checking" || state === "planning" || state === "syncing";
  const ready = Boolean(auth?.available && auth?.authenticated);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <section
        className="github-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="GitHub 文档库"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="export-head">
          <div>
            <h2>GitHub 文档库</h2>
            <div className="github-auth">
              <Lock size={14} />
              <span>{githubAuthLabel(auth, state)}</span>
            </div>
          </div>
          <button className="icon-only" title="关闭" onClick={onClose}>
            <X size={17} />
          </button>
        </header>

        <div className="github-layout">
          <section className="github-panel">
            <h3>
              <Github size={16} /> repo 计划
            </h3>
            {plan ? (
              <div className="github-plan">
                <div>
                  <span>Repo</span>
                  <strong>{plan.repoSlug}</strong>
                </div>
                <div>
                  <span>Path</span>
                  <strong>{plan.documentPath}</strong>
                </div>
                <div>
                  <span>Commit</span>
                  <strong>{plan.commitMessage}</strong>
                </div>
                <p>{plan.description}</p>
                <small>{planSource === "codex" ? "Codex 计划" : "本地计划"}</small>
              </div>
            ) : (
              <div className="history-empty compact">暂无 repo 计划</div>
            )}
            <button className="export-button secondary full-width" onClick={onPlan} disabled={busy}>
              <Sparkles size={17} className={state === "planning" ? "spin" : ""} />
              <span>{state === "planning" ? "生成中" : "生成计划"}</span>
            </button>
          </section>

          <section className="github-panel">
            <h3>
              <Lock size={16} /> private sync
            </h3>
            {repo ? (
              <a className="repo-link" href={repo.url} target="_blank" rel="noreferrer">
                {repo.fullName}
              </a>
            ) : (
              <div className="history-empty compact">还没有同步 repo</div>
            )}
            <label className="checkbox-row github-confirm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => onConfirmedChange(event.target.checked)}
              />
              <span>确认上传当前文档、历史和评论到 GitHub private repo</span>
            </label>
            <button
              className="export-button primary full-width"
              onClick={onSync}
              disabled={!ready || !plan || !confirmed || busy}
            >
              <Github size={17} className={state === "syncing" ? "spin" : ""} />
              <span>{state === "syncing" ? "同步中" : "同步 private repo"}</span>
            </button>
          </section>
        </div>

        {error ? <p className="export-error">{error}</p> : null}
      </section>
    </div>
  );
}

function DiffPreview({ change }) {
  if (change.type === "insert") {
    return <p className="diff-line added">+ {serializeChangeText(change.afterText)}</p>;
  }
  if (change.type === "delete") {
    return <p className="diff-line removed">- {serializeChangeText(change.beforeText)}</p>;
  }
  return (
    <div className="diff-replace">
      <p className="diff-line removed">- {serializeChangeText(change.beforeText)}</p>
      <p className="diff-line added">+ {serializeChangeText(change.afterText)}</p>
    </div>
  );
}

function parseHeadings(markdown) {
  return markdown
    .split(/\r?\n/)
    .map((line, index) => {
      const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (!match) return null;
      return {
        id: `h-${index + 1}-${slugify(match[2])}`,
        level: match[1].length,
        text: match[2].trim(),
        line: index + 1
      };
    })
    .filter(Boolean);
}

function groupComments(comments, headings) {
  const groups = [
    { id: "document", title: "整篇文档", comments: comments.filter((comment) => comment.headingId === "document") },
    ...headings.map((heading) => ({
      id: heading.id,
      title: heading.text,
      comments: comments.filter((comment) => comment.headingId === heading.id)
    }))
  ];

  const knownIds = new Set(groups.map((group) => group.id));
  const uncategorized = comments.filter((comment) => !knownIds.has(comment.headingId));
  if (uncategorized.length) {
    groups[0].comments.push(...uncategorized);
  }
  return groups;
}

function getMetrics(markdown) {
  const compact = markdown.replace(/\s+/g, "");
  return {
    characters: compact.length,
    words: Math.ceil(compact.length / 1.7)
  };
}

function slugify(text) {
  const slug = text
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "section";
}

function commentKey(comment) {
  return [comment.type, comment.headingId, comment.category, comment.comment, comment.suggestion].join("|");
}

function loadHistoryChanges() {
  try {
    const stored = JSON.parse(localStorage.getItem(historyStorageKey) || "[]");
    return Array.isArray(stored) ? stored.map(hydrateHistoryChange) : [];
  } catch {
    return [];
  }
}

function loadGithubRepo() {
  try {
    const stored = JSON.parse(localStorage.getItem(githubRepoStorageKey) || "null");
    return stored && typeof stored === "object" ? stored : null;
  } catch {
    return null;
  }
}

function getOrCreateDocumentId() {
  const stored = localStorage.getItem(documentIdStorageKey);
  if (stored) return stored;
  const next =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `doc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  localStorage.setItem(documentIdStorageKey, next);
  return next;
}

function materializeAiCommits(aiCommits, changes) {
  if (!aiCommits.length) return null;
  const changeMap = new Map(changes.map((change) => [change.id, change]));
  const commits = aiCommits
    .map((commit, index) => {
      const commitChanges = (commit.changeIds || []).map((id) => changeMap.get(id)).filter(Boolean);
      return {
        id: commit.id || `ai-commit-${index + 1}`,
        message: commit.message,
        summary: commit.summary,
        changeIds: commitChanges.map((change) => change.id),
        changes: commitChanges,
        createdAt: commitChanges[0]?.createdAt,
        updatedAt: commitChanges[commitChanges.length - 1]?.updatedAt,
        source: commit.source || "openai:history"
      };
    })
    .filter((commit) => commit.changes.length);
  return commits.length ? commits : null;
}

function buildMarkdownExport(markdown, comments, includeComments) {
  const body = markdown.trimEnd();
  if (!includeComments || comments.length === 0) return `${body}\n`;
  return `${body}\n\n---\n\n${formatCommentsMarkdown(comments)}\n`;
}

function formatCommentsMarkdown(comments) {
  const grouped = new Map();
  for (const comment of comments) {
    const heading = comment.headingText || "整篇文档";
    if (!grouped.has(heading)) grouped.set(heading, []);
    grouped.get(heading).push(comment);
  }

  const sections = ["## 写作评论"];
  for (const [heading, items] of grouped) {
    sections.push("", `### ${heading}`);
    for (const comment of items) {
      sections.push(
        "",
        `- **${typeLabel(comment.type)} / ${categoryLabel(comment.category)} / ${severityLabel(comment.severity)}**`
      );
      if (comment.quote) sections.push(`  - 引用：${comment.quote}`);
      if (comment.comment) sections.push(`  - 评论：${comment.comment}`);
      if (comment.suggestion) sections.push(`  - 建议：${comment.suggestion}`);
      if (comment.replaceWith) sections.push(`  - 可替换为：${comment.replaceWith}`);
    }
  }
  return sections.join("\n");
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function writeClipboardText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("Copy failed");
}

function exportTitle(headings) {
  return headings[0]?.text || "writing-export";
}

function safeFilename(name) {
  const safe = (name || "writing-export")
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return safe || "writing-export";
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

async function fetchJob(id) {
  const response = await fetch(`/api/jobs/${id}`);
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

function typeLabel(type) {
  return { quick: "快评", deep: "深评", codex: "Codex" }[type] || type;
}

function categoryLabel(category) {
  return {
    structure: "结构",
    clarity: "清晰",
    style: "表达",
    logic: "逻辑",
    tone: "语气",
    markdown: "MD"
  }[category] || category;
}

function severityLabel(severity) {
  return { low: "轻", medium: "中", high: "高" }[severity] || severity || "中";
}

function typeToChangeLabel(type) {
  return { insert: "新增", delete: "删除", replace: "修改" }[type] || "修改";
}

function formatHistoryTime(value) {
  const date = value ? new Date(value) : new Date();
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function githubAuthLabel(auth, state) {
  if (state === "checking") return "检查 gh 状态";
  if (!auth) return "未检查";
  if (!auth.available) return "gh 不可用";
  if (!auth.authenticated) return "gh 未登录";
  return `已连接 @${auth.login}`;
}

function jobLabel(job, label) {
  if (!job) return `${label} idle`;
  if (job.status === "done") return `${label} done`;
  if (job.status === "error") return `${label} error`;
  return `${label} running`;
}

function formatUsd(value) {
  const amount = Number(value) || 0;
  if (amount === 0) return "$0";
  if (amount < 0.0001) return "<$0.0001";
  if (amount < 1) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}
