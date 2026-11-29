import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionRecord } from "../src/core/subtitle-models";

const sendRuntimeMessage = vi.hoisted(() => vi.fn());

vi.mock("../src/shared/chrome-api", () => ({
  sendRuntimeMessage,
}));
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/panel-status",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    syncUserInterfaces: vi.fn(),
  }),
);
vi.mock("../src/storage/persist-recovery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  queueExitPersistRecord: vi.fn(async () => undefined),
  recordPageExitPersistAttempt: vi.fn(async () => undefined),
}));
vi.mock("../src/content/page-exit-persist", () => ({
  persistQueuedPageExitRecord: vi.fn(),
}));

import { createRuntimeCoreContext } from "../src/content/app/runtime/orchestrator/runtime-core/context";
import {
  deletePersistedSession,
  persistRunningSnapshotForVisibilityChange,
  persistSessionRecord,
  persistSessionRecordInBackground,
  persistStoppedSession,
  persistStoppedSnapshotForPageExit,
  queueExitPersistRecordInBackground,
  scheduleRunningPersist,
} from "../src/content/app/runtime/orchestrator/runtime-core/persistence";
import type { BackgroundCommandResponse } from "../src/shared/message-types";

function entryRecord(
  id: string,
  status: SessionRecord["status"],
): SessionRecord {
  return {
    id,
    version: "4",
    title: "법사위",
    committeeName: "법제법사위원회",
    sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
    startedAt: "2026-03-10T09:00:00.000Z",
    endedAt: null,
    createdAt: "2026-03-10T09:00:00.000Z",
    updatedAt: "2026-03-10T09:00:03.000Z",
    subtitleCount: 1,
    charCount: 8,
    status,
    starred: false,
    pinnedAt: null,
    note: "",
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

function runningContextWithEntries() {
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

function defineChromeRuntimeMock(
  sendMessage: (
    message: unknown,
    callback: (response?: unknown) => void,
  ) => void,
): void {
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      runtime: {
        sendMessage,
        lastError: undefined,
      },
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  sendRuntimeMessage.mockReset();
  sendRuntimeMessage.mockResolvedValue({
    ok: true,
  } as BackgroundCommandResponse);
});

describe("runtime-core persistence", () => {
  it("persists records and surfaces background errors", async () => {
    const ctx = createRuntimeCoreContext();
    const record = entryRecord("session_1", "stopped");

    const saved = await persistSessionRecord(ctx, record);
    expect(sendRuntimeMessage).toHaveBeenCalledWith({
      type: "PERSIST_SESSION_RECORD",
      record,
    });
    expect(saved.updatedAt).toBe(record.updatedAt);

    sendRuntimeMessage.mockResolvedValueOnce({
      ok: false,
      error: "저장 실패",
    } as BackgroundCommandResponse);
    await expect(persistSessionRecord(ctx, record)).rejects.toThrow(
      "저장 실패",
    );
  });

  it("cleans up empty stopped sessions without queueing recovery", async () => {
    const ctx = runningContextWithEntries();

    await persistStoppedSession(ctx, {
      ...entryRecord("empty_1", "stopped"),
      entries: [],
    });

    expect(sendRuntimeMessage).toHaveBeenCalledWith({
      type: "DELETE_SESSION_RECORD",
      sessionId: "empty_1",
    });
    expect(ctx.state.lastPersistedAt).toBeNull();
  });

  it("saves stopped sessions and clears the failure guard", async () => {
    const ctx = runningContextWithEntries();
    sendRuntimeMessage.mockResolvedValueOnce({
      ok: true,
      updatedAt: "2026-03-10T09:00:09.000Z",
    } as BackgroundCommandResponse);

    await persistStoppedSession(ctx, entryRecord("stopped_1", "stopped"));

    expect(ctx.panelNotice).toBe("모든 자막을 저장했습니다.");
    expect(ctx.state.lastPersistedAt).toBe("2026-03-10T09:00:09.000Z");
  });

  it("queues recovery and remembers the guard when stopped persistence fails", async () => {
    const ctx = runningContextWithEntries();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    sendRuntimeMessage.mockRejectedValueOnce(new Error("offline"));

    try {
      const { queueExitPersistRecord } =
        await import("../src/storage/persist-recovery");
      await persistStoppedSession(ctx, entryRecord("failed_1", "stopped"));

      expect(queueExitPersistRecord).toHaveBeenCalledWith(
        expect.objectContaining({ id: "failed_1", status: "stopped" }),
      );
      expect(ctx.failedStoppedSessionGuard.record?.id).toBe("failed_1");
      expect(ctx.panelNotice).toBe("종료된 세션 저장에 실패했습니다.");
    } finally {
      warn.mockRestore();
    }
  });

  it("schedules running persistence only for persistable running states", () => {
    vi.useFakeTimers();
    try {
      const invalidated = runningContextWithEntries();
      invalidated.extensionContextInvalidated = true;
      scheduleRunningPersist(invalidated);
      expect(invalidated.persistTimer).toBeNull();

      const idle = createRuntimeCoreContext();
      scheduleRunningPersist(idle);
      expect(idle.persistTimer).toBeNull();

      const ctx = runningContextWithEntries();
      scheduleRunningPersist(ctx, "commit", 1_000);
      expect(ctx.persistTimer).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("snapshots running content for visibility changes when allowed", () => {
    const sendMessage = vi.fn(
      (_message: unknown, callback: (response?: unknown) => void) => {
        callback({ ok: true });
      },
    );
    defineChromeRuntimeMock(sendMessage);

    const invalidated = runningContextWithEntries();
    invalidated.extensionContextInvalidated = true;
    persistRunningSnapshotForVisibilityChange(invalidated);
    expect(sendMessage).not.toHaveBeenCalled();

    const autosaveOff = runningContextWithEntries();
    autosaveOff.settings.runningAutoSaveEnabled = false;
    persistRunningSnapshotForVisibilityChange(autosaveOff);
    expect(sendMessage).not.toHaveBeenCalled();

    const ctx = runningContextWithEntries();
    persistRunningSnapshotForVisibilityChange(ctx);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "PERSIST_SESSION_RECORD" }),
      expect.any(Function),
    );
  });

  it("prepares stopped snapshots for page exit through the recovery queue", async () => {
    const ctx = runningContextWithEntries();
    const { persistQueuedPageExitRecord } =
      await import("../src/content/page-exit-persist");

    persistStoppedSnapshotForPageExit(ctx);

    expect(persistQueuedPageExitRecord).toHaveBeenCalledWith(
      expect.objectContaining({ status: "stopped" }),
      expect.objectContaining({
        queueRecord: expect.any(Function),
        persistRecordInBackground: expect.any(Function),
      }),
    );

    const invalidated = runningContextWithEntries();
    invalidated.extensionContextInvalidated = true;
    (persistQueuedPageExitRecord as ReturnType<typeof vi.fn>).mockClear();
    persistStoppedSnapshotForPageExit(invalidated);
    expect(persistQueuedPageExitRecord).not.toHaveBeenCalled();
  });

  it("applies background persist success to the matching running session", () => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    defineChromeRuntimeMock((_message, callback) => {
      callback({ ok: true, updatedAt: "2026-03-10T09:00:11.000Z" });
    });

    const ctx = runningContextWithEntries();
    ctx.state.sessionId = "running_1";
    const record = { ...entryRecord("running_1", "running") };

    persistSessionRecordInBackground(ctx, record);

    expect(ctx.state.lastPersistedAt).toBe("2026-03-10T09:00:11.000Z");
  });

  it("reports background persist failures instead of crashing", () => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    const runtime = {
      sendMessage: (
        _message: unknown,
        callback: (response?: unknown) => void,
      ) => {
        (runtime as { lastError?: { message: string } }).lastError = {
          message: " 끊김 ",
        };
        callback(undefined);
      },
    };
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: { runtime },
    });

    const ctx = runningContextWithEntries();
    const record = entryRecord("running_2", "running");

    expect(() => persistSessionRecordInBackground(ctx, record)).not.toThrow();
    expect(ctx.panelNotice).toBe("백그라운드 세션 저장 요청이 실패했습니다.");
  });

  it("skips background work for invalidated contexts", () => {
    const sendMessage = vi.fn();
    defineChromeRuntimeMock(sendMessage);
    const ctx = runningContextWithEntries();
    ctx.extensionContextInvalidated = true;

    persistSessionRecordInBackground(ctx, entryRecord("x", "running"));
    queueExitPersistRecordInBackground(ctx, entryRecord("x", "running"));

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("warns when queued exit records cannot be handed to the background", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const runtime = {
        sendMessage: (
          _message: unknown,
          callback: (response?: unknown) => void,
        ) => {
          (runtime as { lastError?: { message: string } }).lastError = {
            message: "거부됨",
          };
          callback(undefined);
        },
      };
      Object.defineProperty(globalThis, "chrome", {
        configurable: true,
        value: { runtime },
      });

      const ctx = runningContextWithEntries();
      queueExitPersistRecordInBackground(ctx, entryRecord("q_1", "stopped"));

      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("hands queued records to the background silently on success", () => {
    const sendMessage = vi.fn(
      (_message: unknown, callback: (response?: unknown) => void) => {
        callback({ ok: true });
      },
    );
    defineChromeRuntimeMock(sendMessage);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const ctx = runningContextWithEntries();
      queueExitPersistRecordInBackground(ctx, entryRecord("q_ok", "stopped"));

      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "QUEUE_EXIT_PERSIST_RECORD" }),
        expect.any(Function),
      );
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("retries once then records page-exit diagnostics on repeated failure", async () => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    let calls = 0;
    defineChromeRuntimeMock((_message, callback) => {
      calls += 1;
      callback({ ok: false, error: "영속화 실패" });
    });
    const { recordPageExitPersistAttempt } =
      await import("../src/storage/persist-recovery");

    const ctx = runningContextWithEntries();
    persistSessionRecordInBackground(
      ctx,
      entryRecord("running_retry", "running"),
      0,
      true,
    );

    expect(calls).toBe(2);
    expect(recordPageExitPersistAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ id: "running_retry" }),
      expect.anything(),
    );
    expect(ctx.panelNotice).toBe("영속화 실패");
  });

  it("deletes persisted sessions and throws on background errors", async () => {
    const ctx = createRuntimeCoreContext();

    await deletePersistedSession(ctx, "gone_1");
    expect(sendRuntimeMessage).toHaveBeenCalledWith({
      type: "DELETE_SESSION_RECORD",
      sessionId: "gone_1",
    });

    sendRuntimeMessage.mockResolvedValueOnce({
      ok: false,
      error: "삭제 실패",
    } as BackgroundCommandResponse);
    await expect(deletePersistedSession(ctx, "gone_1")).rejects.toThrow(
      "삭제 실패",
    );
  });
});
