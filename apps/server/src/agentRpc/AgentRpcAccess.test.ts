import {
  type AgentRpcRestriction,
  CommandId,
  RuntimeRequestId,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import { RPC_REQUIRED_SCOPES } from "../auth/RpcAuthorization.ts";
import {
  AGENT_RPC_EXCLUDED_METHODS,
  AGENT_RPC_SESSION_SCOPES,
  AGENT_RPC_SESSION_SUBJECT,
  agentRpcCheck,
  agentRpcInputSchema,
  agentRpcMethods,
} from "./AgentRpcAccess.ts";

describe("agent RPC parity", () => {
  // A method added to the client contract is reachable through `t3 rpc` unless excluded here.
  it("reaches every client RPC method except the deliberate exclusions", () => {
    const reachable = agentRpcMethods().map(({ method }) => method);
    const excluded = Object.keys(AGENT_RPC_EXCLUDED_METHODS);
    expect(excluded.filter((method) => !WsRpcGroup.requests.has(method))).toEqual([]);
    expect(new Set([...reachable, ...excluded])).toEqual(new Set(WsRpcGroup.requests.keys()));
    expect(reachable.filter((method) => excluded.includes(method))).toEqual([]);
  });

  it("describes every reachable method's input as JSON Schema", () => {
    const undescribed = agentRpcMethods()
      .map(({ method }) => method)
      .filter((method) => agentRpcInputSchema(method) === undefined);
    expect(undescribed).toEqual([]);
  });
});

const tested = [
  WS_METHODS.serverUpdateSettings,
  WS_METHODS.terminalWrite,
  WS_METHODS.serverReportClientActivity,
  ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
] as const;
const group = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
      !(tested as ReadonlyArray<string>).includes(tag),
  ),
);

const makeClient = Effect.fn(function* (
  subject: string,
  restrictions: ReadonlyArray<AgentRpcRestriction>,
) {
  const handled = yield* Ref.make<ReadonlyArray<string>>([]);
  const record = (method: string) => Ref.update(handled, (all) => [...all, method]);
  const client = yield* RpcTest.makeClient(group).pipe(
    Effect.provide(
      Layer.mergeAll(
        group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
          record(WS_METHODS.serverUpdateSettings).pipe(Effect.andThen(Effect.die("unused"))),
        ),
        group.toLayerHandler(WS_METHODS.terminalWrite, () => record(WS_METHODS.terminalWrite)),
        group.toLayerHandler(WS_METHODS.serverReportClientActivity, () =>
          record(WS_METHODS.serverReportClientActivity),
        ),
        group.toLayerHandler(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, () =>
          record(ORCHESTRATION_V2_WS_METHODS.dispatchCommand).pipe(
            Effect.andThen(Effect.die("unused")),
          ),
        ),
        RpcAuthorization.layer(
          AGENT_RPC_SESSION_SCOPES,
          undefined,
          agentRpcCheck(subject, Effect.succeed(restrictions)),
        ),
      ),
    ),
  );
  return { client, handled: Ref.get(handled) };
});

const write = {
  threadId: "thread-1",
  terminalId: "default",
  data: "rm -rf build\n",
};
const deleteThread = {
  type: "thread.delete" as const,
  commandId: CommandId.make("command-1"),
  threadId: ThreadId.make("thread-1"),
};
const reply = {
  type: "runtime-request.respond" as const,
  commandId: CommandId.make("command-2"),
  threadId: ThreadId.make("thread-1"),
  requestId: RuntimeRequestId.make("request-1"),
  answers: {},
};
const refused = { _tag: "EnvironmentAuthorizationError" };

describe("agent RPC restrictions", () => {
  it.effect("refuse a restricted call before its handler runs, for agent sessions only", () =>
    Effect.gen(function* () {
      const agent = yield* makeClient(AGENT_RPC_SESSION_SUBJECT, ["shell", "delete", "approvals"]);
      expect(yield* agent.client[WS_METHODS.terminalWrite](write).pipe(Effect.flip)).toMatchObject(
        refused,
      );
      expect(
        yield* agent.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](deleteThread).pipe(
          Effect.flip,
        ),
      ).toMatchObject(refused);
      expect(
        yield* agent.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](reply).pipe(Effect.flip),
      ).toMatchObject(refused);
      expect(yield* agent.handled).toEqual([]);

      const person = yield* makeClient("one-time-token", ["shell", "delete"]);
      yield* person.client[WS_METHODS.terminalWrite](write);
      expect(yield* person.handled).toEqual([WS_METHODS.terminalWrite]);
    }).pipe(Effect.scoped),
  );

  it.effect("let agents add restrictions but never lift one", () =>
    Effect.gen(function* () {
      const { client, handled } = yield* makeClient(AGENT_RPC_SESSION_SUBJECT, ["settings"]);
      const update = (agentRpcRestrictions: ReadonlyArray<AgentRpcRestriction>) =>
        client[WS_METHODS.serverUpdateSettings]({ patch: { agentRpcRestrictions } }).pipe(
          Effect.exit,
        );

      expect(String(yield* update([]))).toContain("Only a person in Settings");
      expect(yield* handled).toEqual([]);
      // Settings are restricted, yet adding a restriction still reaches the handler.
      yield* update(["settings", "shell"]);
      expect(yield* handled).toEqual([WS_METHODS.serverUpdateSettings]);
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { agentRpcRestrictions: ["settings", "shell"], defaultAutoPull: true },
        }).pipe(Effect.flip),
      ).toMatchObject(refused);
      expect(yield* handled).toEqual([WS_METHODS.serverUpdateSettings]);
    }).pipe(Effect.scoped),
  );

  it.effect("refuse excluded methods to agent sessions", () =>
    Effect.gen(function* () {
      const { client, handled } = yield* makeClient(AGENT_RPC_SESSION_SUBJECT, []);
      expect(
        yield* client[WS_METHODS.serverReportClientActivity]({
          clientId: "window-1",
          clientKind: "desktop-renderer",
          visible: true,
          focused: true,
          recentlyInteracted: true,
          scopes: [],
          observedAt: DateTime.makeUnsafe(0),
        }).pipe(Effect.flip),
      ).toMatchObject(refused);
      yield* client[WS_METHODS.terminalWrite](write);
      expect(yield* handled).toEqual([WS_METHODS.terminalWrite]);
    }).pipe(Effect.scoped),
  );
});
