import OpenAI from "openai";
import { recordOpenAIUsage } from "./usage.js";

const historyModel = process.env.OPENAI_HISTORY_MODEL || process.env.OPENAI_DEEP_MODEL || "gpt-5.5";
const client = process.env.OPENAI_API_KEY ? new OpenAI() : null;

const historyCommitSchema = {
  type: "object",
  additionalProperties: false,
  required: ["commits"],
  properties: {
    commits: {
      type: "array",
      maxItems: 12,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["message", "summary", "changeIds"],
        properties: {
          message: { type: "string" },
          summary: { type: "string" },
          changeIds: {
            type: "array",
            items: { type: "string" }
          }
        }
      }
    }
  }
};

export async function analyzeHistoryCommits({ markdown, changes, localCommits }) {
  if (!client) {
    return { source: "local", commits: localCommits || [], warning: "OPENAI_API_KEY is not set." };
  }

  const response = await client.responses.create({
    model: historyModel,
    instructions: [
      "你是一个中文写作版本历史整理助手。",
      "你会看到当前文档、原子化修改记录和本地初步聚合结果。",
      "请把原子化修改记录聚合成结构化 commit。commit message 要像 git commit 一样短、具体、面向意图。",
      "不要发明不存在的修改。每个 changeId 最多属于一个 commit。只返回 JSON。"
    ].join("\n"),
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: JSON.stringify(
              {
                markdown,
                changes,
                localCommits: (localCommits || []).map((commit) => ({
                  message: commit.message,
                  summary: commit.summary,
                  changeIds: commit.changeIds
                }))
              },
              null,
              2
            )
          }
        ]
      }
    ],
    reasoning: { effort: "medium" },
    text: {
      verbosity: "low",
      format: {
        type: "json_schema",
        name: "history_commits",
        strict: true,
        schema: historyCommitSchema
      }
    },
    max_output_tokens: 1800
  });

  const parsed = JSON.parse(extractOutputText(response));
  const commits = normalizeCommits(parsed.commits || [], changes);
  const cost = await recordOpenAIUsage({
    kind: "history",
    model: response.model || historyModel,
    usage: response.usage
  });
  return { source: "openai:history", commits, cost };
}

function normalizeCommits(commits, changes) {
  const validIds = new Set((changes || []).map((change) => change.id));
  const used = new Set();
  return commits
    .map((commit, index) => {
      const changeIds = (commit.changeIds || []).filter((id) => {
        if (!validIds.has(id) || used.has(id)) return false;
        used.add(id);
        return true;
      });
      return {
        id: `ai-commit-${index + 1}`,
        message: commit.message || "整理文档修改",
        summary: commit.summary || "",
        changeIds,
        source: "openai:history"
      };
    })
    .filter((commit) => commit.changeIds.length);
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
