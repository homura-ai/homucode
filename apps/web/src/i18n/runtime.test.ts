import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({ language: "system", locale: "en" }));

vi.mock("gt-react", () => ({
  onLocaleChange: () => () => {},
  setLocale: async (locale: string) => {
    state.locale = locale;
  },
  getMessages: async () => (message: string) => message,
}));
vi.mock("../hooks/useSettings", () => ({
  getClientSettings: () => state,
  subscribeClientSettings: () => () => {},
}));
vi.mock("./messages", () => ({ setCurrentMessages: () => {} }));

describe("startI18n", () => {
  let languages: string[];

  beforeEach(() => {
    vi.resetModules();
    languages = ["en-US"];
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("navigator", {
      get languages() {
        return languages;
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["system", "fr", undefined],
    ["en", "en", "en"],
  ] as const)(
    "with language %s, browser languagechange selects %s",
    async (language, locale, formatting) => {
      state.language = language;
      const { getFormattingLocale, startI18n, whenLocaleReady } = await import("./runtime");
      startI18n();
      await whenLocaleReady();
      expect(state.locale).toBe("en");
      expect(getFormattingLocale()).toBeUndefined();
      languages = ["fr-CA", "en-US"];
      window.dispatchEvent(new Event("languagechange"));
      await whenLocaleReady();
      expect(state.locale).toBe(locale);
      expect(getFormattingLocale()).toBe(formatting);
    },
  );
});
