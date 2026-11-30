import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { LineBuffer } from "./line-buffer.js";
import {
  isRequest,
  isResponse,
  isNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type JsonRpcNotification,
} from "./jsonrpc.js";

export interface AcpConnectionOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string | undefined>;
  requestTimeoutMs?: number;
  maxLineBytes?: number;
  onStderr?: (chunk: string) => void;
  onNotification?: (method: string, params: unknown) => void;
  onExit?: (info: { code: number | null; signal: NodeJS.Signals | null; error?: Error }) => void;
  gracefulTimeoutMs?: number;
  termTimeoutMs?: number;
  killTimeoutMs?: number;
}

interface PendingRequest {
  method: string;
  startTime: number;
  timer?: NodeJS.Timeout;
  signal?: AbortSignal;
  abortListener?: () => void;
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

interface WriteTask {
  data: string;
  resolve: () => void;
  reject: (err: Error) => void;
}

export class AcpConnection {
  private readonly child: ChildProcess;
  private readonly opts: AcpConnectionOptions;
  private readonly lineBuffer: LineBuffer;
  private readonly stderrDecoder: StringDecoder;
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private readonly writeQueue: WriteTask[] = [];

  private _alive = true;
  private nextId = 1;
  private isWriting = false;
  private currentWriteTask: WriteTask | null = null;
  private exitNotified = false;
  private closePromise: Promise<void> | null = null;
  private requestHandler: ((method: string, params: unknown) => Promise<unknown>) | null = null;

  /** @internal */
  public drainCount = 0;

  get alive(): boolean {
    return this._alive;
  }

  /** @internal */
  get pid(): number | undefined {
    return this.child.pid;
  }

  /** @internal */
  get hadDrain(): boolean {
    return this.drainCount > 0;
  }

  /** @internal */
  get pendingCount(): number {
    return this.pendingRequests.size;
  }

  private constructor(child: ChildProcess, opts: AcpConnectionOptions) {
    this.child = child;
    this.opts = opts;
    this.lineBuffer = new LineBuffer(opts.maxLineBytes);
    this.stderrDecoder = new StringDecoder("utf8");

    this.setupStreams();
  }

  static async spawn(opts: AcpConnectionOptions): Promise<AcpConnection> {
    return new Promise<AcpConnection>((resolve, reject) => {
      let child: ChildProcess;
      try {
        let spawnEnv: NodeJS.ProcessEnv = process.env;
        if (opts.env) {
          spawnEnv = { ...process.env };
          for (const [key, val] of Object.entries(opts.env)) {
            if (val === undefined) {
              delete spawnEnv[key];
            } else {
              spawnEnv[key] = val;
            }
          }
        }
        child = spawn(opts.command, opts.args, {
          cwd: opts.cwd,
          env: spawnEnv,
          stdio: ["pipe", "pipe", "pipe"],
          detached: process.platform !== "win32",
        });
      } catch (err) {
        reject(err);
        return;
      }

      const onError = (err: Error) => {
        reject(err);
      };

      child.once("error", onError);
      child.once("spawn", () => {
        child.removeListener("error", onError);
        resolve(new AcpConnection(child, opts));
      });
    });
  }

  private notifyExit(code: number | null, signal: NodeJS.Signals | null, error?: Error): void {
    if (this.exitNotified) return;
    this.exitNotified = true;
    if (this.opts.onExit) {
      try {
        this.opts.onExit({ code, signal, error });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.opts.onStderr?.(`[acp] onExit callback error: ${msg}\n`);
      }
    }
  }

  private setupStreams(): void {
    let hasExited = false;
    const handleExit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (hasExited) return;
      hasExited = true;
      this._alive = false;
      const exitMsg = `ACP process exited with code ${code ?? "null"} (${signal ?? "none"})`;
      const exitError = new Error(exitMsg);
      this.cleanupAllPending(exitError);
      this.notifyExit(code, signal, exitError);
    };

    this.child.once("exit", handleExit);
    this.child.once("close", handleExit);

    this.child.on("error", (err) => {
      this.opts.onStderr?.(`[acp] Child process error: ${err.message}\n`);
      this.handleFatalError(err);
    });

    this.child.stdin?.on("error", (err) => {
      this.opts.onStderr?.(`[acp] Stdin error: ${err.message}\n`);
    });

