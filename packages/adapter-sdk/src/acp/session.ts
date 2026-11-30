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

export interface AcpSessionOptions {
  permissionTimeoutMs?: number;
}

export interface AcpSessionModelsInfo {
  currentModelId?: string;
  availableModels?: Array<{ modelId?: string; name?: string }>;
}

export class AcpSession {
  readonly id: string;
  readonly initialModels?: AcpSessionModelsInfo;
  private readonly connection: AcpConnection;
  private readonly onDestroy?: () => void;
  private readonly options: AcpSessionOptions;
  private isBusy = false;
  private cancelCallback?: () => void;
  private cancelTimer?: NodeJS.Timeout;
  private permissionPolicy?: (req: PermissionRequest) => Promise<PermissionOutcome>;
  private readonly updateListeners = new Set<(update: AcpUpdate) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();

  constructor(
    id: string,
    connection: AcpConnection,
    onDestroy?: () => void,
    options: AcpSessionOptions = {},
    initialModels?: AcpSessionModelsInfo
  ) {
    this.id = id;
    this.connection = connection;
    this.onDestroy = onDestroy;
    this.options = options;
    this.initialModels = initialModels;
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

    const timeoutMs = this.options.permissionTimeoutMs ?? 60_000;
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

  async setModel(modelId: string, opts?: { timeoutMs?: number }): Promise<void> {
    if (!modelId || !this.connection.alive) {
      return;
    }
    await this.connection.request(
      "session/set_model",
      {
        sessionId: this.id,
        modelId,
      },
      { timeoutMs: opts?.timeoutMs ?? 5000 }
    );
  }

  async close(): Promise<void> {
    try {
      if (this.connection.alive) {
        await this.connection
          .request("session/close", { sessionId: this.id })
          .catch(() => {});
      }
    } finally {
      this.updateListeners.clear();
      this.errorListeners.clear();
      this.onDestroy?.();
    }
  }

  async prompt(
    input: string | ContentBlock[],
    opts?: {
      signal?: AbortSignal;
      timeoutMs?: number;
      cancelTimeoutMs?: number;
    }
  ): Promise<PromptResult> {
    // P1-2: Pre-aborted signal check - reject immediately without sending anything
    if (opts?.signal?.aborted) {
      throw new Error("Prompt aborted");
    }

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
    let fallbackWon = false;

    const fallbackPromise = new Promise<PromptResult>((resolve) => {
      cancelFallbackResolve = (res) => {
        fallbackWon = true;
        resolve(res);
      };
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
      abortHandler = () => {
        this.cancel();
      };
      opts.signal.addEventListener("abort", abortHandler, { once: true });
    }

    // P1-1: Default timeoutMs is 0 (no timeout on prompt request)
    const promptTimeoutMs = opts?.timeoutMs ?? 0;

    const promptRequest = this.connection.request<{ stopReason: StopReason }>(
      "session/prompt",
      {
        sessionId: this.id,
        prompt: promptBlocks,
      },
      {
        timeoutMs: promptTimeoutMs,
      }
    );

    // Prevent unhandled rejection if fallback wins the race and promptRequest later fails when connection exits
    promptRequest.catch(() => {});

    const wrappedPromptRequest = promptRequest
      .then((res: any) => ({
        ...res,
        stopReason: res.stopReason,
        updateCount: updatesReceived,
        durationMs: Date.now() - startTime,
      }))
      .catch((err) => {
        if (fallbackWon) {
          // If fallback already resolved this prompt, ignore subsequent cancellation/exit rejection
          return null as any;
        }
        throw err;
      });

    try {
      const result = await Promise.race([
        wrappedPromptRequest,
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
      if (abortHandler && opts?.signal) {
        opts.signal.removeEventListener("abort", abortHandler);
      }
      this.cancelCallback = undefined;

      // P2-1: If fallback triggered, keep isBusy until promptRequest actually settles
      if (fallbackWon) {
        promptRequest.then(
          () => {
            this.isBusy = false;
          },
          () => {
            this.isBusy = false;
          }
        );
      } else {
        this.isBusy = false;
      }
    }
  }
}
