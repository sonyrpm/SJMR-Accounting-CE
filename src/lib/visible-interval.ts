/**
 * A repeating read that rests while the window is hidden (minimised or behind another program) and looks once
 * as soon as the window is shown again. Only for reads that exist to redraw a screen: reminders, sign-in keep-alive
 * and the security check keep their own timers.
 */
export function visibleInterval(run: () => void, ms: number): () => void {
  const hidden = () => typeof document !== "undefined" && document.hidden === true;
  const timer = setInterval(() => {
    if (!hidden()) run();
  }, ms);
  const onShow = () => {
    if (!hidden()) run();
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onShow);
  return () => {
    clearInterval(timer);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onShow);
  };
}
