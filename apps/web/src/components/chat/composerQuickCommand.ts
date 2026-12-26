import { m } from "~/i18n/messages";
import { msg } from "gt-react";
import type { ModelSelection } from "@t3tools/contracts";
import { parseQuickCommand } from "@t3tools/shared/composerTrigger";

export type QuickCommandSend =
  | { readonly kind: "none" }
  | { readonly kind: "blocked"; readonly title: string; readonly description: string }
  | {
      readonly kind: "send";
      readonly question: string;
      readonly modelSelection: ModelSelection;
      readonly turnOnlyModelSelection: boolean;
    };

export function resolveQuickCommandSend(input: {
  readonly prompt: string;
  readonly quickModelSelection: ModelSelection | null;
  readonly threadStarted: boolean;
}): QuickCommandSend {
  const command = parseQuickCommand(input.prompt);
  if (command === null) return { kind: "none" };
  if (command.question === "") {
    return {
      kind: "blocked",
      title: m(msg("Nothing to ask")),
      description: m(msg("Type a question after /q.")),
    };
  }
  if (input.quickModelSelection === null) {
    return {
      kind: "blocked",
      title: m(msg("No quick model")),
      description: m(msg("Pick a quick model in Settings → Threads to use /q.")),
    };
  }
  return {
    kind: "send",
    question: command.question,
    modelSelection: input.quickModelSelection,
    turnOnlyModelSelection: input.threadStarted,
  };
}
