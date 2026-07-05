const mergeWindowMs = 1600;
const nearbyEditDistance = 32;

export function createAtomicChange(before, after, now = Date.now()) {
  if (before === after) return null;

  const start = commonPrefixLength(before, after);
  const suffix = commonSuffixLength(before, after, start);
  const beforeText = before.slice(start, before.length - suffix);
  const afterText = after.slice(start, after.length - suffix);
  const type = beforeText && afterText ? "replace" : beforeText ? "delete" : "insert";
  const context = getChangeContext(after, before, start);

  return {
    id: `chg-${now}-${Math.random().toString(36).slice(2, 8)}`,
    type,
    start,
    endBefore: start + beforeText.length,
    endAfter: start + afterText.length,
    beforeText,
    afterText,
    line: context.line,
    headingText: context.headingText,
    headingLevel: context.headingLevel,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString()
  };
}

export function createPendingChange(baseDocument, currentDocument, now = Date.now()) {
  const change = createAtomicChange(baseDocument, currentDocument, now);
  if (!change) return null;
  return {
    baseDocument,
    currentDocument,
    startedAt: now,
    updatedAt: now,
    change
  };
}

export function mergePendingChange(pending, previousDocument, nextDocument, now = Date.now()) {
  const immediate = createAtomicChange(previousDocument, nextDocument, now);
  if (!immediate) return { pending, flushed: null };
  if (!pending) return { pending: createPendingChange(previousDocument, nextDocument, now), flushed: null };

  const canMerge = now - pending.updatedAt <= mergeWindowMs && areChangesNear(pending.change, immediate);
  if (!canMerge) {
    return {
      pending: createPendingChange(previousDocument, nextDocument, now),
      flushed: finalizePendingChange(pending)
    };
  }

  const merged = createAtomicChange(pending.baseDocument, nextDocument, pending.startedAt);
  if (!merged) return { pending: null, flushed: finalizePendingChange(pending) };

  return {
    pending: {
      ...pending,
      currentDocument: nextDocument,
      updatedAt: now,
      change: {
        ...merged,
        id: pending.change.id,
        createdAt: pending.change.createdAt,
        updatedAt: new Date(now).toISOString()
      }
    },
    flushed: null
  };
}

export function finalizePendingChange(pending) {
  if (!pending?.change) return null;
  const change = pending.change;
  if (!change.beforeText && !change.afterText) return null;
  return {
    ...change,
    compactLabel: getChangeLabel(change),
    preview: getChangePreview(change)
  };
}

export function groupChangesIntoCommits(changes) {
  const sorted = [...changes].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const commits = [];

  for (const change of sorted) {
    const previous = commits[commits.length - 1];
    if (!previous || shouldStartCommit(previous, change)) {
      commits.push(createCommitDraft(change));
    } else {
      previous.changes.push(change);
      previous.changeIds.push(change.id);
      previous.updatedAt = change.updatedAt || change.createdAt;
      previous.message = inferCommitMessage(previous.changes);
      previous.summary = summarizeCommit(previous.changes);
    }
  }

  return commits.map((commit, index) => ({
    ...commit,
    id: commit.id || `commit-${index + 1}`,
    message: inferCommitMessage(commit.changes),
    summary: summarizeCommit(commit.changes)
  }));
}

export function hydrateHistoryChange(change) {
  return {
    ...change,
    compactLabel: change.compactLabel || getChangeLabel(change),
    preview: change.preview || getChangePreview(change)
  };
}

export function serializeChangeText(text, max = 220) {
  const normalized = (text || "").replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  return normalized.length > max ? `${normalized.slice(0, max)}...` : normalized;
}

function commonPrefixLength(a, b) {
  const length = Math.min(a.length, b.length);
  let index = 0;
  while (index < length && a[index] === b[index]) index += 1;
  return index;
}

function commonSuffixLength(a, b, start) {
  let aIndex = a.length - 1;
  let bIndex = b.length - 1;
  let count = 0;
  while (aIndex >= start && bIndex >= start && a[aIndex] === b[bIndex]) {
    count += 1;
    aIndex -= 1;
    bIndex -= 1;
  }
  return count;
}

function areChangesNear(a, b) {
  if (!a || !b) return false;
  const aEnd = Math.max(a.endBefore, a.endAfter);
  const bEnd = Math.max(b.endBefore, b.endAfter);
  const overlaps = b.start <= aEnd + nearbyEditDistance && bEnd >= a.start - nearbyEditDistance;
  const sameLine = a.line === b.line && a.headingText === b.headingText;
  return overlaps || sameLine;
}

function getChangeContext(after, before, start) {
  const source = after || before || "";
  const beforeStart = source.slice(0, start);
  const line = beforeStart.split("\n").length;
  const lines = source.split(/\r?\n/);
  let headingText = "整篇文档";
  let headingLevel = 0;
  for (let index = 0; index < Math.min(line, lines.length); index += 1) {
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(lines[index]);
    if (heading) {
      headingText = heading[2].trim();
      headingLevel = heading[1].length;
    }
  }
  return { line, headingText, headingLevel };
}

function getChangeLabel(change) {
  if (change.type === "insert") return "新增";
  if (change.type === "delete") return "删除";
  return "修改";
}

function getChangePreview(change) {
  if (change.type === "insert") return serializeChangeText(change.afterText);
  if (change.type === "delete") return serializeChangeText(change.beforeText);
  return `${serializeChangeText(change.beforeText, 110)} -> ${serializeChangeText(change.afterText, 110)}`;
}

function createCommitDraft(change) {
  return {
    id: "",
    message: inferCommitMessage([change]),
    summary: summarizeCommit([change]),
    createdAt: change.createdAt,
    updatedAt: change.updatedAt || change.createdAt,
    changeIds: [change.id],
    changes: [change],
    source: "local"
  };
}

function shouldStartCommit(commit, change) {
  const previous = commit.changes[commit.changes.length - 1];
  const elapsed = new Date(change.createdAt).getTime() - new Date(previous.updatedAt || previous.createdAt).getTime();
  if (elapsed > 5 * 60 * 1000) return true;
  if (commit.changes.length >= 8) return true;
  if (isScopeChange(commit.changes) && isScopeChange([change])) return false;
  if (previous.headingText === change.headingText) return false;
  return elapsed > 45 * 1000;
}

function inferCommitMessage(changes) {
  if (isScopeChange(changes)) return "修改阅读对象和范围";
  const types = new Set(changes.map((change) => change.type));
  const headings = [...new Set(changes.map((change) => change.headingText).filter(Boolean))];
  const target = headings.length === 1 && headings[0] !== "整篇文档" ? headings[0] : "文档内容";
  if (types.size === 1 && types.has("insert")) return `新增${target}`;
  if (types.size === 1 && types.has("delete")) return `删除${target}`;
  return `修改${target}`;
}

function summarizeCommit(changes) {
  const count = changes.length;
  const headings = [...new Set(changes.map((change) => change.headingText).filter(Boolean))];
  const target = headings.length === 1 ? headings[0] : `${headings.length} 个位置`;
  return `${count} 处原子修改，涉及 ${target}`;
}

function isScopeChange(changes) {
  const scopeWords = ["阅读对象", "对象", "范围", "全公司", "管理层", "读者", "受众"];
  return changes.some((change) => {
    const text = `${change.beforeText || ""} ${change.afterText || ""} ${change.headingText || ""}`;
    return scopeWords.some((word) => text.includes(word));
  });
}