    this.child.stdout?.on("data", (chunk: Buffer) => {
      let lines: string[];
      try {
        lines = this.lineBuffer.push(chunk);
      } catch (err) {
        this.handleFatalError(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      for (const line of lines) {
        this.handleLine(line);
      }
    });

    this.child.stderr?.on("data", (chunk: Buffer) => {
      const text = this.stderrDecoder.write(chunk);
      if (text && this.opts.onStderr) {
        this.opts.onStderr(text);
      }
    });

    this.child.stderr?.on("end", () => {
      const rest = this.stderrDecoder.end();
      if (rest && this.opts.onStderr) {
        this.opts.onStderr(rest);
      }
    });
  }

  private handleFatalError(err: Error): void {
    this._alive = false;
    this.opts.onStderr?.(`[acp] Fatal connection error: ${err.message}\n`);
    this.cleanupAllPending(err);
    try {
      this.child.kill("SIGTERM");
    } catch {
      // Ignore kill error if process already gone
    }
    this.notifyExit(null, null, err);
  }

  private handleLine(line: string): void {
    if (!this._alive) {
      return;
    }

    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch (err) {
      this.opts.onStderr?.(`[acp] Failed to parse JSON-RPC message: ${err instanceof Error ? err.message : String(err)}\n`);
      return;
    }

    if (isResponse(msg)) {
      this.handleResponse(msg);
    } else if (isRequest(msg)) {
      void this.handleAgentRequest(msg);
    } else if (isNotification(msg)) {
      this.handleNotification(msg);
    } else {
      this.opts.onStderr?.("[acp] Ignored unrecognized message format\n");
    }
  }

  private handleResponse(msg: JsonRpcResponse): void {
    const idStr = String(msg.id);
    const pending = this.pendingRequests.get(idStr);

    if (!pending) {
      this.opts.onStderr?.(`[acp] Received response for unknown id: ${msg.id}\n`);
      return;
    }

    this.pendingRequests.delete(idStr);
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.abortListener && pending.signal) {
      pending.signal.removeEventListener("abort", pending.abortListener);
    }

    if ("error" in msg && msg.error) {
      const rpcError = msg.error;
      const err = new Error(rpcError.message || `JSON-RPC error ${rpcError.code}`);
      (err as { code?: number }).code = rpcError.code;
      (err as { data?: unknown }).data = rpcError.data;
      pending.reject(err);
    } else {
      pending.resolve(msg.result);
    }
  }

  private async handleAgentRequest(msg: JsonRpcRequest): Promise<void> {
    if (!this.requestHandler) {
      const errorResponse: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: -32601,
          message: `Method not found: ${msg.method}`,
        },
      };
      await this.sendRaw(errorResponse).catch(() => {});
      return;
    }

