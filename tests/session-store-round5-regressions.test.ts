/**
 * 감사 Round 5 회귀 테스트 (docs/audits/PROJECT_AUDIT.md 의 당시 ISSUE-002·003·005·006).
 */
import { vi } from "vitest";
import type { SessionRecord } from "../src/core/subtitle-models";

const afterRunningList: Array<() => Promise<void>> = [];
(
  globalThis as { __round5AfterRunningList?: typeof afterRunningList }
).__round5AfterRunningList = afterRunningList;

// 시작 정리의 목록 조회 직후에 자동 저장을 끼워 넣어 교차 실행을 재현한다.
vi.mock("../src/storage/session-store/idb/records", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../src/storage/session-store/idb/records")
    >();
  return {
    ...actual,
    listIndexedDbSessionsByStatus: async (status: SessionRecord["status"]) => {
      const result = await actual.listIndexedDbSessionsByStatus(status);
      const hooks =
        (
          globalThis as {
            __round5AfterRunningList?: Array<() => Promise<void>>;
          }
        ).__round5AfterRunningList ?? [];
      for (const hook of hooks.splice(0)) {
        await hook();
      }
      return result;
    },
  };
});

import {
  addReplayDeadLetterSession,
  queueExitPersistRecord,
  readPersistReplayDeadLetterSessionIds,
  listQueuedExitPersistRecords,
} from "../src/storage/persist-recovery";
import { parseSessionImportPayload } from "../src/storage/session-backup";
import {
  closeRunningSessionsOnStartup,
  deleteSession,
  importSessionRecords,
  loadSession,
  replayQueuedExitPersistRecords,
  resetSessionStoreForTests,
  saveSession,
  updateSessionMetadata,
  updateRunningSession,
} from "../src/storage/session-store";

function buildRecord(
  id: string,
  status: SessionRecord["status"],
  updatedAt: string,
  entryIds: string[],
): SessionRecord {
  const at = "2026-03-10T09:00:00.000Z";
  const entries = entryIds.map((entryId) => ({
    id: entryId,
    text: `자막 ${entryId}`,
    timestamp: at,
    startTime: at,
    endTime: at,
  }));
  return {
    id,
    version: "4",
    title: "회귀",
    committeeName: "회귀위원회",
    sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
    startedAt: at,
    endedAt: status === "running" ? null : updatedAt,
    createdAt: at,
    updatedAt,
    subtitleCount: entries.length,
    charCount: entries.length * 4,
    status,
    starred: false,
    pinnedAt: null,
    note: "",
    entries,
  };
}

