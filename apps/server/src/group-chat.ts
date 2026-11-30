import type { SeatEntry } from "@orbit/orchestrator";
import { redactSensitiveText, type ChatMessage } from "@orbit/protocol";

export interface MentionResolutionResult {
  mentionedSeats: SeatEntry[];
  unavailableMentions: Array<{ seat: SeatEntry; reason: "disabled" | "offline" }>;
  usedDefaultLead: boolean;
  isBroadcast: boolean;
}

const BROADCAST_TOKENS = new Set([
  "all",
  "everyone",
  "所有人",
  "全体",
  "全体成员",
  "全员",
]);

const MENTION_REGEX = /(?:^|[\s,，。:：;；(（\[【])@([^\s@,:;，。：；)）\]】]+)/g;

function getSeatShortName(seat: SeatEntry): string {
  const label = seat.label?.trim();
  if (label) return label;
  return seat.seatId.split("/").pop() || seat.seatId;
}

function matchSeatByToken(token: string, seats: SeatEntry[]): SeatEntry | undefined {
  const norm = token.trim().toLowerCase();
  if (!norm) return undefined;

  // 1. Exact seatId match
  const byId = seats.find((s) => s.seatId.toLowerCase() === norm);
  if (byId) return byId;

  // 2. Exact label match
  const byLabel = seats.find((s) => s.label?.trim().toLowerCase() === norm);
  if (byLabel) return byLabel;

  // 3. Exact seatId tail match (e.g. "worker-1", "lead")
  const byTail = seats.find(
    (s) => (s.seatId.split("/").pop() || "").toLowerCase() === norm,
  );
  if (byTail) return byTail;

  // 4. Harness match (only if unique or first active seat for that harness)
  const harnessMatches = seats.filter((s) => s.harness.toLowerCase() === norm);
  if (harnessMatches.length === 1) return harnessMatches[0];
  if (harnessMatches.length > 1) {
    return (
      harnessMatches.find((s) => !s.disabled && s.status !== "offline") ??
      harnessMatches[0]
    );
  }

  return undefined;
}

export function extractMentionTokens(text: string): string[] {
  const tokens: string[] = [];
  if (!text) return tokens;
  MENTION_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_REGEX.exec(text)) !== null) {
    if (match[1]) {
      tokens.push(match[1]);
    }
  }
  return tokens;
}

export function resolveMentionTargets(params: {
  text: string;
  explicitMentions?: string[];
  seats: SeatEntry[];
}): MentionResolutionResult {
  const { text, explicitMentions, seats } = params;
  const seenSeatIds = new Set<string>();
  const mentionedSeats: SeatEntry[] = [];
  const unavailableMentions: Array<{
    seat: SeatEntry;
    reason: "disabled" | "offline";
  }> = [];
  let isBroadcast = false;

  const pushCandidate = (seat: SeatEntry) => {
    if (seenSeatIds.has(seat.seatId)) return;
    seenSeatIds.add(seat.seatId);
    if (seat.disabled) {
      unavailableMentions.push({ seat, reason: "disabled" });
    } else if (seat.status === "offline") {
      unavailableMentions.push({ seat, reason: "offline" });
    } else {
      mentionedSeats.push(seat);
    }
  };

  if (explicitMentions && explicitMentions.length > 0) {
    for (const rawTarget of explicitMentions) {
      const norm = rawTarget.trim().toLowerCase();
      if (BROADCAST_TOKENS.has(norm)) {
        isBroadcast = true;
        for (const s of seats) {
          if (!s.disabled && s.status !== "offline") {
            pushCandidate(s);
          }
        }
        continue;
      }
      const seat = matchSeatByToken(rawTarget, seats);
      if (seat) {
        pushCandidate(seat);
      }
    }
  }

  const textTokens = extractMentionTokens(text);
  for (const tok of textTokens) {
    if (BROADCAST_TOKENS.has(tok.toLowerCase())) {
      isBroadcast = true;
      for (const s of seats) {
        if (!s.disabled && s.status !== "offline") {
          pushCandidate(s);
        }
      }
      continue;
    }
    const seat = matchSeatByToken(tok, seats);
    if (seat) {
      pushCandidate(seat);
    }
  }

  if (seenSeatIds.size === 0 && !isBroadcast) {
    const leadSeat = seats.find((s) => s.role === "lead");
    return {
      mentionedSeats: leadSeat ? [leadSeat] : [],
      unavailableMentions: [],
      usedDefaultLead: true,
      isBroadcast: false,
    };
  }

  return {
    mentionedSeats,
    unavailableMentions,
    usedDefaultLead: false,
    isBroadcast,
  };
}

