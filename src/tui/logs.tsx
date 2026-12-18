import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useState } from "react";
import type { Container } from "../docker/docker.ts";
import type { HostSession } from "../session.ts";
import { SshError } from "../ssh/errors.ts";
import { sanitize } from "../text.ts";
import { Busy } from "./busy.tsx";
import { color } from "./theme.ts";

const KEPT = 2000;

export function Logs(props: {
  session: HostSession;
  container: Container;
  alias: string;
  onClose(): void;
  onLost(error: unknown): void;
}) {
  const { session, container } = props;
  const { width, height } = useTerminalDimensions();
  const [lines, setLines] = useState<string[]>([]);
  /** Lines scrolled up from the end; 0 follows the output. */
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const size = Math.max(1, height - 4);

  useEffect(() => {
    const controller = new AbortController();
    let pending: string[] = [];
    // Draw in batches: a chatty container must not redraw once per line.
    const flush = setInterval(() => {
      if (!pending.length) return;
      const batch = pending;
      pending = [];
      setLines((previous) => [...previous, ...batch].slice(-KEPT));
      setOffset((previous) => (previous === 0 ? 0 : Math.min(previous + batch.length, KEPT - 1)));
    }, 100);
    session
      .logs(container.id, (line) => pending.push(sanitize(line)), controller.signal)
      .catch((cause) => {
        if (controller.signal.aborted) return;
        setError((cause as Error).message);
        if (cause instanceof SshError) props.onLost(cause);
      });
    return () => {
      controller.abort();
      clearInterval(flush);
    };
  }, [session, container.id]);

  useKeyboard((key) => {
    const max = Math.max(0, lines.length - size);
    const scroll = (by: number) => setOffset((previous) => Math.min(max, Math.max(0, previous + by)));
    if (key.name === "escape" || key.name === "q") props.onClose();
    else if (key.name === "up" || key.name === "k") scroll(1);
    else if (key.name === "down" || key.name === "j") scroll(-1);
    else if (key.name === "pageup") scroll(size);
    else if (key.name === "pagedown") scroll(-size);
    else if (key.name === "g" && key.shift) setOffset(0);
    else if (key.name === "g") setOffset(max);
  });

  const end = lines.length - offset;
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1}>
      <text fg={color.accent}>
        {props.alias} › {container.name} › logs {offset === 0 ? "(following)" : `(${offset} lines up)`}
      </text>
      <box flexDirection="column" height={size} marginTop={1}>
        {!lines.length && !error && <Busy label="Waiting for output…" fg={color.muted} />}
        {lines.slice(Math.max(0, end - size), end).map((line, index) => (
          <text key={index} height={1}>{line.slice(0, width - 2) || " "}</text>
        ))}
      </box>
      <text fg={error ? color.bad : color.muted}>{error ?? "j/k scroll  G follow  esc back"}</text>
    </box>
  );
}
