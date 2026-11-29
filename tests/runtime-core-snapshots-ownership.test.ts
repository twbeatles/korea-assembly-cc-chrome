import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionRecord } from "../src/core/subtitle-models";
import { CAPTURE_OWNERSHIP_STORAGE_KEY } from "../src/content/runtime/capture-ownership";
import { createRuntimeCoreContext } from "../src/content/app/runtime/orchestrator/runtime-core/context";
import {
  buildPreparedSessionRecord,
  buildPreparedSessionState,
  buildVisibleOutputEntries,
  buildVisibleSessionRecord,
  canPersistCurrentRunningState,
  resolvePreviewPersistability,
} from "../src/content/app/runtime/orchestrator/runtime-core/snapshots";
import {
  claimCaptureOwnershipForStart,
  releaseCaptureOwnershipForStop,
  startCaptureOwnershipHeartbeat,
} from "../src/content/app/runtime/orchestrator/runtime-core/ownership";

let storageState: Record<string, unknown>;

function defineChromeMock(): void {
  storageState = {};
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[] | null) => {
            if (typeof keys === "string") {
              return { [keys]: storageState[keys] };
            }
            if (Array.isArray(keys)) {
              return keys.reduce<Record<string, unknown>>((result, key) => {
                result[key] = storageState[key];
                return result;
              }, {});
            }
            return { ...storageState };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(storageState, items);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const normalized = Array.isArray(keys) ? keys : [keys];
            normalized.forEach((key) => {
              delete storageState[key];
            });
          }),
        },
      },
    },
  });
}

function stateWithEntries() {
  const ctx = createRuntimeCoreContext();
  ctx.state.status = "running";
  ctx.state.entries = [
    {
      id: "entry_1",
      text: "테스트 자막",
      timestamp: "2026-03-10T09:00:00.000Z",
      startTime: "2026-03-10T09:00:00.000Z",
      endTime: "2026-03-10T09:00:02.000Z",
    },
  ];
  return ctx;
}

describe("runtime-core snapshots", () => {
  it("gates running persistence on committed entries", () => {
    const idle = createRuntimeCoreContext();
    expect(canPersistCurrentRunningState(idle)).toBe(false);

    const runningEmpty = createRuntimeCoreContext();
    runningEmpty.state.status = "running";
    expect(canPersistCurrentRunningState(runningEmpty)).toBe(false);

    expect(canPersistCurrentRunningState(stateWithEntries())).toBe(true);
  });

  it("builds prepared and visible records from committed entries only", () => {
    const ctx = stateWithEntries();

    const preparedState = buildPreparedSessionState(ctx);
    expect(preparedState.entries).toHaveLength(1);

    const stopped: SessionRecord = buildPreparedSessionRecord(ctx, "stopped");
    expect(stopped.status).toBe("stopped");
    expect(stopped.entries.map((entry) => entry.text)).toEqual(["테스트 자막"]);

    const visible = buildVisibleSessionRecord(ctx, "running");
    expect(visible.status).toBe("running");
    expect(buildVisibleOutputEntries(ctx)).toHaveLength(1);
  });

  it("resolves idle persistability for blank previews", () => {
    const ctx = createRuntimeCoreContext();

    expect(resolvePreviewPersistability(ctx, "   ", Date.now())).toBe("idle");
    expect([
      "preview_only",
      "persistable",
      "unstable_only",
      "filtered",
    ]).toContain(resolvePreviewPersistability(ctx, "속보입니다", Date.now()));
  });
});

describe("runtime-core ownership", () => {
  beforeEach(() => {
    defineChromeMock();
  });

  it("claims ownership and keeps the heartbeat quiet without races", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";

    const foreignActive = await claimCaptureOwnershipForStart(ctx);

    expect(foreignActive).toBe(false);
    expect(ctx.captureOwnershipHeartbeatTimer).not.toBeNull();

    const snapshot = storageState[CAPTURE_OWNERSHIP_STORAGE_KEY] as {
      ownerId: string;
      sessionId: string;
    };
    expect(snapshot.ownerId).toBe(ctx.captureOwnerId);

    await releaseCaptureOwnershipForStop(ctx);

    expect(storageState[CAPTURE_OWNERSHIP_STORAGE_KEY]).toBeUndefined();
    expect(ctx.captureOwnershipHeartbeatTimer).toBeNull();
  });

  it("reports foreign active capture from another tab", async () => {
    const first = createRuntimeCoreContext();
    first.state.status = "running";
    await claimCaptureOwnershipForStart(first);

    const second = createRuntimeCoreContext();
    second.state.status = "running";
    const foreignActive = await claimCaptureOwnershipForStart(second);

    expect(foreignActive).toBe(true);

    await releaseCaptureOwnershipForStop(first);
    await releaseCaptureOwnershipForStop(second);
  });

  it("skips the heartbeat when the context is already invalidated", () => {
    const ctx = createRuntimeCoreContext();
    ctx.extensionContextInvalidated = true;

    startCaptureOwnershipHeartbeat(ctx);

    expect(ctx.captureOwnershipHeartbeatTimer).toBeNull();
  });

  it("sends heartbeats while capturing and stops them on release", async () => {
    vi.useFakeTimers();
    try {
      const ctx = createRuntimeCoreContext();
      ctx.state.status = "running";

      startCaptureOwnershipHeartbeat(ctx);
      expect(ctx.captureOwnershipHeartbeatTimer).not.toBeNull();

      const before = (
        storageState[CAPTURE_OWNERSHIP_STORAGE_KEY] as {
          updatedAt: number;
        }
      )?.updatedAt;
      await vi.advanceTimersByTimeAsync(8100);
      const after = (
        storageState[CAPTURE_OWNERSHIP_STORAGE_KEY] as {
          updatedAt: number;
        }
      ).updatedAt;

      expect(after).toBeGreaterThanOrEqual(before ?? 0);

      await releaseCaptureOwnershipForStop(ctx);
      expect(ctx.captureOwnershipHeartbeatTimer).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
