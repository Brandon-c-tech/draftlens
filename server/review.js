import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import OpenAI from "openai";
import { recordOpenAIUsage } from "./usage.js";

const quickModel = process.env.OPENAI_QUICK_MODEL || "gpt-5.5";
const deepModel = process.env.OPENAI_DEEP_MODEL || "gpt-5.5";
const codexModel = process.env.CODEX_REVIEW_MODEL || deepModel;
const client = process.env.OPENAI_API_KEY ? new OpenAI() : null;

export const reviewResultSchema = {
  type: "object",
  additionalProperties: false,
  required: ["decision", "comments", "retireCommentIds", "reviseComments", "summary"],
  properties: {
    decision: { type: "string", enum: ["acted", "noop"] },
    summary: { type: "string" },
    retireCommentIds: { type: "array", items: { type: "string" } },
    reviseComments: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "severity", "comment", "suggestion"],
        properties: {
          id: { type: "string" },
          severity: { type: "string", enum: ["low", "medium", "high"] },
          comment: { type: "string" },
          suggestion: { type: "string" }
        }
      }
    },
    comments: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "scope",
          "headingId",
          "headingText",
          "severity",
          "category",
          "quote",
          "comment",
          "suggestion",
          "replaceWith"
        ],
        properties: {
          scope: {
            type: "string",
            enum: ["document", "section", "paragraph", "sentence", "heading"]
          },
          headingId: { type: "string" },
          headingText: { type: "string" },
          severity: { type: "string", enum: ["low", "medium", "high"] },
          category: {
            type: "string",
            enum: ["structure", "clarity", "style", "logic", "tone", "markdown"]
          },
          quote: { type: "string" },
          comment: { type: "string" },
          suggestion: { type: "string" },
          replaceWith: { type: "string" }
        }
      }
    }
  }
};

