import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionRecord } from "../src/core/subtitle-models";
import {
  clearQueuedExitPersistRecord,
  clearQueuedExitPersistRecordsUpTo,
  createEmptyPersistReplayDiagnostics,
  listQueuedExitPersistRecords,
  markSessionDeleted,
  queueExitPersistRecord,
  recordPageExitPersistAttempt,
  recordQueuedReplayFailureForRecord,
  readPersistReplayDiagnostics,
  recoverOrphanedExitPersistRecords,
  resetPersistRecoveryMemoryForTests,
  resetPersistRecoveryStateForTests,
} from "../src/storage/persist-recovery";

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });

  return {
    promise,
    resolve,
    reject,
  };
}

function buildSession(
  id: string,
  updatedAt: string,
  title = "테스트 세션",
): SessionRecord {
  return {
    id,
    version: "3",
    title,
    committeeName: "정무위원회",
    sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
    startedAt: "2026-03-10T09:00:00.000Z",
    endedAt: updatedAt,
    createdAt: "2026-03-10T09:00:00.000Z",
    updatedAt,
    subtitleCount: 1,
    charCount: 6,
    status: "stopped",
    starred: false,
    pinnedAt: null,
    note: "",
    entries: [
      {
        id: `${id}_entry`,
        text: "테스트 자막",
        timestamp: "2026-03-10T09:00:01.000Z",
        startTime: "2026-03-10T09:00:01.000Z",
        endTime: "2026-03-10T09:00:02.000Z",
      },
    ],
  };
}

