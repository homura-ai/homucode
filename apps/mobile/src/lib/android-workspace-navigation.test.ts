import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";
import { madohomuLauncherDestinationAction } from "../features/madohomu/madohomuLauncherState";
import { settingsNavigationState } from "../features/settings/settings-navigation";
import {
  androidWorkspaceTabNavigationState,
  type AndroidWorkspaceNavigationTab,
} from "../features/layout/workspace/android-workspace-tabs";
import {
  linkedThreadStep,
  returnToAndroidWorkspaceList,
  resetAndroidWorkspace,
} from "./android-workspace-navigation";
import type { RootStackResetAction } from "./root-stack-reset";

const require = NodeModule.createRequire(import.meta.url);
const nativePackage = require.resolve("@react-navigation/native/package.json");
const requireFromNative = NodeModule.createRequire(nativePackage);
const corePackage = requireFromNative.resolve("@react-navigation/core/package.json");
const requireFromCore = NodeModule.createRequire(corePackage);
const { CommonActions, StackActions, StackRouter } = requireFromCore(
  "@react-navigation/routers",
) as {
  readonly CommonActions: typeof import("@react-navigation/native").CommonActions;
  readonly StackActions: typeof import("@react-navigation/native").StackActions;
  readonly StackRouter: typeof import("@react-navigation/native").StackRouter;
};
const router = StackRouter({});
const options = {
  routeNames: [
    "Home",
    "MadoHomu",
    "SettingsMadoHomu",
    "Thread",
    "ThreadFiles",
    "ThreadTerminal",
    "GitOverview",
    "PullRequest",
    "PullRequestFile",
    "PullRequestReviewers",
    "Settings",
    "SettingsEnvironments",
    "SettingsAppearance",
    "SettingsOpenSourceLicenses",
    "SettingsUsage",
    "SettingsUsageAccount",
  ],
  routeParamList: {},
  routeGetIdList: {},
};
const thread = {
  name: "Thread",
  params: { environmentId: "environment-a", threadId: "thread-a" },
} as const;
const pullRequest = {
  name: "PullRequest",
  params: {
    environmentId: "environment-a",
    projectId: "project-a",
    repository: "owner/repository",
    number: 42,
    host: "github.com",
  },
} as const;

function apply(
  state: ReturnType<typeof router.getInitialState>,
  action: Parameters<typeof router.getStateForAction>[1],
) {
  const result = router.getStateForAction(state, action, options);
  if (!result) throw new Error(`Router rejected ${action.type}`);
  return router.getRehydratedState(result, options);
}

function withThread() {
  return apply(router.getInitialState(options), StackActions.push(thread.name, thread.params));
}

function legacyHistory() {
  let state = router.getInitialState(options);
  state = apply(state, StackActions.push(thread.name, thread.params));
  state = apply(state, StackActions.push(pullRequest.name, pullRequest.params));
  return state;
}

function names(state: ReturnType<typeof router.getInitialState>) {
  return state.routes.map((route) => route.name);
}

