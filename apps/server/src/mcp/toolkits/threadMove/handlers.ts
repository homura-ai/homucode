import { OrchestratorMcpFailure, ThreadBundle } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ThreadEnvironmentMover from "../../../peer/ThreadEnvironmentMover.ts";
import * as ThreadBundleService from "../../../project/ThreadBundleService.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller } from "../../threadAccess.ts";
import { ThreadMoveToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const decodeBundle = Schema.decodeUnknownEffect(ThreadBundle);

export const layer = McpToolAccess.toLayer(ThreadMoveToolkit, {
  t3_thread_move: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { scope, caller, limits } = yield* readCaller();
        // The link would see this environment's session, not the link that started this work.
        yield* assertNotLinked({ scope, caller }, "use this environment's links");
        if (caller?.automationOrigin !== undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Automation helpers cannot create agents.",
          });
        }
        const threadId = input.threadId ?? caller?.id;
        if (threadId === undefined) return yield* invalid("This action needs `threadId`.");
        if (input.toEnvironmentId === scope.environmentId) {
          return yield* invalid(
            "That is this environment. To move a thread between projects here, use t3_thread_organize `move_project`.",
          );
        }
        const mover = yield* ThreadEnvironmentMover.ThreadEnvironmentMover;
        const result = yield* mover.moveThread({
          threadId,
          toEnvironmentId: input.toEnvironmentId,
          projectId: input.projectId,
          action: input.action ?? "move",
          continuationPrompt: input.continuationPrompt,
          limits,
          ...(caller === undefined
            ? {}
            : {
                sender: {
                  environmentId: scope.environmentId,
                  threadId: caller.id,
                  title: caller.title,
                },
              }),
        });
        if (result.status === "after_turn") {
          const self = threadId === caller?.id;
          return {
            status: "after_turn" as const,
            note: self
              ? "The move starts when this turn ends, so end your turn now. If it fails, a message here says why."
              : "The thread has work running; it moves when that work ends. If it fails, a message in that thread says why.",
          };
        }
        return {
          ...result,
          link: McpInvocationContext.threadLinkFor(
            { environmentId: input.toEnvironmentId, client: scope.client },
            result.threadId,
          ),
        };
      }),
  ),
  [ThreadEnvironmentMover.BUNDLE_IMPORT_TOOL]: McpToolAccess.startsThreads(
    () => ({}),
    (input, modes) =>
      Effect.gen(function* () {
        const bundle = yield* decodeBundle(input.bundle).pipe(
          Effect.mapError(() =>
            invalid("The thread bundle does not match this version. Update both environments."),
          ),
        );
        const bundles = yield* ThreadBundleService.ThreadBundleService;
        return yield* bundles
          .importThread({
            projectId: input.projectId,
            bundle,
            runtimeMode: modes.runtimeMode,
            interactionMode: modes.interactionMode,
            ...(modes.linkOrigin === undefined ? {} : { linkOrigin: modes.linkOrigin }),
          })
          .pipe(Effect.mapError((error) => invalid(error.message)));
      }),
    "stamped",
  ),
});
