import fs from "node:fs/promises";
import path from "node:path";

const usageFile = path.resolve(process.cwd(), ".writing-coach-usage.json");
const defaultRates = {
  "gpt-5.5": { input: 5, cachedInput: 0.5, output: 30 },
  "gpt-5.4": { input: 2.5, cachedInput: 0.25, output: 15 },
  "gpt-5": { input: 1.25, cachedInput: 0.125, output: 10 }
};

export async function recordOpenAIUsage({ kind, model, usage }) {
  const normalized = normalizeUsage(usage);
  if (!normalized.totalTokens) {
    return null;
  }

  const rate = rateForModel(model);
  const estimate = estimateCost(normalized, rate);
  const entry = {
    id: `api-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    at: new Date().toISOString(),
    day: localDayKey(),
    kind,
    model,
    usage: normalized,
    rate,
    estimatedUsd: estimate
  };

  const ledger = await readLedger();
  ledger.entries.push(entry);
  ledger.entries = ledger.entries.slice(-500);
  await writeLedger(ledger);

  return {
    entry,
    summary: summarizeLedger(ledger)
  };
}

export async function getCostSummary() {
  return summarizeLedger(await readLedger());
}

function normalizeUsage(usage = {}) {
  const inputTokens = numberFrom(usage.input_tokens ?? usage.prompt_tokens);
  const outputTokens = numberFrom(usage.output_tokens ?? usage.completion_tokens);
  const totalTokens = numberFrom(usage.total_tokens) || inputTokens + outputTokens;
  const cachedInputTokens = numberFrom(
    usage.cached_input_tokens ??
      usage.input_tokens_details?.cached_tokens ??
      usage.prompt_tokens_details?.cached_tokens
  );
  const billableInputTokens = Math.max(inputTokens - cachedInputTokens, 0);

  return {
    inputTokens,
    cachedInputTokens,
    billableInputTokens,
    outputTokens,
    totalTokens
  };
}

function estimateCost(usage, rate) {
  return (
    (usage.billableInputTokens * rate.input) / 1_000_000 +
    (usage.cachedInputTokens * rate.cachedInput) / 1_000_000 +
    (usage.outputTokens * rate.output) / 1_000_000
  );
}

function rateForModel(model = "") {
  const configured = configuredRates();
  const modelKey = Object.keys({ ...defaultRates, ...configured })
    .sort((a, b) => b.length - a.length)
    .find((key) => model.includes(key));
  return {
    ...(defaultRates[modelKey] || defaultRates["gpt-5.5"]),
    ...(configured[modelKey] || {})
  };
}

function configuredRates() {
  if (!process.env.OPENAI_COST_RATES_JSON) return {};
  try {
    return JSON.parse(process.env.OPENAI_COST_RATES_JSON);
  } catch {
    return {};
  }
}

function summarizeLedger(ledger) {
  const today = localDayKey();
  const todayEntries = ledger.entries.filter((entry) => entry.day === today);
  const allEntries = ledger.entries;
  const last = allEntries[allEntries.length - 1] || null;

  return {
    currency: "USD",
    today,
    last,
    todayEstimatedUsd: sum(todayEntries),
    totalEstimatedUsd: sum(allEntries),
    todayCalls: todayEntries.length,
    totalCalls: allEntries.length,
    rateNote: "Estimated from API token usage. Override with OPENAI_COST_RATES_JSON if pricing changes."
  };
}

function sum(entries) {
  return entries.reduce((total, entry) => total + numberFrom(entry.estimatedUsd), 0);
}

async function readLedger() {
  try {
    const raw = await fs.readFile(usageFile, "utf8");
    const parsed = JSON.parse(raw);
    return {
      entries: Array.isArray(parsed.entries) ? parsed.entries : []
    };
  } catch {
    return { entries: [] };
  }
}

async function writeLedger(ledger) {
  await fs.writeFile(usageFile, `${JSON.stringify(ledger, null, 2)}\n`);
}

function localDayKey() {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function numberFrom(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}
