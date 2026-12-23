import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function getTestWindow(): Window & typeof globalThis {
  const localStorage = createLocalStorageStub();
  const testWindow = {
    localStorage,
  } as Window & typeof globalThis;
  vi.stubGlobal("window", testWindow);
  vi.stubGlobal("localStorage", localStorage);
  return testWindow;
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("clientPersistenceStorage", () => {
  it.each([undefined, true, false])(
    "preserves existing settings sync choice %s",
    async (choice) => {
      const testWindow = getTestWindow();
      testWindow.localStorage.setItem(
        "t3code:client-settings:v1",
        JSON.stringify({ settingsSyncEnabled: choice }),
      );
      const { readBrowserClientSettings } = await import("./clientPersistenceStorage");
      expect(readBrowserClientSettings()?.settingsSyncEnabled).toBe(choice ?? true);
    },
  );

  it("leaves fresh installs opted out of settings sync", async () => {
    getTestWindow();
    const { readBrowserClientSettings } = await import("./clientPersistenceStorage");
    expect(readBrowserClientSettings()).toBeNull();
    expect(DEFAULT_CLIENT_SETTINGS.settingsSyncEnabled).toBe(false);
  });

  it.each(["not-json", '{"wordWrap":"invalid"}'])(
    "does not treat invalid saved settings as absent: %s",
    async (value) => {
      const testWindow = getTestWindow();
      testWindow.localStorage.setItem("t3code:client-settings:v1", value);
      const { readBrowserClientSettings } = await import("./clientPersistenceStorage");

      expect(() => readBrowserClientSettings()).toThrow(
        expect.objectContaining({
          _tag: "LocalStorageOperationError",
          operation: "decode",
          storageKey: "t3code:client-settings:v1",
        }),
      );
      expect(testWindow.localStorage.getItem("t3code:client-settings:v1")).toBe(value);
    },
  );
});
