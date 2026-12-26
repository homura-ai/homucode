import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

/** How the skills in ~/.agents/skills reach the agents that do not read it: Claude and Antigravity. */
export type SkillSharing = Pick<ServerSettings, "shareAgentsSkills" | "sharedSkillClash">;

export const DEFAULT_SKILL_SHARING: SkillSharing = DEFAULT_SERVER_SETTINGS;

export const readSkillSharing = <E, R>(
  settings: Effect.Effect<ServerSettings, E, R>,
): Effect.Effect<SkillSharing, never, R> =>
  settings.pipe(
    Effect.map(({ shareAgentsSkills, sharedSkillClash }) => ({
      shareAgentsSkills,
      sharedSkillClash,
    })),
    Effect.orElseSucceed(() => DEFAULT_SKILL_SHARING),
  );
