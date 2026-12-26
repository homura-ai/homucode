import { workspaceSwipe } from "@t3tools/client-runtime/workspace-swipe";
import type { ReactNode } from "react";
import { View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";

export function WorkspaceSwipe(props: {
  readonly className?: string;
  readonly children: ReactNode;
  readonly left?: (() => void) | undefined;
  readonly right?: (() => void) | undefined;
}) {
  const gesture = usePanGesture({
    enabled: Boolean(props.left || props.right),
    maxPointers: 1,
    activeOffsetX: props.left && props.right ? [-24, 24] : props.left ? -24 : 24,
    failOffsetY: [-16, 16],
    runOnJS: true,
    onDeactivate: (event) => {
      if (event.canceled) return;
      const direction = workspaceSwipe(event.translationX, event.translationY, event.velocityX);
      if (direction) props[direction]?.();
    },
  });
  return (
    <GestureDetector gesture={gesture}>
      <View className={props.className ?? "flex-1"}>{props.children}</View>
    </GestureDetector>
  );
}
