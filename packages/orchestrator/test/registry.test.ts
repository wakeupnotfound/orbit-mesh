import { describe, it, expect } from "vitest";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { SeatRegistry } from "../src/registry.js";
import { UnknownSeatError } from "../src/errors.js";
import type { SeatEntry } from "../src/types.js";

describe("SeatRegistry (B1-2)", () => {
  it("registers adapters and seats", () => {
    const registry = new SeatRegistry();
    const adapter = new FakeAdapter();
    registry.registerAdapter("codex-adapter", adapter);

    const seat: SeatEntry = {
      seatId: "agent://codex/main",
      harness: "codex",
      role: "lead",
      adapterId: "codex-adapter",
      handle: { spec: { seatId: "agent://codex/main", harness: "codex", cwd: "/tmp" }, handleId: "main" },
      status: "idle",
      lastSeenAt: new Date().toISOString(),
    };

    registry.addSeat(seat);
    expect(registry.get("agent://codex/main")).toBeDefined();
    expect(registry.list().length).toBe(1);
    expect(registry.getAdapter("codex-adapter")).toBe(adapter);
  });

  it("enforces single lead invariant and returns previousLead/newLead on role transition", () => {
    const registry = new SeatRegistry();

    const seat1: SeatEntry = {
      seatId: "agent://codex/lead-1",
      harness: "codex",
      role: "lead",
      adapterId: "a1",
      handle: { spec: { seatId: "agent://codex/lead-1", harness: "codex", cwd: "/tmp" }, handleId: "h1" },
      status: "idle",
      lastSeenAt: new Date().toISOString(),
    };

    const seat2: SeatEntry = {
      seatId: "agent://hermes/worker-1",
      harness: "hermes",
      role: "worker",
      adapterId: "a2",
      handle: { spec: { seatId: "agent://hermes/worker-1", harness: "hermes", cwd: "/tmp" }, handleId: "h2" },
      status: "idle",
      lastSeenAt: new Date().toISOString(),
    };

    registry.addSeat(seat1);
    registry.addSeat(seat2);

    expect(registry.get("agent://codex/lead-1")?.role).toBe("lead");
    expect(registry.get("agent://hermes/worker-1")?.role).toBe("worker");

    // Promote seat2 to lead
    const transition = registry.setRole("agent://hermes/worker-1", "lead");
    expect(transition).toEqual({
      previousLead: "agent://codex/lead-1",
      newLead: "agent://hermes/worker-1",
    });

    expect(registry.get("agent://codex/lead-1")?.role).toBe("worker");
    expect(registry.get("agent://hermes/worker-1")?.role).toBe("lead");
  });

  it("throws UnknownSeatError when setting role on unregistered seat", () => {
    const registry = new SeatRegistry();
    expect(() => registry.setRole("agent://codex/ghost", "lead")).toThrowError(
      UnknownSeatError
    );
  });

  it("updates status and applies events", () => {
    const registry = new SeatRegistry();
    const seat: SeatEntry = {
      seatId: "agent://codex/worker-1",
      harness: "codex",
      role: "worker",
      adapterId: "a1",
      handle: { spec: { seatId: "agent://codex/worker-1", harness: "codex", cwd: "/tmp" }, handleId: "h1" },
      status: "offline",
      lastSeenAt: new Date().toISOString(),
    };
    registry.addSeat(seat);

    registry.applyEvent({ type: "seat.ready", seatId: "agent://codex/worker-1" });
    expect(registry.get("agent://codex/worker-1")?.status).toBe("idle");

    registry.setStatus("agent://codex/worker-1", "working");
    expect(registry.get("agent://codex/worker-1")?.status).toBe("working");
  });

  it("S2-10: resetSeat and resetAllSeats invoke adapter resetHarnessSession and update cwd", async () => {
    const registry = new SeatRegistry();
    const adapter = new FakeAdapter();
    registry.registerAdapter("fake", adapter);

    const seatHandle = await adapter.createSeat({
      seatId: "agent://codex/w1",
      harness: "codex",
      cwd: "/old/dir",
    });

    const entry: SeatEntry = {
      seatId: "agent://codex/w1",
      harness: "codex",
      role: "worker",
      adapterId: "fake",
      handle: seatHandle,
      status: "idle",
      cwd: "/old/dir",
      lastSeenAt: new Date().toISOString(),
    };
    registry.addSeat(entry);

    // Reset with new cwd
    await registry.resetSeat("agent://codex/w1", { cwd: "/new/dir" });
    expect(entry.cwd).toBe("/new/dir");
    expect(seatHandle.spec.cwd).toBe("/new/dir");

    // Reset all seats with another cwd
    await registry.resetAllSeats({ cwd: "/workspace/v2" });
    expect(entry.cwd).toBe("/workspace/v2");
    expect(seatHandle.spec.cwd).toBe("/workspace/v2");

    // S2-11 resilience: resetAllSeats does not throw when an offline or uninitialized seat is present
    const offlineEntry: SeatEntry = {
      seatId: "agent://claude-code/lead",
      harness: "claude-code",
      role: "lead",
      adapterId: "fake",
      handle: { spec: { seatId: "agent://claude-code/lead", harness: "claude-code", cwd: "/old/dir", role: "lead" }, handleId: "agent://claude-code/lead" },
      status: "offline",
      cwd: "/old/dir",
      lastSeenAt: new Date().toISOString(),
    };
    registry.addSeat(offlineEntry);

    await registry.resetAllSeats({ cwd: "/workspace/v3" });
    expect(entry.cwd).toBe("/workspace/v3");
    expect(offlineEntry.cwd).toBe("/workspace/v3");
  });
});
