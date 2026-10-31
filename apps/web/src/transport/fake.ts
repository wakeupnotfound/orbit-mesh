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
      // User responded to approval
      this.emit({
        v: 1,
        seq: ++this.currentSeq,
        type: "event",
        payload: {
          type: "run.finished",
          runId: "run_danger_01",
          status: frame.payload.optionId === "allow" ? "ok" : "cancelled",
        },
      });
    }
  }

  reset(sceneName: SceneName): void {
    this.pause();
    this.scene = sceneName;
    this.currentSeq = 0;
    this.currentStepIndex = 0;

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
