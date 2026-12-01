import * as AzureDevOpsDriver from "@t3tools/source-control-azure-devops/server/driver";
import * as BitbucketDriver from "@t3tools/source-control-bitbucket/server/driver";
import * as CursorOriginDriver from "@t3tools/source-control-cursor-origin/server/driver";
import { builtInSourceControlDefinitions } from "@t3tools/source-control-definitions/registry";
import * as ForgejoDriver from "@t3tools/source-control-forgejo/server/driver";
import * as GitCafeDriver from "@t3tools/source-control-gitcafe/server/driver";
import * as GitHubDriver from "@t3tools/source-control-github/server/driver";
import * as GitLabDriver from "@t3tools/source-control-gitlab/server/driver";
import * as TanStackSourceDriver from "@t3tools/source-control-tanstack-source/server/driver";

/**
 * In the shared registry's order, which is the order hosts are listed and probed in. Feature
 * flags leave some out; see `builtInDrivers.ts`.
 */
export const BUILT_IN_SOURCE_CONTROL_DRIVER_LIST = [
  GitHubDriver.driver,
  CursorOriginDriver.driver,
  GitLabDriver.driver,
  GitCafeDriver.driver,
  TanStackSourceDriver.driver,
  ForgejoDriver.driver,
  BitbucketDriver.driver,
  AzureDevOpsDriver.driver,
];

export const sourceControlDefinitions = builtInSourceControlDefinitions;

/** A host CLI command that merges or closes a change request, such as `gh pr merge`. */
export const isChangeRequestCloseCommand = (command: string) =>
  sourceControlDefinitions.definitions.some(
    (definition) => definition.changeRequestCloseCommand?.test(command) === true,
  );

// A shell word may join quoted and unquoted parts, as in --body="-R".
const SHELL_TOKEN = /[;&|\n]|(?:\\[^\n]|"(?:\\[\s\S]|[^"\\])*"?|'[^']*'?|[^\s"'\\;&|])+/gu;
const SHELL_QUOTING = /"((?:\\[\s\S]|[^"\\])*)"?|'([^']*)'?|\\([\s\S])/gu;
const SHELL_SEPARATOR = /^[;&|\n]$/u;
// A whole word that names one, so a number inside `--subject "Release 20"` does not. Of the
// hosts' close commands only Azure's selects one with a flag, so `--subject=2026` and
// `--body=<pull request URL>` are option text.
const NAMED_CHANGE_REQUEST = /^(?:--id=)?#?(\d+)$|^(?!-)\S*\/(?:pulls?|merge_requests)\/(\d+)\/?$/u;

const CLOSE_OPTION_VALUES = new Set([
  "--body",
  "-b",
  "--body-file",
  "-F",
  "--subject",
  "-t",
  "--title",
  "--match-head-commit",
  "--message",
  "--comment",
]);

/** The explicit and branch-based targets of merge or close commands in one shell invocation. */
export function changeRequestsClosedBy(command: string): {
  readonly named: ReadonlySet<number | string>;
  readonly implicit: boolean;
} {
  const named = new Set<number | string>();
  let implicit = false;
  for (const { changeRequestCloseCommand: close } of sourceControlDefinitions.definitions) {
    if (close === undefined) continue;
    for (const match of command.matchAll(new RegExp(close.source, `${close.flags}g`))) {
      // Start at the match: Azure's pattern runs through --id to --status.
      let args = command.slice(match.index);
      // A wrapper such as `zsh -lc "gh pr merge 19" > "log"` ends the command at its closing quote.
      const opener = command[match.index - 1];
      if (opener === '"' || opener === "'") {
        const end = args.search(opener === '"' ? /(?<!\\)"/u : /'/u);
        if (end >= 0) args = args.slice(0, end);
      }
      const words: string[] = [];
      for (const [raw] of args.matchAll(SHELL_TOKEN)) {
        if (SHELL_SEPARATOR.test(raw) || /^#(?!\d+$)/u.test(raw)) break;
        words.push(
          raw.replace(
            SHELL_QUOTING,
            (_, double, single, escaped) => double ?? single ?? escaped ?? "",
          ),
        );
      }
      let target: number | string | undefined;
      let repositorySpecified = false;
      let skipValue = false;
      for (const word of words) {
        if (skipValue) {
          skipValue = false;
          continue;
        }
        if (/^(?:-R|--repo)(?:=|$)/u.test(word)) {
          repositorySpecified = true;
          skipValue = !word.includes("=");
          continue;
        }
        if (CLOSE_OPTION_VALUES.has(word)) {
          skipValue = true;
          continue;
        }
        if (target !== undefined) continue;
        const [, number, url] = NAMED_CHANGE_REQUEST.exec(word) ?? [];
        if (number !== undefined || url !== undefined) {
          target = number === undefined ? word : Number(number);
        }
      }
      if (typeof target === "string" || (target !== undefined && !repositorySpecified)) {
        named.add(target);
      } else if (target === undefined && !repositorySpecified) {
        implicit = true;
      }
    }
  }
  return { named, implicit };
}
