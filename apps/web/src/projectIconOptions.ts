import {
  ProjectMonogramText,
  type ProjectIconColor,
  type ProjectIconOverride,
} from "@t3tools/contracts";
import { countProjectMonogramGraphemes } from "@t3tools/shared/projectMonogram";
import * as Schema from "effect/Schema";
import { msg, type Msg } from "gt-react";
import { lucideIconNames } from "./lib/lucideIconByName";
import { deriveProjectIdentity } from "./projectIdentity";
export { PROJECT_ICON_COLORS, projectIconColorClassName } from "./projectIconColors";

const isProjectMonogramText = Schema.is(ProjectMonogramText);

export const PROJECT_ICON_CATEGORIES: ReadonlyArray<{
  readonly label: string | Msg;
  readonly icons: ReadonlyArray<string>;
}> = [
  {
    label: msg({ context: "icon picker section" })`Work`,
    icons: [
      "briefcase",
      "kanban",
      "list-todo",
      "clipboard-list",
      "calendar",
      "target",
      "flag",
      "trophy",
      "presentation",
      "chart-line",
      "chart-pie",
      "users",
      "message-square",
      "mail",
      "inbox",
      "megaphone",
      "handshake",
    ],
  },
  {
    label: msg({ context: "icon picker section" })`Code`,
    icons: [
      "folder-code",
      "code-2",
      "terminal",
      "braces",
      "bug",
      "git-branch",
      "git-pull-request",
      "git-merge",
      "git-commit-horizontal",
      "server",
      "database",
      "cpu",
      "bot",
      "sparkles",
      "workflow",
      "blocks",
      "puzzle",
      "cloud-cog",
    ],
  },
  {
    label: msg({ context: "icon picker section" })`Files`,
    icons: [
      "folder",
      "folder-open",
      "folder-git-2",
      "file",
      "file-text",
      "file-code",
      "files",
      "archive",
      "book-open",
      "notebook-pen",
      "bookmark",
      "image",
      "paperclip",
      "package",
    ],
  },
  {
    label: msg({ context: "icon picker section" })`Status`,
    icons: [
      "circle-check",
      "circle-alert",
      "circle-dot",
      "clock",
      "hourglass",
      "timer",
      "eye",
      "shield-check",
      "lock",
      "flame",
      "zap",
      "star",
      "heart",
      "pin",
      "bell",
    ],
  },
  {
    label: msg({ context: "icon picker section" })`Objects`,
    icons: [
      "rocket",
      "wrench",
      "cog",
      "lightbulb",
      "flask-conical",
      "key",
      "palette",
      "pen-tool",
      "camera",
      "music",
      "gamepad-2",
      "gift",
      "coffee",
      "shopping-bag",
      "brain",
    ],
  },
  {
    label: msg({ context: "icon picker section" })`Places`,
    icons: [
      "globe-2",
      "cloud",
      "smartphone",
      "monitor",
      "layers-3",
      "house",
      "map",
      "compass",
      "plane",
      "leaf",
      "sun",
      "moon",
    ],
  },
];

const ICON_KEYWORDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  agent: ["bot", "sparkles", "brain"],
  ai: ["bot", "sparkles", "brain"],
  api: ["server", "braces", "workflow"],
  chat: ["message-square", "mail", "inbox"],
  data: ["database", "chart-line", "chart-pie"],
  deploy: ["rocket", "cloud", "package"],
  design: ["palette", "pen-tool", "image"],
  docs: ["book-open", "file-text", "notebook-pen"],
  done: ["circle-check", "trophy", "flag"],
  idea: ["lightbulb", "sparkles"],
  mobile: ["smartphone"],
  personal: ["heart", "house", "coffee"],
  pr: ["git-pull-request", "git-merge"],
  "pull request": ["git-pull-request", "git-merge"],
  release: ["rocket", "package", "flag"],
  review: ["eye", "git-pull-request", "message-square"],
  security: ["shield-check", "lock", "key"],
  settings: ["cog", "wrench"],
  task: ["list-todo", "clipboard-list", "circle-check"],
  test: ["flask-conical", "bug", "circle-check"],
  urgent: ["flame", "zap", "circle-alert"],
  wait: ["hourglass", "clock", "timer"],
  web: ["globe-2", "monitor"],
  work: ["briefcase", "kanban", "list-todo"],
};

export const MAX_ICON_RESULTS = 120;

