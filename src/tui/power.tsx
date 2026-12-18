import { useKeyboard } from "@opentui/react";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { confirmationText } from "../cli/power.ts";
import type { Host, PowerOperation } from "../config/schema.ts";
import { OPERATIONS } from "../power/linux.ts";
import type { Options, Result } from "../power/operations.ts";
import { operationText, type PowerReport } from "../power/report.ts";
import { Busy } from "./busy.tsx";
import { column, duration } from "./format.ts";
import type { Monitor } from "./monitor.ts";
import { BOLD, color } from "./theme.ts";

export type PowerServices = {
  /** The host as currently configured. */
  current(host: Host): Host;
  report(host: Host, signal: AbortSignal): Promise<PowerReport>;
  on(host: Host, options: Options): Promise<Result>;
  run(host: Host, operation: PowerOperation, options: Options): Promise<Result>;
  setup(host: Host): Promise<void>;
  doctor(host: Host): Promise<void>;
};

const ACTIONS = [
  { key: "o", label: "Power on", operation: null },
  { key: "p", label: "Shut down", operation: "shutdown" },
  { key: "r", label: "Restart", operation: "restart" },
  { key: "z", label: "Suspend", operation: "suspend" },
  { key: "u", label: "Set up", operation: null },
  { key: "d", label: "Diagnose", operation: null },
] as const;

export function PowerPanel(props: {
  host: Host;
  services: PowerServices;
  monitor: Monitor;
  /** Set while keys must not reach the host screen. */
  busy: RefObject<boolean>;
  /** Power on was chosen elsewhere: start it right away. */
  wakeRequested: boolean;
  onWakeStarted(): void;
}) {
  const { services, monitor, busy } = props;
  const [version, setVersion] = useState(0);
  // Read again only after something that may have changed the configuration.
  const host = useMemo(() => services.current(props.host), [props.host, version]);
  const [report, setReport] = useState<PowerReport | null>(null);
  const [confirm, setConfirm] = useState<PowerOperation | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [accept, setAccept] = useState(false);
  const running = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    services.report(host, controller.signal).then(
      (value) => !controller.signal.aborted && setReport(value),
      (error) => !controller.signal.aborted && setLast((error as Error).message),
    );
    return () => controller.abort();
  }, [host.alias, version]);

  // Leaving the tab or the host cancels what is running.
  useEffect(
    () => () => {
      running.current?.abort();
      busy.current = false;
    },
    [],
  );

  const start = useCallback(
    async (action: (options: Options) => Promise<Result>) => {
      const controller = new AbortController();
      running.current = controller;
      busy.current = true;
      setLast(null);
      setProgress("Starting…");
      try {
        const result = await action({
          signal: controller.signal,
          onProgress: (phase, message) => setProgress(`${phase}: ${message}`),
        });
        setLast(`${result.phase}: ${result.message}`);
        if (result.phase === "completed") monitor.reconnect(false);
      } catch (error) {
        setLast(`failed: ${(error as Error).message}`);
      }
      running.current = null;
      busy.current = false;
      setProgress(null);
      setVersion((v) => v + 1);
    },
    [monitor],
  );

  useEffect(() => {
    if (!props.wakeRequested || running.current) return;
    props.onWakeStarted();
    void start((options) => services.on(host, options));
  }, [props.wakeRequested]);

  function choose(action: (typeof ACTIONS)[number]) {
    if (running.current || confirm) return;
    if (action.key === "o") return void start((options) => services.on(host, options));
    if (action.key === "u" || action.key === "d") {
      const flow = action.key === "u" ? services.setup : services.doctor;
      return void flow(host).then(() => setVersion((v) => v + 1), (error) => setLast((error as Error).message));
    }
    const operation = action.operation!;
    if (report?.capabilities?.[operation] === "no") return setLast(`This host does not support ${OPERATIONS[operation].label}.`);
    busy.current = true;
    setAccept(false); // "No" is always the starting answer
    setConfirm(operation);
  }

  function answer(yes: boolean) {
    const operation = confirm!;
    setConfirm(null);
    if (yes) return void start((options) => services.run(host, operation, options));
    // Released after this key has reached every handler, so it does nothing else.
    queueMicrotask(() => (busy.current = false));
  }

  useKeyboard((key) => {
    if (running.current) {
      if (key.name === "escape") running.current.abort();
      return;
    }
    if (confirm) {
      if (["left", "right", "up", "down", "tab", "h", "l", "j", "k"].includes(key.name)) return setAccept((v) => !v);
      // Anything but an explicit yes cancels.
      return answer(key.name === "y" || (key.name === "return" && accept));
    }
    if (key.name === "up" || key.name === "k") return setSelected((i) => Math.max(0, i - 1));
    if (key.name === "down" || key.name === "j") return setSelected((i) => Math.min(ACTIONS.length - 1, i + 1));
    if (key.name === "return") return choose(ACTIONS[selected]!);
    const index = ACTIONS.findIndex((action) => action.key === key.name);
    if (index >= 0) {
      setSelected(index);
      choose(ACTIONS[index]!);
    }
  });

  const reachability = monitor.state === "connected" ? "reachable" : (report?.reachability ?? "unknown");
  const uptime = monitor.state === "connected" ? monitor.sample?.uptimeSeconds : report?.uptimeSeconds;
  const rows: [string, string][] = [
    ["Availability", reachability],
    ["Last connected", report?.lastConnected?.toLocaleString() ?? "never"],
    ["Uptime", uptime == null ? "unavailable" : duration(uptime)],
    ["Wake-on-LAN", host.wake ? `configured (${host.wake.mac})` : "not set up: press u"],
    ["Wake strategy", !host.wake ? "-" : host.wake.relay ? `relay ${host.wake.relay}` : "direct, same network only"],
    ...(report?.relay ? [["Wake relay", report.relay.detail] as [string, string]] : []),
  ];

  const note = (operation: PowerOperation | null) => {
    if (!operation) return "";
    if (report?.capabilities) return operationText(report.capabilities[operation]);
    return report ? "unknown while unreachable" : "checking…";
  };

  return (
    <box flexDirection="column">
      {rows.map(([label, value]) => (
        <text key={label} height={1}>{column(label, 16)}{value}</text>
      ))}
      <box marginTop={1} flexDirection="column">
        {ACTIONS.map((action, index) => {
          const active = index === selected;
          const off = action.operation !== null && report?.capabilities?.[action.operation] === "no";
          return (
            <text
              key={action.key}
              height={1}
              fg={off ? color.muted : active ? color.accent : color.text}
              attributes={active ? BOLD : 0}
              onMouseDown={() => {
                if (running.current || confirm) return;
                setSelected(index);
                choose(action);
              }}
            >
              {active ? "> " : "  "}{action.key}  {column(action.label, 12)}{note(action.operation)}
            </text>
          );
        })}
      </box>
      <box marginTop={1} flexDirection="column">
        {confirm ? (
          <>
            <text fg={color.warn}>{confirmationText(host, confirm)}</text>
            <text>
              <span fg={accept ? color.muted : color.accent}>{accept ? "  No" : "> No"}</span>
              <span fg={accept ? color.warn : color.muted}>{accept ? "   > Yes" : "     Yes"}</span>
            </text>
          </>
        ) : progress ? (
          <Busy label={`${progress}  (esc cancels)`} />
        ) : (
          <text>{last ?? " "}</text>
        )}
        {!report && !progress && !last && <Busy label="Checking the host…" fg={color.muted} />}
      </box>
      <text fg={color.muted}>↑↓ select  enter run</text>
    </box>
  );
}
