import {
  type OrchestrationV2TurnItem,
  type OrchestrationV2UserInputQuestion,
  type UserInputAttachmentAnswerPayload,
} from "@t3tools/contracts";
import { getQuestionAnswerText, questionAnswerEntries } from "@t3tools/shared/questionAnswers";
import { mSource, msg, type M } from "gt-i18n";

export { getQuestionAnswerText } from "@t3tools/shared/questionAnswers";

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

type AnsweredQuestion = Pick<OrchestrationV2UserInputQuestion, "id" | "options">;

export function userInputRequestQuestions(
  item: OrchestrationV2TurnItem | undefined,
): ReadonlyArray<OrchestrationV2UserInputQuestion> | undefined {
  return item?.type === "user_input_request" ? item.questions : undefined;
}

export function noneSelectedLabel(resolve: M = mSource) {
  return resolve(msg("None selected"));
}

export function getQuestionAnswerHistory(
  answer: UserInputAttachmentAnswerPayload,
  questions: ReturnType<typeof userInputRequestQuestions>,
  resolve: M = mSource,
) {
  const entries = questionAnswerEntries(answer, questions).map(({ noneSelected, ...entry }) => ({
    ...entry,
    text: noneSelected ? noneSelectedLabel(resolve) : entry.text,
  }));
  const preview =
    entries
      .map((entry) => entry.text)
      .filter(Boolean)
      .join(" · ") ||
    entries.flatMap((entry) => entry.attachments.map((file) => file.name)).join(", ");
  return { entries, preview: preview.replace(/\s+/g, " ").trim() };
}

export function getQuestionTextPreview(answer: UserInputAttachmentAnswerPayload): string {
  return Object.values(answer.questionTextById ?? {})
    .map((text) => text.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}

export function getQuestionAnswerPreview(
  answer: UserInputAttachmentAnswerPayload,
  questions?: ReadonlyArray<AnsweredQuestion>,
): string {
  const answers = Object.entries(answer.answers)
    .map(([questionId, value]) =>
      getQuestionAnswerText(
        value,
        questions?.find((question) => question.id === questionId),
      ),
    )
    .filter(Boolean);
  const attachments = Object.values(answer.attachmentsByQuestionId)
    .flat()
    .map((attachment) => attachment.name);
  return (
    answers.length > 0
      ? answers.join(" · ")
      : attachments.length > 0
        ? attachments.join(", ")
        : Object.values(answer.questionTextById ?? {}).join(" · ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

export function hasQuestionAnswer(answer: UserInputAttachmentAnswerPayload): boolean {
  return (
    Object.values(answer.answers).some((value) => getQuestionAnswerText(value)) ||
    Object.values(answer.attachmentsByQuestionId).some((attachments) => attachments.length > 0)
  );
}

function answerStrings(value: unknown): ReadonlyArray<string> {
  if (typeof value === "string") return value.trim() ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(answerStrings);
  const nested = record(value);
  return nested ? answerStrings(nested.answers) : [];
}

/** Splits an answer into the option labels it picked and any typed text. */
export function getQuestionAnswerSelection(
  question: Pick<OrchestrationV2UserInputQuestion, "options" | "multiSelect">,
  value: unknown,
): { readonly selectedLabels: ReadonlySet<string>; readonly customText: string } {
  // Options with an explicit value were submitted as that value, not their label.
  const labels = new Map(
    question.options.flatMap((option) =>
      option.value === undefined
        ? [[option.label, option.label] as const]
        : [[option.label, option.label] as const, [option.value, option.label] as const],
    ),
  );
  const selectedLabels = new Set<string>();
  const custom: string[] = [];
  for (const text of answerStrings(value)) {
    const trimmed = text.trim();
    // Claude joins multi-select labels with ", " before they reach the provider.
    const parts = question.multiSelect ? trimmed.split(", ") : [trimmed];
    const label = labels.get(trimmed);
    if (label !== undefined) selectedLabels.add(label);
    else if (parts.length > 1 && parts.every((part) => labels.has(part)))
      for (const part of parts) selectedLabels.add(labels.get(part)!);
    else custom.push(getQuestionAnswerText(text));
  }
  return { selectedLabels, customText: custom.filter(Boolean).join(", ") };
}
