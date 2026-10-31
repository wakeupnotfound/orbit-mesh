import { StringDecoder } from "node:string_decoder";

export class LineBuffer {
  private readonly decoder: StringDecoder;
  private readonly maxLineBytes: number;
  private remainder = "";
  private currentLineBytes = 0;

  constructor(maxLineBytes: number = 16 * 1024 * 1024) {
    this.maxLineBytes = maxLineBytes;
    this.decoder = new StringDecoder("utf8");
  }

  push(chunk: Buffer): string[] {
    const text = this.decoder.write(chunk);
    if (!text) {
      return [];
    }

    const lines: string[] = [];
    let start = 0;

    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) {
        const segment = text.slice(start, i);
        const fullLine = this.remainder + segment;
        this.remainder = "";

        const lineBytes = this.currentLineBytes + Buffer.byteLength(segment, "utf8");
        this.currentLineBytes = 0;

        if (lineBytes > this.maxLineBytes) {
          throw new Error(`Line length ${lineBytes} exceeds maximum allowed bytes of ${this.maxLineBytes}`);
        }

        lines.push(fullLine.endsWith("\r") ? fullLine.slice(0, -1) : fullLine);
        start = i + 1;
      }
    }

    const remainingSegment = text.slice(start);
    if (remainingSegment.length > 0) {
      this.remainder += remainingSegment;
      const addedBytes = Buffer.byteLength(remainingSegment, "utf8");
      this.currentLineBytes += addedBytes;
      if (this.currentLineBytes > this.maxLineBytes) {
        throw new Error(`Line length ${this.currentLineBytes} exceeds maximum allowed bytes of ${this.maxLineBytes}`);
      }
    }

    return lines;
  }

  flush(): string | undefined {
    const trailingDecoded = this.decoder.end();
    let remaining = this.remainder + trailingDecoded;
    this.remainder = "";
    this.currentLineBytes = 0;

    if (remaining.endsWith("\r")) {
      remaining = remaining.slice(0, -1);
    }

    return remaining.length > 0 ? remaining : undefined;
  }
}
