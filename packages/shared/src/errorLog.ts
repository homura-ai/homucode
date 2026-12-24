import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as LogLevel from "effect/LogLevel";
import * as Logger from "effect/Logger";

import { RotatingFileSink, RotatingFileSinkError } from "./logging.ts";
import { redactUrlCredentials, type TraceSink } from "./observability.ts";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 10;
const FAILURE_REPEAT_WINDOW_MS = 60 * 60 * 1000;
const FAILURE_CAUSE_MAX_LENGTH = 1_000;

export interface ErrorLog {
  /** Writes warnings and errors; ignores lower levels. */
  readonly logger: Logger.Logger<unknown, void>;
  /** The same trace sink, also recording failed spans here. */
  readonly recordFailures: (sink: TraceSink) => TraceSink;
}

const disabled: ErrorLog = { logger: Logger.make(() => {}), recordFailures: (sink) => sink };

/**
 * Keeps warnings, errors and failed spans for weeks, where a busy trace file rotates within the hour.
 * Writes are synchronous so the lines before a crash survive it.
 */
export const makeErrorLog = Effect.fn("makeErrorLog")(function* (
  filePath: string,
): Effect.fn.Return<ErrorLog> {
  const sink = yield* Effect.try({
    try: () =>
      new RotatingFileSink({ filePath, maxBytes: MAX_BYTES, maxFiles: MAX_FILES, mode: 0o600 }),
    catch: (cause) => new RotatingFileSinkError({ operation: "initialize", filePath, cause }),
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Error log unavailable", { filePath, cause: error.cause }).pipe(
        Effect.as(undefined),
      ),
    ),
  );
  if (sink === undefined) return disabled;
  const clock = yield* Clock.Clock;

  const write = (format: () => string) => {
    try {
      sink.write(`${redactUrlCredentials(format())}\n`);
    } catch {
      return;
    }
  };

  // Polling repeats the same failure for as long as its cause lasts.
  let windowStartedAt = 0;
  const seen = new Set<string>();
  const isRepeat = (key: string, endedAt: number) => {
    if (endedAt - windowStartedAt >= FAILURE_REPEAT_WINDOW_MS) {
      windowStartedAt = endedAt;
      seen.clear();
    }
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  };

  return {
    logger: Logger.make((options) => {
      if (LogLevel.isLessThan(options.logLevel, "Warn")) return;
      write(() => Logger.formatJson.log(options));
    }),
    recordFailures: (traceSink) => ({
      ...traceSink,
      push(record) {
        traceSink.push(record);
        if (record.type !== "effect-span" || record.exit._tag !== "Failure") return;
        const { cause } = record.exit;
        // Span times are zero when trace timing is off.
        const endedAt = clock.currentTimeMillisUnsafe();
        if (isRepeat(`${record.name}\n${cause.split("\n", 1)[0]}`, endedAt)) return;
        write(() =>
          JSON.stringify({
            level: "FAILURE",
            timestamp: DateTime.formatIso(DateTime.makeUnsafe(endedAt)),
            span: record.name,
            cause: cause.slice(0, FAILURE_CAUSE_MAX_LENGTH),
            traceId: record.traceId,
            spanId: record.spanId,
          }),
        );
      },
    }),
  };
});
