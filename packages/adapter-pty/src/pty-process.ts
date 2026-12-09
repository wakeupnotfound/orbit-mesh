import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

export interface PtySpawnOptions {
  command: string;
  args?: string[];
  cwd: string;
  env?: Record<string, string | undefined>;
  cols?: number;
  rows?: number;
  preferPipe?: boolean;
  maxScrollbackBytes?: number;
}

const DEFAULT_COLS = 100;
const DEFAULT_ROWS = 30;
const DEFAULT_SCROLLBACK_BYTES = 200 * 1024;

// Pure-stdlib Python 3 PTY bridge (zero native .node addons; compatible with Bun single-file Sidecar).
const PY_PTY_BRIDGE = String.raw`
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios, time

cfg = json.loads(os.environ.pop("ORBIT_PTY_CONFIG", "{}"))
cmd = cfg["command"]
args = cfg.get("args", [])
cwd = cfg.get("cwd", os.getcwd())
cols = int(cfg.get("cols", 100))
rows = int(cfg.get("rows", 30))
env = dict(os.environ)
for k, v in cfg.get("env", {}).items():
    if v is not None:
        env[str(k)] = str(v)

def set_winsz(fd, c, r):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", max(1, r), max(1, c), 0, 0))
    except Exception:
        pass

master_fd, slave_fd = pty.openpty()
set_winsz(slave_fd, cols, rows)

pid = os.fork()
if pid == 0:
    os.close(master_fd)
    os.setsid()
    try:
        fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
    except Exception:
        pass
    os.dup2(slave_fd, 0)
    os.dup2(slave_fd, 1)
    os.dup2(slave_fd, 2)
    if slave_fd > 2:
        os.close(slave_fd)
    try:
        os.chdir(cwd)
    except Exception:
        pass
    try:
        os.execvpe(cmd, [cmd] + args, env)
    except FileNotFoundError:
        os.write(2, f"\x1b[31morbit-pty: command not found: {cmd}\x1b[0m\r\n".encode("utf-8", "replace"))
        os._exit(127)
    except PermissionError:
        os.write(2, f"\x1b[31morbit-pty: permission denied: {cmd}\x1b[0m\r\n".encode("utf-8", "replace"))
        os._exit(126)
    except OSError as e:
        os.write(2, f"\x1b[31morbit-pty: failed to exec {cmd}: {e.strerror or e}\x1b[0m\r\n".encode("utf-8", "replace"))
        os._exit(126)
    os._exit(127)

os.close(slave_fd)
os.set_blocking(master_fd, False)
stdin_fd = sys.stdin.fileno()
os.set_blocking(stdin_fd, False)
stdin_open = True
in_buf = b""

def forward_sig(signum, _frame):
    try:
        os.killpg(pid, signum)
    except Exception:
        try:
            os.kill(pid, signum)
        except Exception:
            pass

signal.signal(signal.SIGTERM, forward_sig)
signal.signal(signal.SIGINT, forward_sig)

exit_status = None
drain_deadline = None

while True:
    if exit_status is None:
        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                if os.WIFEXITED(status):
                    exit_status = os.WEXITSTATUS(status)
                elif os.WIFSIGNALED(status):
                    exit_status = 128 + os.WTERMSIG(status)
                else:
                    exit_status = 1
                drain_deadline = time.monotonic() + 0.12
        except ChildProcessError:
            exit_status = 0
            drain_deadline = time.monotonic() + 0.05

    rlist = [master_fd]
    if stdin_open and exit_status is None:
        rlist.append(stdin_fd)

    timeout = 0.03 if exit_status is not None else 0.1
    try:
        readable, _, _ = select.select(rlist, [], [], timeout)
    except InterruptedError:
        continue

    if master_fd in readable:
        try:
            chunk = os.read(master_fd, 16384)
            if chunk:
                os.write(1, chunk)
            elif exit_status is not None:
                break
        except OSError as e:
            if e.errno in (errno.EIO, errno.EBADF):
                break
            if e.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                break

    if stdin_open and stdin_fd in readable:
        try:
            data = os.read(stdin_fd, 16384)
            if not data:
                stdin_open = False
            else:
                in_buf += data
                while b"\n" in in_buf:
                    line, in_buf = in_buf.split(b"\n", 1)
                    if not line:
                        continue
                    try:
                        msg = json.loads(line.decode("utf-8"))
                        t = msg.get("t")
                        if t == "i":
                            raw = base64.b64decode(msg.get("b", ""))
                            if raw:
                                view = memoryview(raw)
                                while len(view) > 0:
                                    try:
                                        written = os.write(master_fd, view)
                                        view = view[written:]
                                    except BlockingIOError:
                                        time.sleep(0.005)
                        elif t == "r":
                            set_winsz(master_fd, int(msg.get("c", 100)), int(msg.get("r", 30)))
                            forward_sig(signal.SIGWINCH, None)
                        elif t == "s":
                            sig_name = msg.get("sig", "SIGINT")
                            sig_num = getattr(signal, sig_name, signal.SIGINT)
                            forward_sig(sig_num, None)
                    except Exception:
                        pass
        except BlockingIOError:
            pass
        except OSError:
            stdin_open = False

    if exit_status is not None and drain_deadline is not None and time.monotonic() >= drain_deadline:
        break

if exit_status is None:
    try:
        wpid, status = os.waitpid(pid, 0)
        if wpid == pid:
            if os.WIFEXITED(status):
                exit_status = os.WEXITSTATUS(status)
            elif os.WIFSIGNALED(status):
                exit_status = 128 + os.WTERMSIG(status)
            else:
                exit_status = 1
    except ChildProcessError:
        exit_status = 0

try:
    os.close(master_fd)
except Exception:
    pass
sys.exit(exit_status if exit_status is not None else 0)
`;

