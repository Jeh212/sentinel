import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useRef, useState } from "react";
import type { Host } from "../config/schema.ts";
import type { Container, ContainerAction } from "../docker/docker.ts";
import type { HostSession } from "../session.ts";
import { SshError, describeFailure } from "../ssh/errors.ts";
import { Busy } from "./busy.tsx";
import { bytes, column, duration, meter, windowed } from "./format.ts";
import { Logs } from "./logs.tsx";
import { useMonitor, type Intervals, type Monitor } from "./monitor.ts";
import { PowerPanel, type PowerServices } from "./power.tsx";
import { BOLD, DIM, color } from "./theme.ts";

const unavailable = "unavailable";

function Overview({ monitor, height }: { monitor: Monitor; height: number }) {
  const { sample } = monitor;
  const stale = monitor.state !== "connected";
  if (!sample) return null;
  const usage = (value: { used: number; total: number } | null) => {
    if (!value) return unavailable;
    if (value.total === 0) return "none configured";
    const percent = (value.used / value.total) * 100;
    return `${meter(percent)} ${percent.toFixed(0).padStart(3)}%  ${bytes(value.used)} / ${bytes(value.total)}`;
  };
  const rows: [string, string][] = [
    ["Hostname", sample.hostname ?? unavailable],
    ["System", sample.os ?? unavailable],
    ["Uptime", sample.uptimeSeconds === null ? unavailable : duration(sample.uptimeSeconds)],
    ["Load", sample.load?.map((value) => value.toFixed(2)).join("  ") ?? unavailable],
    ["CPU", monitor.cpu === null ? (sample.cpu ? "measuring…" : unavailable) : `${meter(monitor.cpu)} ${monitor.cpu.toFixed(0).padStart(3)}%`],
    ["Memory", usage(sample.memory)],
    ["Swap", usage(sample.swap)],
  ];
  const attributes = stale ? DIM : 0;
  return (
    <box flexDirection="column">
      {rows.map(([label, value]) => (
        <text key={label} attributes={attributes}>{column(label, 10)}{value}</text>
      ))}
      <box marginTop={1} flexDirection="column">
        <text fg={color.muted}>Filesystems</text>
        {sample.filesystems ? (
          sample.filesystems.slice(0, Math.max(1, height - rows.length - 2)).map((fs) => (
            <text key={fs.mount} attributes={attributes} fg={fs.percent >= 90 ? color.bad : color.text}>
              {column(fs.mount, 22)}{meter(fs.percent)} {String(fs.percent).padStart(3)}%  {bytes(fs.used)} / {bytes(fs.total)}
            </text>
          ))
        ) : (
          <text>{unavailable}</text>
        )}
      </box>
    </box>
  );
}

function Containers(props: { monitor: Monitor; rows: Container[]; selected: number; height: number; width: number }) {
  const { monitor, rows, selected } = props;
  if (monitor.dockerError) return <text fg={color.warn}>Containers unavailable: {monitor.dockerError}</text>;
  if (!monitor.containers) return <Busy label="Reading containers…" fg={color.muted} />;
  if (rows.length === 0) return <text fg={color.muted}>No containers.</text>;
  const name = Math.max(16, Math.min(40, props.width - 46));
  const visible = windowed(rows, selected, Math.max(1, props.height - 1));
  const stale = monitor.state !== "connected";
  return (
    <box flexDirection="column">
      <text fg={color.muted}>  {column("NAME", name)} {column("STATE", 11)} {column("HEALTH", 10)} {column("CPU", 8)} MEM</text>
      {visible.items.map((container, index) => {
        const active = visible.start + index === selected;
        const stats = monitor.stats.get(container.id);
        return (
          <text key={container.id} height={1} attributes={stale ? DIM : active ? BOLD : 0} fg={active ? color.accent : color.text}>
            {active ? "> " : "  "}
            {column(container.name, name)} {column(container.state, 11)} {column(container.health ?? "-", 10)} {column(stats?.cpu ?? "-", 8)} {stats?.memory ?? "-"}
          </text>
        );
      })}
    </box>
  );
}

