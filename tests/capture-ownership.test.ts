import { describe, expect, it, vi } from "vitest";

import {
  CAPTURE_OWNERSHIP_STORAGE_KEY,
  claimCaptureOwnership,
  heartbeatCaptureOwnership,
  isForeignActiveOwnership,
  isLiveCaptureOwnershipForSession,
  readCaptureOwnership,
  releaseCaptureOwnership,
  resolveLiveCaptureSessionIds,
  type CaptureOwnershipStorage,
} from "../src/content/runtime/capture-ownership";

function createMemoryStorage(
  initial: Record<string, unknown> = {},
): CaptureOwnershipStorage & { data: Record<string, unknown> } {
  const data = { ...initial };
  return {
    data,
    get: async (keys) => {
      if (keys == null) {
        return { ...data };
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      list.forEach((key) => {
        if (key in data) {
          result[key] = data[key];
        }
      });
      return result;
    },
    set: async (items) => {
      Object.assign(data, items);
    },
    remove: async (keys) => {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach((key) => {
        delete data[key];
      });
    },
  };
}

describe("capture ownership", () => {
  it("serializes overlapping claims and heartbeats through the same Web Lock", async () => {
    const storage = createMemoryStorage();
    let pending: Promise<unknown> = Promise.resolve();
    const request = vi.fn(<T>(_name: string, task: () => Promise<T>) => {
      const next = pending.then(task);
      pending = next;
      return next;
    });
    vi.stubGlobal("navigator", { locks: { request } });
    const now = 1_000_000;
    try {
      await Promise.all([
        claimCaptureOwnership({
          storage,
          ownerId: "tab-a",
          sessionId: "a",
          now,
        }),
        claimCaptureOwnership({
          storage,
          ownerId: "tab-b",
          sessionId: "b",
          now,
        }),
        heartbeatCaptureOwnership({
          storage,
          ownerId: "tab-a",
          sessionId: "a",
          now: now + 5_000,
        }),
      ]);
      expect(await readCaptureOwnership(storage)).toMatchObject({
        ownerId: "tab-b",
        sessions: { a: now + 5_000, b: now },
      });
      expect(request).toHaveBeenCalledTimes(3);
      expect(new Set(request.mock.calls.map(([name]) => name)).size).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("detects foreign active ownership within the stale window", () => {
    const now = 1_000_000;
    expect(
      isForeignActiveOwnership(
        { ownerId: "other", updatedAt: now - 5_000 },
        "me",
        now,
      ),
    ).toBe(true);
    expect(
      isForeignActiveOwnership(
        { ownerId: "other", updatedAt: now - 60_000 },
        "me",
        now,
      ),
    ).toBe(false);
    expect(
      isForeignActiveOwnership({ ownerId: "me", updatedAt: now }, "me", now),
    ).toBe(false);
  });

  it("treats a fresh ownership snapshot for the same session as live capture", () => {
    const now = 1_000_000;
    expect(
      isLiveCaptureOwnershipForSession(
        { ownerId: "tab-a", updatedAt: now - 1_000, sessionId: "session_live" },
        "session_live",
        now,
      ),
    ).toBe(true);
    expect(
      isLiveCaptureOwnershipForSession(
        { ownerId: "tab-a", updatedAt: now - 1_000, sessionId: "session_live" },
        "session_other",
        now,
      ),
    ).toBe(false);
    expect(
      isLiveCaptureOwnershipForSession(
        {
          ownerId: "tab-a",
          updatedAt: now - 60_000,
          sessionId: "session_live",
        },
        "session_live",
        now,
      ),
    ).toBe(false);
  });

  it("claims ownership and reports foreign active owners", async () => {
    const storage = createMemoryStorage({
      [CAPTURE_OWNERSHIP_STORAGE_KEY]: {
        ownerId: "tab-a",
        updatedAt: Date.now(),
      },
    });

    const claim = await claimCaptureOwnership({
      storage,
      ownerId: "tab-b",
      committeeName: "정무위",
    });

    expect(claim.foreignActive).toBe(true);
    expect(storage.data[CAPTURE_OWNERSHIP_STORAGE_KEY]).toEqual(
      expect.objectContaining({ ownerId: "tab-b", committeeName: "정무위" }),
    );
  });

  it("releases ownership only for the current owner", async () => {
    const storage = createMemoryStorage({
      [CAPTURE_OWNERSHIP_STORAGE_KEY]: {
        ownerId: "tab-a",
        updatedAt: Date.now(),
      },
    });

    await releaseCaptureOwnership({ storage, ownerId: "tab-b" });
    expect(storage.data[CAPTURE_OWNERSHIP_STORAGE_KEY]).toBeDefined();

    await releaseCaptureOwnership({ storage, ownerId: "tab-a" });
    expect(storage.data[CAPTURE_OWNERSHIP_STORAGE_KEY]).toBeUndefined();
  });

  it("keeps earlier sessions live after another tab claims a different session", async () => {
    const storage = createMemoryStorage();
    const now = 1_000_000;

    await claimCaptureOwnership({
      storage,
      ownerId: "tab-a",
      sessionId: "session_x",
      now,
    });
    const second = await claimCaptureOwnership({
      storage,
      ownerId: "tab-b",
      sessionId: "session_y",
      now: now + 1_000,
    });

    expect(second.foreignActive).toBe(true);
    const snapshot = await readCaptureOwnership(storage);
    expect(
      isLiveCaptureOwnershipForSession(snapshot, "session_x", now + 2_000),
    ).toBe(true);
    expect(
      isLiveCaptureOwnershipForSession(snapshot, "session_y", now + 2_000),
    ).toBe(true);
  });

  it("refreshes only its own session entry on heartbeat", async () => {
    const storage = createMemoryStorage();
    const now = 1_000_000;

    await claimCaptureOwnership({
      storage,
      ownerId: "tab-a",
      sessionId: "session_x",
      now,
    });
    await claimCaptureOwnership({
      storage,
      ownerId: "tab-b",
      sessionId: "session_y",
      now: now + 1_000,
    });
    await heartbeatCaptureOwnership({
      storage,
      ownerId: "tab-a",
      sessionId: "session_x",
      now: now + 10_000,
    });

    const snapshot = await readCaptureOwnership(storage);
    expect(
      isLiveCaptureOwnershipForSession(snapshot, "session_x", now + 11_000),
    ).toBe(true);
    expect(
      isLiveCaptureOwnershipForSession(snapshot, "session_y", now + 11_000),
    ).toBe(true);
    // 전역 소유자는 마지막 claim자 그대로 유지한다.
    expect(snapshot?.ownerId).toBe("tab-b");
  });

  it("ignores stale per-session entries", async () => {
    const storage = createMemoryStorage({
      [CAPTURE_OWNERSHIP_STORAGE_KEY]: {
        ownerId: "tab-a",
        updatedAt: 1_000_000,
        sessionId: "session_x",
        sessions: { session_x: 1_000_000 - 60_000, session_y: 1_000_000 },
      },
    });

    const snapshot = await readCaptureOwnership(storage);
    expect(
      isLiveCaptureOwnershipForSession(snapshot, "session_x", 1_000_000),
    ).toBe(false);
    expect(
      isLiveCaptureOwnershipForSession(snapshot, "session_y", 1_000_000),
    ).toBe(true);
  });

  it("releases only its own session entry", async () => {
    const storage = createMemoryStorage();
    const now = 1_000_000;

    await claimCaptureOwnership({
      storage,
      ownerId: "tab-a",
      sessionId: "session_x",
      now,
    });
    await claimCaptureOwnership({
      storage,
      ownerId: "tab-b",
      sessionId: "session_y",
      now: now + 1_000,
    });

    await releaseCaptureOwnership({
      storage,
      ownerId: "tab-a",
      sessionId: "session_x",
    });
    const afterFirst = await readCaptureOwnership(storage);
    expect(
      isLiveCaptureOwnershipForSession(afterFirst, "session_x", now + 2_000),
    ).toBe(false);
    expect(
      isLiveCaptureOwnershipForSession(afterFirst, "session_y", now + 2_000),
    ).toBe(true);

    await releaseCaptureOwnership({
      storage,
      ownerId: "tab-b",
      sessionId: "session_y",
    });
    expect(storage.data[CAPTURE_OWNERSHIP_STORAGE_KEY]).toBeUndefined();
  });

  it("resolves every live session from a multi-tab snapshot", () => {
    const now = 1_000_000;
    expect(
      resolveLiveCaptureSessionIds(
        {
          ownerId: "tab-b",
          updatedAt: now,
          sessionId: "session_y",
          sessions: {
            session_x: now - 5_000,
            session_y: now - 1_000,
            session_old: now - 120_000,
          },
        },
        now,
      ).sort(),
    ).toEqual(["session_x", "session_y"]);
    expect(resolveLiveCaptureSessionIds(null, now)).toEqual([]);
  });

  it("tolerates missing storage", async () => {
    const claim = await claimCaptureOwnership({
      storage: null,
      ownerId: "tab-a",
    });
    expect(claim.foreignActive).toBe(false);
    await expect(
      releaseCaptureOwnership({ storage: null, ownerId: "tab-a" }),
    ).resolves.toBeUndefined();
  });
});
