import { T, useGT } from "gt-react";
import { ChevronDownIcon, PaperclipIcon } from "lucide-react";

import { Button } from "../ui/button";

export function WorkspaceFileDropOverlay() {
  return (
    <div
      className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035]"
      data-chat-workspace-drop-overlay="true"
    >
      <div
        role="status"
        className="flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
      >
        <PaperclipIcon className="size-4 text-primary" aria-hidden="true" />
        <T>Drop files to attach</T>
      </div>
    </div>
  );
}

/**
 * Sits `bottom` pixels up, clear of the composer and its attached banners. The summary names
 * what waits at the end of the timeline, which is out of view while it shows. New assistant
 * messages since the reader scrolled away turn it primary and show their count.
 */
export function ScrollToEndButton(props: {
  readonly bottom: number;
  readonly summary: string | null;
  readonly newMessageCount: number;
  readonly onScrollToEnd: () => void;
}) {
  const gt = useGT();
  const hasNewMessages = props.newMessageCount > 0;
  return (
    <div
      className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex justify-center py-1.5"
      style={{ bottom: props.bottom }}
    >
      <Button
        data-scroll-to-end="true"
        data-new-messages={hasNewMessages ? props.newMessageCount : undefined}
        onPointerDown={(event) => event.preventDefault()}
        onClick={props.onScrollToEnd}
        className="pointer-events-auto"
        size="xs"
        variant={hasNewMessages ? "glass-primary" : "glass"}
      >
        <ChevronDownIcon className="size-3.5" />
        <T>Scroll to end</T>
        {hasNewMessages ? (
          <span className="rounded-full bg-primary-foreground/20 px-1.5 font-medium tabular-nums">
            {gt("{count, plural, one {{count} new} other {{count} new}}", {
              count: props.newMessageCount,
            })}
          </span>
        ) : null}
        {props.summary === null ? null : (
          <span className={hasNewMessages ? "opacity-80" : "text-muted-foreground"}>
            <span aria-hidden>· </span>
            {props.summary}
          </span>
        )}
      </Button>
    </div>
  );
}
