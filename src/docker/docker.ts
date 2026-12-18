import { lastLine } from "../ssh/errors.ts";
import { sanitize } from "../text.ts";

export type Container = {
  id: string;
  name: string;
  state: string;
  health: string | null;
};
export type Stats = Map<string, { cpu: string; memory: string }>;
export type ContainerAction = "start" | "stop" | "restart";

/** Docker cannot be used on this host, for a reason worth showing. */
export class DockerUnavailable extends Error {}

export const LIST_COMMAND = "docker ps --all --no-trunc --format '{{json .}}'";
export const STATS_COMMAND = "docker stats --no-stream --no-trunc --format '{{json .}}'";

/** Ids are the only remote-provided value put into a command line, so they are checked. */
function checkedId(id: string): string {
  if (!/^[0-9a-f]{12,64}$/.test(id)) throw new Error("invalid container id");
  return id;
}

export const actionCommand = (action: ContainerAction, id: string) => `docker ${action} ${checkedId(id)}`;

/**
 * `cat` returns when our end of the connection closes, and then `docker logs` is
 * killed. Without this a quiet container would leave it running on the host.
 */
export const logsCommand = (id: string) =>
  `sh -c 'docker logs --tail 200 --follow ${checkedId(id)} 2>&1 & pid=$!; cat >/dev/null; kill $pid 2>/dev/null'`;

export function dockerFailure(code: number, stderr: string): string {
  if (code === 127) return "Docker is not installed on this host";
  if (/permission denied.*docker|docker.*permission denied/i.test(stderr)) {
    return "this user has no access to Docker (it is not in the docker group)";
  }
  if (/Cannot connect to the Docker daemon|failed to connect to the docker API/i.test(stderr)) {
    return "the Docker daemon is not running";
  }
  return sanitize(lastLine(stderr)) || `docker exited with code ${code}`;
}

function jsonLines(output: string): Record<string, string>[] {
  return output.split("\n").flatMap((line) => {
    try {
      const value = JSON.parse(line);
      return value && typeof value === "object" ? [value] : [];
    } catch {
      return [];
    }
  });
}

export function parseContainers(output: string): Container[] {
  return jsonLines(output)
    .flatMap((row) => {
      if (!/^[0-9a-f]{12,64}$/.test(row.ID ?? "")) return [];
      const health = /\((healthy|unhealthy|health: starting)\)/.exec(row.Status ?? "")?.[1];
      return [{
        id: row.ID!,
        name: sanitize(row.Names ?? ""),
        state: sanitize(row.State ?? ""),
        health: health ? health.replace("health: ", "") : null,
      }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function parseStats(output: string): Stats {
  return new Map(
    jsonLines(output).map((row) => [
      row.ID ?? "",
      // Stopped containers report placeholders: those are unavailable, not zero.
      {
        cpu: /^\d/.test(row.CPUPerc ?? "") ? sanitize(row.CPUPerc!) : "-",
        memory: /^[1-9]|^0\.\d*[1-9]/.test(row.MemUsage ?? "") ? sanitize(row.MemUsage!.split("/")[0]!.trim()) : "-",
      },
    ]),
  );
}