export const PROJECT_EMOJI_CATEGORIES: ReadonlyArray<{
  readonly label: string | Msg;
  readonly emojis: ReadonlyArray<{ readonly emoji: string; readonly label: string | Msg }>;
}> = [
  {
    label: msg({ context: "emoji picker section" })`Work and tech`,
    emojis: [
      { emoji: "💻", label: msg({ context: "emoji name, project icon" })`Computer` },
      { emoji: "🖥️", label: msg({ context: "emoji name, project icon" })`Desktop` },
      { emoji: "⌨️", label: msg({ context: "emoji name, project icon" })`Keyboard` },
      { emoji: "📱", label: msg({ context: "emoji name, project icon" })`Mobile` },
      { emoji: "🌐", label: msg({ context: "emoji name, project icon" })`Web` },
      { emoji: "🤖", label: msg({ context: "emoji name, project icon" })`Robot` },
      { emoji: "🧠", label: msg({ context: "emoji name, project icon" })`Brain` },
      { emoji: "⚙️", label: msg({ context: "emoji name, project icon" })`Gear` },
      { emoji: "🛠️", label: msg({ context: "emoji name, project icon" })`Tools` },
      { emoji: "🔧", label: msg({ context: "emoji name, project icon" })`Wrench` },
      { emoji: "🧪", label: msg({ context: "emoji name, project icon" })`Test tube` },
      { emoji: "🗄️", label: msg({ context: "emoji name, project icon" })`Database` },
      { emoji: "☁️", label: msg({ context: "emoji name, project icon" })`Cloud` },
      { emoji: "📦", label: msg({ context: "emoji name, project icon" })`Package` },
      { emoji: "🧩", label: msg({ context: "emoji name, project icon" })`Puzzle` },
      { emoji: "🔒", label: msg({ context: "emoji name, project icon" })`Lock` },
      { emoji: "🔑", label: msg({ context: "emoji name, project icon" })`Key` },
      { emoji: "🐛", label: msg({ context: "emoji name, project icon" })`Bug` },
    ],
  },
  {
    label: msg({ context: "emoji picker section" })`Status`,
    emojis: [
      { emoji: "🚀", label: msg({ context: "emoji name, project icon" })`Rocket` },
      { emoji: "✨", label: msg({ context: "emoji name, project icon" })`Sparkles` },
      { emoji: "⚡", label: msg({ context: "emoji name, project icon" })`Lightning` },
      { emoji: "🔥", label: msg({ context: "emoji name, project icon" })`Fire` },
      { emoji: "💡", label: msg({ context: "emoji name, project icon" })`Idea` },
      { emoji: "🎯", label: msg({ context: "emoji name, project icon" })`Target` },
      { emoji: "✅", label: msg({ context: "emoji name, project icon" })`Check` },
      { emoji: "⏳", label: msg({ context: "emoji name, project icon" })`Hourglass` },
      { emoji: "📌", label: msg({ context: "emoji name, project icon" })`Pin` },
      { emoji: "🚧", label: msg({ context: "emoji name, project icon" })`Construction` },
      { emoji: "⭐", label: msg({ context: "emoji name, project icon" })`Star` },
      { emoji: "🏁", label: msg({ context: "emoji name, project icon" })`Finish flag` },
      { emoji: "📣", label: msg({ context: "emoji name, project icon" })`Megaphone` },
      { emoji: "💬", label: msg({ context: "emoji name, project icon" })`Speech bubble` },
      { emoji: "👀", label: msg({ context: "emoji name, project icon" })`Eyes` },
      { emoji: "❤️", label: msg({ context: "emoji name, project icon" })`Heart` },
    ],
  },
  {
    label: msg({ context: "emoji picker section" })`Docs and data`,
    emojis: [
      { emoji: "📚", label: msg({ context: "emoji name, project icon" })`Books` },
      { emoji: "📝", label: msg({ context: "emoji name, project icon" })`Memo` },
      { emoji: "📄", label: msg({ context: "emoji name, project icon" })`Page` },
      { emoji: "📁", label: msg({ context: "emoji name, project icon" })`Folder` },
      { emoji: "🗂️", label: msg({ context: "emoji name, project icon" })`Dividers` },
      { emoji: "📊", label: msg({ context: "emoji name, project icon" })`Bar chart` },
      { emoji: "📈", label: msg({ context: "emoji name, project icon" })`Chart` },
      { emoji: "🗓️", label: msg({ context: "emoji name, project icon" })`Calendar` },
      { emoji: "📎", label: msg({ context: "emoji name, project icon" })`Paperclip` },
      { emoji: "🔖", label: msg({ context: "emoji name, project icon" })`Bookmark` },
    ],
  },
  {
    label: msg({ context: "emoji picker section" })`Fun and life`,
    emojis: [
      { emoji: "🎮", label: msg({ context: "emoji name, project icon" })`Game` },
      { emoji: "🎵", label: msg({ context: "emoji name, project icon" })`Music` },
      { emoji: "🎬", label: msg({ context: "emoji name, project icon" })`Movie` },
      { emoji: "🖼️", label: msg({ context: "emoji name, project icon" })`Picture` },
      { emoji: "🎨", label: msg({ context: "emoji name, project icon" })`Palette` },
      { emoji: "📷", label: msg({ context: "emoji name, project icon" })`Camera` },
      { emoji: "🛍️", label: msg({ context: "emoji name, project icon" })`Shopping` },
      { emoji: "☕", label: msg({ context: "emoji name, project icon" })`Coffee` },
      { emoji: "🍕", label: msg({ context: "emoji name, project icon" })`Pizza` },
      { emoji: "🏠", label: msg({ context: "emoji name, project icon" })`Home` },
      { emoji: "✈️", label: msg({ context: "emoji name, project icon" })`Plane` },
      { emoji: "🌱", label: msg({ context: "emoji name, project icon" })`Seedling` },
      { emoji: "🌍", label: msg({ context: "emoji name, project icon" })`Globe` },
      { emoji: "🦄", label: msg({ context: "emoji name, project icon" })`Unicorn` },
      { emoji: "🐙", label: msg({ context: "emoji name, project icon" })`Octopus` },
      { emoji: "🐳", label: msg({ context: "emoji name, project icon" })`Whale` },
      { emoji: "🦊", label: msg({ context: "emoji name, project icon" })`Fox` },
    ],
  },
];

