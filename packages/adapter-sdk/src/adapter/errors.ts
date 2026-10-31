export class SeatBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeatBusyError";
  }
}

export class SeatDisposedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeatDisposedError";
  }
}

export class SeatCreateError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "SeatCreateError";
  }
}
