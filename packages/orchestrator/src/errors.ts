export class HopLimitError extends Error {
  constructor(message: string, readonly chain: string[]) {
    super(message);
    this.name = "HopLimitError";
  }
}

export class CycleError extends Error {
  constructor(message: string, readonly chain: string[]) {
    super(message);
    this.name = "CycleError";
  }
}

export class UnknownSeatError extends Error {
  constructor(message: string, readonly seatId: string) {
    super(message);
    this.name = "UnknownSeatError";
  }
}

export class NotLeadError extends Error {
  constructor(message: string, readonly seatId: string) {
    super(message);
    this.name = "NotLeadError";
  }
}

export class QueueFullError extends Error {
  constructor(message: string, readonly seatId: string) {
    super(message);
    this.name = "QueueFullError";
  }
}

export class NotImplementedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotImplementedError";
  }
}