export function parseHeadings(markdown) {
  const lines = markdown.split(/\r?\n/);
  return lines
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

export function fallbackReview(markdown, headings = parseHeadings(markdown), mode = "quick", trigger = "manual") {
  const comments = [];
  const lines = markdown.split(/\r?\n/);
  const paragraphs = markdown
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  if (markdown.trim().length < 20) {
    return emptyResult("内容还很短，先不打断。");
  }

  if (headings.length === 0) {
    comments.push(makeComment(mode, {
      scope: "document",
      headingId: "document",
      headingText: "整篇文档",
      severity: "medium",
      category: "structure",
      quote: firstText(markdown),
      comment: "这篇文档还没有 Markdown 标题，右侧结构和后续深评会缺少抓手。",
      suggestion: "先补一个一级标题，再用二级标题拆出 2-4 个主要段落。",
      replaceWith: ""
    }));
  }

  const longParagraph = paragraphs.find((paragraph) => plainLength(paragraph) > 260);
  if (longParagraph) {
    comments.push(makeComment(mode, {
      scope: "paragraph",
      ...headingForText(lines, headings, longParagraph),
      severity: "medium",
      category: "clarity",
      quote: firstText(longParagraph, 90),
      comment: "这一段信息密度偏高，读者需要同时记住太多关系。",
      suggestion: "把它拆成“判断、理由、例子/行动”三小段，或者加一个列表。",
      replaceWith: ""
    }));
  }

  const vagueWords = ["一些", "很多", "东西", "事情", "其实", "就是"];
  const vagueWord = vagueWords.find((word) => markdown.includes(word));
  if (vagueWord) {
    comments.push(makeComment(mode, {
      scope: "sentence",
      headingId: headings[0]?.id || "document",
      headingText: headings[0]?.text || "整篇文档",
      severity: "low",
      category: "style",
      quote: vagueWord,
      comment: `“${vagueWord}”这类词容易让判断变虚。`,
      suggestion: "把它替换成更具体的对象、数量、场景或动作。",
      replaceWith: ""
    }));
  }

  if (trigger === "auto" && comments.length === 1 && comments[0].severity === "low") {
    return emptyResult("");
  }

  if (mode !== "quick" && headings.filter((heading) => heading.level === 1).length > 1) {
    comments.push(makeComment(mode, {
      scope: "document",
      headingId: "document",
      headingText: "整篇文档",
      severity: "medium",
      category: "markdown",
      quote: headings.filter((heading) => heading.level === 1).map((heading) => heading.text).join(" / "),
      comment: "文档里出现了多个一级标题，整体中心会显得分散。",
      suggestion: "保留一个一级标题，其余主块改成二级标题。",
      replaceWith: ""
    }));
  }

  return {
    decision: comments.length ? "acted" : "noop",
    summary: comments.length ? "已用本地规则生成基础提示。" : "暂时没有明显问题。",
    retireCommentIds: [],
    reviseComments: [],
    comments: comments.slice(0, mode === "quick" ? 3 : 6)
  };
}

export async function openAIReview({ mode, trigger = "manual", markdown, headings, comments }) {
  const normalizedHeadings = headings?.length ? headings : parseHeadings(markdown);
  if (!client) {
    return {
      ...fallbackReview(markdown, normalizedHeadings, mode, trigger),
      source: "local",
      warning: "OPENAI_API_KEY is not set."
    };
  }

  const isQuick = mode === "quick";
  const isAuto = trigger === "auto";
  const response = await client.responses.create({
    model: isQuick ? quickModel : deepModel,
    instructions: buildInstructions(mode, trigger),
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: JSON.stringify(
              {
                task: mode,
                trigger,
                markdown,
                headings: normalizedHeadings,
                existingComments: comments || [],
                availableCommentTools: {
                  create: "Add new comments by putting comment objects in comments[]. Use sparingly.",
                  update: "Revise existing comments by putting {id, severity, comment, suggestion} in reviseComments[].",
                  delete: "Delete stale comments by putting existing ids in retireCommentIds[].",
                  noop: "If no action is worth taking, return decision noop with all three arrays empty."
                }
              },
              null,
              2
            )
          }
        ]
      }
    ],
    reasoning: {
      effort: isQuick ? "low" : isAuto ? "medium" : "high"
    },
    text: {
      verbosity: isAuto || isQuick ? "low" : "medium",
      format: {
        type: "json_schema",
        name: "writing_review_result",
        strict: true,
        schema: reviewResultSchema
      }
    },
    max_output_tokens: isAuto ? (isQuick ? 700 : 1600) : isQuick ? 1800 : 4000
  });

  const parsed = JSON.parse(extractOutputText(response));
  const result = normalizeResult(parsed, mode, isQuick ? "openai:quick" : "openai:deep");
  result.cost = await recordOpenAIUsage({
    kind: mode,
    model: response.model || (isQuick ? quickModel : deepModel),
    usage: response.usage
  });
  return result;
}