    try {
      const result = await this.requestHandler(msg.method, msg.params);
      const successResponse: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: msg.id,
        result: result !== undefined ? result : null,
      };
      await this.sendRaw(successResponse).catch(() => {});
    } catch (err: unknown) {
      const errorObj = err as { code?: number; message?: string; data?: unknown };
      const errorResponse: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: typeof errorObj?.code === "number" ? errorObj.code : -32603,
          message: errorObj?.message || "Internal error",
          data: errorObj?.data,
        },
      };
      await this.sendRaw(errorResponse).catch(() => {});
    }
  }

  private handleNotification(msg: JsonRpcNotification): void {
    if (this.opts.onNotification) {
      try {
        this.opts.onNotification(msg.method, msg.params);
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        this.opts.onStderr?.(`[acp] onNotification callback error: ${errorMsg}\n`);
      }
    }
  }

  setRequestHandler(fn: (method: string, params: unknown) => Promise<unknown>): void {
    this.requestHandler = fn;
  }

  request<T>(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<T> {
    if (!this._alive) {
      return Promise.reject(new Error("ACP connection is closed"));
    }

    if (opts?.signal?.aborted) {
      return Promise.reject(new Error(`Request '${method}' aborted`));
    }

    const id = String(this.nextId++);
    const timeoutMs = opts?.timeoutMs ?? this.opts.requestTimeoutMs ?? 30_000;
    const startTime = Date.now();

    const requestObj: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };

    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      let abortListener: (() => void) | undefined;

      if (timeoutMs > 0 && timeoutMs !== Infinity) {
        timer = setTimeout(() => {
          const pending = this.pendingRequests.get(id);
          if (pending) {
            this.pendingRequests.delete(id);
            if (abortListener && opts?.signal) {
              opts.signal.removeEventListener("abort", abortListener);
            }
            const elapsed = Date.now() - startTime;
            reject(new Error(`Request '${method}' timed out after ${elapsed}ms`));
          }
        }, timeoutMs);
      }

      if (opts?.signal) {
        abortListener = () => {
          const pending = this.pendingRequests.get(id);
          if (pending) {
            this.pendingRequests.delete(id);
            if (timer) clearTimeout(timer);
            reject(new Error(`Request '${method}' aborted`));
          }
        };
        opts.signal.addEventListener("abort", abortListener, { once: true });
      }

      this.pendingRequests.set(id, {
        method,
        startTime,
        timer,
        signal: opts?.signal,
        abortListener,
        resolve: (val: unknown) => resolve(val as T),
        reject,
      });

      this.sendRaw(requestObj).catch((err) => {
        const pending = this.pendingRequests.get(id);
        if (pending) {
          this.pendingRequests.delete(id);
          if (timer) clearTimeout(timer);
          if (abortListener && opts?.signal) {
            opts.signal.removeEventListener("abort", abortListener);
          }
          reject(err);
        }
      });
    });
  }

  notify(method: string, params?: unknown): void {
    if (!this._alive) {
      return;
    }

    const notification: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    };

    this.sendRaw(notification).catch((err) => {
      this.opts.onStderr?.(`[acp] Failed to send notification '${method}': ${err.message}\n`);
    });
  }

  private sendRaw(data: unknown): Promise<void> {
    const line = JSON.stringify(data);
    return this.sendLine(line);
  }

  private sendLine(line: string): Promise<void> {
    if (!this._alive || !this.child.stdin || this.child.stdin.destroyed) {
      return Promise.reject(new Error("ACP connection is closed"));
    }

    return new Promise<void>((resolve, reject) => {
      this.writeQueue.push({ data: line + "\n", resolve, reject });
      this.drainWriteQueue();
    });
  }

  private drainWriteQueue(): void {
    if (this.isWriting || this.writeQueue.length === 0) {
      return;
    }

    if (!this._alive || !this.child.stdin || this.child.stdin.destroyed) {
      while (this.writeQueue.length > 0) {
        const task = this.writeQueue.shift()!;
        task.reject(new Error("ACP connection is closed"));
      }
      return;
    }

    this.isWriting = true;
    const task = this.writeQueue.shift()!;
    this.currentWriteTask = task;
    const ok = this.child.stdin.write(task.data, "utf8");

    if (!ok) {
      this.drainCount++;
      this.child.stdin.once("drain", () => {
        this.isWriting = false;
        if (this.currentWriteTask === task) {
          this.currentWriteTask = null;
          task.resolve();
        }
        this.drainWriteQueue();
      });
    } else {
      this.isWriting = false;
      this.currentWriteTask = null;
      task.resolve();
      if (this.writeQueue.length > 0) {
        process.nextTick(() => this.drainWriteQueue());
      }
    }
  }

  private cleanupAllPending(reason: Error): void {
    for (const [, pending] of this.pendingRequests) {
      if (pending.timer) clearTimeout(pending.timer);
      if (pending.abortListener && pending.signal) {
        pending.signal.removeEventListener("abort", pending.abortListener);
      }
      pending.reject(reason);
    }
    this.pendingRequests.clear();

    if (this.currentWriteTask) {
      this.currentWriteTask.reject(reason);
      this.currentWriteTask = null;
    }

    while (this.writeQueue.length > 0) {
      const task = this.writeQueue.shift()!;
      task.reject(reason);
    }
  }

  close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }
    this.closePromise = this.performClose();
    return this.closePromise;
  }

  private async performClose(): Promise<void> {
    this._alive = false;

    if (this.child.exitCode !== null || this.child.signalCode !== null) {
      this.cleanupAllPending(new Error("ACP connection closed"));
      return;
    }

    // 1. Try graceful EOF on stdin
    try {
      this.child.stdin?.end();
    } catch {
      // Ignore
    }

    const waitForExit = (timeoutMs: number): Promise<boolean> => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) {
        return Promise.resolve(true);
      }
      return new Promise((resolve) => {
        let timer: NodeJS.Timeout;
        const onExit = () => {
          clearTimeout(timer);
          this.child.removeListener("exit", onExit);
          this.child.removeListener("close", onExit);
          resolve(true);
        };
        timer = setTimeout(() => {
          this.child.removeListener("exit", onExit);
          this.child.removeListener("close", onExit);
          resolve(false);
        }, timeoutMs);

        this.child.once("exit", onExit);
        this.child.once("close", onExit);
      });
    };

    const gracefulMs = this.opts.gracefulTimeoutMs ?? 2000;
    const termMs = this.opts.termTimeoutMs ?? 2000;
    const killMs = this.opts.killTimeoutMs ?? 1000;

    // Wait for graceful exit
    const exitedGracefully = await waitForExit(gracefulMs);
    if (!exitedGracefully) {
      // 2. Escalation 1: SIGTERM to process group (kills npm exec -> node claude-code-acp whole tree)
      const pid = this.child.pid;
      if (pid) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          try { this.child.kill("SIGTERM"); } catch {}
        }
      }
      const exitedTerm = await waitForExit(termMs);
      if (!exitedTerm) {
        // 3. Escalation 2: SIGKILL to process group
        if (pid) {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            try { this.child.kill("SIGKILL"); } catch {}
          }
        }
        await waitForExit(killMs);
      }
    }

    this.cleanupAllPending(new Error("ACP connection closed"));
  }
}
