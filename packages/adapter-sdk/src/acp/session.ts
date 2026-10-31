import type { AcpConnection } from "./connection.js";
import { SessionBusyError } from "./errors.js";
import type {
  AcpUpdate,
  ContentBlock,
  PermissionOutcome,
  PermissionRequest,
  PromptResult,
  StopReason,
} from "./types.js";

export class AcpSession {
  readonly id: string;
  private readonly connection: AcpConnection;
  private readonly onDestroy?: () => void;
  private isBusy = false;
  private cancelCallback?: () => void;
  private cancelTimer?: NodeJS.Timeout;
  private permissionPolicy?: (req: PermissionRequest) => Promise<PermissionOutcome>;
  private readonly updateListeners = new Set<(update: AcpUpdate) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();

  constructor(id: string, connection: AcpConnection, onDestroy?: () => void) {
    this.id = id;
    this.connection = connection;
    this.onDestroy = onDestroy;
  }

  onUpdate(fn: (update: AcpUpdate) => void): () => void {
    this.updateListeners.add(fn);
    return () => {
      this.updateListeners.delete(fn);
    };
  }

  onError(fn: (err: Error) => void): () => void {
    this.errorListeners.add(fn);
    return () => {
      this.errorListeners.delete(fn);
    };
  }

  /**
   * Synchronously dispatch an error to all registered error listeners.
   * @internal
   */
  dispatchError(err: Error): void {
    for (const listener of this.errorListeners) {
      try {
        listener(err);
      } catch {
        // Prevent listener error from affecting others
      }
    }
  }

  /**
   * Synchronously dispatch an update to all registered listeners.
   * Ensures S1: updates are delivered before prompt settles.
   * @internal
   */
  dispatchUpdate(update: AcpUpdate): void {
    for (const listener of this.updateListeners) {
      try {
        listener(update);
      } catch {
        // Prevent listener error from stopping other listeners
      }
    }
  }

  setPermissionPolicy(
    fn: (req: PermissionRequest) => Promise<PermissionOutcome>
  ): void {
    this.permissionPolicy = fn;
  }

  /**
   * Handle permission request from agent.
   * S4: Default to reject ({ outcome: "cancelled" }) if no policy, policy throws, or timeout.
   * @internal
   */
  async handlePermissionRequest(req: PermissionRequest): Promise<PermissionOutcome> {
    if (!this.permissionPolicy) {
      return { outcome: "cancelled" };
    }

    const timeoutMs = 60_000;
    let timer: NodeJS.Timeout | undefined;

    const timeoutPromise = new Promise<PermissionOutcome>((resolve) => {
      timer = setTimeout(() => {
        resolve({ outcome: "cancelled" });
      }, timeoutMs);
    });

    try {
      const outcome = await Promise.race([
        this.permissionPolicy(req),
        timeoutPromise,
      ]);
      if (timer) clearTimeout(timer);
      return outcome ?? { outcome: "cancelled" };
    } catch {
      if (timer) clearTimeout(timer);
      return { outcome: "cancelled" };
    }
  }

  cancel(): void {
    if (!this.isBusy) {
      return;
    }
    // S3: notify agent of cancellation
    this.connection.notify("session/cancel", { sessionId: this.id });

    if (this.cancelCallback) {
      this.cancelCallback();
    }
  }

  async prompt(
    input: string | ContentBlock[],
    opts?: { signal?: AbortSignal; cancelTimeoutMs?: number }
  ): Promise<PromptResult> {
    if (this.isBusy) {
      throw new SessionBusyError(`Session ${this.id} is busy with another prompt`);
    }

    this.isBusy = true;
    const startTime = Date.now();
    let updatesReceived = 0;

    // Track updates synchronously for this prompt
    const untrack = this.onUpdate(() => {
      updatesReceived++;
    });

    // ContentBlock encoding (A3-3)
    const promptBlocks: ContentBlock[] =
      typeof input === "string" ? [{ type: "text", text: input }] : input;

    const cancelTimeoutMs = opts?.cancelTimeoutMs ?? 5000;

    let abortHandler: (() => void) | undefined;
    let cancelFallbackResolve: ((result: PromptResult) => void) | undefined;

    const fallbackPromise = new Promise<PromptResult>((resolve) => {
      cancelFallbackResolve = resolve;
    });

    this.cancelCallback = () => {
      if (!this.cancelTimer) {
        this.cancelTimer = setTimeout(() => {
          if (cancelFallbackResolve) {
            cancelFallbackResolve({
              stopReason: "cancelled",
              updateCount: updatesReceived,
              durationMs: Date.now() - startTime,
            });
          }
        }, cancelTimeoutMs);
      }
    };

    if (opts?.signal) {
      if (opts.signal.aborted) {
        this.cancel();
      } else {
        abortHandler = () => {
          this.cancel();
        };
        opts.signal.addEventListener("abort", abortHandler, { once: true });
      }
    }

    try {
      const promptRequest = this.connection.request<{ stopReason: StopReason }>(
        "session/prompt",
        {
          sessionId: this.id,
          prompt: promptBlocks,
        }
      );

      const result = await Promise.race([
        promptRequest.then((res: any) => ({
          ...res,
          stopReason: res.stopReason,
          updateCount: updatesReceived,
          durationMs: Date.now() - startTime,
        })),
        fallbackPromise,
      ]);

      return result;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.dispatchError(error);
      throw error;
    } finally {
      untrack();
      if (this.cancelTimer) {
        clearTimeout(this.cancelTimer);
        this.cancelTimer = undefined;
      }
      this.cancelCallback = undefined;
      this.isBusy = false;
    }
  }
}
