/// <reference lib="dom" />
import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { environmentId, makeState, runPromise, test, WEB } from "./t3.ts";

test(
  "Settled folders sit among settled threads by time and get their own folder menu section",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const make = (title: string) => t3.thread({ project, title, messages: ["Start"] });
    const oldest = await make("Oldest settled");
    const middleA = await make("Middle A");
    const middleB = await make("Middle B");
    const loose = await make("Loose settled");
    const newest = await make("Newest settled");
    const active = await make("Active work");
    const { cli } = makeState(T3_HOME);
    for (const thread of [oldest, middleA, middleB, loose, newest]) {
      await runPromise(cli(["thread", "organize", thread.threadId, "settle"]));
    }

    await t3.open(active);
    const offers = screen.getByRole("dialog", "HomuCode features");
    await offers.getByRole("button", "Not now").waitFor();
    await browser.evaluate(() => {
      const dismiss = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
      ].find((button) => button.textContent?.trim() === "Not now");
      if (!dismiss) throw new Error("Missing onboarding dismissal");
      dismiss.click();
      return null;
    });
    await offers.waitFor({ state: "hidden" });

    const environment = await runPromise(environmentId(app.baseUrl ?? ""));
    await browser.evaluate(
      async ({ environment, middle, newest }) => {
        const folders = await import(/* @vite-ignore */ "/src/state/threadFolders.ts");
        await folders.createThreadFolder({
          environmentId: environment,
          threadIds: middle,
          name: "Middle folder",
        });
        await folders.createThreadFolder({
          environmentId: environment,
          threadIds: [newest],
          name: "Newest folder",
        });
        return null;
      },
      {
        environment,
        middle: [middleA.threadId, middleB.threadId],
        newest: newest.threadId,
      },
    );
    await browser.evaluate(() => {
      const header = document.querySelector<HTMLElement>('[data-sidebar-row="shelf:settled"]');
      if (!header) throw new Error("Missing Settled shelf");
      (header.querySelector<HTMLElement>("button") ?? header).click();
      return null;
    });
    await screen.getByRole("button", "Oldest settled", { exact: false }).first().waitFor();
    const settledOrder = () =>
      browser.evaluate(() => {
        const header = document.querySelector('[data-sidebar-row="shelf:settled"]');
        if (!header) throw new Error("Missing Settled shelf");
        return [
          ...document.querySelectorAll<HTMLElement>(
            '[data-testid="sidebar-thread-folder"], [data-sidebar-row][aria-label]',
          ),
        ]
          .filter(
            (element) =>
              element.offsetParent !== null &&
              header.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
          )
          .map((element) =>
            element.dataset.testid === "sidebar-thread-folder"
              ? `folder:${element.getAttribute("aria-label")?.split(" folder,")[0]}`
              : (element.getAttribute("aria-label")?.split(",")[0] ?? ""),
          );
      });
    try {
      await expect
        .poll(settledOrder)
        .toEqual([
          "folder:Newest folder",
          "Loose settled",
          "folder:Middle folder",
          "Oldest settled",
        ]);
    } finally {
      await app.screenshot("settled-shelf");
    }

    await browser.evaluate(() => {
      const row = document.querySelector('[data-sidebar-row][aria-label^="Active work"]');
      if (!row) throw new Error("Missing active row");
      const { left, top, width, height } = row.getBoundingClientRect();
      row.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: left + width / 2,
          clientY: top + height / 2,
        }),
      );
      return null;
    });
    await screen.getByRole("menuitem", "Move to folder").hover();
    const settledSection = screen.getByRole("menuitem", "Settled folders");
    await expect(settledSection).toBeVisible();
    await settledSection.hover();
    try {
      await expect(screen.getByRole("menuitemradio", "Middle folder")).toBeVisible();
    } finally {
      await app.screenshot("move-to-folder-settled-section");
    }
  },
);
