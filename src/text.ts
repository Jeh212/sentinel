// Everything that comes from a remote host is untrusted: it must not be able to
// drive the user's terminal.
const ESCAPES =
  /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)?|[P_^X][^\x1b]*(?:\x1b\\)?|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])/g;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Makes one line of remote text safe to draw. */
export function sanitize(text: string): string {
  return text.replace(ESCAPES, "").replace(/\t/g, "  ").replace(/\n/g, " ").replace(CONTROLS, "");
}
