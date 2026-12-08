// CSI sequences: ESC [ params intermediate final
const CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
// OSC sequences: ESC ] ... (BEL or ST)
const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
// DCS / SOS / PM / APC sequences
const DCS_RE = /\x1b[PX^_][^\x1b]*\x1b\\/g;
// Single-character ESC sequences and 2-byte charset sequences
const ESC_SHORT_RE = /\x1b(?:[@-Z\\-_]|[()#%*+\-./][@-~])/g;

/**
 * Strips ANSI/VT escape sequences and normalizes CRLF line endings for clean chat/report output.
 */
export function stripAnsi(input: string): string {
  if (!input) return "";
  let out = input
    .replace(OSC_RE, "")
    .replace(DCS_RE, "")
    .replace(CSI_RE, "")
    .replace(ESC_SHORT_RE, "")
    .replace(/\r\n/g, "\n");

  // Handle standalone carriage returns (\r) used by terminal spinners/progress bars
  if (out.includes("\r")) {
    out = out
      .split("\n")
      .map((line) => {
        if (!line.includes("\r")) return line;
        const segments = line.split("\r");
        // Keep the last non-empty segment if trailing \r, else the final segment
        let resolved = "";
        for (const seg of segments) {
          if (seg.length > 0) resolved = seg;
        }
        return resolved;
      })
      .join("\n");
  }

  return out;
}
