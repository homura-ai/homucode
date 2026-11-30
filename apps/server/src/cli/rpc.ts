import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import { agentRpcInputSchema, agentRpcMethods } from "../agentRpc/AgentRpcAccess.ts";
import { callAgentRpc } from "../agentRpc/AgentRpcCall.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const readInput = Effect.fn("cli.rpc.readInput")(function* (argument: Option.Option<string>) {
  if (Option.isNone(argument)) return undefined;
  const text =
    argument.value === "-"
      ? yield* Stdio.Stdio.pipe(
          Effect.flatMap((stdio) => stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)),
        )
      : argument.value;
  if (text.trim().length === 0) return undefined;
  return yield* decodeJson(text).pipe(
    Effect.mapError(
      (error) =>
        new CliError.UserError({ cause: error, userMessage: `Input is not JSON: ${text}` }),
    ),
  );
});

const pretty = (value: unknown) => JSON.stringify(value, null, 2) ?? "null";

export const rpcCommand = Command.make("rpc", {
  ...projectLocationFlags,
  method: Argument.String("method").pipe(
    Argument.withDescription("The RPC method, such as server.getSettings."),
    Argument.optional,
  ),
  input: Argument.String("input").pipe(
    Argument.withDescription("The method's input as JSON, or - to read it from stdin."),
    Argument.optional,
  ),
  list: Flag.Boolean("list").pipe(
    Flag.withDescription("List the methods agents can call, with the scope each needs."),
    Flag.withDefault(false),
  ),
  schema: Flag.Boolean("schema").pipe(
    Flag.withDescription("Print the method's input as JSON Schema instead of calling it."),
    Flag.withDefault(false),
  ),
  limit: Flag.Int("limit").pipe(
    Flag.withDescription("For a subscription, exit after this many items."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Call any server RPC method the app's windows can call, as an agent. Settings decide what agents may not do.",
  ),
  Command.withHandler(
    Effect.fn("cli.rpc")(function* (flags) {
      if (flags.list) {
        const methods = agentRpcMethods();
        const width = Math.max(...methods.map(({ method }) => method.length));
        return yield* Console.log(
          methods
            .map(
              ({ method, scope, stream }) =>
                `${method.padEnd(width)}  ${scope}${stream ? "  (subscription)" : ""}`,
            )
            .join("\n"),
        );
      }
      if (Option.isNone(flags.method)) {
        return yield* new CliError.UserError({
          cause: "method",
          userMessage: "Name a method, or list them with `t3 rpc --list`.",
        });
      }
      const method = flags.method.value;
      if (flags.schema) {
        const known = agentRpcMethods().some((entry) => entry.method === method);
        const schema = known ? agentRpcInputSchema(method) : undefined;
        if (schema === undefined) {
          return yield* new CliError.UserError({
            cause: method,
            userMessage: `No agent-callable RPC method named ${method}. List them with \`t3 rpc --list\`.`,
          });
        }
        return yield* Console.log(pretty(schema));
      }
      const input = yield* readInput(flags.input);
      const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
        quietLogs: true,
      });
      const state = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
      if (Option.isNone(state)) {
        return yield* new CliError.UserError({
          cause: config.baseDir,
          userMessage: `No running T3 Code server uses ${config.baseDir}. Start T3 Code, then retry.`,
        });
      }
      // Subscriptions print one item per line, as JSON Lines.
      const stream = agentRpcMethods().some((entry) => entry.method === method && entry.stream);
      const items = callAgentRpc(state.value.origin, method, input);
      yield* (Option.isSome(flags.limit) ? Stream.take(items, flags.limit.value) : items).pipe(
        Stream.runForEach((item) => Console.log(stream ? JSON.stringify(item) : pretty(item))),
        Effect.mapError(
          (error) => new CliError.UserError({ cause: error, userMessage: error.message }),
        ),
        Effect.provideService(References.MinimumLogLevel, "Error"),
        Effect.provide(
          EnvironmentAuth.layerRuntime.pipe(
            Layer.provide(ServerConfig.layer(config)),
            Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
          ),
        ),
      );
    }),
  ),
);