/** Shown instead of the data while there has been no reading at all. */
function NoData({ monitor, host }: { monitor: Monitor; host: Host }) {
  if (monitor.state === "connected") return <Busy label="Reading metrics…" fg={color.muted} />;
  if (monitor.state !== "connecting" && monitor.state !== "unreachable") {
    return <text fg={color.bad}>Cannot open {host.alias}: {describeFailure(monitor.state)}. Press c to try again.</text>;
  }
  return (
    <box flexDirection="column">
      {monitor.state === "connecting" ? (
        <Busy label={`Trying to reach ${host.alias}…`} />
      ) : (
        <text fg={color.warn}>{host.alias} is not answering. It may be powered off.</text>
      )}
      <box marginTop={1} flexDirection="column">
        {host.wake ? (
          <>
            <text fg={color.accent} attributes={BOLD}>&gt; Power on {host.alias}   (enter or o)</text>
            <text fg={color.muted}>  Sends a Wake-on-LAN signal and waits for it to answer.</text>
          </>
        ) : (
          <text fg={color.muted}>Power on is not available: Wake-on-LAN is not set up for this host.</text>
        )}
      </box>
    </box>
  );
}

export function HostScreen(props: {
  host: Host;
  session: HostSession;
  power: PowerServices;
  handOver(run: () => Promise<void>): Promise<void>;
  intervals: Intervals;
  onBack(): void;
  onQuit(): void;
}) {
  const { session } = props;
  const host = props.power.current(props.host);
  const { width, height } = useTerminalDimensions();
  const [tab, setTab] = useState<"overview" | "containers" | "power">("overview");
  const [logsOf, setLogsOf] = useState<Container | null>(null);
  const [selected, setSelected] = useState(0);
  const [filter, setFilter] = useState("");
  const [typing, setTyping] = useState(false);
  const [confirm, setConfirm] = useState<{ action: ContainerAction; container: Container } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const powerBusy = useRef(false);
  const [wakeRequested, setWakeRequested] = useState(false);
  const monitor = useMonitor(session, props.handOver, props.intervals, logsOf !== null);

  const rows = (monitor.containers ?? []).filter((c) => c.name.toLowerCase().includes(filter.toLowerCase()));
  const index = Math.min(selected, Math.max(0, rows.length - 1));
  const current = rows[index];

  async function act(action: ContainerAction, container: Container) {
    if (busy) return;
    if (monitor.state !== "connected") return setNotice(`Not connected: ${action} was not sent.`);
    setBusy(true);
    setNotice(`${action} ${container.name}…`);
    try {
      await session.act(action, container.id);
      setNotice(`${action} ${container.name}: done`);
      monitor.refresh();
    } catch (error) {
      if (error instanceof SshError) {
        setNotice(`${action} ${container.name}: result unknown, the connection dropped`);
        monitor.lost(error);
      } else {
        setNotice(`${action} ${container.name} failed: ${(error as Error).message}`);
        monitor.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  useKeyboard((key) => {
    if (logsOf) return;
    if (confirm) {
      // Only an explicit "y" goes ahead.
      if (key.name === "y") void act(confirm.action, confirm.container);
      else setNotice("Cancelled.");
      return setConfirm(null);
    }
    if (typing) {
      if (key.name === "return") setTyping(false);
      else if (key.name === "escape") {
        setTyping(false);
        setFilter("");
      } else if (key.name === "backspace") setFilter((f) => f.slice(0, -1));
      else if (!key.ctrl && !key.meta && key.sequence.length === 1 && key.sequence >= " ") setFilter((f) => f + key.sequence);
      return;
    }
    // The power panel handles its own keys while a question or operation is open.
    if (powerBusy.current) return;
    if (key.name === "q") return props.onQuit();
    if (key.name === "escape") return filter ? setFilter("") : props.onBack();
    if (key.name === "1") return setTab("overview");
    if (key.name === "2") return setTab("containers");
    if (key.name === "3") return setTab("power");
    if (key.name === "c" && monitor.state !== "connected") return monitor.reconnect(true);
    const offline = monitor.state === "unreachable" || monitor.state === "connecting";
    // With no reading yet, enter has nothing else to open: it powers the host on.
    if (tab !== "power" && offline && host.wake && (key.name === "o" || (key.name === "return" && !monitor.sample))) {
      setTab("power");
      return setWakeRequested(true);
    }
    if (tab !== "containers") return;
    if (key.name === "/") return setTyping(true);
    if (key.name === "up" || key.name === "k") return setSelected(Math.max(0, index - 1));
    if (key.name === "down" || key.name === "j") return setSelected(Math.min(rows.length - 1, index + 1));
    if (!current) return;
    if (key.name === "return") return setLogsOf(current);
    const action = ({ s: "start", x: "stop", r: "restart" } as const)[key.name as "s" | "x" | "r"];
    if (!action) return;
    if (monitor.state !== "connected") return setNotice(`Not connected: ${action} is blocked.`);
    if (action === "start") return void act(action, current);
    setConfirm({ action, container: current });
  });

  if (logsOf) {
    return <Logs session={session} container={logsOf} alias={host.alias} onClose={() => setLogsOf(null)} onLost={monitor.lost} />;
  }

  const connected = monitor.state === "connected";
  const stateText =
    monitor.state === "connected" || monitor.state === "connecting" ? monitor.state : describeFailure(monitor.state);
  const stateColor = connected ? color.good : monitor.state === "connecting" ? color.warn : color.bad;
  const body = Math.max(3, height - 7);

  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1}>
      <text>
        <span fg={color.accent}>{host.alias}</span>
        <span fg={stateColor}> ● {stateText}</span>
        <span fg={tab === "overview" ? color.text : color.muted}>    [1] Overview</span>
        <span fg={tab === "containers" ? color.text : color.muted}>  [2] Containers</span>
        <span fg={tab === "power" ? color.text : color.muted}>  [3] Power</span>
      </text>
      <text fg={color.muted} height={1}>
        {!connected && monitor.readAt
          ? `Old data, read at ${monitor.readAt.toLocaleTimeString()}. ${monitor.error ?? ""}`
          : (monitor.error ?? " ")}
      </text>
      {monitor.state === "host-key-changed" && (
        <text fg={color.bad}>The host key does not match known_hosts. Verify the machine before changing anything.</text>
      )}
      <box flexDirection="column" height={body}>
        {tab === "power" ? (
          <PowerPanel
            host={host}
            services={props.power}
            monitor={monitor}
            busy={powerBusy}
            wakeRequested={wakeRequested}
            onWakeStarted={() => setWakeRequested(false)}
          />
        ) : !monitor.sample ? (
          <NoData monitor={monitor} host={host} />
        ) : tab === "overview" ? (
          <Overview monitor={monitor} height={body} />
        ) : (
          <Containers monitor={monitor} rows={rows} selected={index} height={body} width={width} />
        )}
      </box>
      {busy && !confirm && !typing ? (
        <Busy label={notice ?? "Working…"} />
      ) : (
        <text fg={confirm ? color.warn : color.text} height={1}>
          {confirm
            ? `${confirm.action} container "${confirm.container.name}" on ${host.alias}? [y/N]`
            : typing || filter
              ? `filter: ${filter}${typing ? "▏" : ""}`
              : (notice ?? " ")}
        </text>
      )}
      <text fg={color.muted}>
        {tab === "containers" ? "enter logs  s start  x stop  r restart  / filter  " : ""}
        {connected ? "" : `c connect  ${host.wake && tab !== "power" ? "o power on  " : ""}`}esc hosts  q quit
      </text>
    </box>
  );
}