describe("persist recovery", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await resetPersistRecoveryStateForTests();

    const storageState: Record<string, unknown> = {};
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
  });

  it("lists queued records via getKeys without loading every storage value", async () => {
    const local = chrome.storage.local as unknown as Record<string, unknown> & {
      get: ReturnType<typeof vi.fn<(keys: unknown) => Promise<unknown>>>;
      set: (items: Record<string, unknown>) => Promise<void>;
    };
    await queueExitPersistRecord(
      buildSession("session_keys_a", "2026-03-10T09:00:02.000Z"),
    );
    // 인덱스에 없는 고아 레코드와 큰 폴백 본문을 함께 둔다.
    await local.set({
      "assembly-subtitle-exit-persist:session_orphan": {
        sessionId: "session_orphan",
        queuedAt: "2026-03-10T09:00:05.000Z",
        record: buildSession("session_orphan", "2026-03-10T09:00:04.000Z"),
        failedAttempts: 0,
      },
      "assembly-subtitle-fallback:big": { payload: "x".repeat(1000) },
    });
    const allKeys = async () =>
      Object.keys((await local.get(null)) as Record<string, unknown>);
    const keys = await allKeys();
    local.get.mockClear();
    local.getKeys = vi.fn(async () => keys);

    const listed = await listQueuedExitPersistRecords();

    expect(listed.map((record) => record.sessionId).sort()).toEqual([
      "session_keys_a",
      "session_orphan",
    ]);
    expect(local.get).not.toHaveBeenCalledWith(null);
    const requestedKeys = local.get.mock.calls.flatMap((call) =>
      Array.isArray(call[0]) ? call[0] : [call[0]],
    );
    expect(requestedKeys).not.toContain("assembly-subtitle-fallback:big");
  });

  it("keeps the memory queue when storage writes fail and clears the error after later success", async () => {
    const storageSet = chrome.storage.local.set as unknown as ReturnType<
      typeof vi.fn
    >;
    storageSet.mockRejectedValueOnce(new Error("queue write failed"));

    await expect(
      queueExitPersistRecord(
        buildSession("session_queue_failure", "2026-03-10T09:00:02.000Z"),
      ),
    ).rejects.toThrow("queue write failed");

    const listedAfterFailure = await listQueuedExitPersistRecords();
    expect(listedAfterFailure.map((record) => record.sessionId)).toContain(
      "session_queue_failure",
    );

    let diagnostics = await readPersistReplayDiagnostics();
    expect(diagnostics.lastQueueWriteError).toBe("queue write failed");
    expect(diagnostics.lastError).toBe("queue write failed");

    await queueExitPersistRecord(
      buildSession("session_queue_failure", "2026-03-10T09:00:03.000Z"),
    );
    diagnostics = await readPersistReplayDiagnostics();
    expect(diagnostics.lastQueueWriteError).toBeNull();
  });

  it("merges storage and memory queues and keeps the freshest snapshot", async () => {
    await queueExitPersistRecord(
      buildSession("session_merge", "2026-03-10T09:00:02.000Z", "older"),
    );

    const storageKey = "assembly-subtitle-exit-persist:session_merge";
    await chrome.storage.local.set({
      [storageKey]: {
        sessionId: "session_merge",
        queuedAt: "2026-03-10T09:00:04.000Z",
        record: buildSession(
          "session_merge",
          "2026-03-10T09:00:05.000Z",
          "newer",
        ),
      },
    });

    const listed = await listQueuedExitPersistRecords();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.record.title).toBe("newer");
  });

  it("discovers concurrently queued records after the writer memory is discarded", async () => {
    await queueExitPersistRecord(
      buildSession("anchor", "2026-03-10T09:00:01.000Z", "anchor"),
    );
    await Promise.all([
      queueExitPersistRecord(
        buildSession("queue-a", "2026-03-10T09:00:02.000Z", "queue-a"),
      ),
      queueExitPersistRecord(
        buildSession("queue-b", "2026-03-10T09:00:03.000Z", "queue-b"),
      ),
    ]);

    resetPersistRecoveryMemoryForTests();
    const listed = await listQueuedExitPersistRecords();
    expect(listed.map((item) => item.sessionId).sort()).toEqual([
      "anchor",
      "queue-a",
      "queue-b",
    ]);
  });

  it("still lists a durable record when the shared index omits it", async () => {
    await queueExitPersistRecord(
      buildSession("queue-orphan", "2026-03-10T09:00:02.000Z", "orphan"),
    );
    await chrome.storage.local.set({
      "assembly-subtitle-exit-persist:index": ["unrelated"],
    });
    resetPersistRecoveryMemoryForTests();

    const listed = await listQueuedExitPersistRecords();
    expect(listed.map((item) => item.sessionId)).toContain("queue-orphan");
  });

  it("does not enqueue a stopped snapshot after the session was deleted", async () => {
    await markSessionDeleted("session_deleted", "2026-03-10T09:00:10.000Z");
    await queueExitPersistRecord(
      buildSession("session_deleted", "2026-03-10T09:00:02.000Z", "stale"),
    );
    resetPersistRecoveryMemoryForTests();
    expect(await listQueuedExitPersistRecords()).toEqual([]);
  });

  it("keeps a queue record inserted during storage snapshot reconciliation", async () => {
    const storageGet = chrome.storage.local.get as unknown as ReturnType<
      typeof vi.fn
    >;
    const deferred = createDeferred<Record<string, unknown>>();

    storageGet.mockImplementationOnce(async () => deferred.promise);

    const listedPromise = listQueuedExitPersistRecords();
    await Promise.resolve();

    await queueExitPersistRecord(
      buildSession(
        "session_inserted_during_list",
        "2026-03-10T09:00:06.000Z",
        "during-list",
      ),
    );
    deferred.resolve({});

    const listed = await listedPromise;
    expect(listed.map((record) => record.sessionId)).toContain(
      "session_inserted_during_list",
    );
    expect((await listQueuedExitPersistRecords())[0]?.record.title).toBe(
      "during-list",
    );
  });

  it("clears queue entries from memory and storage independently", async () => {
    const sessionId = "session_clear";
    const record = buildSession(sessionId, "2026-03-10T09:00:02.000Z");

    await queueExitPersistRecord(record);
    await clearQueuedExitPersistRecordsUpTo(
      sessionId,
      "2026-03-10T09:00:02.000Z",
    );
    expect(await listQueuedExitPersistRecords()).toEqual([]);

    await queueExitPersistRecord(record);
    await clearQueuedExitPersistRecord(sessionId);
    expect(await listQueuedExitPersistRecords()).toEqual([]);

    expect(await readPersistReplayDiagnostics()).toEqual(
      expect.objectContaining(createEmptyPersistReplayDiagnostics()),
    );
  });

  it("keeps a newer durable snapshot when its enqueue overlaps an older cleanup", async () => {
    const id = "cleanup-overlap";
    const older = {
      ...buildSession(id, "2026-03-10T09:00:05.000Z"),
      captureRevision: 1,
    };
    // Simulate a clock adjustment. Capture revision still defines the order.
    const newer = {
      ...buildSession(id, "2026-03-10T09:00:02.000Z"),
      captureRevision: 2,
    };
    await queueExitPersistRecord(older);
    const remove = vi.mocked(chrome.storage.local.remove);
    const removeOriginal = remove.getMockImplementation()!;
    const removing = createDeferred<void>();
    const release = createDeferred<void>();
    remove.mockImplementationOnce(async (keys) => {
      removing.resolve();
      await release.promise;
      await removeOriginal(keys, () => {});
    });
    const cleanup = clearQueuedExitPersistRecordsUpTo(id, older);
    await removing.promise;
    await queueExitPersistRecord(newer);
    release.resolve();
    await cleanup;
    // Late retries of the older snapshot must not replace the new durable copy.
    await queueExitPersistRecord(older);
    resetPersistRecoveryMemoryForTests();
    expect(
      (await listQueuedExitPersistRecords())[0]?.record.captureRevision,
    ).toBe(2);
    await clearQueuedExitPersistRecordsUpTo(id, newer);
    expect(await listQueuedExitPersistRecords()).toEqual([]);
  });

  it("keeps both session ids when two queues write the index concurrently", async () => {
    await Promise.all([
      queueExitPersistRecord(
        buildSession("session_race_a", "2026-03-10T09:00:02.000Z"),
      ),
      queueExitPersistRecord(
        buildSession("session_race_b", "2026-03-10T09:00:03.000Z"),
      ),
    ]);

    const listed = await listQueuedExitPersistRecords();
    expect(listed.map((record) => record.sessionId).sort()).toEqual([
      "session_race_a",
      "session_race_b",
    ]);
  });

  it("recovers an orphaned storage record that is missing from the index", async () => {
    await queueExitPersistRecord(
      buildSession("session_indexed_live", "2026-03-10T09:00:02.000Z"),
    );

    const orphan = buildSession(
      "session_orphan",
      "2026-03-10T09:00:04.000Z",
      "orphan",
    );
    await chrome.storage.local.set({
      "assembly-subtitle-exit-persist:session_orphan": {
        sessionId: "session_orphan",
        queuedAt: "2026-03-10T09:00:04.000Z",
        record: orphan,
      },
    });

    const recoveredIds = await recoverOrphanedExitPersistRecords();
    expect(recoveredIds.sort()).toEqual([
      "session_indexed_live",
      "session_orphan",
    ]);

    const afterRecover = await listQueuedExitPersistRecords();
    expect(afterRecover.map((record) => record.sessionId).sort()).toEqual([
      "session_indexed_live",
      "session_orphan",
    ]);
  });

  it("does not charge an older replay failure to a newer queued snapshot", async () => {
    await queueExitPersistRecord(
      buildSession("session_failure_race", "2026-03-10T09:00:01.000Z", "older"),
    );
    const attempted = (await listQueuedExitPersistRecords()).find(
      (record) => record.sessionId === "session_failure_race",
    );
    expect(attempted).toBeDefined();

    await queueExitPersistRecord(
      buildSession("session_failure_race", "2026-03-10T09:00:05.000Z", "newer"),
    );

    const attempts = await recordQueuedReplayFailureForRecord(attempted!);
    expect(attempts).toBe(0);

    const listed = await listQueuedExitPersistRecords();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.record.title).toBe("newer");
    expect(listed[0]?.failedAttempts).toBe(0);
  });

  it("preserves failure attempts when the same session is re-queued", async () => {
    await queueExitPersistRecord(
      buildSession("session_reattempt", "2026-03-10T09:00:01.000Z", "older"),
    );
    const attempted = (await listQueuedExitPersistRecords()).find(
      (record) => record.sessionId === "session_reattempt",
    );
    expect(attempted).toBeDefined();

    expect(await recordQueuedReplayFailureForRecord(attempted!)).toBe(1);
    expect(await recordQueuedReplayFailureForRecord(attempted!)).toBe(2);

    // 탭 종료로 같은 세션이 다시 큐에 들어와도(스냅샷 시각은 새로워진다)
    // 누적 실패 횟수는 유지되어야 dead-letter에 도달할 수 있다.
    await queueExitPersistRecord(
      buildSession("session_reattempt", "2026-03-10T09:00:09.000Z", "newer"),
    );

    const listed = await listQueuedExitPersistRecords();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.record.title).toBe("newer");
    expect(listed[0]?.failedAttempts).toBe(2);
  });

  it("clears only queued revisions up to the processed snapshot", async () => {
    await queueExitPersistRecord(
      buildSession("session_upto", "2026-03-10T09:00:01.000Z", "older"),
    );
    await queueExitPersistRecord(
      buildSession("session_upto", "2026-03-10T09:00:05.000Z", "newer"),
    );

    await clearQueuedExitPersistRecordsUpTo(
      "session_upto",
      "2026-03-10T09:00:01.000Z",
    );
    const kept = await listQueuedExitPersistRecords();
    expect(kept).toHaveLength(1);
    expect(kept[0]?.record.title).toBe("newer");

    await clearQueuedExitPersistRecordsUpTo(
      "session_upto",
      "2026-03-10T09:00:05.000Z",
    );
    expect(await listQueuedExitPersistRecords()).toEqual([]);
  });

  it("records the last page-exit persist attempt and error detail", async () => {
    const record = buildSession(
      "session_page_exit",
      "2026-03-10T09:00:02.000Z",
      "page-exit",
    );

    await recordPageExitPersistAttempt(record, new Error("page-exit failed"));

    const diagnostics = await readPersistReplayDiagnostics();
    expect(diagnostics.lastPageExitPersistSessionId).toBe("session_page_exit");
    expect(diagnostics.lastPageExitPersistEntryCount).toBe(1);
    expect(diagnostics.lastPageExitPersistError).toBe("page-exit failed");
    expect(diagnostics.lastError).toBe("page-exit failed");

    await recordPageExitPersistAttempt(record);
    expect(
      (await readPersistReplayDiagnostics()).lastPageExitPersistError,
    ).toBeNull();
  });
});
