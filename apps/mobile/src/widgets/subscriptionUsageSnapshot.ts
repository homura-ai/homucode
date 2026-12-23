import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  collectLimitAccounts,
  collectLimitPools,
  remainingPercent,
  usageWindowForForecast,
  type LimitAccount,
  type LimitPoolWindow,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { type M, mSource, msg, plural, part } from "gt-react-native";

import type { MessageResolver } from "../i18n/messages";

import { providerColors } from "../features/usage/providerColors";
import type { WidgetTheme } from "./widgetTheme";

/**
 * Copy for the widget, which runs without the app's catalogs. `{name}` tokens are filled in by the
 * widget; `moreInApp` is keyed by count.
 */
export interface SubscriptionUsageText {
  refresh: string;
  noSessionLimit: string;
  noWeeklyLimit: string;
  resetUnavailable?: string;
  subscriptionRemaining: string;
  percentLeft: string;
  windowPercentLeft: string;
  left: string;
  notApplicable: string;
  openApp: string;
  noLimits: string;
  asOf: string;
  tapToConnect: string;
  providerAccessibility: string;
  windowAccessibility: string;
  moreInApp: Record<string, string>;
}

export interface WidgetLimitAccount {
  name: string;
  color?: string;
  /** Absent when this account does not report the window. */
  remaining?: number;
  refill?: number;
  resetsAt?: number;
  reset?: string;
  durationMs?: number;
}

export interface SubscriptionUsageSnapshot {
  theme?: WidgetTheme;
  url?: string;
  text?: SubscriptionUsageText;
  checkedAt: number;
  providers: Array<{
    name: string;
    colors?: { light: string; dark: string };
    detail: string;
    windows: Array<{
      kind?: string;
      label: string;
      remaining: number;
      reset: string;
      accounts?: WidgetLimitAccount[];
    }>;
    expiresAt: number;
    totalWindows: number;
  }>;
}

// Snapshots expire after 15 minutes; suspended refresh requires a separate authenticated transport.
const SNAPSHOT_MAX_AGE = 15 * 60_000;
export const WIDGET_REFRESH_INTERVAL = 5 * 60_000;

export function createWidgetRefresher<Id>(refresh: (id: Id) => Promise<unknown>) {
  const attempted = new Map<Id, number>();
  const pending = new Set<Id>();
  const run = async (connected: readonly Id[], now: number) => {
    await Promise.allSettled(
      connected.map(async (id) => {
        if (pending.has(id) || now - (attempted.get(id) ?? -Infinity) < WIDGET_REFRESH_INTERVAL)
          return;
        attempted.set(id, now);
        pending.add(id);
        try {
          await refresh(id);
        } finally {
          pending.delete(id);
        }
      }),
    );
  };
  return Object.assign(run, {
    resetCooldown: () => {
      attempted.clear();
    },
  });
}

// Widget snapshots must not persist account emails.
function accountName(account: LimitAccount, resolve: MessageResolver) {
  if (account.displayName && !account.displayName.includes("@")) return account.displayName;
  const email = account.email ?? account.displayName;
  if (!email?.includes("@"))
    return resolve(msg({ context: "an unnamed provider account" })`Account`);
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase();
}

function clockLabel(at: number, from: number) {
  const time = { hour: "numeric", minute: "2-digit" } as const;
  if (new Date(at).toDateString() === new Date(from).toDateString())
    return new Date(at).toLocaleTimeString(undefined, time);
  return new Date(at).toLocaleString(
    undefined,
    at - from < 6 * 86_400_000 ? { weekday: "short", ...time } : { month: "short", day: "numeric" },
  );
}

