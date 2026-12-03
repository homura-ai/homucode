import {
  OrchestrationMessageSentFrom,
  type MessageId,
  type OrchestrationMessageContext,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { messageSourceLine } from "@t3tools/shared/messageSource";

const decodeSentFrom = Schema.decodeUnknownOption(OrchestrationMessageSentFrom);

/**
 * The client a socket's user messages come from, read from what the socket declared when it
 * connected (`readClientAnalyticsProps` in ws.ts). Undefined when it named no known surface.
 */
export function sentFromConnection(
  props: Readonly<Record<string, unknown>>,
): OrchestrationMessageSentFrom | undefined {
  const candidate = {
    surface: props.surface,
    os: props.clientOs,
    deviceType: props.clientDeviceType,
    deviceModel: props.deviceModel,
    browser: props.clientBrowser,
    connectionMethod: props.connectionMethod,
  };
  // Drop each field that does not decode on its own, so one odd value keeps the rest.
  const fields = Object.fromEntries(
    Object.entries(candidate).filter(
      ([key, value]) =>
        value !== undefined &&
        (key === "surface" || decodeSentFrom({ surface: "web", [key]: value })._tag === "Some"),
    ),
  );
  const decoded = decodeSentFrom(fields);
  return decoded._tag === "Some" ? decoded.value : undefined;
}

/**
 * One entry of the server's device-names file (`<stateDir>/device-names.json`, shaped
 * `{ "devices": [{ "name": "my-phone", "surface": "mobile", "deviceModel": "Pixel 9" }] }`).
 * Every field given must equal the connection's; the first matching entry names the device.
 */
export interface DeviceNameRule {
  readonly name: string;
  readonly surface?: string | undefined;
  readonly os?: string | undefined;
  readonly deviceType?: string | undefined;
  readonly deviceModel?: string | undefined;
  readonly browser?: string | undefined;
  readonly connectionMethod?: string | undefined;
}

const MATCH_FIELDS = [
  "surface",
  "os",
  "deviceType",
  "deviceModel",
  "browser",
  "connectionMethod",
] as const;

/** The rules in a device-names file's text; anything malformed is skipped, never fatal. */
export function parseDeviceNameRules(text: string): ReadonlyArray<DeviceNameRule> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const devices =
    typeof parsed === "object" && parsed !== null && "devices" in parsed
      ? (parsed as { readonly devices: unknown }).devices
      : undefined;
  if (!Array.isArray(devices)) return [];
  return devices.flatMap((entry): ReadonlyArray<DeviceNameRule> => {
    if (typeof entry !== "object" || entry === null) return [];
    const record = entry as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (name === "" || name.length > 40) return [];
    const match = Object.fromEntries(
      MATCH_FIELDS.flatMap((field) =>
        typeof record[field] === "string" ? [[field, record[field]]] : [],
      ),
    );
    // A rule that matches every device would name all of them; require at least one field.
    return Object.keys(match).length === 0 ? [] : [{ name, ...match }];
  });
}

/** The connection's device named by its first matching rule, else by the name it gave itself. */
export function withDeviceName(
  sentFrom: OrchestrationMessageSentFrom | undefined,
  rules: ReadonlyArray<DeviceNameRule>,
  selfName?: string,
): OrchestrationMessageSentFrom | undefined {
  if (sentFrom === undefined) return undefined;
  const { deviceName: _claimed, ...device } = sentFrom;
  const rule = rules.find((candidate) =>
    MATCH_FIELDS.every(
      (field) => candidate[field] === undefined || candidate[field] === device[field],
    ),
  );
  const name = rule?.name || selfName;
  return name ? { ...device, deviceName: name } : device;
}

/** A message context stamped with the socket's device, replacing any the client claimed. */
function withContextSentFrom(
  context: OrchestrationMessageContext | undefined,
  sentFrom: OrchestrationMessageSentFrom | undefined,
): OrchestrationMessageContext | undefined {
  const { sentFrom: _claimed, ...rest } = context ?? { version: 1 as const, records: [] };
  if (sentFrom !== undefined) return { ...rest, sentFrom };
  return context === undefined ? undefined : rest;
}

/** Stamps a client's message with its socket's device, replacing any the client claimed. */
export function withConnectionSentFrom(
  command: OrchestrationV2Command,
  sentFrom: OrchestrationMessageSentFrom | undefined,
): OrchestrationV2Command {
  if (command.type !== "message.dispatch") return command;
  const context = withContextSentFrom(command.context, sentFrom);
  const { context: _context, ...rest } = command;
  return context === undefined ? rest : { ...rest, context };
}

/** Only a user's own message carries a device; anything else that claims one loses it. */
export function withoutNonUserSentFrom<
  C extends {
    readonly createdBy: string;
    readonly context?: OrchestrationMessageContext | undefined;
  },
>(command: C): C {
  if (command.createdBy === "user" || command.context?.sentFrom === undefined) return command;
  const { sentFrom: _sentFrom, ...context } = command.context;
  return { ...command, context };
}

/**
 * The line the agent reads with every message, naming who sent it: a human and their device,
 * such as `[T3] Sent from: T3 mobile (iOS, iPhone 16 Pro, via relay). A human sent this message.`,
 * or what sent an automatic one, such as a scheduled task, another agent, or T3 Code itself.
 */
type SentMessage = Pick<
  OrchestrationV2ConversationMessage,
  "createdBy" | "creationSource" | "context" | "scheduledTaskId" | "senderThreadId"
> &
  Partial<
    Pick<
      OrchestrationV2ConversationMessage,
      "notification" | "linkedSender" | "delegatedCompletion"
    >
  >;

/**
 * The prompt with its sender line after it. Slash commands go verbatim, since providers parse
 * them from the start and end of the prompt.
 */
export function withSentFromLine(text: string, message: SentMessage, enabled = true): string {
  if (!enabled) return text;
  if (text.trimStart().startsWith("/")) return text;
  const line = messageSourceLine(message);
  return text === "" ? line : `${text}\n\n${line}`;
}

/** An edited message keeps the device it was first sent from; an edit cannot claim one. */
export function withOriginalSentFrom(
  context: OrchestrationMessageContext,
  original: OrchestrationMessageContext | undefined,
): OrchestrationMessageContext {
  const { sentFrom: _claimed, ...rest } = context;
  return original?.sentFrom === undefined ? rest : { ...rest, sentFrom: original.sentFrom };
}

/** A launch's first message, stamped with the socket's device like `withConnectionSentFrom`. */
export function launchInitialMessage<Attachments>(
  message: {
    readonly messageId?: MessageId | undefined;
    readonly text: string;
    readonly attachments: Attachments;
    readonly context?: OrchestrationMessageContext | undefined;
  },
  sentFrom: OrchestrationMessageSentFrom | undefined,
): {
  readonly messageId?: MessageId;
  readonly text: string;
  readonly attachments: Attachments;
  readonly context?: OrchestrationMessageContext;
} {
  const context = withContextSentFrom(message.context, sentFrom);
  return {
    ...(message.messageId === undefined ? {} : { messageId: message.messageId }),
    text: message.text,
    attachments: message.attachments,
    ...(context === undefined ? {} : { context }),
  };
}