export function filterProjectIconNames(query: string): ReadonlyArray<string> {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/[\s-]+/)
    .filter(Boolean);
  if (tokens.length === 0) return PROJECT_ICON_CATEGORIES.flatMap((category) => category.icons);
  const phrase = tokens.join(" ");
  const exact = tokens.join("-");
  const keywordHits = Object.entries(ICON_KEYWORDS)
    .filter(([keyword]) => phrase.length > 1 && keyword.startsWith(phrase))
    .flatMap(([, names]) => names);
  const nameHits = lucideIconNames.filter((name) => tokens.every((token) => name.includes(token)));
  const rank = (name: string) => (name === exact ? 0 : name.startsWith(tokens[0] ?? "") ? 1 : 2);
  const ranked = nameHits.toSorted((a, b) => rank(a) - rank(b));
  const exactHits = ranked.filter((name) => name === exact);
  return [...new Set([...exactHits, ...keywordHits, ...ranked])].slice(0, MAX_ICON_RESULTS);
}

const MAX_EMOJI_LENGTH = 32;

// The server also rejects monograms longer than two graphemes (ProjectCommands.ts).
export function isValidProjectMonogram(text: string): boolean {
  if (!isProjectMonogramText(text)) return false;
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return countProjectMonogramGraphemes(text, segmenter) <= 2;
}

export function firstEmoji(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(trimmed);
  const segment = segments[Symbol.iterator]().next().value?.segment;
  const isFlag = /^\p{Regional_Indicator}{2}$/u.test(segment ?? "");
  const isKeycap = /^[#*0-9]️?⃣$/u.test(segment ?? "");
  if (
    !segment ||
    segment.length > MAX_EMOJI_LENGTH ||
    (!/\p{Extended_Pictographic}/u.test(segment) && !isFlag && !isKeycap)
  ) {
    return null;
  }
  return segment;
}

const DEFAULT_ICON = "folder-code";

export interface ProjectIconDraft {
  readonly mode: ProjectIconOverride["kind"];
  readonly iconName: string;
  readonly color: ProjectIconColor;
  readonly letters: string;
  readonly emoji: string;
}

export function initialProjectIconDraft(
  current: ProjectIconOverride | null,
  name: string,
): ProjectIconDraft {
  const automatic = deriveProjectIdentity(name);
  return {
    mode: current?.kind ?? "lucide",
    iconName: current?.kind === "lucide" ? current.name : DEFAULT_ICON,
    color: current && current.kind !== "emoji" ? current.color : automatic.color,
    letters: current?.kind === "monogram" ? current.text : automatic.monogram,
    emoji: current?.kind === "emoji" ? current.emoji : "💻",
  };
}

function normalizeMonogram(letters: string): string {
  return letters.normalize("NFKC").trim().toUpperCase();
}

/** Null when the monogram letters are not valid yet. */
export function projectIconFromDraft(draft: ProjectIconDraft): ProjectIconOverride | null {
  if (draft.mode === "lucide") return { kind: "lucide", name: draft.iconName, color: draft.color };
  if (draft.mode === "emoji") return { kind: "emoji", emoji: draft.emoji };
  const text = normalizeMonogram(draft.letters);
  return isValidProjectMonogram(text) ? { kind: "monogram", text, color: draft.color } : null;
}