function widgetAccounts(
  window: LimitPoolWindow,
  now: number,
  resolve: MessageResolver,
): WidgetLimitAccount[] {
  const bases = window.columns.map((column) => accountName(column.account, resolve));
  // Redacted initials can collide, and the widget keys segments by name.
  const taken = new Set(bases);
  const used = new Set<string>();
  return window.columns.map((column, index) => {
    const base = bases[index] ?? "";
    let name = base;
    if (used.has(name)) {
      let count = 2;
      while (taken.has(`${base}${count}`)) count += 1;
      name = `${base}${count}`;
      taken.add(name);
    }
    used.add(name);
    const color = normalizeProviderAccentColor(column.account.accentColor);
    // expo-widgets cannot convert an explicit undefined into a Kotlin value.
    const account = { name, ...(color && { color }) };
    if (column.window === null) return account;
    const { driver, limits } = column.account;
    const forecast = usageWindowForForecast(column.window, driver, limits.checkedAt, now);
    const checkedAt = Date.parse(limits.checkedAt);
    const resetsAt = forecast.resetsAt ? Date.parse(forecast.resetsAt) : NaN;
    // A reset at or before the observation already happened.
    const reset = resetsAt > checkedAt;
    return {
      ...account,
      remaining: remainingPercent(column.window),
      refill: reset ? column.refillPercent : 0,
      ...(reset && {
        resetsAt,
        reset: clockLabel(resetsAt, checkedAt),
      }),
      ...(forecast.windowDurationMins && {
        durationMs: forecast.windowDurationMins * 60_000,
      }),
    };
  });
}

// A reset at or before its account's observation already happened, so it cannot expire the snapshot.
const isUpcoming = (reset: LimitPoolWindow["resets"][number]) =>
  reset.at > Date.parse(reset.member.account.limits.checkedAt);

function expiryDeadline(reset: LimitPoolWindow["resets"][number]): number[] {
  if (!isUpcoming(reset)) return [];
  const { account, window } = reset.member;
  if (window.kind === "weekly") return [];
  if (window.kind !== "session") return [reset.at];
  // An exhausted weekly quota can lend its reset clock to the session row.
  const reported = account.limits.windows.find(
    (candidate) => candidate.kind === "session" && candidate.id === window.id,
  );
  const sessionReset = Date.parse(reported?.resetsAt ?? "");
  return sessionReset >= reset.at ? [sessionReset] : [];
}

const resetTime = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function widgetWindows(window: LimitPoolWindow, now: number, resolve: MessageResolver) {
  const accounts = widgetAccounts(window, now, resolve);
  const resetUnavailable = resolve(msg("Reset time unavailable"));
  if (window.remainingPercent === null) {
    return accounts.flatMap((account) =>
      account.remaining === undefined
        ? []
        : [
            {
              kind: window.kind,
              label: `${window.label} · ${account.name}`,
              remaining: account.remaining,
              reset: account.reset ?? resetUnavailable,
              accounts: [account],
            },
          ],
    );
  }
  const next = window.resets[0];
  return [
    {
      kind: window.kind,
      label: window.label,
      remaining: window.remainingPercent,
      reset: next
        ? isUpcoming(next)
          ? resolve(msg`Next reset ${{ time: resetTime(next.at) }}`)
          : resolve(msg`Reset ${{ time: resetTime(next.at) }}`)
        : resetUnavailable,
      accounts,
    },
  ];
}

