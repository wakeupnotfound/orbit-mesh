export class ProtocolVersionMismatchError extends Error {
  readonly expectedVersion: number;
  readonly receivedVersion: number;

  constructor(expectedVersion: number, receivedVersion: number) {
    super(
      `Protocol version mismatch: expected ${expectedVersion}, received ${receivedVersion}`
    );
    this.name = "ProtocolVersionMismatchError";
    this.expectedVersion = expectedVersion;
    this.receivedVersion = receivedVersion;
  }
}

export class UnsupportedError extends Error {
  readonly code: number;

  constructor(message: string, code: number = -32601) {
    super(message);
    this.name = "UnsupportedError";
    this.code = code;
  }
}

export class SessionBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionBusyError";
  }
}
