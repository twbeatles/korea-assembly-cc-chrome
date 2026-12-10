import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionRecord } from "../src/core/subtitle-models";
import { CAPTURE_OWNERSHIP_STORAGE_KEY } from "../src/content/runtime/capture-ownership";
import { getDeletedSessionStorageKey } from "../src/storage/persist-recovery/keys";
import {
  listQueuedExitPersistRecords,
  queueExitPersistRecord,
} from "../src/storage/persist-recovery";
import * as fallbackStorage from "../src/storage/session-store/fallback/storage";
import {
  closeOrphanedRunningSessions,
  deleteAllSessions,
  deleteSessionLineage,
  listSessions,
  loadSession,
  resetSessionStoreForTests,
  saveSession,
  updateRunningSession,
} from "../src/storage/session-store";

function buildSession(
  id: string,
  status: SessionRecord["status"],
  lineageId = "lineage_guards",
  segmentNumber = 1,
): SessionRecord {
  return {
    id,
    version: "3",
    title: "법사위",
    committeeName: "법제사법위원회",
    sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
    startedAt: "2026-03-10T09:00:00.000Z",
    endedAt: status === "running" ? null : "2026-03-10T09:00:03.000Z",
    createdAt: "2026-03-10T09:00:00.000Z",
    updatedAt: "2026-03-10T09:00:03.000Z",
    subtitleCount: 1,
    charCount: 8,
    status,
    starred: false,
    pinnedAt: null,
    note: "",
    lineageId,
    segmentNumber,
    entries: [
      {
        id: `${id}_entry`,
        text: "테스트 자막",
        timestamp: "2026-03-10T09:00:00.000Z",
        startTime: "2026-03-10T09:00:00.000Z",
        endTime: "2026-03-10T09:00:02.000Z",
      },
    ],
  };
}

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

function seedLiveOwnership(sessionId: string, ageMs: number): void {
  storageState[CAPTURE_OWNERSHIP_STORAGE_KEY] = {
    ownerId: "tab-a",
    updatedAt: Date.now() - ageMs,
    sessionId,
  };
}

