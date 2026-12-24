import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";
import { TestClock } from "effect/testing";

import { makeErrorLog } from "./errorLog.ts";
import { makeLocalFileTracer, type TraceRecord } from "./observability.ts";

const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Any));

it.layer(NodeServices.layer)("error log", (it) => {
  it.effect("keeps warnings, errors and each distinct failure once an hour", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-error-log-" });
      const filePath = path.join(directory, "server.errors.ndjson");
      const errorLog = yield* makeErrorLog(filePath);
      const traced: Array<TraceRecord> = [];
      const sink = errorLog.recordFailures({
        filePath: "unused",
        push: (record) => void traced.push(record),
        flush: Effect.void,
        flushSync: () => {},
        close: () => Effect.void,
      });
      const tracer = yield* makeLocalFileTracer({
        filePath: "unused",
        maxBytes: 1,
        maxFiles: 1,
        batchWindowMs: 1,
        sink,
      });
      const fail = (message: string) =>
        Effect.die(new Error(message)).pipe(Effect.withSpan("lookup"), Effect.exit);

      yield* Effect.gen(function* () {
        yield* Effect.logInfo("routine");
        yield* Effect.logWarning("slow", {
          token: Redacted.make("secret-token"),
          error: new Error("disk full"),
        });
        yield* Effect.logError("GET /ws?wsTicket=secret-ticket").pipe(
          Effect.annotateLogs({ threadId: "thread-1" }),
        );
        yield* Effect.void.pipe(Effect.withSpan("fine"));
        yield* fail("missing");
        yield* fail("missing");
        yield* fail("denied");
        yield* TestClock.adjust("1 hour");
        yield* fail("missing");
      }).pipe(
        Effect.provide(
          Layer.merge(
            Logger.layer([errorLog.logger], { mergeWithExisting: false }),
            Layer.succeed(Tracer.Tracer, tracer),
          ),
        ),
      );

      const text = yield* fileSystem.readFileString(filePath);
      const lines = text
        .trim()
        .split("\n")
        .map((line) => decodeLine(line));
      assert.deepStrictEqual(
        lines.map((line) => [line.level, line.cause?.split("\n")[0]]),
        [
          ["WARN", undefined],
          ["ERROR", undefined],
          ["FAILURE", "Error: missing"],
          ["FAILURE", "Error: denied"],
          ["FAILURE", "Error: missing"],
        ],
      );
      assert.include(text, "disk full");
      assert.equal(lines[1].annotations.threadId, "thread-1");
      assert.notInclude(text, "secret-t");
      assert.lengthOf(traced, 5);
      assert.equal((yield* fileSystem.stat(filePath)).mode & 0o777, 0o600);
    }),
  );
});
