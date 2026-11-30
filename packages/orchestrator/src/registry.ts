import type { AgentAdapter } from "@orbit/adapter-sdk";
import type { AgentEvent, SeatStatus } from "@orbit/protocol";
import { UnknownSeatError } from "./errors.js";
import type { SeatEntry } from "./types.js";

export class SeatRegistry {
  private readonly adapters = new Map<string, AgentAdapter>();
  private readonly seats = new Map<string, SeatEntry>();
  private currentLeadSeatId?: string;
  onSeatChange?: (seat: SeatEntry) => void;
  onSeatRemove?: (seatId: string) => void;

  registerAdapter(adapterId: string, adapter: AgentAdapter): void {
    this.adapters.set(adapterId, adapter);
  }

  getAdapter(adapterId: string): AgentAdapter | undefined {
    return this.adapters.get(adapterId);
  }

  addSeat(entry: SeatEntry): void {
    this.seats.set(entry.seatId, entry);
    if (entry.role === "lead") {
      this.setRole(entry.seatId, "lead");
    } else {
      this.onSeatChange?.(entry);
    }
  }

  removeSeat(seatId: string): boolean {
    const seat = this.seats.get(seatId);
    if (!seat) return false;
    if (this.currentLeadSeatId === seatId) {
      this.currentLeadSeatId = undefined;
    }
    const deleted = this.seats.delete(seatId);
    if (deleted && this.onSeatRemove) {
      this.onSeatRemove(seatId);
    }
    return deleted;
  }

  get(seatId: string): SeatEntry | undefined {
    return this.seats.get(seatId);
  }

  list(): SeatEntry[] {
    return Array.from(this.seats.values());
  }

  /**
   * Only one lead at any time (v1).
   * Elevating a new lead automatically demotes the previous lead to worker,
   * and returns { previousLead, newLead } for UI animation.
   */
  setRole(
    seatId: string,
    role: "lead" | "worker"
  ): { previousLead?: string; newLead?: string } {
    const seat = this.seats.get(seatId);
    if (!seat) {
      throw new UnknownSeatError(`Seat ${seatId} is not registered`, seatId);
    }

    if (role === "lead") {
      const prev = this.currentLeadSeatId;
      if (prev && prev !== seatId) {
        const prevSeat = this.seats.get(prev);
        if (prevSeat) {
          prevSeat.role = "worker";
        }
      }
      seat.role = "lead";
      this.currentLeadSeatId = seatId;
      if (this.onSeatChange) {
        if (prev && prev !== seatId) {
          const prevSeat = this.seats.get(prev);
          if (prevSeat) this.onSeatChange(prevSeat);
        }
        this.onSeatChange(seat);
      }
      return { previousLead: prev, newLead: seatId };
    } else {
      seat.role = "worker";
      const prev = this.currentLeadSeatId;
      if (this.currentLeadSeatId === seatId) {
        this.currentLeadSeatId = undefined;
      }
      this.onSeatChange?.(seat);
      return { previousLead: prev, newLead: undefined };
    }
  }

  setStatus(seatId: string, status: SeatStatus): void {
    const seat = this.seats.get(seatId);
    if (seat) {
      seat.status = status;
      seat.lastSeenAt = new Date().toISOString();
      this.onSeatChange?.(seat);
    }
  }

  /**
   * Toggle whether a seat is administratively disabled from receiving tasks.
   */
  setDisabled(seatId: string, disabled: boolean): SeatEntry {
    const seat = this.seats.get(seatId);
    if (!seat) {
      throw new UnknownSeatError(`Seat ${seatId} is not registered`, seatId);
    }
    seat.disabled = disabled ? true : undefined;
    seat.lastSeenAt = new Date().toISOString();
    this.onSeatChange?.(seat);
    return seat;
  }

  /**
   * Deduce seat status from AgentEvent.
   */
  applyEvent(event: AgentEvent): void {
    switch (event.type) {
      case "seat.ready":
        this.setStatus(event.seatId, "idle");
        break;
      case "approval.requested":
        // Waiting for human approval
        break;
      case "adapter.warn":
        if (event.code === "acp.exit" && event.runId) {
          // May be used to update status
        }
        break;
    }
  }

  /**
   * S2-10: Reset a seat's harness session and optionally update working directory
   */
  async resetSeat(seatId: string, opts?: { cwd?: string }): Promise<void> {
    const seat = this.seats.get(seatId);
    if (!seat) {
      throw new UnknownSeatError(`Seat ${seatId} is not registered`, seatId);
    }
    if (opts?.cwd) {
      seat.cwd = opts.cwd;
    }
    seat.contextUsed = 0;
    // Only attempt harness reset if seat is online/idle
    if (seat.status !== "offline") {
      const adapter = this.adapters.get(seat.adapterId);
      if (adapter?.resetHarnessSession) {
        await adapter.resetHarnessSession(seat.handle, opts);
      }
    }
    this.onSeatChange?.(seat);
  }

  /**
   * S2-10: Reset all registered seats' harness sessions and optionally update working directory.
   * Resilient: a failure on an offline or degraded seat does not abort remaining seats or crash the caller.
   */
  async resetAllSeats(opts?: { cwd?: string }): Promise<void> {
    for (const seat of this.seats.values()) {
      if (opts?.cwd) {
        seat.cwd = opts.cwd;
      }
      seat.contextUsed = 0;
      if (seat.status !== "offline") {
        const adapter = this.adapters.get(seat.adapterId);
        if (adapter?.resetHarnessSession) {
          try {
            await adapter.resetHarnessSession(seat.handle, opts);
          } catch (err: any) {
            console.warn(`[registry] Warning: Failed to reset harness session for ${seat.seatId}: ${err.message}`);
          }
        }
      }
      this.onSeatChange?.(seat);
    }
  }
}
