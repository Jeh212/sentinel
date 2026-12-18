import { useEffect, useState } from "react";
import { color } from "./theme.ts";

const FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const STEP_MS = 100;

/** A line that shows work is going on: a spinner and, after a moment, the time spent. */
export function Busy({ label, fg = color.warn }: { label: string; fg?: string }) {
  const [started] = useState(Date.now);
  const [now, setNow] = useState(started);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), STEP_MS);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.floor((now - started) / 1000);
  const frame = FRAMES[Math.floor((now - started) / STEP_MS) % FRAMES.length];
  return (
    <text fg={fg}>
      {frame} {label}
      {elapsed >= 2 ? `  ${elapsed}s` : ""}
    </text>
  );
}
