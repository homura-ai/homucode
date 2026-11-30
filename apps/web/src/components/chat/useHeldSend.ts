import { MessageId } from "@t3tools/contracts";
import type { ComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import { useEffect, useRef } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { ComposerSubmissionIntent } from "../../composer-logic";
import {
  composerDraftHasUserContent,
  DraftId,
  type ComposerThreadDraftState,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "../../composerDraftStore";
import type { ChatMessage } from "../../types";
import { optimisticMessageAttachments } from "../ChatView.logic";
import { draftSendState } from "./chatViewSend";

interface HeldSendMeta {
  readonly dispatchMode: ComposerDispatchMode;
  readonly submissionIntent: ComposerSubmissionIntent;
  readonly messageId: MessageId;
  readonly createdAt: string;
}

// The held draft persists with the other drafts; how it was sent lives only for the session.
const heldSendMetaByRouteKey = new Map<string, HeldSendMeta>();

// Suffixed rather than prefixed so the ids still parse to the thread's environment, which
// keeps uploaded attachments valid when content moves through them.
export const heldDraftId = (routeThreadKey: string) => DraftId.make(`${routeThreadKey}#held-send`);
// What the user was typing when the held message went back into the composer to send.
const stashDraftId = (routeThreadKey: string) => DraftId.make(`${routeThreadKey}#held-stash`);

interface AdvanceState {
  readonly blocked: boolean;
  readonly enabled: boolean;
  readonly held: boolean;
  readonly stashed: boolean;
  readonly composer: boolean;
}

// Reads the module map, so it must recompute whenever the held draft changes; a hook-level read
// would be memoized on the route key alone.
function heldMessageFor(
  routeThreadKey: string,
  draft: ComposerThreadDraftState,
  disconnected: boolean,
): ChatMessage {
  const meta = heldSendMetaByRouteKey.get(routeThreadKey);
  const createdAt = meta?.createdAt ?? new Date().toISOString();
  const attachments = [...draft.images, ...draft.files];
  return {
    id: meta?.messageId ?? MessageId.make(`held-send:${routeThreadKey}`),
    role: "user",
    text: draft.prompt,
    ...(attachments.length > 0 ? { attachments: optimisticMessageAttachments(attachments) } : {}),
    runId: null,
    createdAt,
    updatedAt: createdAt,
    streaming: false,
    waitingForPreviousSend: true,
    ...(disconnected ? { waitingForReconnect: true as const } : {}),
    ...(meta?.dispatchMode === "queue"
      ? { inputIntent: "queued_turn" as const }
      : meta?.dispatchMode === "steer"
        ? { inputIntent: "steer" as const }
        : {}),
  };
}

export type HeldSendFn = (
  event: undefined,
  dispatchMode: ComposerDispatchMode,
  submissionIntent: ComposerSubmissionIntent,
) => Promise<unknown>;

/**
 * A message sent while the previous one is still sending, or while the environment is
 * disconnected, waits here, shown as the pending
 * message its queue or steer choice makes, and sends itself once the previous one settles.
 */
export function useHeldSend(input: {
  readonly routeThreadKey: string;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly enabled: boolean;
  readonly sendBlocked: boolean;
  /** The environment is disconnected; sending waits for it on top of `sendBlocked`. */
  readonly disconnected: boolean;
  readonly syncComposer: (prompt: string) => void;
  readonly sendRef: { readonly current: HeldSendFn | null };
}) {
  const { routeThreadKey, composerDraftTarget, enabled, disconnected, syncComposer, sendRef } =
    input;
  const sendBlocked = input.sendBlocked || disconnected;
  const heldTarget = heldDraftId(routeThreadKey);
  const stashTarget = stashDraftId(routeThreadKey);
  const heldDraft = useComposerDraftStore((store) => store.getComposerDraft(heldTarget));
  const stashHasContent = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(stashTarget)),
  );
  const composerHasContent = useComposerDraftStore((store) =>
    composerDraftHasUserContent(store.getComposerDraft(composerDraftTarget)),
  );
  const heldHasContent = composerDraftHasUserContent(heldDraft);
  // Where the staged draft came from, since the composer target can change before replay.
  const replayRef = useRef<{
    readonly meta: HeldSendMeta;
    readonly from: ComposerThreadTarget;
    readonly routeKey: string;
  } | null>(null);

  const heldMessage =
    heldHasContent && heldDraft ? heldMessageFor(routeThreadKey, heldDraft, disconnected) : null;

  /** Takes the composer's draft to send later; false when it cannot wait here. */
  const hold = (
    dispatchMode: ComposerDispatchMode,
    submissionIntent: ComposerSubmissionIntent,
  ): boolean => {
    if (!enabled) return false;
    const store = useComposerDraftStore.getState();
    if (composerDraftHasUserContent(store.getComposerDraft(heldTarget))) return false;
    if (!composerDraftHasUserContent(store.getComposerDraft(composerDraftTarget))) return false;
    const now = new Date().toISOString();
    // Set first: moving the draft renders the held message, which reads this.
    heldSendMetaByRouteKey.set(routeThreadKey, {
      dispatchMode,
      submissionIntent,
      messageId: MessageId.make(`held-send:${routeThreadKey}:${now}`),
      createdAt: now,
    });
    store.moveComposerContent(composerDraftTarget, heldTarget);
    if (!composerDraftHasUserContent(store.getComposerDraft(heldTarget))) {
      heldSendMetaByRouteKey.delete(routeThreadKey);
      return false;
    }
    syncComposer("");
    return true;
  };

  const advance = useStableCallback((state: AdvanceState) => {
    const replay = replayRef.current;
    const store = useComposerDraftStore.getState();
    if (replay !== null) {
      replayRef.current = null;
      if (state.blocked || !state.enabled) {
        // Blocked again since the draft moved back, such as by a question arriving.
        heldSendMetaByRouteKey.set(replay.routeKey, replay.meta);
        store.moveComposerContent(replay.from, heldDraftId(replay.routeKey));
        store.moveComposerContent(stashDraftId(replay.routeKey), replay.from);
        syncComposer(store.getComposerDraft(composerDraftTarget)?.prompt ?? "");
        return;
      }
      void sendRef.current?.(undefined, replay.meta.dispatchMode, replay.meta.submissionIntent);
      return;
    }
    const blocked = state.blocked || draftSendState(routeThreadKey).sendInFlight.current;
    if (state.held && state.enabled && !blocked) {
      if (state.composer) store.moveComposerContent(composerDraftTarget, stashTarget);
      if (composerDraftHasUserContent(store.getComposerDraft(composerDraftTarget))) return;
      store.moveComposerContent(heldTarget, composerDraftTarget);
      // Sent on the next render, once the composer shows the moved draft.
      replayRef.current = {
        meta: heldSendMetaByRouteKey.get(routeThreadKey) ?? {
          dispatchMode: "auto",
          submissionIntent: "foreground",
          messageId: MessageId.make(`held-send:${routeThreadKey}`),
          createdAt: new Date().toISOString(),
        },
        from: composerDraftTarget,
        routeKey: routeThreadKey,
      };
      heldSendMetaByRouteKey.delete(routeThreadKey);
      syncComposer(store.getComposerDraft(composerDraftTarget)?.prompt ?? "");
      return;
    }
    if (state.stashed && !state.held && !state.composer) {
      store.moveComposerContent(stashTarget, composerDraftTarget);
      syncComposer(store.getComposerDraft(composerDraftTarget)?.prompt ?? "");
    }
  });
  const advanceState: AdvanceState = {
    blocked: sendBlocked,
    enabled,
    held: heldHasContent,
    stashed: stashHasContent,
    composer: composerHasContent,
  };
  // A send's in-flight flag is a ref, so its end is reported here rather than by a render.
  const onSendSettled = useStableCallback(() => advance(advanceState));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the held draft back and sends it once the previous send settles, which the draft store reports
  useEffect(() => {
    advance({
      blocked: sendBlocked,
      enabled,
      held: heldHasContent,
      stashed: stashHasContent,
      composer: composerHasContent,
    });
  }, [advance, sendBlocked, enabled, heldHasContent, stashHasContent, composerHasContent]);

  return { heldMessage, hold, onSendSettled };
}