describe("session delete guards", () => {
  beforeEach(async () => {
    defineChromeMock();
    await resetSessionStoreForTests();
  });

  it("refuses lineage deletion while a segment is being captured live", async () => {
    await saveSession(buildSession("seg_live_1", "saved"));
    await saveSession(buildSession("seg_live_2", "saved"));
    seedLiveOwnership("seg_live_1", 1_000);

    await expect(deleteSessionLineage("lineage_guards")).rejects.toThrow(
      "수집 중인 회의",
    );
    expect(await loadSession("seg_live_1")).toBeDefined();
    expect(await loadSession("seg_live_2")).toBeDefined();
  });

  it("allows lineage deletion once the ownership snapshot is stale", async () => {
    await saveSession(buildSession("seg_stale_1", "saved", "lineage_stale", 1));
    seedLiveOwnership("seg_stale_1", 120_000);

    await deleteSessionLineage("lineage_stale");

    expect(await loadSession("seg_stale_1")).toBeUndefined();
  });

  it("refuses delete-all while a persisted running session exists", async () => {
    await updateRunningSession(buildSession("running_1", "running"));
    await saveSession(buildSession("saved_1", "saved"));

    await expect(deleteAllSessions()).rejects.toThrow("수집 중인");

    expect(await loadSession("running_1")).toBeDefined();
    expect(await loadSession("saved_1")).toBeDefined();
  });

  it("keeps every segment when recent running data has a delayed heartbeat", async () => {
    await saveSession(buildSession("seg_previous", "saved"));
    await updateRunningSession(
      buildSession("seg_running", "running", "lineage_guards", 2),
    );
    seedLiveOwnership("seg_running", 30_000);

    await expect(deleteSessionLineage("lineage_guards")).rejects.toThrow(
      "수집 중인 회의",
    );
    expect(await loadSession("seg_previous")).toBeDefined();
    expect(await loadSession("seg_running")).toBeDefined();
  });

  it("closes orphaned running records while preserving their timestamps and entries", async () => {
    const oldRecord = {
      ...buildSession("orphan", "running"),
      updatedAt: new Date(Date.now() - 600_000).toISOString(),
    };
    await fallbackStorage.saveFallbackRecord(oldRecord);
    await fallbackStorage.saveFallbackRecord({ ...oldRecord, id: "delayed" });
    seedLiveOwnership("delayed", 30_000);

    await expect(closeOrphanedRunningSessions()).resolves.toEqual({
      detectedCount: 1,
      closedCount: 1,
      failedCount: 0,
    });
    expect(await loadSession("orphan")).toMatchObject({
      status: "stopped",
      updatedAt: oldRecord.updatedAt,
      entries: oldRecord.entries,
    });
    expect(await loadSession("delayed")).toMatchObject({ status: "running" });
    await expect(deleteAllSessions()).rejects.toThrow("수집 중인");
    delete storageState[CAPTURE_OWNERSHIP_STORAGE_KEY];
    await deleteAllSessions();
    await expect(listSessions({ limit: 10 })).resolves.toEqual([]);
  });

  it("writes the first autosave to IndexedDB with delayed tombstone storage", async () => {
    const record = buildSession("first_autosave", "running");
    const get = vi.mocked(chrome.storage.local.get);
    const originalGet = get.getMockImplementation() as (
      keys: unknown,
    ) => Promise<Record<string, unknown>>;
    get.mockImplementation(async (keys) => {
      if (keys === getDeletedSessionStorageKey(record.id)) {
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      return originalGet(keys);
    });

    await updateRunningSession(record);
    expect(await fallbackStorage.loadFallbackRecord(record.id)).toBeUndefined();
    expect(await loadSession(record.id)).toMatchObject({ status: "running" });
  });

  it("refuses delete-all on live ownership alone before the first autosave", async () => {
    await saveSession(buildSession("saved_2", "saved"));
    seedLiveOwnership("unpersisted_running", 1_000);

    await expect(deleteAllSessions()).rejects.toThrow("수집 중인");

    expect(await loadSession("saved_2")).toBeDefined();
  });

  it("allows delete-all when nothing is being captured", async () => {
    await saveSession(buildSession("saved_3", "saved"));
    seedLiveOwnership("old_session", 120_000);

    await deleteAllSessions();

    await expect(listSessions({ limit: 10 })).resolves.toEqual([]);
  });

  it("refuses running autosave resurrection after the session was deleted", async () => {
    const record = buildSession("resurrect_1", "running");
    await updateRunningSession(record);
    await saveSession({ ...record, status: "stopped" });
    await deleteSessionLineage("lineage_guards");

    await expect(updateRunningSession(record)).rejects.toThrow("삭제된");
    expect(await loadSession("resurrect_1")).toBeUndefined();
  });

  it("still restores a deleted session through explicit save paths", async () => {
    const record = buildSession("restore_1", "running");
    await updateRunningSession(record);
    await saveSession({ ...record, status: "stopped" });
    await deleteSessionLineage("lineage_guards");

    // 백업 복원·종료 replay에 쓰이는 saveSession은 부활이 의도된 동작이다.
    await saveSession({ ...record, status: "stopped" });

    expect(await loadSession("restore_1")).toBeDefined();
  });

  it("tombstones delete-all targets so later autosaves cannot resurrect them", async () => {
    const record = buildSession("wiped_1", "saved", "lineage_wiped", 1);
    await saveSession(record);
    seedLiveOwnership("old_session", 120_000);

    await deleteAllSessions();

    await expect(
      updateRunningSession({ ...record, status: "running" }),
    ).rejects.toThrow("삭제된");
    expect(await loadSession("wiped_1")).toBeUndefined();
  });

  it("preserves records and recovery entries created after the delete-all scope is read", async () => {
    const old = buildSession("old_target", "saved");
    const oldFallback = buildSession("old_fallback", "saved");
    const newIdb = buildSession("new_idb", "saved");
    const newFallback = buildSession("new_fallback", "saved");
    const newQueue = buildSession("new_queue", "stopped");
    await saveSession(old);
    await fallbackStorage.saveFallbackRecord(oldFallback);
    const listIds = fallbackStorage.listFallbackSessionIds;
    const spy = vi
      .spyOn(fallbackStorage, "listFallbackSessionIds")
      .mockImplementationOnce(async (strict) => {
        const ids = await listIds(strict);
        await saveSession(newIdb);
        await fallbackStorage.saveFallbackRecord(newFallback);
        await queueExitPersistRecord(newQueue);
        return ids;
      });
    try {
      await deleteAllSessions();
    } finally {
      spy.mockRestore();
    }

    expect(await loadSession(old.id)).toBeUndefined();
    expect(await loadSession(oldFallback.id)).toBeUndefined();
    expect(await loadSession(newIdb.id)).toMatchObject({
      id: newIdb.id,
      entries: newIdb.entries,
    });
    expect(await loadSession(newFallback.id)).toMatchObject({
      id: newFallback.id,
      entries: newFallback.entries,
    });
    expect(
      (await listQueuedExitPersistRecords()).map(({ sessionId }) => sessionId),
    ).toEqual([newQueue.id]);
  });
});
