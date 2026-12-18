import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useState } from "react";
import { describeDestination, type Host } from "../config/schema.ts";
import type { HostSession } from "../session.ts";
import { column, windowed } from "./format.ts";
import { HostScreen } from "./host.tsx";
import type { Intervals } from "./monitor.ts";
import type { PowerServices } from "./power.tsx";
import { BOLD, color } from "./theme.ts";

export type Services = {
  loadHosts(): Host[];
  removeHost(alias: string): void;
  /** Runs the registration flow on the plain terminal. */
  addHost(): Promise<void>;
  /** Sends the wake signal and returns what was done. */
  wake(host: Host): Promise<string>;
  power: PowerServices;
  openSession(host: Host): HostSession;
  /** Releases the terminal, runs, and takes it back. */
  handOver(run: () => Promise<void>): Promise<void>;
  quit(): void;
};

export function App(props: { services: Services; initial?: Host; intervals?: Intervals }) {
  const { services } = props;
  const intervals = props.intervals ?? { sample: 3000, stats: 5000 };
  const { height } = useTerminalDimensions();
  const [hosts, setHosts] = useState(() => services.loadHosts());
  const [open, setOpen] = useState(() =>
    props.initial ? { host: props.initial, session: services.openSession(props.initial) } : null,
  );
  const [selected, setSelected] = useState(0);
  const [filter, setFilter] = useState("");
  const [typing, setTyping] = useState(false);
  const [removing, setRemoving] = useState<Host | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const rows = hosts.filter((h) => h.alias.includes(filter));
  const index = Math.min(selected, Math.max(0, rows.length - 1));
  const current = rows[index];

  function connectTo(host: Host) {
    setNotice(null);
    setOpen({ host, session: services.openSession(host) });
  }

  async function run(action: () => Promise<string | null>) {
    try {
      setNotice(await action());
    } catch (error) {
      setNotice((error as Error).message);
    }
    try {
      setHosts(services.loadHosts());
    } catch (error) {
      setNotice((error as Error).message);
    }
  }

  useKeyboard((key) => {
    if (open) return;
    if (removing) {
      setRemoving(null);
      if (key.name !== "y") return setNotice("Cancelled.");
      return void run(async () => {
        services.removeHost(removing.alias);
        return `Removed ${removing.alias}.`;
      });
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
    if (key.name === "q") return services.quit();
    if (key.name === "escape") return setFilter("");
    if (key.name === "/") return setTyping(true);
    if (key.name === "a") {
      return void run(async () => {
        await services.handOver(() => services.addHost());
        return null;
      });
    }
    if (key.name === "up" || key.name === "k") return setSelected(Math.max(0, index - 1));
    if (key.name === "down" || key.name === "j") return setSelected(Math.min(rows.length - 1, index + 1));
    if (!current) return;
    if (key.name === "return") return connectTo(current);
    if (key.name === "d") return setRemoving(current);
    if (key.name === "w") {
      return void run(async () => {
        return `${await services.wake(current)}. Press enter to try to connect.`;
      });
    }
  });

  if (open) {
    return (
      <HostScreen
        key={open.host.alias}
        host={open.host}
        power={services.power}
        session={open.session}
        handOver={services.handOver}
        intervals={intervals}
        onBack={() => {
          void open.session.close();
          setOpen(null);
        }}
        onQuit={services.quit}
      />
    );
  }

  const visible = windowed(rows, index, Math.max(1, height - 7));
  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1}>
      <text fg={color.accent} attributes={BOLD}>Sentinel</text>
      <box flexDirection="column" marginTop={1} height={Math.max(3, height - 5)}>
        {hosts.length === 0 ? (
          <text fg={color.muted}>No hosts yet. Press a to register your first one.</text>
        ) : (
          <>
            <text fg={color.muted}>  {column("HOST", 24)} DESTINATION</text>
            {visible.items.map((host, i) => {
              const active = visible.start + i === index;
              return (
                <text key={host.alias} height={1} fg={active ? color.accent : color.text} attributes={active ? BOLD : 0}>
                  {active ? "> " : "  "}{column(host.alias, 24)} {describeDestination(host.destination)}
                </text>
              );
            })}
          </>
        )}
      </box>
      <text height={1} fg={removing ? color.warn : color.text}>
        {removing
          ? `Remove "${removing.alias}" from Sentinel? The machine is not touched. [y/N]`
          : typing || filter
            ? `filter: ${filter}${typing ? "▏" : ""}`
            : (notice ?? " ")}
      </text>
      <text fg={color.muted}>enter open  a add  d remove  w wake  / filter  q quit</text>
    </box>
  );
}
