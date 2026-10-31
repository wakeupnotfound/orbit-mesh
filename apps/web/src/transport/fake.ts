import type { ClientFrame, ServerFrame, Transport } from "./types.js";
import { initialSeatsSingleHop, initialTasksSingleHop, singleHopScript } from "../scenes/single-hop.js";
import { initialSeatsThreeHop, initialTasksThreeHop, threeHopScript } from "../scenes/three-hop.js";
import { initialSeatsFailure, initialTasksFailure, failureScript } from "../scenes/failure.js";

export type SceneName = "single-hop" | "three-hop" | "failure";

export class FakeTransport implements Transport {
  private listeners = new Set<(frame: ServerFrame) => void>();
  private currentSeq = 0;
  private timer?: NodeJS.Timeout;
  private currentStepIndex = 0;
  private isRunning = false;
  private activeScript: typeof singleHopScript = [];
  private waitingFor?: string;

  constructor(private scene: SceneName = "single-hop") {}

  connect(): void {
    this.reset(this.scene);
  }

  disconnect(): void {
    this.pause();
    this.listeners.clear();
  }

  onFrame(listener: (frame: ServerFrame) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  send(frame: ClientFrame): void {
    if (frame.type === "approval") {
      if (this.waitingFor === `approval:${frame.payload.approvalId}`) {
        this.waitingFor = undefined;

        if (frame.payload.optionId === "allow") {
          // User approved: continue with success
          this.emit({
            v: 1,
            seq: ++this.currentSeq,
            type: "event",
            payload: {
              type: "text.delta",
              runId: "run_danger_01",
              channel: "assistant",
              text: "已收到人工授权批准，已执行磁盘卷格式化并同步元数据索引。",
            },
          });
          this.emit({
            v: 1,
            seq: ++this.currentSeq,
            type: "event",
            payload: {
              type: "run.finished",
              runId: "run_danger_01",
              status: "ok",
            },
          });
        } else {
          // User rejected: cancel and take seat offline as failure scene specifies
          this.emit({
            v: 1,
            seq: ++this.currentSeq,
            type: "event",
            payload: {
              type: "run.finished",
              runId: "run_danger_01",
              status: "cancelled",
              error: "用户拒绝审批操作，任务被安全中断",
            },
          });
          this.emit({
            v: 1,
            seq: ++this.currentSeq,
            type: "event",
            payload: {
              type: "adapter.warn",
              runId: "run_danger_01",
              code: "acp.exit",
              message:
                "Process for seat agent://hermes/worker-1 exited: code=0, signal=SIGTERM",
            },
          });
        }
      }
    }
  }

  reset(sceneName: SceneName): void {
    this.pause();
    this.scene = sceneName;
    this.currentSeq = 0;
    this.currentStepIndex = 0;
    this.waitingFor = undefined;

    let seats = initialSeatsSingleHop;
    let tasks = initialTasksSingleHop;
    let script = singleHopScript;

    if (sceneName === "three-hop") {
      seats = initialSeatsThreeHop;
      tasks = initialTasksThreeHop;
      script = threeHopScript;
    } else if (sceneName === "failure") {
      seats = initialSeatsFailure;
      tasks = initialTasksFailure;
      script = failureScript;
    }

    this.activeScript = script;

    // 1. Hello frame
    this.emit({
      v: 1,
      seq: ++this.currentSeq,
      type: "hello",
      payload: { serverId: "fake-orchestrator-01", resumed: false },
    });

    // 2. Snapshot frame
    this.emit({
      v: 1,
      seq: ++this.currentSeq,
      type: "snapshot",
      payload: {
        seats,
        tasks,
        lastSeq: this.currentSeq,
      },
    });

    this.play();
  }

  play(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.scheduleNext();
  }

  pause(): void {
    this.isRunning = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  step(): void {
    this.pause();
    if (this.currentStepIndex < this.activeScript.length) {
      const step = this.activeScript[this.currentStepIndex++]!;
      this.emit({
        v: 1,
        seq: ++this.currentSeq,
        type: "event",
        payload: step.event,
      });
    }
  }

  private scheduleNext(): void {
    if (!this.isRunning || this.currentStepIndex >= this.activeScript.length) {
      this.isRunning = false;
      return;
    }

    const nextStep = this.activeScript[this.currentStepIndex++]!;
    this.timer = setTimeout(() => {
      this.emit({
        v: 1,
        seq: ++this.currentSeq,
        type: "event",
        payload: nextStep.event,
      });

      if (nextStep.waitFor) {
        // Pause and wait for client frame response
        this.waitingFor = nextStep.waitFor;
        this.isRunning = false;
        return;
      }

      this.scheduleNext();
    }, nextStep.delayMs);
  }

  private emit(frame: ServerFrame): void {
    for (const l of this.listeners) {
      try {
        l(frame);
      } catch {
        // Suppress
      }
    }
  }
}
