import { workspaceSwipe } from "@t3tools/client-runtime/workspace-swipe";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { GestureRecognizerState, PanGestureRecognizer, View } from "nitro-ui-renderer";

export const ReturnToChat = createContext<(() => void) | undefined>(undefined);

export function SidebarSwipe({ children }: { readonly children: ReactNode }) {
  const left = useContext(ReturnToChat);
  return (
    <WorkspaceSwipe left={left} cell>
      {children}
    </WorkspaceSwipe>
  );
}

export function WorkspaceSwipe(props: {
  readonly children: ReactNode;
  readonly cell?: boolean;
  readonly left?: (() => void) | undefined;
  readonly right?: (() => void) | undefined;
}) {
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const [gestures] = useState(() => {
    const pan = new PanGestureRecognizer();
    pan.maximumNumberOfTouches = 1;
    pan.minimumNumberOfTouches = 1;
    pan.gestureRecognizerShouldBegin = (recognizer, view) => {
      const { x, y } = recognizer.translation(view);
      return (
        Math.abs(x) > 2 * Math.abs(y) && Boolean(x > 0 ? latest.current.right : latest.current.left)
      );
    };
    pan.onPan = (recognizer, view) => {
      if (recognizer.state !== GestureRecognizerState.Ended) return;
      const { x, y } = recognizer.translation(view);
      const direction = workspaceSwipe(x, y, recognizer.velocity(view).x);
      if (direction) latest.current[direction]?.();
    };
    return [pan];
  });
  return (
    <View layout={props.cell ? {} : { flex: 1 }} gestureRecognizers={gestures}>
      {props.children}
    </View>
  );
}
