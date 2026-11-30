import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { agentRpcInputSchema, agentRpcMethods } from "../../../agentRpc/AgentRpcAccess.ts";
import { type AgentRpcCallError, callAgentRpc } from "../../../agentRpc/AgentRpcCall.ts";
import * as ServerConfig from "../../../config.ts";
import { readLiveServerRuntimeState } from "../../../serverRuntimeState.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { RpcToolkit } from "./tools.ts";

const SUBSCRIPTION_WAIT = Duration.seconds(10);

const unknownMethod = (method: string) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: `No agent-callable method named ${method}. Call t3_rpc without \`method\` to list them.`,
  });

const failure = (error: AgentRpcCallError) =>
  new OrchestratorMcpFailure({
    code: error.denied === true ? "capability_denied" : "invalid_request",
    message: error.message,
  });

const describeMethods = (): {
  readonly methods: ReadonlyArray<string>;
  readonly subscriptions: ReadonlyArray<string>;
} => {
  const methods = agentRpcMethods();
  return {
    methods: methods.filter(({ stream }) => !stream).map(({ method }) => method),
    subscriptions: methods.filter(({ stream }) => stream).map(({ method }) => method),
  };
};

const call = Effect.fn("RpcTool.call")(function* (
  method: string,
  input: unknown,
  maxItems: number | undefined,
) {
  const entry = agentRpcMethods().find((candidate) => candidate.method === method);
  if (entry === undefined) return yield* unknownMethod(method);
  const config = yield* ServerConfig.ServerConfig;
  const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath).pipe(
    Effect.mapError(unavailable),
  );
  if (Option.isNone(running)) return yield* unavailable();
  const items = callAgentRpc(running.value.origin, method, input);
  if (!entry.stream) {
    const [result] = yield* Stream.runCollect(items).pipe(Effect.mapError(failure));
    return { result };
  }
  const collected = yield* items.pipe(
    Stream.take(maxItems ?? 1),
    Stream.interruptWhen(Effect.sleep(SUBSCRIPTION_WAIT)),
    Stream.runCollect,
    Effect.mapError(failure),
  );
  return { items: Array.from(collected) };
});

export const layer = McpToolAccess.toLayer(RpcToolkit, {
  t3_rpc: McpToolAccess.either(
    ({ method, schema }) => method === undefined || schema === true,
    McpToolAccess.reads(({ method }) =>
      Effect.gen(function* () {
        if (method === undefined) return describeMethods();
        const known = agentRpcMethods().some((entry) => entry.method === method);
        const inputSchema = known ? agentRpcInputSchema(method) : undefined;
        if (inputSchema === undefined) return yield* unknownMethod(method);
        return { inputSchema };
      }),
    ),
    McpToolAccess.writesEnvironment(
      ({ method, input, maxItems }, check) =>
        Effect.gen(function* () {
          // The caller may have stopped or lost access while the user was asked.
          const caller = yield* check;
          if (caller.caller?.automationOrigin !== undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Automation helpers cannot call server methods.",
            });
          }
          return yield* call(method!, input, maxItems);
        }),
      {
        approval: McpToolAccess.approvalPrompt("call a T3 Code server method"),
      },
    ),
  ),
});