function subscriptionUsageText(
  resolve: MessageResolver,
  maxHiddenWindows: number,
): SubscriptionUsageText {
  return {
    refresh: resolve(msg`Open ${{ app: "Homu" }} to refresh`),
    noSessionLimit: resolve(msg("No session limit reported")),
    noWeeklyLimit: resolve(msg("No weekly limit reported")),
    resetUnavailable: resolve(msg("Reset time unavailable")),
    subscriptionRemaining: resolve(msg("Subscription remaining")),
    percentLeft: resolve(msg`${{ remaining: "{remaining}" }}% left`),
    windowPercentLeft: resolve(
      msg`${{ window: "{window}" }} · ${{ remaining: "{remaining}" }}% left`,
    ),
    left: resolve(msg({ context: "follows a bold percentage, as in 40% left" })`left`),
    notApplicable: resolve(msg({ context: "no usage limit for the chosen period" })`N/A`),
    openApp: resolve(msg`Open ${{ app: "Homu" }}`),
    noLimits: resolve(msg("No subscription limits available.")),
    asOf: resolve(msg`As of ${{ time: "{time}" }}`),
    tapToConnect: resolve(msg`Tap to connect in ${{ app: "Homu" }}`),
    providerAccessibility: resolve(
      // oxlint-disable-next-line t3code/no-untranslated-copy -- placeholders the widget fills in
      msg`${{ provider: "{provider}" }}. ${{ detail: "{detail}" }}.`,
    ),
    windowAccessibility: resolve(
      // oxlint-disable-next-line t3code/no-untranslated-copy -- placeholders the widget fills in
      msg`${{ provider: "{provider}" }}, ${{ window: "{window}" }}, ${{ remaining: "{remaining}" }} percent remaining. ${{ reset: "{reset}" }}. ${{ detail: "{detail}" }}.`,
    ),
    moreInApp: Object.fromEntries(
      Array.from({ length: maxHiddenWindows }, (_, index) => [
        String(index + 1),
        resolve(
          msg`${plural(
            { count: index + 1 },
            {
              one: part`${{ count: index + 1 }} more in ${{ app: "Homu" }}`,
              other: part`${{ count: index + 1 }} more in ${{ app: "Homu" }}`,
            },
          )}`,
        ),
      ]),
    ),
  };
}

function subscriptionUsageProps(
  accounts: readonly LimitAccount[],
  now: number,
  configuredDrivers: ReadonlySet<string>,
  maxWindowsPerProvider: number,
  resolve: MessageResolver,
): SubscriptionUsageSnapshot {
  const pools = collectLimitPools(accounts, now);
  const checked = accounts
    .filter((account) => account.driver === "codex" || account.driver === "claudeAgent")
    .map((account) => Date.parse(account.limits.checkedAt));
  return {
    checkedAt: checked.length > 0 && checked.every(Number.isFinite) ? Math.min(...checked) : 0,
    providers: (["codex", "claudeAgent"] as const)
      .filter(
        (driver) =>
          configuredDrivers.has(driver) || accounts.some((account) => account.driver === driver),
      )
      .map((driver) => {
        const pool = pools.find((candidate) => candidate.driver === driver);
        const name = driver === "codex" ? "Codex" : "Claude";
        const kind = driver === "codex" ? "codex" : "claude";
        const colors = { light: providerColors("light")[kind], dark: providerColors("dark")[kind] };
        if (!pool)
          return {
            name,
            colors,
            detail: resolve(msg("No limits available")),
            windows: [],
            expiresAt: 0,
            totalWindows: 0,
          };
        const checkedAt = Math.min(...pool.accounts.map((a) => Date.parse(a.limits.checkedAt)));
        // A blocked session can lose its display clock without extending the observation's lifetime.
        const expiryWindows =
          now > checkedAt &&
          pool.windows.some(
            ({ kind, members }) =>
              kind === "session" && members.some(({ window }) => window.resetsAt === undefined),
          )
            ? (collectLimitPools(pool.accounts, checkedAt)[0]?.windows ?? pool.windows)
            : pool.windows;
        const expiresAt = Math.min(
          checkedAt + SNAPSHOT_MAX_AGE,
          ...expiryWindows.flatMap((window) => window.resets.flatMap(expiryDeadline)),
        );
        const fresh = Number.isFinite(expiresAt) && expiresAt > now;
        const sortedWindows = fresh
          ? pool.windows
              .flatMap((window) => widgetWindows(window, now, resolve))
              .sort((a, b) => a.remaining - b.remaining)
          : [];
        const selectedWindows = [
          ...new Set([
            sortedWindows.find((window) => window.kind === "session"),
            sortedWindows.find((window) => window.kind === "weekly"),
            ...sortedWindows,
          ]),
        ]
          .filter((window) => window !== undefined)
          .slice(0, maxWindowsPerProvider)
          .sort((a, b) => a.remaining - b.remaining);
        return {
          name,
          colors,
          detail: !fresh
            ? resolve(msg`Open ${{ app: "Homu" }} to refresh`)
            : pool.accounts.length > 1 &&
                pool.windows.every((window) => window.remainingPercent !== null)
              ? resolve(
                  msg`${plural(
                    { count: pool.accounts.length },
                    {
                      one: part`${{ count: pool.accounts.length }} account · pooled`,
                      other: part`${{ count: pool.accounts.length }} accounts · pooled`,
                    },
                  )}`,
                )
              : resolve(msg("Subscription remaining")),
          expiresAt: fresh ? expiresAt : 0,
          totalWindows: sortedWindows.length,
          windows: selectedWindows,
        };
      }),
  };
}

