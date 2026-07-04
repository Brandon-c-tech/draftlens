import {
  Brain,
  Check,
  FileText,
  ListTree,
  Pencil,
  RefreshCw,
  Sparkles,
  TerminalSquare,
  Trash2
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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

export default function App() {
  const [markdown, setMarkdown] = useState(() => localStorage.getItem("writing-coach.md") || starterMarkdown);
  const [comments, setComments] = useState([]);
  const [activeHeading, setActiveHeading] = useState("document");
  const [status, setStatus] = useState(null);
  const [quickState, setQuickState] = useState("idle");
  const [deepJob, setDeepJob] = useState(null);
  const [codexJob, setCodexJob] = useState(null);
  const [cost, setCost] = useState(null);
  const [autoDeep, setAutoDeep] = useState(true);
  const [lastDeepText, setLastDeepText] = useState("");
  const lastEditAt = useRef(Date.now());
  const lastQuickText = useRef("");
  const hasUserEdited = useRef(false);

  const headings = useMemo(() => parseHeadings(markdown), [markdown]);
  const groupedComments = useMemo(() => groupComments(comments, headings), [comments, headings]);
  const metrics = useMemo(() => getMetrics(markdown), [markdown]);

  useEffect(() => {
    localStorage.setItem("writing-coach.md", markdown);
    lastEditAt.current = Date.now();
  }, [markdown]);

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

  return (
    <main className="app-shell">
      <section className="workspace">
        <header className="topbar">
          <div>
            <div className="eyebrow">Markdown Writing Coach</div>
            <h1>写作台</h1>
          </div>
          <div className="toolbar" aria-label="actions">
            <div className="mode-pill" title="Markdown 所见即所得">
              <Pencil size={16} />
              <span>实时 Markdown</span>
            </div>
            <CostPill cost={cost} openaiReady={status?.openai} />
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