export async function codexReview({ markdown, headings, comments, cwd }) {
  const schemaPath = path.join(cwd, "server", "codex-review-schema.json");
  const outFile = path.join(
    os.tmpdir(),
    `codex-writing-review-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
  );
  const prompt = [
    "你是一个中文 Markdown 写作评论 agent。请根据当前文档和已有评论决定是否操作评论状态。",
    "返回必须严格符合 JSON schema。不要输出 markdown，不要解释 schema。",
    "你可用的评论操作映射如下：comments[]=创建评论；reviseComments[]=修改已有评论；retireCommentIds[]=删除过期评论；三者为空且 decision=noop 表示不操作。",
    "这是用户手动触发的 Codex 深度审阅：请认真思考，尽量给出高价值操作；但如果当前确实不值得评论，允许 noop。",
    "",
    JSON.stringify(
      {
        markdown,
        headings: headings?.length ? headings : parseHeadings(markdown),
        existingComments: comments || [],
        trigger: "manual"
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
    cwd,
    180000
  );

  const raw = await fs.readFile(outFile, "utf8");
  await fs.rm(outFile, { force: true });
  return normalizeResult(JSON.parse(raw), "codex", "codex");
}

export function normalizeResult(result, mode, source) {
  const comments = Array.isArray(result.comments) ? result.comments : [];
  const reviseComments = Array.isArray(result.reviseComments) ? result.reviseComments : [];
  const retireCommentIds = Array.isArray(result.retireCommentIds) ? result.retireCommentIds : [];
  const normalizedComments = comments.map((comment, index) => ({
    id: `${mode}-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`,
    type: mode === "codex" ? "codex" : comment.type || mode,
    scope: comment.scope || "document",
    headingId: comment.headingId || "document",
    headingText: comment.headingText || "整篇文档",
    severity: comment.severity || "low",
    category: comment.category || "clarity",
    quote: comment.quote || "",
    comment: comment.comment || "",
    suggestion: comment.suggestion || "",
    replaceWith: comment.replaceWith || "",
    source,
    createdAt: new Date().toISOString()
  }));

  return {
    decision: !comments.length && !reviseComments.length && !retireCommentIds.length ? "noop" : "acted",
    summary: result.summary || "",
    retireCommentIds,
    reviseComments,
    comments: normalizedComments
  };
}

function buildInstructions(mode, trigger = "manual") {
  const quick = mode === "quick";
  const automatic = trigger === "auto";
  return [
    "你是一个克制、敏锐的中文 Markdown 写作评论 agent。",
    "你只评论文本本身：结构、逻辑、表达、语气、Markdown 标题和段落组织。",
    "你看到的是当前文档状态、标题结构、已有评论状态，以及可用评论工具。不要把每次调用当作重新审稿；把它当作一次增量维护评论状态的 agent step。",
    "可用工具以 JSON 字段表达：comments[]=创建评论；reviseComments[]=修改已有评论；retireCommentIds[]=删除过期评论；三者都空且 decision=noop=不操作。",
    "创建新评论前，先判断已有评论是否已经覆盖；不要重复制造同义评论。",
    "如果文档变化让已有评论失效，优先删除或修改已有评论，而不是再创建一条相似评论。",
    "每条新评论必须能落到一个标题、段落或句子。不要泛泛表扬，不要把整篇文章重写。",
    quick
      ? "这是快评：关注刚写文本里最容易立刻改的小问题。"
      : "这是深评：结合整篇结构和已有评论，关注更深的论证、取舍和表达问题。",
    automatic
      ? [
          "触发方式：自动。你必须非常克制，目标是省 token 和减少打扰。",
          "只有当出现明确、具体、当前评论未覆盖的问题时才操作。",
          quick ? "自动快评最多创建 1 条新评论。" : "自动深评最多创建 2 条新评论。",
          "如果只是轻微措辞、不确定、已有评论足够、文本太短、或没有新增高价值动作，返回 decision=noop，summary 为空字符串，三个数组为空。"
        ].join("\n")
      : [
          "触发方式：用户手动。请认真审阅并尽量给出高价值评论操作。",
          quick ? "手动快评最多创建 3 条新评论。" : "手动深评最多创建 8 条新评论。",
          "即便是手动触发，也不要硬凑。如果当前确实没有值得评论的内容，可以返回 noop，并在 summary 里简短说明。"
        ].join("\n"),
    "评论语言使用简洁中文。decision 必须与操作一致：有任一创建/修改/删除则 acted，否则 noop。"
  ].join("\n");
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

function extractOutputText(response) {
  if (response.output_text) return response.output_text;
  const chunks = [];
  for (const item of response.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && content.text) chunks.push(content.text);
    }
  }
  return chunks.join("");
}

function makeComment(mode, fields) {
  return {
    id: `${mode}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type: mode === "codex" ? "codex" : mode,
    source: "local",
    createdAt: new Date().toISOString(),
    ...fields
  };
}

function emptyResult(summary) {
  return { decision: "noop", summary, retireCommentIds: [], reviseComments: [], comments: [] };
}

function slugify(text) {
  const slug = text
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "section";
}

function firstText(text, max = 80) {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > max ? `${compact.slice(0, max)}...` : compact;
}

function plainLength(text) {
  return text.replace(/[#>*_`\-[\]()]/g, "").trim().length;
}

function headingForText(lines, headings, text) {
  const firstLine = text.split(/\r?\n/)[0].trim();
  const lineIndex = Math.max(0, lines.findIndex((line) => line.trim() === firstLine));
  const heading = [...headings].reverse().find((item) => item.line <= lineIndex + 1);
  return {
    headingId: heading?.id || "document",
    headingText: heading?.text || "整篇文档"
  };
}
