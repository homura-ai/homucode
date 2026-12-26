import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { statusLineWindowModels, weeklySubscriptionCapacity } from "@t3tools/shared/usageLimits";
import type { PricedRecord } from "../usage/usagePricing.ts";

// Nov–Dec 2026 meter fits. Each row gives the calibration units per million tokens
// (input, cache read, output), independent of the API price table and user overrides.
const codexRates = {
  "gpt-6.3-astra": [8 / 3, 0.4 / 3, 40 / 3],
  "gpt-6.2-astra": [8, 0.4, 40],
  "gpt-6.1-astra": [8, 0.4, 40],
  "gpt-6.2-sol": [2, 0.1, 10],
  "gpt-6.1-sol": [2, 0.1, 10],
  "gpt-6.1-terra": [1, 0.05, 5],
  "gpt-6-luna": [0.1, 0.01, 0.5],
  "gpt-6-astra": [10, 1, 50],
  "gpt-6-sol": [2, 0.2, 10],
} as const;

const claudeRates = {
  opus: [4, 0.2, 20],
  sonnet: [2, 0.1, 10],
  haiku: [0.1, 0.01, 0.5],
  fable: [8, 0.2, 40],
} as const;

// Input (including writes) and read weights relative to output. Divide by the
// weighted mean of the calibration sample to preserve its measured weekly burn.
const preAstra = [0.44, 0.39, 0.484] as const;
const astra = [0.33, 0.08, 0.274] as const;
const claude = [0.53, 0.34, 0.537] as const;
const fableWindow = [0.55, 0.8, 0.671] as const;

export function subscriptionUsage(
  provider: "codex" | "claude",
  record: PricedRecord,
  dedicatedFable = false,
): number | null {
  if (record.speed !== "standard") return null;
  const model = record.model
    .toLowerCase()
    .split("/")
    .at(-1)
    ?.replace(/^claude-/, "");
  const rates = provider === "codex" ? codexRates : claudeRates;
  const match = Object.entries(rates).find(([id]) => model === id || model?.startsWith(id + "-"));
  if (!match) return null;
  const [name, [input, read, output]] = match;
  const [inputWeight, readWeight, mean] =
    provider === "codex"
      ? name === "gpt-6.3-astra"
        ? astra
        : preAstra
      : dedicatedFable
        ? fableWindow
        : claude;
  const t = record.totals;
  const hour = Math.min(record.cacheCreation1hTokens ?? 0, t.cacheCreationTokens);
  const writes = (t.cacheCreationTokens - hour) * 1.25 + hour * 2;
  return (
    ((t.uncachedInputTokens + writes) * input * inputWeight +
      t.cachedInputTokens * read * readWeight +
      t.outputTokens * output) /
    (1_000_000 * mean)
  );
}

export function accountUsagePercent(
  provider: "codex" | "claude",
  plan: string | undefined,
  record: PricedRecord,
  windows: readonly ServerProviderUsageWindow[],
) {
  const dedicatedFable =
    provider === "claude" &&
    record.model.startsWith("claude-fable") &&
    windows.some(
      (window) =>
        window.kind === "weekly" &&
        statusLineWindowModels(window)?.some((id) => record.model.startsWith(id)),
    );
  const capacity = weeklySubscriptionCapacity(provider, plan, record.model, dedicatedFable);
  const amount = subscriptionUsage(provider, record, dedicatedFable);
  return capacity === null || amount === null ? null : (100 * amount) / capacity;
}