export function buildSubscriptionUsageSnapshot(
  presentations: LimitPresentations,
  url: string,
  now: number,
  maxWindowsPerProvider = 6,
  resolve: MessageResolver = mSource,
): SubscriptionUsageSnapshot {
  const configuredDrivers = new Set(
    [...presentations.values()].flatMap((presentation) =>
      (presentation.serverConfig?.providers ?? [])
        // Servers report default-enabled drivers even when their CLI is missing.
        .filter(
          (provider) =>
            provider.enabled &&
            provider.installed &&
            provider.usageLimits?.unavailable?.reason !== "unsupported",
        )
        .map((provider) => provider.driver),
    ),
  );
  const props = subscriptionUsageProps(
    collectLimitAccounts(presentations),
    now,
    configuredDrivers,
    maxWindowsPerProvider,
    resolve,
  );
  return {
    ...props,
    url,
    // The Android widget counts hidden rows across providers, a note row included.
    text: subscriptionUsageText(
      resolve,
      props.providers.reduce((sum, provider) => sum + Math.max(1, provider.totalWindows), 0),
    ),
  };
}

type WidgetWindow = SubscriptionUsageSnapshot["providers"][number]["windows"][number];

function windowAt(window: WidgetWindow, date: number, resetUnavailable: string) {
  if (!window.accounts?.some(({ resetsAt }) => resetsAt !== undefined && resetsAt <= date)) {
    return window;
  }
  const accounts = window.accounts.map((account) => {
    const { resetsAt, reset: _reset, durationMs: _durationMs, ...observed } = account;
    return resetsAt !== undefined && resetsAt <= date ? { ...observed, refill: 0 } : account;
  });
  const next = accounts.reduce<WidgetLimitAccount | undefined>(
    (earliest, account) =>
      account.resetsAt !== undefined && account.resetsAt < (earliest?.resetsAt ?? Infinity)
        ? account
        : earliest,
    undefined,
  );
  return { ...window, reset: next?.reset ?? resetUnavailable, accounts };
}

export function subscriptionUsageDeadlines(snapshot: SubscriptionUsageSnapshot, now: number) {
  const deadlines = new Set<number>();
  for (const provider of snapshot.providers) {
    deadlines.add(provider.expiresAt);
    for (const window of provider.windows) {
      for (const { resetsAt } of window.accounts ?? []) {
        if (resetsAt !== undefined && resetsAt < provider.expiresAt) deadlines.add(resetsAt);
      }
    }
  }
  return [...deadlines].filter((deadline) => deadline > now).sort((a, b) => a - b);
}

export function subscriptionUsageTimeline(
  snapshot: SubscriptionUsageSnapshot,
  now: number,
  m: M = mSource,
) {
  const resetUnavailable = snapshot.text?.resetUnavailable ?? m(msg("Reset time unavailable"));
  return [now, ...subscriptionUsageDeadlines(snapshot, now)].map((date) => ({
    date: new Date(date),
    props: {
      ...snapshot,
      providers: snapshot.providers.map((provider) =>
        provider.windows.length > 0 && provider.expiresAt <= date
          ? {
              ...provider,
              detail: snapshot.text?.refresh ?? m(msg`Open ${{ app: "Homu" }} to refresh`),
              windows: [],
              totalWindows: 0,
            }
          : {
              ...provider,
              windows: provider.windows.map((window) => windowAt(window, date, resetUnavailable)),
            },
      ),
    },
  }));
}
