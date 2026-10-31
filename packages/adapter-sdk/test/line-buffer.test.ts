import { describe, it, expect } from "vitest";
import { LineBuffer } from "../src/acp/line-buffer.js";

describe("LineBuffer", () => {
  it("test #1: parses 3 lines in a single chunk with no residue", () => {
    const buffer = new LineBuffer();
    const chunk = Buffer.from("line1\nline2\nline3\n");
    const lines = buffer.push(chunk);

    expect(lines).toEqual(["line1", "line2", "line3"]);
    expect(buffer.flush()).toBeUndefined();
  });

  it("test #2: handles a line spanning 3 chunks split across multi-byte UTF-8 Chinese characters", () => {
    const buffer = new LineBuffer();
    const originalText = "你好世界，这是一个跨越多个分块的中文测试！\n";
    const fullBuffer = Buffer.from(originalText, "utf8");

    // "你" is 3 bytes (0xE4, 0xBD, 0xA0). Cut in the middle of "你" (first 2 bytes in chunk1, 3rd byte in chunk2)
    // "好" is 3 bytes (0xE5, 0xA5, 0xBD). Cut in the middle of "好" (first 1 byte in chunk2, next 2 in chunk3)
    const chunk1 = fullBuffer.subarray(0, 2); // incomplete '你'
    const chunk2 = fullBuffer.subarray(2, 4); // finishes '你' + 1 byte of '好'
    const chunk3 = fullBuffer.subarray(4);    // remainder of '好' and rest of string

    const lines1 = buffer.push(chunk1);
    expect(lines1).toEqual([]);

    const lines2 = buffer.push(chunk2);
    expect(lines2).toEqual([]);

    const lines3 = buffer.push(chunk3);
    expect(lines3).toEqual(["你好世界，这是一个跨越多个分块的中文测试！"]);
    expect(buffer.flush()).toBeUndefined();
  });

  it("test #3: strips \r for CRLF line endings", () => {
    const buffer = new LineBuffer();
    const chunk = Buffer.from("first line\r\nsecond line\r\n");
    const lines = buffer.push(chunk);

    expect(lines).toEqual(["first line", "second line"]);
    expect(lines.every((l) => !l.includes("\r"))).toBe(true);
    expect(buffer.flush()).toBeUndefined();
  });

  it("test #4: returns trailing un-terminated content on flush() and clears buffer", () => {
    const buffer = new LineBuffer();
    const chunk = Buffer.from("complete line\nunfinished trailing");
    const lines = buffer.push(chunk);

    expect(lines).toEqual(["complete line"]);

    const flushed = buffer.flush();
    expect(flushed).toBe("unfinished trailing");

    // Second flush should be undefined because buffer was cleared
    expect(buffer.flush()).toBeUndefined();
  });

  it("enforces maxLineBytes limit by throwing on overflow", () => {
    const buffer = new LineBuffer(50);
    expect(() => {
      buffer.push(Buffer.from("a".repeat(100) + "\n"));
    }).toThrow(/exceeds maximum allowed bytes/);
  });
});
