import { createHash } from "node:crypto";
import {
  DEFAULT_CONSTRAINTS,
  TaskEnvelopeSchema,
  type Constraints,
  type Intent,
  type TaskEnvelope,
} from "@orbit/protocol";
import {
  CycleError,
  HopLimitError,
  NotLeadError,
  UnknownSeatError,
} from "./errors.js";
import type { SeatRegistry } from "./registry.js";
import type { TaskRecord } from "./types.js";

export class TaskRouter {
  private readonly registry: SeatRegistry;
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly idempotencyMap = new Map<string, TaskEnvelope>();

  constructor(registry: SeatRegistry) {
    this.registry = registry;
  }

  registerTaskRecord(record: TaskRecord): void {
    this.tasks.set(record.envelope.taskId, record);
  }

  getTaskRecord(taskId: string): TaskRecord | undefined {
    return this.tasks.get(taskId);
  }

  createTask(input: {
    from: string;
    to: string;
    intent: Intent;
    goal: string;
    sessionId?: string;
    clientMsgId?: string;
    idempotencyKey?: string;
    attachments?: any[];
    context?: Record<string, unknown>;
    constraints?: Partial<Constraints>;
    parentTaskId?: string | null;
  }): TaskEnvelope {
    // Rule 1: Target seat must be registered
    const toSeat = this.registry.get(input.to);
    if (!toSeat) {
      throw new UnknownSeatError(
        `Target seat ${input.to} is not registered`,
        input.to
      );
    }

    // Rule 1b: Sender must be registered and must be lead, or console sender for root tasks
    const isConsoleRoot = input.from === "agent://user/console" && input.parentTaskId == null;
    if (!isConsoleRoot) {
      const fromSeat = this.registry.get(input.from);
      if (!fromSeat) {
        throw new UnknownSeatError(
          `Sender ${input.from} is not registered`,
          input.from
        );
      }
      // Root tasks must be initiated by a lead seat; sub-tasks can be delegated by the executing worker
      if (input.parentTaskId == null && fromSeat.role !== "lead") {
        throw new NotLeadError(
          `Sender ${input.from} is not a lead seat`,
          input.from
        );
      }
    }

    // Rule 2: Idempotency
    // Console root prompts are scoped by sessionId + clientMsgId (or a fresh turn nonce)
    // so retrying, re-editing, or asking the same question across sessions never hijacks
    // an earlier taskId or leaks events into the wrong session.
    const consoleTurnToken = isConsoleRoot
      ? input.idempotencyKey ||
        input.clientMsgId ||
        `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
      : input.idempotencyKey || "";
    const idempotencyPayload = `${input.from}|${input.to}|${input.goal}|${input.parentTaskId ?? ""}|${input.sessionId ?? ""}|${consoleTurnToken}`;
    const idempotencyKey = createHash("sha1")
      .update(idempotencyPayload)
      .digest("hex");

    if (this.idempotencyMap.has(idempotencyKey)) {
      return this.idempotencyMap.get(idempotencyKey)!;
    }

    // Rules 3 & 4: Upstream tracing for Hop Limit & Cycle
    const visitedSeats: string[] = [input.from];
    const taskChain: string[] = [];
    let depth = 0;
    let currParentId = input.parentTaskId;

    while (currParentId) {
      depth++;
      const parentRecord = this.tasks.get(currParentId);
      if (!parentRecord) {
        break;
      }

      taskChain.unshift(currParentId);
      const parentTo = parentRecord.envelope.to;
      const parentFrom = parentRecord.envelope.from;

      if (!visitedSeats.includes(parentTo)) {
        visitedSeats.unshift(parentTo);
      }
      if (!visitedSeats.includes(parentFrom)) {
        visitedSeats.unshift(parentFrom);
      }

      // Cycle check: if input.to is already in the upstream chain
      if (parentFrom === input.to || parentTo === input.to) {
        const fullChain = [...visitedSeats, input.to];
        throw new CycleError(
          `Task cycle detected: ${fullChain.join(" -> ")}`,
          fullChain
        );
      }

      currParentId = parentRecord.parentTaskId;
    }

    // Sub-delegations cannot cycle back to self
    if (input.parentTaskId && input.from === input.to) {
      const fullChain = [input.from, input.to];
      throw new CycleError(
        `Task cycle detected: ${fullChain.join(" -> ")}`,
        fullChain
      );
    }

    const mergedConstraints = {
      ...DEFAULT_CONSTRAINTS,
      ...input.constraints,
    };

    const maxHops = mergedConstraints.maxHops ?? 2;
    if (depth > maxHops) {
      const fullChain = [...taskChain, `(depth ${depth} > maxHops ${maxHops})`];
      throw new HopLimitError(
        `Hop limit exceeded (depth ${depth} > maxHops ${maxHops}): ${fullChain.join(" -> ")}`,
        fullChain
      );
    }

    const taskId = `tsk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const envelope = TaskEnvelopeSchema.parse({
      taskId,
      parentTaskId: input.parentTaskId ?? null,
      sessionId: input.sessionId,
      attachments: input.attachments,
      from: input.from,
      to: input.to,
      intent: input.intent,
      goal: input.goal,
      context: input.context ?? {},
      constraints: mergedConstraints,
      idempotencyKey,
      createdAt: new Date().toISOString(),
    });

    this.idempotencyMap.set(idempotencyKey, envelope);
    return envelope;
  }
}