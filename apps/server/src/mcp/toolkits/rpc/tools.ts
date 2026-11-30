import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as EnvironmentAuth from "../../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const RpcTool = Tool.make("t3_rpc", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    EnvironmentAuth.EnvironmentAuth,
    ServerConfig.ServerConfig,
    FileSystem.FileSystem,
  ],
  description:
    "Call any T3 Code server method the app's windows call, for what no other t3_ tool does. Without `method`, list the methods. With `schema: true`, return the method's input JSON Schema instead of calling it. The user's Settings can turn parts off for agents. Asks the user first below full access.",
  parameters: Schema.Struct({
    method: Schema.optionalKey(
      Schema.String.annotate({ description: "Method name, such as `server.getSettings`." }),
    ),
    input: Schema.optionalKey(
      Schema.Unknown.annotate({ description: "The method's input, as JSON." }),
    ),
    schema: Schema.optionalKey(Schema.Boolean),
    maxItems: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).annotate({
        description: "For a subscription, the most items to return. Default 1.",
      }),
    ),
  }),
  success: Schema.Struct({
    methods: Schema.optionalKey(Schema.Array(Schema.String)),
    subscriptions: Schema.optionalKey(Schema.Array(Schema.String)),
    inputSchema: Schema.optionalKey(Schema.Unknown),
    result: Schema.optionalKey(Schema.Unknown),
    items: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  }),
}).annotate(Tool.Destructive, true);

export const RpcToolkit = Toolkit.make(RpcTool);
