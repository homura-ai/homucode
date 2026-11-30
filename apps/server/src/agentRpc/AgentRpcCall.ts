import { ORCHESTRATION_PROTOCOL_VERSION, WsRpcGroup } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as Stream from "effect/Stream";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as RpcSchema from "effect/rpc/RpcSchema";
import * as Socket from "effect/socket/Socket";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  AGENT_RPC_EXCLUDED_METHODS,
  AGENT_RPC_SESSION_SCOPES,
  AGENT_RPC_SESSION_SUBJECT,
} from "./AgentRpcAccess.ts";

export class AgentRpcCallError extends Schema.TaggedError<AgentRpcCallError>()(
  "AgentRpcCallError",
  {
    message: Schema.String,
    /** Authorization refused it, as when Settings restrict it for agents. */
    denied: Schema.optionalKey(Schema.Boolean),
  },
) {}

// Revoked when the call ends; the TTL bounds it if that never runs.
const SESSION_TTL = Duration.minutes(30);

const describe = (error: unknown): string => {
  const tag = Predicate.hasProperty(error, "_tag") ? String(error._tag) : undefined;
  const message = Predicate.hasProperty(error, "message") ? String(error.message) : String(error);
  return tag === undefined || message.startsWith(tag) ? message : `${tag}: ${message}`;
};

/** Contract schemas need no services; a method is chosen at run time, so its types are erased. */
type WireCodec = Schema.Codec<unknown, unknown>;
type CallFailure = { readonly _tag: string };
interface WireRpc {
  readonly payloadSchema: WireCodec;
  readonly successSchema: WireCodec;
}

const callError = (error: unknown) =>
  new AgentRpcCallError({
    message: describe(error),
    ...(Predicate.isTagged(error, "EnvironmentAuthorizationError") ? { denied: true } : {}),
  });

/**
 * Calls a client RPC method on the server at `origin` as an agent session, so
 * the restrictions in Settings apply. `input` and every item out are in the
 * method's JSON wire form. A unary method yields one item; a stream yields each.
 */
export const callAgentRpc = (
  origin: string,
  method: string,
  input: unknown,
): Stream.Stream<unknown, AgentRpcCallError, EnvironmentAuth.EnvironmentAuth> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const rpc: WireRpc | undefined = WsRpcGroup.requests.get(method);
      if (rpc === undefined || Object.hasOwn(AGENT_RPC_EXCLUDED_METHODS, method)) {
        return yield* new AgentRpcCallError({
          message: `No agent-callable RPC method named ${method}. List them with \`t3 rpc --list\`.`,
        });
      }
      // Each call reaches one method chosen at run time, so its codecs are built here.
      const decodePayload = Schema.decodeUnknownEffect(rpc.payloadSchema);
      const payload = yield* decodePayload(
        input === undefined && !SchemaAST.isVoid(rpc.payloadSchema.ast) ? {} : input,
      ).pipe(
        Effect.mapError(
          (error) =>
            new AgentRpcCallError({
              message: `Invalid input for ${method}: ${error.message}\nSee its input with \`t3 rpc ${method} --schema\`.`,
            }),
        ),
      );

      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const session = yield* Effect.acquireRelease(
        auth.issueSession({
          subject: AGENT_RPC_SESSION_SUBJECT,
          label: "t3 rpc",
          scopes: AGENT_RPC_SESSION_SCOPES,
          ttl: SESSION_TTL,
        }),
        ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.ignore({ log: true })),
      );
      const ticket = yield* auth.issueWebSocketTicket(session, { use: "rpc" });
      const url = new URL("/ws", origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("orchestrationProtocol", String(ORCHESTRATION_PROTOCOL_VERSION));
      url.searchParams.set("wsTicket", Redacted.value(ticket.ticket));
      const protocol = yield* Layer.build(
        RpcClient.layerProtocolSocket().pipe(
          Layer.provide(RpcSerialization.layerJson),
          Layer.provide(
            Socket.layerWebSocket(url.href).pipe(
              Layer.provide(Socket.layerWebSocketConstructorGlobal),
            ),
          ),
        ),
      );
      const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
      const call = (client as unknown as Record<string, (payload: unknown) => unknown>)[method]!;

      if (RpcSchema.isStreamSchema(rpc.successSchema)) {
        const encode = Schema.encodeUnknownEffect(rpc.successSchema.success as WireCodec);
        return (call(payload) as Stream.Stream<unknown, CallFailure>).pipe(
          Stream.mapEffect((item) => encode(item)),
          Stream.mapError(callError),
        );
      }
      const encode = Schema.encodeUnknownEffect(rpc.successSchema);
      return Stream.fromEffect(
        (call(payload) as Effect.Effect<unknown, CallFailure>).pipe(
          Effect.flatMap((result) => encode(result)),
          Effect.mapError(callError),
        ),
      );
    }).pipe(
      Effect.mapError((error) => (error._tag === "AgentRpcCallError" ? error : callError(error))),
    ),
  );
