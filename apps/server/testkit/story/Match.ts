import * as DateTime from "effect/DateTime";

export const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Drops `raw` adapter inputs and renders dates as ISO strings so values compare and print stably. */
const normalize = (value: unknown): unknown => {
  if (value instanceof RegExp) return value;
  if (DateTime.isDateTime(value)) return DateTime.formatIso(value);
  if (Array.isArray(value)) return value.map(normalize);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
      if (key !== "raw") out[key] = normalize(field);
    }
    return out;
  }
  return value;
};

const show = (value: unknown): string =>
  JSON.stringify(normalize(value), (_key, field) =>
    field instanceof RegExp ? String(field) : field,
  );

/**
 * A message as its sender typed it: HomuCode stamps the time before it and names the sending
 * device after it, and stories compare the words between unless they spell those out.
 */
const asTyped = (text: string): string =>
  text
    .replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}: /, "")
    .replace(/^\[T3\] This thread is a fork of thread [^\n]+\n\n(?:User message:\n)?/, "")
    .replace(/\n\n\[T3\] (?:Sent from:|Automatic message) [^\n]+$/, "");

/** Object fields match partially, arrays element-wise, regexes test strings, the rest by value. */
export const partial = (expected: unknown, actual: unknown): boolean => {
  if (typeof actual === "string" && (typeof expected === "string" || expected instanceof RegExp)) {
    return [actual, asTyped(actual)].some((text) =>
      expected instanceof RegExp ? expected.test(text) : expected === text,
    );
  }
  if (expected instanceof RegExp) return false;
  const e = normalize(expected);
  const a = normalize(actual);
  if (Array.isArray(e)) {
    return Array.isArray(a) && a.length === e.length && e.every((item, i) => partial(item, a[i]));
  }
  if (isRecord(e)) {
    return isRecord(a) && Object.entries(e).every(([key, field]) => partial(field, a[key]));
  }
  return show(e) === show(a);
};

export const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const brief = (value: unknown, depth = 0): string => {
  if (value instanceof RegExp) return String(value);
  if (DateTime.isDateTime(value)) return DateTime.formatIso(value);
  if (typeof value === "string") return JSON.stringify(clip(value, 32));
  if (Array.isArray(value)) {
    return depth > 0 ? `[${value.length}]` : `[${value.map((v) => brief(v, 1)).join(", ")}]`;
  }
  if (!isRecord(value)) return String(value);
  if (depth > 1) return "{…}";
  const fields = Object.entries(value)
    .filter(([key, field]) => key !== "raw" && field !== undefined)
    .map(([key, field]) => `${key}: ${brief(field, depth + 1)}`);
  return fields.length > 0 ? `{ ${fields.join(", ")} }` : "{}";
};

export const summarize = (value: unknown): string => clip(brief(value), 84);