export function formatGroupRoster(seats: SeatEntry[]): string {
  if (seats.length === 0) return "暂无群成员";
  return seats
    .map((s) => {
      const name = getSeatShortName(s);
      const state = s.disabled ? "disabled" : s.status;
      return `${name} (${s.seatId}, ${s.role}, ${state})`;
    })
    .join("; ");
}

export function formatAvailableWorkers(seats: SeatEntry[]): string {
  const workers = seats.filter(
    (s) => s.role === "worker" && !s.disabled && s.status !== "offline",
  );
  if (workers.length === 0) {
    return "当前无可用 Worker，请由 Leader 直接完成任务";
  }
  return workers
    .map((s) => `${getSeatShortName(s)} (${s.seatId}, ${s.status})`)
    .join("; ");
}

export class GroupContextTracker {
  // sessionId -> (seatId -> lastSeenMessageId)
  private readonly watermarks = new Map<string, Map<string, string>>();

  markSeen(sessionId: string, seatId: string, messageId: string): void {
    if (!sessionId || !seatId || !messageId) return;
    let sessMap = this.watermarks.get(sessionId);
    if (!sessMap) {
      sessMap = new Map<string, string>();
      this.watermarks.set(sessionId, sessMap);
    }
    sessMap.set(seatId, messageId);
  }

  resetSession(sessionId: string): void {
    if (!sessionId) return;
    this.watermarks.delete(sessionId);
  }

  resetSeat(seatId: string): void {
    if (!seatId) return;
    for (const sessMap of this.watermarks.values()) {
      sessMap.delete(seatId);
    }
  }

  buildIncrementalContext(params: {
    sessionId: string;
    targetSeatId: string;
    messages: ChatMessage[];
    excludeMessageId?: string;
    extraSecrets?: string[];
    maxMessages?: number;
    maxCharsPerMsg?: number;
  }): string | undefined {
    const {
      sessionId,
      targetSeatId,
      messages,
      excludeMessageId,
      extraSecrets,
      maxMessages = 12,
      maxCharsPerMsg = 350,
    } = params;

    if (!messages || messages.length === 0) return undefined;

    const lastSeenId = this.watermarks.get(sessionId)?.get(targetSeatId);
    let startIdx = 0;
    if (lastSeenId) {
      const idx = messages.findIndex((m) => m.id === lastSeenId);
      if (idx !== -1) {
        startIdx = idx + 1;
      }
    }

    const slice = messages.slice(startIdx);
    const relevant = slice.filter((m) => {
      if (excludeMessageId && m.id === excludeMessageId) return false;
      if (m.recalled || m.toolCall || m.delegation || m.approval) return false;
      if (m.channel !== "user" && m.channel !== "assistant") return false;
      if (m.senderSeatId && m.senderSeatId === targetSeatId) return false;
      const body = (m.text || m.report?.summary || "").trim();
      return body.length > 0;
    });

    if (relevant.length === 0) return undefined;

    const picked = relevant.slice(-maxMessages);
    const lines = picked.map((m) => {
      const speaker =
        m.channel === "user" ? "用户" : m.sender || m.senderSeatId || "Agent";
      const rawBody = (m.text || m.report?.summary || "")
        .replace(/\s+/g, " ")
        .trim();
      const safeBody = redactSensitiveText(rawBody, { extraSecrets }).slice(
        0,
        maxCharsPerMsg,
      );
      return `- ${speaker} (${m.timestamp}): ${safeBody}`;
    });

    return `[群聊近期上下文（自你上次参与后的群消息）]\n${lines.join("\n")}`;
  }
}
