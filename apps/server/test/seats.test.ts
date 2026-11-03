import { describe, it, expect } from "vitest";
import { FakeAdapter } from "@orbit/adapter-sdk";
import { bootServer } from "../src/boot.js";

describe("Seat and Role Management API (P1-1)", () => {
  it("supports dynamic POST /api/seats, PATCH /api/seats/:id, POST /api/leader, DELETE /api/seats/:id", async () => {
    const fakeCodex = new FakeAdapter("codex");
    const fakeDsh = new FakeAdapter("dsh");

    const instance = await bootServer({
      config: {
        server: { host: "127.0.0.1", port: 59970, token: "test-token" },
        harnesses: {},
        seats: [
          {
            seatId: "agent://codex/initial-lead",
            harness: "codex",
            cwd: process.cwd(),
            role: "lead",
          },
        ],
        dispatcher: { globalConcurrency: 4, maxQueuePerSeat: 8 },
      },
      adaptersOverride: new Map([
        ["codex", fakeCodex],
        ["dsh", fakeDsh],
      ]),
      logger: false,
    });

    await instance.server.listen({ host: "127.0.0.1", port: 59970 });

    const baseUrl = "http://127.0.0.1:59970";
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    };

    // 1. F3-6: GET /api/bootstrap without Origin header returns 403 Forbidden
    const unauthBoot = await fetch(`${baseUrl}/api/bootstrap`);
    expect(unauthBoot.status).toBe(403);

    // With same-origin Origin header, returns 200 with harnesses and initial seats
    const bootRes = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { Origin: baseUrl },
    });
    expect(bootRes.status).toBe(200);
    const bootData: any = await bootRes.json();
    expect(bootData.seats.length).toBe(1);
    expect(bootData.harnesses).toContain("codex");
    expect(bootData.harnesses).toContain("dsh");

    // 2. POST /api/seats dynamically adds a new worker seat
    const addRes = await fetch(`${baseUrl}/api/seats`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        seatId: "agent://dsh/dynamic-worker",
        harness: "dsh",
        cwd: process.cwd(),
        role: "worker",
        label: "Dynamic Worker",
      }),
    });
    expect(addRes.status).toBe(201);
    const addedSeat: any = await addRes.json();
    expect(addedSeat.seatId).toBe("agent://dsh/dynamic-worker");
    expect(addedSeat.role).toBe("worker");
    expect(addedSeat.status).toBe("idle");
    expect(instance.registry.list().length).toBe(2);

    // 3. POST /api/leader promotes the new seat to lead and demotes initial lead to worker
    const leaderRes = await fetch(`${baseUrl}/api/leader`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        seatId: "agent://dsh/dynamic-worker",
      }),
    });
    expect(leaderRes.status).toBe(200);
    const leaderData: any = await leaderRes.json();
    expect(leaderData.ok).toBe(true);
    expect(leaderData.newLead).toBe("agent://dsh/dynamic-worker");
    expect(leaderData.previousLead).toBe("agent://codex/initial-lead");

    expect(instance.registry.get("agent://dsh/dynamic-worker")?.role).toBe("lead");
    expect(instance.registry.get("agent://codex/initial-lead")?.role).toBe("worker");

    // 4. PATCH /api/seats/:id changes role back
    const patchRes = await fetch(
      `${baseUrl}/api/seats/${encodeURIComponent("agent://codex/initial-lead")}`,
      {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ role: "lead" }),
      }
    );
    expect(patchRes.status).toBe(200);
    const patchData: any = await patchRes.json();
    expect(patchData.newLead).toBe("agent://codex/initial-lead");
    expect(instance.registry.get("agent://codex/initial-lead")?.role).toBe("lead");
    expect(instance.registry.get("agent://dsh/dynamic-worker")?.role).toBe("worker");

    // 5. DELETE /api/seats/:id disposes and removes the dynamic seat
    const delRes = await fetch(
      `${baseUrl}/api/seats/${encodeURIComponent("agent://dsh/dynamic-worker")}`,
      {
        method: "DELETE",
        headers: {
          Authorization: "Bearer test-token",
        },
      }
    );
    expect(delRes.status).toBe(200);
    expect(instance.registry.list().length).toBe(1);
    expect(instance.registry.get("agent://dsh/dynamic-worker")).toBeUndefined();

    // 6. S1-3: GET /api/harnesses returns structured views
    const hRes = await fetch(`${baseUrl}/api/harnesses`);
    expect(hRes.status).toBe(200);
    const hData: any = await hRes.json();
    expect(Array.isArray(hData.harnesses)).toBe(true);
    expect(hData.harnesses.length).toBe(5);
    const dshView = hData.harnesses.find((h: any) => h.id === "dsh");
    expect(dshView).toBeDefined();

    // 7. S1-3: POST /api/harnesses/refresh triggers on-demand probe
    const refreshRes = await fetch(`${baseUrl}/api/harnesses/refresh`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token",
      },
    });
    expect(refreshRes.status).toBe(200);
    const refreshData: any = await refreshRes.json();
    expect(Array.isArray(refreshData.harnesses)).toBe(true);

    await instance.shutdown();
  });
});
