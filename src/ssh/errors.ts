export type FailureKind = "unreachable" | "auth" | "host-key-unknown" | "host-key-changed";

export class SshError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
  ) {
    super(message);
  }
}

/** ssh reports nearly all of its own failures as exit code 255: stderr tells them apart. */
export function classify(stderr: string): FailureKind {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key for .* has changed/i.test(stderr)) return "host-key-changed";
  if (/Host key verification failed|host key is known for/i.test(stderr)) return "host-key-unknown";
  if (/Permission denied \(|Too many authentication failures|No more authentication methods/i.test(stderr)) return "auth";
  return "unreachable";
}

export function describeFailure(kind: FailureKind): string {
  switch (kind) {
    case "unreachable":
      return "unreachable";
    case "auth":
      return "authentication failed";
    case "host-key-unknown":
      return "unknown host key";
    case "host-key-changed":
      return "HOST KEY CHANGED";
  }
}

export function lastLine(text: string): string {
  return text.trim().split("\n").at(-1) ?? "";
}
