import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { canResendSteer } from "@t3tools/client-runtime/state/thread-workflows";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";

const ROW_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  gap: 10,
  marginRight: 2,
} as const;
const BUTTON_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  gap: 4,
  minHeight: 30,
} as const;

/** Marks a steer Stop cancelled and sends it again. */
export function CancelledSteerRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projectedItem: Parameters<typeof canResendSteer>[0];
}) {
  const theme = useTheme();
  const m = useMessages();
  const { environmentId, threadId } = props.threadRef;
  const canResend = useAtomValue(serverEnvironment.configValueAtom(environmentId), (config) =>
    canResendSteer(props.projectedItem, threadId, config?.environment.capabilities),
  );
  const [sending, setSending] = useState(false);
  const item = props.projectedItem?.item;
  if (!canResend || item?.type !== "user_message") return null;

  const resend = async () => {
    setSending(true);
    const result = await runAtomCommand(appAtomRegistry, threadEnvironment.resendSteer, {
      environmentId,
      input: { threadId, messageId: item.messageId },
    });
    setSending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      void showAlert(
        mNow(msg("Could not resend message")),
        errorDisplayMessage(squashAtomCommandFailure(result), mNow) ?? mNow(msg("Try again.")),
      );
    }
  };

  return (
    <View layout={ROW_LAYOUT}>
      <Text fontSize={12} fontWeight="medium" color={theme.danger}>
        {m(msg({ context: "steer status" })`Cancelled`)}
      </Text>
      <Pressable onPress={() => void resend()} disabled={sending} layout={BUTTON_LAYOUT}>
        <Icon name="arrow.clockwise" size={13} color={theme.secondary} />
        <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
          {sending ? m(msg("Sending…")) : m(msg("Resend"))}
        </Text>
      </Pressable>
    </View>
  );
}
