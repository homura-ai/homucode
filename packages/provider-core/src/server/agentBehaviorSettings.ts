import type { ServerSettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

const readSetting =
  (key: "claudeSteersSurviveStop" | "claudeHoldBackgroundCommands", fallback: boolean) =>
  <E>(settings: Effect.Effect<ServerSettings, E>): Effect.Effect<boolean> =>
    settings.pipe(
      Effect.map((current) => current[key]),
      Effect.orElseSucceed(() => fallback),
    );

/** Whether a steer Stop left unread is sent again in the next turn. */
export const resendsUnreadSteers = readSetting("claudeSteersSurviveStop", true);

/** Whether a background command keeps its thread Working unless the agent releases it. */
export const holdsBackgroundCommands = readSetting("claudeHoldBackgroundCommands", false);
