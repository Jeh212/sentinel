// Connection and collection loop of one host screen.
import { useCallback, useEffect, useRef, useState } from "react";
import { DockerUnavailable, type Container, type Stats } from "../docker/docker.ts";
import { cpuPercent, type CpuTimes, type Sample } from "../metrics/metrics.ts";
import type { HostSession } from "../session.ts";
import { SshError } from "../ssh/errors.ts";
import { retryDelay, type ConnectionState } from "../ssh/state.ts";

export type Monitor = {
  state: ConnectionState;
  error: string | null;
  sample: Sample | null;
  cpu: number | null;
  containers: Container[] | null;
  stats: Stats;
  dockerError: string | null;
  /** When the data on screen was read. */
  readAt: Date | null;
  /** Retry now. With interactive, ssh may take over the terminal. */
  reconnect(interactive: boolean): void;
  refresh(): void;
  /** Reports a connection failure seen outside the loop. */
  lost(error: unknown): void;
};

export type Intervals = { sample: number; stats: number };

export function useMonitor(
  session: HostSession,
  handOver: (run: () => Promise<void>) => Promise<void>,
  intervals: Intervals,
  paused: boolean,
): Monitor {
  const [state, setState] = useState<ConnectionState>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<{ sample: Sample | null; cpu: number | null; readAt: Date | null }>({
    sample: null,
    cpu: null,
    readAt: null,
  });
  const [containers, setContainers] = useState<Container[] | null>(null);
  const [stats, setStats] = useState<Stats>(new Map());
  const [dockerError, setDockerError] = useState<string | null>(null);
  const [run, setRun] = useState({ id: 0, interactive: true });
  const cpuTimes = useRef<CpuTimes | null>(null);
  const attempt = useRef(0);
  const wake = useRef<() => void>(() => {});
  const fail = useRef<(error: unknown) => void>(() => {});
  const isPaused = useRef(paused);
  isPaused.current = paused;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let statsTimer: ReturnType<typeof setTimeout> | undefined;
    // A drop starts a new generation: late answers from the previous one are ignored.
    let generation = 0;
    let online = false;
    let polling = false;
    let pollAgain = false;
    let reads = 0;

    const failed = (cause: unknown, from = generation) => {
      if (signal.aborted || from !== generation) return;
      generation++;
      online = false;
      polling = false;
      clearTimeout(timer);
      clearTimeout(statsTimer);
      const kind = cause instanceof SshError ? cause.kind : "unreachable";
      setState(kind);
      setError((cause as Error).message);
      cpuTimes.current = null;
      const delay = retryDelay(kind, attempt.current++);
      if (delay !== undefined) timer = setTimeout(connect, delay);
    };
    fail.current = failed;

    async function connect() {
      const mine = generation;
      setState("connecting");
      try {
        try {
          await session.connect(signal);
        } catch (cause) {
          const needsUser = cause instanceof SshError && (cause.kind === "auth" || cause.kind === "host-key-unknown");
          if (!needsUser || !run.interactive || signal.aborted) throw cause;
          run.interactive = false; // ask only once per request
          await handOver(() => session.connectInteractive());
        }
        if (signal.aborted || mine !== generation) return;
        online = true;
        reads = 0;
        await poll();
        if (mine === generation) void pollStats();
      } catch (cause) {
        failed(cause, mine);
      }
    }

    async function read(mine: number) {
      const sample = await session.sample(signal);
      let list: Container[] | null = null;
      let unavailable: string | null = null;
      try {
        list = await session.containers(signal);
      } catch (cause) {
        if (!(cause instanceof DockerUnavailable)) throw cause;
        unavailable = cause.message;
      }
      if (signal.aborted || mine !== generation) return;
      const cpu = cpuPercent(cpuTimes.current, sample.cpu);
      cpuTimes.current = sample.cpu;
      reads++;
      attempt.current = 0;
      setContainers(list);
      setDockerError(unavailable);
      setData({ sample, cpu, readAt: new Date() });
      setState("connected");
      setError(null);
    }

    async function poll() {
      // One loop only: a refresh during a reading asks for one more afterwards.
      if (polling) {
        pollAgain = true;
        return;
      }
      clearTimeout(timer);
      polling = true;
      const mine = generation;
      try {
        if (!isPaused.current) await read(mine);
      } catch (cause) {
        return failed(cause, mine);
      }
      if (mine !== generation) return;
      polling = false;
      // The first CPU figure needs two readings, so take the second one soon.
      const delay = pollAgain ? 0 : reads === 1 ? Math.min(1000, intervals.sample) : intervals.sample;
      pollAgain = false;
      if (online && !signal.aborted) timer = setTimeout(poll, delay);
    }

    // docker stats is slow, so it runs on its own clock.
    async function pollStats() {
      const mine = generation;
      try {
        if (!isPaused.current) {
          const next = await session.stats(signal);
          if (mine === generation) setStats(next);
        }
      } catch (cause) {
        if (!(cause instanceof DockerUnavailable)) return failed(cause, mine);
        setStats(new Map());
      }
      if (online && !signal.aborted && mine === generation) statsTimer = setTimeout(pollStats, intervals.stats);
    }

    wake.current = () => {
      if (online) void poll();
    };
    void connect();
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(statsTimer);
    };
  }, [session, run]);

  const reconnect = useCallback((interactive: boolean) => {
    attempt.current = 0;
    setRun((previous) => ({ id: previous.id + 1, interactive }));
  }, []);

  return {
    state,
    error,
    ...data,
    containers,
    stats,
    dockerError,
    reconnect,
    refresh: () => wake.current(),
    lost: (cause) => fail.current(cause),
  };
}