describe("Android workspace navigation", () => {
  it("returns from Settings to the same MadoHomu launcher route", () => {
    const launcher = {
      key: "launcher",
      name: "MadoHomu",
      params: { environmentId: "environment-b" },
    };
    let state = apply(router.getInitialState(options), CommonActions.reset({ routes: [launcher] }));
    state = apply(state, CommonActions.reset(settingsNavigationState(state, "SettingsMadoHomu")));
    expect(names(state)).toEqual(["MadoHomu", "Settings", "SettingsMadoHomu"]);

    // This is the split-screen Settings Back path.
    resetAndroidWorkspace({
      dispatch: (action) => {
        state = apply(state, action);
      },
      getParent: () => undefined,
      getState: () => state,
    });
    expect(state.routes).toEqual([launcher]);
  });

  it("retargets the launcher while keeping routes above it mounted", () => {
    const launcher = {
      key: "launcher",
      name: "MadoHomu",
      params: { environmentId: "environment-a" },
    };
    const initial = apply(
      router.getInitialState(options),
      CommonActions.reset({ routes: [launcher] }),
    );
    const state = apply(initial, StackActions.push(thread.name, thread.params));
    const action = madohomuLauncherDestinationAction(state, "environment-b");
    expect(action).toBeDefined();
    const next = apply(state, action!);
    expect(next.index).toBe(1);
    expect(next.routes).toEqual([
      { ...launcher, params: { environmentId: "environment-b" } },
      state.routes[1],
    ]);
    expect(madohomuLauncherDestinationAction(next, "environment-b")).toBeUndefined();
  });

  it("returns to the previous page, otherwise to the workspace list", () => {
    const parent = withThread();
    let state = apply(
      parent,
      StackActions.push("Thread", { ...thread.params, threadId: "child-a" }),
    );
    const navigation = {
      dispatch: (action: RootStackResetAction) => {
        state = apply(state, action);
      },
      getParent: () => undefined,
      getState: () => state,
      goBack: () => {
        state = apply(state, StackActions.pop());
      },
    };
    const back = () => returnToAndroidWorkspaceList(navigation);

    back();
    expect(state.routes).toEqual(parent.routes);
    expect(state.index).toBe(parent.index);

    back();
    expect(state.routes).toEqual([parent.routes[0]]);
    expect(state.index).toBe(0);

    state = apply(
      parent,
      StackActions.push("Thread", { ...thread.params, environmentId: "environment-b" }),
    );
    back();
    expect(state.routes).toEqual(parent.routes);
    expect(state.index).toBe(parent.index);

    const pullRequestOverThread = legacyHistory();
    state = pullRequestOverThread;
    back();
    expect(state.routes).toEqual(pullRequestOverThread.routes.slice(0, 2));

    // Confirming a Git action from the inline inspector can duplicate the current thread.
    state = apply(parent, StackActions.push("Thread", thread.params));
    back();
    expect({ routes: names(state), index: state.index }).toEqual({ routes: ["Home"], index: 0 });

    const child = { ...thread.params, threadId: "child-a" };
    state = apply(
      apply(parent, StackActions.push("Thread", child)),
      StackActions.push("Thread", child),
    );
    back();
    expect(state.routes).toEqual(parent.routes);
  });

  it("opens a linked thread above the current one so Back returns to it", () => {
    const parent = withThread();
    const child = { ...thread.params, threadId: "child-a" };
    const open = (
      state: ReturnType<typeof router.getInitialState>,
      target: ReactNavigation.RootParamList["Thread"],
    ) => {
      const step = linkedThreadStep(state, target);
      if (step === "stay") return state;
      return apply(
        state,
        step === "pop" ? StackActions.pop() : StackActions.push("Thread", target),
      );
    };

    const inChild = open(parent, child);
    expect(inChild.routes.map((route) => route.params)).toEqual([undefined, thread.params, child]);
    expect(open(inChild, child)).toBe(inChild);

    const backInParent = open(inChild, thread.params);
    expect(backInParent.routes).toEqual(parent.routes);
    expect(backInParent.index).toBe(parent.index);
  });
});

describe("Android Settings tab", () => {
  type State = ReturnType<typeof router.getInitialState>;
  type Tab = AndroidWorkspaceNavigationTab;
  const openTab = (state: State, tab: Tab, columns = false) =>
    apply(state, CommonActions.reset(androidWorkspaceTabNavigationState(state, tab, columns)));

  it("opens over Home alone, dropping chat and PR history, and Back returns to Home", () => {
    const previous = legacyHistory();
    const settings = openTab(previous, "settings");
    expect(names(settings)).toEqual(["Home", "Settings"]);
    expect(settings.routes[0]?.key).toBe(previous.routes[0]?.key);
    const back = apply(settings, StackActions.pop());
    expect(names(back)).toEqual(["Home"]);
    expect(back.routes[0]?.key).toBe(previous.routes[0]?.key);
  });
});
