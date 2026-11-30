import {
  type AgentRpcRestriction,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type AuthEnvironmentScope,
  AuthEnvironmentMaintainScope,
  AuthFilesystemWriteScope,
  AuthGrantScope,
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
  EnvironmentAuthorizationError,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type ProjectMutation,
  type ServerSettingsPatch,
  WS_METHODS,
  WsRpcGroup,
  authScopeRequiredResponse,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as RpcSchema from "effect/rpc/RpcSchema";
import type * as RpcGroup from "effect/rpc/RpcGroup";

import { requiredScopeForRpcMethod } from "../auth/RpcAuthorization.ts";

type WsRpcMethod = RpcGroup.Rpcs<typeof WsRpcGroup>["_tag"];

/** Sessions with this subject come from `t3 rpc` or the `t3_rpc` MCP tool. */
export const AGENT_RPC_SESSION_SUBJECT = "agent-rpc";

/** Everything a person can grant; the Settings restrictions then take parts away per call. */
export const AGENT_RPC_SESSION_SCOPES: ReadonlyArray<AuthEnvironmentScope> =
  AuthGrantScope.literals;

/** Client methods agents cannot call, each with why. Everything else in `WsRpcGroup` is reachable. */
export const AGENT_RPC_EXCLUDED_METHODS: Partial<Record<WsRpcMethod, string>> = {
  [WS_METHODS.serverReportClientActivity]:
    "A window reports its own focus here; a call from an agent would claim a window is open.",
  [WS_METHODS.previewReportProfiles]: "The desktop app reports its own browser profiles here.",
  [WS_METHODS.previewReportStatus]: "The desktop app reports its own browser tabs here.",
};

const RESTRICTION_SCOPES: Record<AgentRpcRestriction, ReadonlyArray<AuthEnvironmentScope>> = {
  access: [
    AuthAccessReadScope,
    AuthAccessWriteScope,
    AuthRelayReadScope,
    AuthRelayWriteScope,
    AuthRelayConfigureScope,
  ],
  settings: [AuthSettingsWriteScope],
  credentials: [AuthProvidersManageScope],
  shell: [AuthTerminalOperateScope],
  approvals: [],
  files: [AuthFilesystemWriteScope],
  maintenance: [AuthEnvironmentMaintainScope],
  delete: [],
};

/** The method-level part of a restriction, for what no scope separates. */
const restrictedCall = (
  restriction: AgentRpcRestriction,
  method: string,
  payload: unknown,
): boolean => {
  const command =
    method === ORCHESTRATION_V2_WS_METHODS.dispatchCommand
      ? (payload as OrchestrationV2Command)
      : undefined;
  switch (restriction) {
    case "access": {
      if (method !== WS_METHODS.serverUpdateSettings) {
        return command?.type === "thread.guest-share.close";
      }
      const { patch } = payload as { readonly patch: ServerSettingsPatch };
      return (
        patch.guestSharingEnabled !== undefined || patch.linkedEnvironmentsEnabled !== undefined
      );
    }
    case "credentials":
      return method === WS_METHODS.secretsAnswerRequest;
    case "approvals":
      // Any reply, since one without a decision still resolves a pending approval.
      return command?.type === "runtime-request.respond";
    case "delete":
      return (
        (method === WS_METHODS.projectsMutate &&
          (payload as ProjectMutation).type === "project.delete") ||
        command?.type === "thread.delete"
      );
    default:
      return false;
  }
};

const refused = (message: string, scope: AuthEnvironmentScope) =>
  new EnvironmentAuthorizationError({ message, ...authScopeRequiredResponse(scope) });

/**
 * Why an agent RPC session may not make this call, or undefined when it may.
 * `requiredScopes` are the call's scopes; `restrictions` are the live setting.
 */
function agentRpcRefusal(input: {
  readonly method: string;
  readonly payload: unknown;
  readonly requiredScopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly restrictions: ReadonlyArray<AgentRpcRestriction>;
}): EnvironmentAuthorizationError | undefined {
  const { method, payload, requiredScopes, restrictions } = input;
  const excluded = (AGENT_RPC_EXCLUDED_METHODS as Record<string, string | undefined>)[method];
  if (excluded !== undefined) {
    return refused(`${method} is not available to agents. ${excluded}`, requiredScopes[0]!);
  }
  if (method === WS_METHODS.serverUpdateSettings) {
    const { patch, providerInstanceMutation } = payload as {
      readonly patch: ServerSettingsPatch;
      readonly providerInstanceMutation?: unknown;
    };
    const next = patch.agentRpcRestrictions;
    if (next !== undefined) {
      const lifted = restrictions.filter((restriction) => !next.includes(restriction));
      if (lifted.length > 0) {
        return refused(
          `Only a person in Settings can lift agent restrictions (${lifted.join(", ")}).`,
          AuthSettingsWriteScope,
        );
      }
      // Adding restrictions is always allowed, even while settings are restricted.
      const onlyRestrictions = Object.entries(patch).every(
        ([key, value]) => key === "agentRpcRestrictions" || value === undefined,
      );
      if (onlyRestrictions && providerInstanceMutation === undefined) return undefined;
    }
  }
  for (const restriction of restrictions) {
    const scope = requiredScopes.find((required) =>
      RESTRICTION_SCOPES[restriction].includes(required),
    );
    if (scope !== undefined || restrictedCall(restriction, method, payload)) {
      return refused(
        `Settings turn off "${restriction}" for agents, which ${method} needs. Only a person in Settings can turn it back on.`,
        scope ?? AuthOrchestrationOperateScope,
      );
    }
  }
  return undefined;
}

/**
 * The further check the `/ws` route runs for a session: agent sessions are
 * held to `restrictions`, read per call so a change applies at once.
 */
export const agentRpcCheck = (
  subject: string,
  restrictions: Effect.Effect<ReadonlyArray<AgentRpcRestriction>>,
) =>
  subject !== AGENT_RPC_SESSION_SUBJECT
    ? undefined
    : (method: string, payload: unknown, requiredScopes: ReadonlyArray<AuthEnvironmentScope>) =>
        Effect.flatMap(restrictions, (current) => {
          const refusal = agentRpcRefusal({
            method,
            payload,
            requiredScopes,
            restrictions: current,
          });
          return refusal === undefined ? Effect.void : Effect.fail(refusal);
        });

export interface AgentRpcMethod {
  readonly method: WsRpcMethod;
  readonly scope: AuthEnvironmentScope;
  readonly stream: boolean;
}

const rpcOf = (method: string) => WsRpcGroup.requests.get(method);

/** The methods agents can call, in contract order. */
export const agentRpcMethods = (): ReadonlyArray<AgentRpcMethod> =>
  Array.from(WsRpcGroup.requests.values())
    .filter((rpc) => !Object.hasOwn(AGENT_RPC_EXCLUDED_METHODS, rpc._tag))
    .map((rpc) => ({
      method: rpc._tag,
      scope: requiredScopeForRpcMethod(rpc._tag),
      stream: RpcSchema.isStreamSchema(rpc.successSchema),
    }));

/** The JSON Schema of a method's input, as the caller sends it. */
export const agentRpcInputSchema = (method: string) => {
  const rpc = rpcOf(method);
  if (rpc === undefined) return undefined;
  const document = Schema.toJsonSchemaDocument(rpc.payloadSchema);
  return document.definitions && Object.keys(document.definitions).length > 0
    ? { ...document.schema, $defs: document.definitions }
    : document.schema;
};