let cachedPython3Path: string | null | undefined;
let cachedLoginShellPath: string | null = null;

function mergeUniquePathEntries(sources: Array<string | undefined>): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const src of sources) {
    if (!src) continue;
    for (const rawEntry of src.split(path.delimiter)) {
      const entry = rawEntry.trim();
      if (!entry || seen.has(entry)) continue;
      seen.add(entry);
      out.push(entry);
    }
  }
  return out.join(path.delimiter);
}

/**
 * Resolves the user's effective PATH (merging current process PATH, POSIX login-shell PATH,
 * and standard Homebrew / user binary directories), cached once per process.
 */
export function resolveLoginShellPath(): string {
  if (cachedLoginShellPath !== null) return cachedLoginShellPath;

  const home = os.homedir();
  const fallbackDirs =
    process.platform === "win32"
      ? []
      : [
          "/opt/homebrew/bin",
          "/usr/local/bin",
          path.join(home, ".local/bin"),
          path.join(home, ".bun/bin"),
          path.join(home, ".cargo/bin"),
          path.join(home, ".nvm/current/bin"),
        ];

  let shellPath = "";
  if (process.platform !== "win32") {
    const shell = process.env.SHELL || "/bin/zsh";
    try {
      const res = spawnSync(shell, ["-lc", 'printf "%s" "$PATH"'], {
        encoding: "utf8",
        timeout: 1500,
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (res.status === 0 && typeof res.stdout === "string") {
        shellPath = res.stdout.trim();
      }
    } catch {
      // Ignore login shell resolution failure and fall back to process.env.PATH
    }
  }

  cachedLoginShellPath = mergeUniquePathEntries([
    process.env.PATH,
    shellPath,
    ...fallbackDirs,
  ]);
  return cachedLoginShellPath;
}

function isExecutableFile(candidate: string): boolean {
  try {
    const st = fs.statSync(candidate);
    if (!st.isFile()) return false;
    if (process.platform !== "win32") {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves an executable command string against explicit paths or PATH entries.
 */
export function resolveExecutableInPath(cmd: string, pathStr?: string): string | null {
  const clean = cmd.trim();
  if (!clean) return null;

  const winExts =
    process.platform === "win32"
      ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD")
          .split(";")
          .map((e) => e.trim())
          .filter(Boolean)
      : [""];

  if (clean.includes("/") || clean.includes("\\") || path.isAbsolute(clean)) {
    const resolved = path.resolve(clean);
    if (isExecutableFile(resolved)) return resolved;
    if (process.platform === "win32") {
      for (const ext of winExts) {
        if (isExecutableFile(`${resolved}${ext}`)) return `${resolved}${ext}`;
      }
    }
    return null;
  }

  const effectivePath = pathStr ?? resolveLoginShellPath();
  for (const dir of effectivePath.split(path.delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    if (process.platform === "win32") {
      const hasExt = path.extname(clean) !== "";
      const direct = path.join(trimmed, clean);
      if (isExecutableFile(direct)) return direct;
      if (!hasExt) {
        for (const ext of winExts) {
          const withExt = path.join(trimmed, `${clean}${ext}`);
          if (isExecutableFile(withExt)) return withExt;
        }
      }
    } else {
      const candidate = path.join(trimmed, clean);
      if (isExecutableFile(candidate)) return candidate;
    }
  }

  return null;
}

export function resolvePython3Binary(): string | null {
  if (cachedPython3Path !== undefined) return cachedPython3Path;
  if (process.platform === "win32") {
    cachedPython3Path = null;
    return null;
  }
  const candidates = ["python3", "/usr/bin/python3", "/opt/homebrew/bin/python3", "/usr/local/bin/python3"];
  for (const bin of candidates) {
    try {
      if (bin.startsWith("/") && !fs.existsSync(bin)) continue;
      const res = spawnSync(bin, ["-c", "import pty, termios, fcntl"], {
        stdio: "ignore",
        timeout: 2000,
      });
      if (res.status === 0) {
        cachedPython3Path = bin;
        return bin;
      }
    } catch {
      // Try next candidate
    }
  }
  cachedPython3Path = null;
  return null;
}

/**
 * Interactive PTY / Pipe child process with ring-buffer scrollback and resize/signal control.
 */
export class PtyProcess {
  readonly command: string;
  readonly args: string[];
  readonly cwd: string;
  readonly mode: "pty" | "pipe";

  private child: ChildProcess;
  private _cols: number;
  private _rows: number;
  private _alive = true;
  private _exitCode: number | null = null;
  private _signal: string | null = null;
  private readonly maxScrollbackBytes: number;
  private scrollbackChunks: Buffer[] = [];
  private scrollbackBytes = 0;

  private readonly dataListeners = new Set<(chunk: string) => void>();
  private readonly exitListeners = new Set<(exitCode: number | null, signal: string | null) => void>();
  private readonly stdoutDecoder = new StringDecoder("utf8");
  private readonly stderrDecoder = new StringDecoder("utf8");

  constructor(opts: PtySpawnOptions) {
    this.command = opts.command;
    this.args = opts.args ?? [];
    this.cwd = path.resolve(opts.cwd);
    this._cols = Math.max(20, Math.min(400, Math.floor(opts.cols ?? DEFAULT_COLS)));
    this._rows = Math.max(5, Math.min(200, Math.floor(opts.rows ?? DEFAULT_ROWS)));
    this.maxScrollbackBytes = opts.maxScrollbackBytes ?? DEFAULT_SCROLLBACK_BYTES;

    const effectivePath = opts.env?.PATH ?? resolveLoginShellPath();
    const mergedEnv: Record<string, string | undefined> = {
      ...process.env,
      TERM: process.env.TERM || "xterm-256color",
      COLORTERM: process.env.COLORTERM || "truecolor",
      ...opts.env,
      PATH: effectivePath,
    };

    const pyBin = !opts.preferPipe ? resolvePython3Binary() : null;
    if (pyBin) {
      this.mode = "pty";
      const ptyConfig = JSON.stringify({
        command: this.command,
        args: this.args,
        cwd: this.cwd,
        cols: this._cols,
        rows: this._rows,
        env: mergedEnv,
      });
      this.child = spawn(pyBin, ["-u", "-c", PY_PTY_BRIDGE], {
        cwd: this.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
        env: {
          ...mergedEnv,
          ORBIT_PTY_CONFIG: ptyConfig,
        },
      });
    } else {
      this.mode = "pipe";
      this.child = spawn(this.command, this.args, {
        cwd: this.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        env: mergedEnv,
      });
    }

    this.child.stdin?.on("error", () => {
      // Ignore asynchronous EPIPE when child exits concurrently with write/signal/resize
    });

    this.child.stdout?.on("data", (buf: Buffer) => {
      this.appendScrollback(buf);
      const text = this.stdoutDecoder.write(buf);
      if (text) this.emitData(text);
    });

    this.child.stderr?.on("data", (buf: Buffer) => {
      this.appendScrollback(buf);
      const text = this.stderrDecoder.write(buf);
      if (text) this.emitData(text);
    });

    this.child.on("error", (err) => {
      const msg = `\r\n[pty error] ${err.message}\r\n`;
      this.appendScrollback(Buffer.from(msg, "utf8"));
      this.emitData(msg);
      this.settleExit(1, null);
    });

    this.child.on("close", (code, signal) => {
      const tailOut = this.stdoutDecoder.end();
      if (tailOut) this.emitData(tailOut);
      const tailErr = this.stderrDecoder.end();
      if (tailErr) this.emitData(tailErr);
      this.settleExit(code, signal);
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get alive(): boolean {
    return this._alive;
  }

  get cols(): number {
    return this._cols;
  }

  get rows(): number {
    return this._rows;
  }

  get exitCode(): number | null {
    return this._exitCode;
  }

  get signalName(): string | null {
    return this._signal;
  }

  onData(cb: (chunk: string) => void): () => void {
    this.dataListeners.add(cb);
    return () => {
      this.dataListeners.delete(cb);
    };
  }

  onExit(cb: (exitCode: number | null, signal: string | null) => void): () => void {
    if (!this._alive) {
      cb(this._exitCode, this._signal);
      return () => {};
    }
    this.exitListeners.add(cb);
    return () => {
      this.exitListeners.delete(cb);
    };
  }

  write(data: string | Buffer): void {
    if (!this._alive || !this.child.stdin || this.child.stdin.destroyed || !this.child.stdin.writable) return;
    const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    if (this.mode === "pty") {
      const cmd = JSON.stringify({ t: "i", b: buf.toString("base64") }) + "\n";
      try {
        this.child.stdin.write(cmd);
      } catch {}
    } else {
      try {
        this.child.stdin.write(buf);
      } catch {}
    }
  }

  endInput(): void {
    if (!this._alive || !this.child.stdin || this.child.stdin.destroyed) return;
    if (this.mode === "pty") {
      this.write("\x04");
    } else {
      try {
        this.child.stdin.end();
      } catch {}
    }
  }

  resize(cols: number, rows: number): void {
    const nextCols = Math.max(20, Math.min(400, Math.floor(cols)));
    const nextRows = Math.max(5, Math.min(200, Math.floor(rows)));
    this._cols = nextCols;
    this._rows = nextRows;
    if (!this._alive || this.mode !== "pty" || !this.child.stdin || this.child.stdin.destroyed || !this.child.stdin.writable) {
      return;
    }
    const cmd = JSON.stringify({ t: "r", c: nextCols, r: nextRows }) + "\n";
    try {
      this.child.stdin.write(cmd);
    } catch {}
  }

  signal(sig: "SIGINT" | "SIGTERM" | "SIGKILL"): void {
    if (!this._alive) return;
    if (this.mode === "pty" && this.child.stdin && !this.child.stdin.destroyed && this.child.stdin.writable) {
      const cmd = JSON.stringify({ t: "s", sig }) + "\n";
      try {
        this.child.stdin.write(cmd);
        return;
      } catch {}
    }
    this.kill(sig);
  }

  kill(sig: NodeJS.Signals = "SIGTERM"): void {
    if (!this._alive || !this.child.pid) return;
    try {
      if (process.platform !== "win32") {
        process.kill(-this.child.pid, sig);
      } else {
        this.child.kill(sig);
      }
    } catch {
      try {
        this.child.kill(sig);
      } catch {}
    }
  }

  getScrollback(): string {
    if (this.scrollbackChunks.length === 0) return "";
    return Buffer.concat(this.scrollbackChunks).toString("utf8");
  }

  private appendScrollback(buf: Buffer): void {
    if (buf.length === 0 || this.maxScrollbackBytes <= 0) return;
    if (buf.length >= this.maxScrollbackBytes) {
      this.scrollbackChunks = [buf.subarray(buf.length - this.maxScrollbackBytes)];
      this.scrollbackBytes = this.maxScrollbackBytes;
      return;
    }
    this.scrollbackChunks.push(buf);
    this.scrollbackBytes += buf.length;
    while (this.scrollbackBytes > this.maxScrollbackBytes && this.scrollbackChunks.length > 0) {
      const removed = this.scrollbackChunks.shift()!;
      this.scrollbackBytes -= removed.length;
    }
  }

  private emitData(chunk: string): void {
    for (const cb of this.dataListeners) {
      try {
        cb(chunk);
      } catch {}
    }
  }

  private settleExit(code: number | null, signal: string | null): void {
    if (!this._alive) return;
    this._alive = false;
    this._exitCode = code;
    this._signal = signal;
    for (const cb of this.exitListeners) {
      try {
        cb(code, signal);
      } catch {}
    }
    this.exitListeners.clear();
  }
}
