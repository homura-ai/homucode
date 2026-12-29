export function workspaceSwipe(x: number, y: number, velocityX: number) {
  if (Math.abs(x) < 2 * Math.abs(y) || Math.abs(x) < 32) return null;
  const forwardVelocity = Math.sign(x) * velocityX;
  if (forwardVelocity < -300 || (Math.abs(x) < 72 && forwardVelocity < 650)) return null;
  return x > 0 ? "right" : "left";
}
