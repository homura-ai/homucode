import { builtInSourceControlDefinitions } from "@t3tools/source-control-definitions/registry";
export const sourceControlDefinitions = builtInSourceControlDefinitions;

/** Whether a shell command merges or closes a change request. */
export const isChangeRequestCloseCommand = (command: string): boolean =>
  sourceControlDefinitions.definitions.some(
    (definition) => definition.changeRequestCloseCommand?.test(command) === true,
  );

// A shell word may join quoted and unquoted parts, as in --body="-R".
const SHELL_TOKEN = /[;&|\n]|(?:\\[^\n]|"(?:\\[\s\S]|[^"\\])*"?|'[^']*'?|[^\s"'\\;&|])+/gu;
const SHELL_QUOTING = /"((?:\\[\s\S]|[^"\\])*)"?|'([^']*)'?|\\([\s\S])/gu;
const SHELL_SEPARATOR = /^[;&|\n]$/u;
// A quoted or bare shell word. Used to unwrap shell wrapper scripts such as `/bin/zsh -lc "..."`.
const SHELL_WORD =
  /"((?:\\[\s\S]|[^"\\])*)"?|'([^']*)'?|((?:\\[\s\S]|[^\s"'\\])+(?:(?<==)(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'))?)/gu;
// A whole word that names one, so a number inside `--subject "Release 20"` does not. Of the
// hosts' close commands only Azure's selects one with a flag, so `--subject=2026` and
// `--body=<pull request URL>` are option text.
const NAMED_CHANGE_REQUEST = /^(?:--id=)?(?:#?(\d+)|(https?:\/\/\S+\/(\d+)))$/iu;
// A shell wrapper hides its inner quotes behind its own, as in
// `"gh pr merge --body \"it's done\"'!"'`, so the words are read from the script the shell gets.
const SHELL_WRAPPER = /^\S+ -l?c ((?:"(?:\\[\s\S]|[^"\\])*"|'[^']*')+)$/u;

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
export function changeRequestsClosedBy(input: string): {
  readonly named: ReadonlySet<number | string>;
  readonly implicit: boolean;
} {
  const [, script] = SHELL_WRAPPER.exec(input) ?? [];
  const command =
    script === undefined
      ? input
      : Array.from(
          script.matchAll(SHELL_WORD),
          ([, double, single]) => double?.replace(/\\([\\"$`])/gu, "$1") ?? single,
        ).join("");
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
