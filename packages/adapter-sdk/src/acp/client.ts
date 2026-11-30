import path from "node:path";
import { AcpConnection, type AcpConnectionOptions } from "./connection.js";
import { ProtocolVersionMismatchError, UnsupportedError } from "./errors.js";
import { AcpSession, type AcpSessionModelsInfo } from "./session.js";
import type {
  AcpUpdate,
  InitializeInfo,
  McpServerSpec,
  PermissionRequest,
} from "./types.js";

export class AcpClient {
  readonly connection: AcpConnection;
  readonly info: InitializeInfo;
  private readonly sessions = new Map<string, AcpSession>();

  private constructor(connection: AcpConnection, info: InitializeInfo) {
    this.connection = connection;
    this.info = info;

    this.setupRouting();
  }

  static async spawn(opts: AcpConnectionOptions): Promise<AcpClient> {
    const userNotification = opts.onNotification;
    let clientRef: AcpClient | undefined;

    const wrappedOpts: AcpConnectionOptions = {
      ...opts,
      onNotification: (method: string, params: unknown) => {
        if (clientRef) {
          clientRef.routeNotification(method, params);
        }
        if (userNotification) {
          userNotification(method, params);
        }
      },
      onExit: (info) => {
        if (clientRef) {
          clientRef.handleConnectionExit(info);
        }
        if (opts.onExit) {
          opts.onExit(info);
        }
      },
    };

    const connection = await AcpConnection.spawn(wrappedOpts);

    let info: InitializeInfo;
    try {
      info = await connection.request<InitializeInfo>("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: {
          name: "orbit-mesh",
          version: "0.1.0",
        },
      });
    } catch (err) {
      await connection.close();
      throw err;
    }

    if (info.protocolVersion !== 1) {
      await connection.close();
      throw new ProtocolVersionMismatchError(1, info.protocolVersion);
    }

    const client = new AcpClient(connection, info);
    clientRef = client;
    return client;
  }

  private setupRouting(): void {
    this.connection.setRequestHandler(async (method, params) => {
      if (method === "session/request_permission") {
        const req = params as PermissionRequest;
        if (req?.sessionId) {
          const session = this.sessions.get(req.sessionId);
          if (session) {
            const outcome = await session.handlePermissionRequest(req);
            return { outcome };
          }
        }
        // S4: Default reject if session not found or not specified
        return { outcome: { outcome: "cancelled" } };
      }

      const err = new Error(`Method not found: ${method}`);
      (err as { code?: number }).code = -32601;
      throw err;
    });
  }

  private handleConnectionExit(info: {
    code: number | null;
    signal: NodeJS.Signals | null;
    error?: Error;
  }): void {
    const err =
      info.error ||
      new Error(`Connection exited with code ${info.code} (${info.signal})`);
    for (const session of this.sessions.values()) {
      session.dispatchError(err);
    }
  }

  private routeNotification(method: string, params: unknown): void {
    if (method === "session/update") {
      const updatePayload = params as {
        sessionId?: string;
        update?: AcpUpdate;
      };
      // S2: filter by sessionId
      if (updatePayload?.sessionId && updatePayload.update) {
        const session = this.sessions.get(updatePayload.sessionId);
        if (session) {
          // S1: synchronously dispatch update
          session.dispatchUpdate(updatePayload.update);
        }
      }
    }
  }

  private normalizeMcpServers(servers?: McpServerSpec[]) {
    if (!servers) return [];
    return servers.map((s) => {
      if (s.type === "http" || s.type === "sse") {
        const headers = Array.isArray(s.headers)
          ? s.headers
          : s.headers
          ? Object.entries(s.headers).map(([name, value]) => ({ name, value }))
          : [];
        return {
          type: s.type,
          name: s.name,
          url: s.url,
          headers,
        };
      }

      const env = Array.isArray(s.env)
        ? s.env
        : s.env
        ? Object.entries(s.env).map(([name, value]) => ({ name, value }))
        : [];
      return {
        type: "stdio",
        name: s.name,
        command: s.command,
        args: s.args ?? [],
        env,
      };
    });
  }

  async newSession(opts: {
    cwd: string;
    mcpServers?: McpServerSpec[];
  }): Promise<AcpSession> {
    if (!opts.cwd || !path.isAbsolute(opts.cwd)) {
      throw new Error(`cwd must be an absolute path, received: "${opts.cwd}"`);
    }

    const res = await this.connection.request<{
      sessionId: string;
      models?: AcpSessionModelsInfo;
    }>("session/new", {
      cwd: opts.cwd,
      mcpServers: this.normalizeMcpServers(opts.mcpServers),
    });

    const session = new AcpSession(
      res.sessionId,
      this.connection,
      () => {
        this.sessions.delete(res.sessionId);
      },
      {},
      res.models
    );

    this.sessions.set(res.sessionId, session);
    return session;
  }

  async loadSession(opts: {
    sessionId: string;
    cwd: string;
    mcpServers?: McpServerSpec[];
  }): Promise<AcpSession> {
    if (!opts.cwd || !path.isAbsolute(opts.cwd)) {
      throw new Error(`cwd must be an absolute path, received: "${opts.cwd}"`);
    }

    try {
      await this.connection.request("session/load", {
        sessionId: opts.sessionId,
        cwd: opts.cwd,
        mcpServers: this.normalizeMcpServers(opts.mcpServers),
      });
    } catch (err: unknown) {
      const errorObj = err as { code?: number; message?: string };
      if (
        errorObj?.code === -32601 ||
        errorObj?.message?.includes("-32601") ||
        errorObj?.message?.includes("Method not found")
      ) {
        throw new UnsupportedError(
          `Agent does not support session/load: ${errorObj.message}`,
          -32601
        );
      }
      throw err;
    }

    const session = new AcpSession(opts.sessionId, this.connection, () => {
      this.sessions.delete(opts.sessionId);
    });

    this.sessions.set(opts.sessionId, session);
    return session;
  }

  close(): Promise<void> {
    this.sessions.clear();
    return this.connection.close();
  }
}