describe("session store round 5 regressions", () => {
  it.each([false, true])(
    "recovers pending captions around a metadata edit (enqueue first: %s)",
    async (enqueueFirst) => {
      const id = "capture-vs-metadata";
      const base = {
        ...buildRecord(id, "stopped", "2026-03-10T09:00:01.000Z", ["a"]),
        captureRevision: 1,
      };
      const queued = {
        ...buildRecord(id, "stopped", "2026-03-10T09:00:02.000Z", ["a", "b"]),
        captureRevision: 2,
      };
      await saveSession(base, { preserveTimestamps: true });
      if (enqueueFirst) await queueExitPersistRecord(queued);
      await updateSessionMetadata(id, { note: "메모 보존" });
      if (!enqueueFirst) await queueExitPersistRecord(queued);
      expect(
        (await listQueuedExitPersistRecords())[0]?.record.captureRevision,
      ).toBe(2);
      expect((await replayQueuedExitPersistRecords()).replayedCount).toBe(1);
      const stored = await loadSession(id);
      expect(stored?.entries.map((entry) => entry.id)).toEqual(["a", "b"]);
      expect(stored).toMatchObject({ note: "메모 보존", captureRevision: 2 });
      expect(await listQueuedExitPersistRecords()).toEqual([]);
    },
  );
  beforeEach(async () => {
    afterRunningList.length = 0;
    await resetSessionStoreForTests();
  });

  it("ignores a late running snapshot after the stopped save (ISSUE-002)", async () => {
    const running = buildRecord(
      "r5_late",
      "running",
      "2026-03-10T09:00:05.000Z",
      ["a"],
    );
    await updateRunningSession(running);
    await saveSession(
      buildRecord("r5_late", "stopped", "2026-03-10T09:00:06.000Z", ["a", "b"]),
    );

    // 재전송으로 늦게 도착한, 종료 이전에 만든 running 스냅샷
    await updateRunningSession(running);
    const loaded = await loadSession("r5_late");

    expect(loaded?.status).toBe("stopped");
    expect(loaded?.endedAt).not.toBeNull();
    expect(loaded?.entries.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("still reopens an older stopped record for a newer running snapshot (ISSUE-002)", async () => {
    await saveSession(
      buildRecord("r5_reopen", "stopped", "2026-03-10T09:00:06.000Z", ["a"]),
      { preserveTimestamps: true },
    );
    await updateRunningSession(
      buildRecord("r5_reopen", "running", "2026-03-10T09:00:09.000Z", [
        "a",
        "b",
      ]),
    );
    const loaded = await loadSession("r5_reopen");

    expect(loaded?.status).toBe("running");
    expect(loaded?.entries.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("keeps a newer local record when importing an older offset timestamp (ISSUE-003)", async () => {
    await saveSession(
      buildRecord("r5_offset", "saved", "2026-03-10T10:00:00.000Z", ["a", "b"]),
      { preserveTimestamps: true },
    );
    // UTC 09:00 — 로컬(UTC 10:00)보다 1시간 오래됐지만 문자열로는 "18" > "10".
    const older = buildRecord(
      "r5_offset",
      "saved",
      "2026-03-10T18:00:00+09:00",
      ["a"],
    );
    const parsed = parseSessionImportPayload(JSON.parse(JSON.stringify(older)));
    const summary = await importSessionRecords(parsed.records);
    const loaded = await loadSession("r5_offset");

    expect(summary.keptCount).toBe(1);
    expect(summary.updatedCount).toBe(0);
    expect(loaded?.updatedAt).toBe("2026-03-10T10:00:00.000Z");
    expect(loaded?.entries.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("normalizes a newer offset timestamp to UTC on import (ISSUE-003)", async () => {
    await saveSession(
      buildRecord("r5_offset_new", "saved", "2026-03-10T10:00:00.000Z", ["a"]),
      { preserveTimestamps: true },
    );
    const newer = buildRecord(
      "r5_offset_new",
      "saved",
      "2026-03-10T20:00:00+09:00",
      ["a", "b"],
    );
    const parsed = parseSessionImportPayload(JSON.parse(JSON.stringify(newer)));
    const summary = await importSessionRecords(parsed.records);
    const loaded = await loadSession("r5_offset_new");

    expect(summary.updatedCount).toBe(1);
    expect(loaded?.updatedAt).toBe("2026-03-10T11:00:00.000Z");
    expect(loaded?.entries.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("drops dead-letter ids whose queue entries are gone (ISSUE-005)", async () => {
    // (a) 저장본이 더 최신이라 수동 재시도가 skip 하는 경우
    await saveSession(
      buildRecord("r5_dl_a", "stopped", "2026-03-10T09:00:09.000Z", ["a", "b"]),
      { preserveTimestamps: true },
    );
    await queueExitPersistRecord(
      buildRecord("r5_dl_a", "stopped", "2026-03-10T09:00:05.000Z", ["a"]),
    );
    await addReplayDeadLetterSession("r5_dl_a");
    const summary = await replayQueuedExitPersistRecords({
      includeDeadLetter: true,
    });
    expect(summary.skippedCount).toBe(1);
    expect(await readPersistReplayDeadLetterSessionIds()).toEqual([]);

    // (b) dead-letter 세션을 삭제한 경우: 다음 replay 에서 정리된다.
    await queueExitPersistRecord(
      buildRecord("r5_dl_b", "stopped", "2026-03-10T09:00:05.000Z", ["a"]),
    );
    await addReplayDeadLetterSession("r5_dl_b");
    await saveSession(
      buildRecord("r5_dl_b", "stopped", "2026-03-10T09:00:05.000Z", ["a"]),
    );
    await deleteSession("r5_dl_b");
    expect(await listQueuedExitPersistRecords()).toEqual([]);
    await replayQueuedExitPersistRecords();
    expect(await readPersistReplayDeadLetterSessionIds()).toEqual([]);
  });

  it("does not overwrite an autosave that lands after the startup listing (ISSUE-006)", async () => {
    await updateRunningSession(
      buildRecord("r5_startup", "running", "2026-03-10T09:00:05.000Z", ["a"]),
    );
    afterRunningList.push(async () => {
      await updateRunningSession(
        buildRecord("r5_startup", "running", "2026-03-10T09:00:09.000Z", [
          "a",
          "b",
          "c",
        ]),
      );
    });

    await closeRunningSessionsOnStartup();
    const loaded = await loadSession("r5_startup");

    // 잠금 안에서 다시 읽으므로 끼어든 최신 내용을 잃지 않는다.
    expect(loaded?.entries.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });

  it("leaves running records updated after the cleanup cutoff open (ISSUE-006)", async () => {
    const cutoffMs = Date.now() - 60_000;
    await updateRunningSession(
      buildRecord("r5_live", "running", "2026-03-10T09:00:05.000Z", ["a"]),
    );

    const summary = await closeRunningSessionsOnStartup({ cutoffMs });
    const loaded = await loadSession("r5_live");

    expect(summary).toEqual({
      detectedCount: 0,
      closedCount: 0,
      failedCount: 0,
    });
    expect(loaded?.status).toBe("running");
  });
});
