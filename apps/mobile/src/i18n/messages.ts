import { mSource, type M } from "gt-react-native";

export type MessageResolver = M;

let currentMessages: M = mSource;

export function setCurrentMessages(messages: M): void {
  currentMessages = messages;
}

export const m: M = (message, values) => currentMessages(message, values);
