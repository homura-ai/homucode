import * as ProjectEnrichment from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import { BackgroundGitEnabled } from "../vcs/BackgroundGit.ts";
import { assert, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as RunFinalization from "./RunFinalizationService.ts";

const layerNoProject = Layer.mergeAll(
  Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
  Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({}),
);

it.effect("background Git disabled preserves workspace refresh without Git or PR work", () => {
  let refreshed = 0;
  const layer = RunFinalization.layerObserver.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerNoProject,
        Layer.mock(WorkspaceEntries.WorkspaceEntries)({
          refresh: () =>
            Effect.sync(() => {
              refreshed++;
            }),
        }),
        Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
          refreshLocalStatus: () => Effect.die("unexpected Git refresh"),
          refreshPullRequestStatus: () => Effect.die("unexpected PR refresh"),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        Layer.mock(PullRequestService.PullRequestService)({
          pollsChecks: () => false,
          refreshAfterTurn: () => Effect.die("unexpected PR invalidation"),
        }),
      ),
    ),
  );
  return Effect.gen(function* () {
    const observer = yield* RunFinalization.RunFinalizationObserver;
    yield* observer.refresh({
      cwd: "/repo",
      threadId: ThreadId.make("thread"),
      runId: RunId.make("run"),
    });
    yield* observer.refreshAfterTurn(ProjectId.make("project"));
    assert.strictEqual(refreshed, 1);
  }).pipe(Effect.provide(layer), Effect.provideService(BackgroundGitEnabled, false), Effect.scoped);
});
