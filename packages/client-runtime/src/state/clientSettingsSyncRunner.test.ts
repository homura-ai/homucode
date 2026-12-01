import type { EnvironmentId } from "@t3tools/contracts";
import type { SyncedClientSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";

import type { SyncedValues } from "./clientSettingsSync.ts";
import {
  type ClientSettingsSyncAdapter,
  createClientSettingsSyncRunner,
  settingsSyncTargets,
} from "./clientSettingsSyncRunner.ts";

/** A device connected to several servers, each holding its own synced copy. */
function device(input: {
  readonly local: SyncedValues;
  readonly servers: Record<string, SyncedClientSettings>;
  readonly bases?: Record<string, SyncedClientSettings>;
}) {
  const state = {
    local: { ...input.local },
    servers: { ...input.servers },
    bases: { ...input.bases },
    observed: {} as Record<string, SyncedClientSettings | undefined>,
  };
  const adapter: ClientSettingsSyncAdapter = {
    isReady: () => true,
    isEnabled: () => true,
    targets: () =>
      Object.entries(state.servers).map(([environmentId, remote]) => ({
        environmentId: environmentId as EnvironmentId,
        remote: state.observed[environmentId] ?? remote,
      })),
    readRemote: async (environmentId) => state.servers[environmentId] ?? null,
    readLocal: () => state.local,
    applyLocal: async (changed) => {
      state.local = { ...state.local, ...changed };
    },
    readBase: (environmentId) => state.bases[environmentId] ?? null,
    writeBase: (environmentId, base) => {
      state.bases[environmentId] = base;
    },
    writeRemote: async (environmentId, next) => {
      state.servers[environmentId] = next;
      return next;
    },
    onError: (error) => {
      throw error;
    },
  };
  return { state, runner: createClientSettingsSyncRunner(adapter) };
}

describe("createClientSettingsSyncRunner", () => {
  it("settles once synced when the server has settings this client does not have", async () => {
    const remote: SyncedClientSettings = {
      revision: 1,
      values: { wordWrap: false, sidebarWidth: 320 },
    };
    const local: SyncedValues = { wordWrap: false };
    let base: SyncedClientSettings | null = null;
    const calls = { applyLocal: 0, writeBase: 0, writeRemote: 0 };
    const runner = createClientSettingsSyncRunner({
      isReady: () => true,
      isEnabled: () => true,
      targets: () => [{ environmentId: "environment-1" as never, remote }],
      readRemote: async () => remote,
      readLocal: () => local,
      applyLocal: async () => {
        calls.applyLocal += 1;
      },
      readBase: () => base,
      writeBase: (_environmentId, next) => {
        calls.writeBase += 1;
        base = next;
      },
      writeRemote: async () => {
        calls.writeRemote += 1;
        return null;
      },
      onError: (error) => {
        throw error;
      },
    });

    await runner.requestSync();
    await runner.requestSync();
    await runner.requestSync();

    expect(calls).toEqual({ applyLocal: 1, writeBase: 1, writeRemote: 0 });
  });

  it("carries a setting changed through one server to every other connected server", async () => {
    const synced: SyncedClientSettings = { revision: 1, values: { wordWrap: true } };
    const { state, runner } = device({
      local: { wordWrap: true },
      servers: { own: synced, other: { revision: 2, values: { wordWrap: false } } },
      bases: { own: synced, other: synced },
    });

    await runner.requestSync();
    await runner.requestSync();

    expect(state.local).toEqual({ wordWrap: false });
    expect(state.servers.own?.values).toEqual({ wordWrap: false });
    expect(runner.getPrompt()).toBeNull();
  });

  it("keeps both model picker toggles when config delivery trails a saved revision", async () => {
    const previous = {
      revision: 1,
      values: { applyModelPickerInstantly: false, applyModelPickerOnClose: true },
    };
    const updated = { applyModelPickerInstantly: true, applyModelPickerOnClose: false };
    const { state, runner } = device({
      local: updated,
      servers: { own: previous },
      bases: { own: previous },
    });

    await runner.requestSync();
    const saved = { revision: 2, values: updated };
    expect(state.servers.own).toEqual(saved);

    state.observed.own = previous;
    await runner.requestSync();
    expect(state.local).toEqual(updated);
    expect(state.bases.own).toEqual(saved);

    const next = { revision: 3, values: { ...updated, applyModelPickerOnClose: true } };
    delete state.observed.own;
    state.servers.own = next;
    await runner.requestSync();
    expect(state.local).toEqual(next.values);
  });

  it("still syncs after a server restores an earlier revision", async () => {
    const base = { revision: 10, values: { wordWrap: true } };
    const restored = { revision: 4, values: { wordWrap: false } };
    const { state, runner } = device({
      local: base.values,
      servers: { own: restored },
      bases: { own: base },
    });

    await runner.requestSync();
    expect(state.local).toEqual(restored.values);
    expect(state.bases.own).toEqual(restored);

    state.local = { wordWrap: true };
    await runner.requestSync();
    expect(state.servers.own).toEqual({ revision: 5, values: state.local });
  });

  it("asks about one server at a time while the others keep syncing", async () => {
    const { state, runner } = device({
      local: { wordWrap: true, chatWidth: "wide" },
      servers: {
        first: { revision: 1, values: { wordWrap: false } },
        second: { revision: 1, values: { wordWrap: true, chatWidth: "narrow" } },
        caughtUp: { revision: 1, values: { wordWrap: true, chatWidth: "wide" } },
      },
      bases: { caughtUp: { revision: 1, values: { wordWrap: true, chatWidth: "normal" } } },
    });

    await runner.requestSync();
    expect(runner.getPrompt()).toMatchObject({ environmentId: "first", firstSetup: true });
    expect(state.bases.caughtUp?.values).toEqual({ wordWrap: true, chatWidth: "wide" });

    runner.resolvePrompt({ wordWrap: "local" });
    await runner.requestSync();
    expect(state.servers.first?.values).toEqual({ wordWrap: true, chatWidth: "wide" });
    expect(runner.getPrompt()).toMatchObject({
      environmentId: "second",
      conflicts: [{ key: "chatWidth", local: "wide", remote: "narrow" }],
    });

    runner.deferPrompt();
    state.servers.caughtUp = { revision: 2, values: { wordWrap: false, chatWidth: "wide" } };
    await runner.requestSync();
    expect(runner.getPrompt()).toBeNull();
    expect(state.local.wordWrap).toBe(false);
  });

  it("syncs only with eligible connected servers whose config has loaded", () => {
    const remote: SyncedClientSettings = { revision: 3, values: {} };
    const configs = new Map([
      ["live" as EnvironmentId, { settings: { syncedClientSettings: remote } }],
      ["offline" as EnvironmentId, { settings: { syncedClientSettings: remote } }],
      ["restricted" as EnvironmentId, { settings: { syncedClientSettings: remote } }],
    ]);
    expect(
      settingsSyncTargets(
        ["live", "loading", "restricted"] as EnvironmentId[],
        configs as unknown as Parameters<typeof settingsSyncTargets>[1],
        (environmentId) => environmentId !== "restricted",
      ),
    ).toEqual([{ environmentId: "live", remote }]);
  });
});
