// What the TUI needs from a host. Tests give it a fake one.
import type { Host } from "./config/schema.ts";
import {
  DockerUnavailable, LIST_COMMAND, STATS_COMMAND, actionCommand, dockerFailure, logsCommand,
  parseContainers, parseStats, type Container, type ContainerAction, type Stats,
} from "./docker/docker.ts";
import { SAMPLE_SCRIPT, parseSample, type Sample } from "./metrics/metrics.ts";
import { Connection } from "./ssh/connection.ts";

export interface HostSession {
  connect(signal?: AbortSignal): Promise<void>;
  connectInteractive(): Promise<void>;
  sample(signal?: AbortSignal): Promise<Sample>;
  containers(signal?: AbortSignal): Promise<Container[]>;
  stats(signal?: AbortSignal): Promise<Stats>;
  act(action: ContainerAction, id: string): Promise<void>;
  logs(id: string, onLine: (line: string) => void, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

export class SshHostSession implements HostSession {
  private readonly connection: Connection;

  constructor(host: Host) {
    this.connection = new Connection(host.destination);
  }

  connect(signal?: AbortSignal) {
    return this.connection.connect(signal);
  }
  connectInteractive() {
    return this.connection.connectInteractive();
  }

  async sample(signal?: AbortSignal) {
    const { stdout } = await this.connection.exec("sh -s", { input: SAMPLE_SCRIPT, signal });
    return parseSample(stdout);
  }

  private async docker(command: string, signal?: AbortSignal, timeoutMs?: number) {
    const result = await this.connection.exec(command, { signal, timeoutMs });
    if (result.code !== 0) throw new DockerUnavailable(dockerFailure(result.code, result.stderr));
    return result.stdout;
  }

  async containers(signal?: AbortSignal) {
    return parseContainers(await this.docker(LIST_COMMAND, signal));
  }
  async stats(signal?: AbortSignal) {
    return parseStats(await this.docker(STATS_COMMAND, signal));
  }
  async act(action: ContainerAction, id: string) {
    // Stopping may wait for the container's grace period.
    await this.docker(actionCommand(action, id), undefined, 90_000);
  }
  logs(id: string, onLine: (line: string) => void, signal: AbortSignal) {
    return this.connection.stream(logsCommand(id), onLine, signal);
  }
  close() {
    return this.connection.close();
  }
}
