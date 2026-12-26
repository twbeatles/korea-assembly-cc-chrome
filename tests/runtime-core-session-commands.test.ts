import { afterEach, describe, expect, it, vi } from "vitest";

const sendRuntimeMessage = vi.hoisted(() => vi.fn());
const copyTextToClipboard = vi.hoisted(() => vi.fn());

vi.mock("../src/shared/chrome-api", () => ({
  sendRuntimeMessage,
}));
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/persistence",
  () => ({
    persistSessionRecord: vi.fn(
      async (_ctx: unknown, record: unknown) => record,
    ),
    persistStoppedSession: vi.fn(),
    scheduleRunningPersist: vi.fn(),
    persistSessionRecordInBackground: vi.fn(),
    queueExitPersistRecordInBackground: vi.fn(),
    persistRunningSnapshotForVisibilityChange: vi.fn(),
    persistStoppedSnapshotForPageExit: vi.fn(),
    deletePersistedSession: vi.fn(),
  }),
);
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/observer-bridge",
  () => ({
    dispatchObserverConfig: vi.fn(),
  }),
);
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/session-lifecycle",
  () => ({
    resetRuntimeState: vi.fn(),
  }),
);
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/panel-status",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    syncUserInterfaces: vi.fn(),
  }),
);
vi.mock("../src/shared/copy-utils", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  copyTextToClipboard,
}));

import { createRuntimeCoreContext } from "../src/content/app/runtime/orchestrator/runtime-core/context";
import { scheduleRunningPersist } from "../src/content/app/runtime/orchestrator/runtime-core/persistence";
import {
  copyRecentSessionLines,
  exportCurrentSessionUnlocked,
  highlightLatestCommittedEntry,
  maybeEmitSegmentCapacityWarning,
  openDiagnosticsPage,
  openHistoryPage,
  openLastStoppedHistoryPage,
  openOptionsPage,
  saveAndStartNewSession,
  saveCurrentSessionSnapshot,
  saveCurrentSessionSnapshotUnlocked,
} from "../src/content/app/runtime/orchestrator/runtime-core/session-commands";
import type { BackgroundCommandResponse } from "../src/shared/message-types";

function entry(id: string, text: string, highlighted = false) {
  return {
    id,
    text,
    timestamp: "2026-03-10T09:00:00.000Z",
    startTime: "2026-03-10T09:00:00.000Z",
    endTime: "2026-03-10T09:00:02.000Z",
    highlighted,
  };
}

function okResponse(extra: object = {}): BackgroundCommandResponse {
  return { ok: true, ...extra } as BackgroundCommandResponse;
}

beforeEach(() => {
  sendRuntimeMessage.mockReset();
  sendRuntimeMessage.mockResolvedValue(okResponse());
  copyTextToClipboard.mockReset();
  copyTextToClipboard.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("runtime-core session commands", () => {
  it("refuses to save when no visible output exists", async () => {
    const ctx = createRuntimeCoreContext();
    const { persistSessionRecord } =
      await import("../src/content/app/runtime/orchestrator/runtime-core/persistence");

    const result = await saveCurrentSessionSnapshot(ctx);

    expect(result).toEqual({
      saved: false,
      message: "저장할 자막이 아직 없습니다.",
    });
    expect(persistSessionRecord).not.toHaveBeenCalled();
  });

  it("saves visible entries and applies persist success", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "stopped";
    ctx.state.entries = [entry("entry_1", "저장할 문장")];

    const result = await saveCurrentSessionSnapshotUnlocked(ctx);

    expect(result.saved).toBe(true);
    expect(result.message).toBe("현재까지 모든 내용을 저장했습니다.");
    expect(ctx.panelNotice).toBe("현재까지 모든 내용을 저장했습니다.");
  });

  it("remembers the failure guard when a stopped save fails", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "stopped";
    ctx.state.entries = [entry("entry_1", "저장할 문장")];
    const { persistSessionRecord } =
      await import("../src/content/app/runtime/orchestrator/runtime-core/persistence");
    vi.mocked(persistSessionRecord).mockRejectedValueOnce(new Error("offline"));

    await expect(saveCurrentSessionSnapshotUnlocked(ctx)).rejects.toThrow(
      "offline",
    );
    expect(ctx.failedStoppedSessionGuard.record?.entries).toHaveLength(1);
  });

  it("starts a new session only while running", async () => {
    const idle = createRuntimeCoreContext();

    await saveAndStartNewSession(idle);

    expect(idle.panelNotice).toContain("수집 중일 때만");
  });

  it("saves and rolls into a fresh running session", async () => {
    const ctx = createRuntimeCoreContext();
    document.title = "국회 본회의";
    ctx.state.status = "running";
    ctx.state.entries = [entry("entry_1", "중간 저장 문장")];
    const previousSessionId = ctx.state.sessionId;

    await saveAndStartNewSession(ctx);

    expect(ctx.state.sessionId).not.toBe(previousSessionId);
    expect(ctx.state.lineageId).toBe(ctx.state.sessionId);
    expect(ctx.state.entries).toHaveLength(0);
    expect(ctx.state.status).toBe("running");
    expect(ctx.panelNotice).toContain("새 세션으로 계속 수집");
  });

  it("does not start a new session while an automatic split is saving", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    ctx.state.entries = [entry("entry_1", "분할 저장 중인 문장")];
    ctx.segmentRolloverInFlight = true;
    const sessionId = ctx.state.sessionId;

    await saveAndStartNewSession(ctx);

    expect(ctx.state.sessionId).toBe(sessionId);
    expect(ctx.segmentRolloverInFlight).toBe(true);
    expect(ctx.panelNotice).toContain("자동 분할 저장이 진행 중");
  });

  it("warns once as capacity approaches the segment limit", () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    ctx.settings.segmentPreset = "custom";
    ctx.settings.maxEntriesPerSegment = 10;
    ctx.state.entries = Array.from({ length: 9 }, (_, index) =>
      entry(`entry_${index}`, `문장 ${index}`),
    );

    maybeEmitSegmentCapacityWarning(ctx);
    const firstNotice = ctx.panelNotice;
    expect(firstNotice).toContain("분할 기준에 가까워지고 있습니다");

    maybeEmitSegmentCapacityWarning(ctx);
    expect(ctx.panelNotice).toBe(firstNotice);
    expect(ctx.lastSegmentCapacityWarningReason).toBe("entry_limit");
  });

  it("stays quiet far below capacity", () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    ctx.state.entries = [entry("entry_1", "문장")];

    maybeEmitSegmentCapacityWarning(ctx);

    expect(ctx.lastSegmentCapacityWarningReason).toBeNull();
  });

  it("highlights the latest entry and persists while running", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    ctx.state.entries = [
      entry("entry_1", "강조 문장"),
      entry("entry_2", "최신 문장"),
    ];

    await highlightLatestCommittedEntry(ctx);

    expect(
      ctx.state.entries.find((item) => item.id === "entry_2")?.highlighted,
    ).toBe(true);
    expect(scheduleRunningPersist).toHaveBeenCalledWith(ctx);
    expect(ctx.panelNotice).toBe("최신 확정 자막을 중요 표시했습니다.");
  });

  it("reports when there is nothing to highlight", async () => {
    const ctx = createRuntimeCoreContext();

    await highlightLatestCommittedEntry(ctx);

    expect(ctx.panelNotice).toBe("중요 표시할 확정 자막이 아직 없습니다.");
  });

  it("persists highlighted entries for stopped sessions", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "stopped";
    ctx.state.entries = [entry("entry_1", "강조 문장")];
    const { persistSessionRecord } =
      await import("../src/content/app/runtime/orchestrator/runtime-core/persistence");

    await highlightLatestCommittedEntry(ctx);

    expect(persistSessionRecord).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ status: "stopped" }),
    );
  });

  it("refuses export without entries", async () => {
    const ctx = createRuntimeCoreContext();

    await exportCurrentSessionUnlocked(ctx, "txt");

    expect(ctx.panelNotice).toBe("먼저 자막을 모은 뒤 파일로 저장하세요.");
    expect(sendRuntimeMessage).not.toHaveBeenCalled();
  });

  it("persists then downloads the exported session", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "stopped";
    ctx.state.entries = [entry("entry_1", "내보낼 문장")];

    await exportCurrentSessionUnlocked(ctx, "srt");

    expect(sendRuntimeMessage).toHaveBeenCalledWith({
      type: "DOWNLOAD_SESSION_EXPORT",
      sessionId: ctx.state.sessionId,
      format: "srt",
      filenamePattern: ctx.settings.filenamePattern,
      txtExportTimestampsEnabled: false,
      txtExportSpeakerEnabled: false,
      txtExportEntryNotesEnabled: false,
    });
    expect(ctx.panelNotice).toBe("SRT 파일 저장 창을 열었습니다.");
  });

  it("throws a mapped error when the download request fails", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "stopped";
    ctx.state.entries = [entry("entry_1", "내보낼 문장")];
    sendRuntimeMessage.mockResolvedValueOnce({
      ok: false,
      error: "내보내기 실패",
    } as BackgroundCommandResponse);

    await expect(exportCurrentSessionUnlocked(ctx, "txt")).rejects.toThrow(
      "내보내기 실패",
    );
  });

  it("copies recent lines through the clipboard", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "stopped";
    ctx.state.entries = [
      entry("entry_1", "첫 문장"),
      entry("entry_2", "둘째 문장"),
    ];

    await copyRecentSessionLines(ctx);

    expect(copyTextToClipboard).toHaveBeenCalledWith(
      expect.stringContaining("첫 문장"),
    );
    expect(ctx.panelNotice).toContain("줄을 복사했습니다");
  });

  it("reports when there is nothing to copy", async () => {
    const ctx = createRuntimeCoreContext();

    await copyRecentSessionLines(ctx);

    expect(ctx.panelNotice).toBe("복사할 자막이 아직 없습니다.");
    expect(copyTextToClipboard).not.toHaveBeenCalled();
  });

  it("opens history, options, and diagnostics pages", async () => {
    const ctx = createRuntimeCoreContext();

    await openHistoryPage(ctx);
    expect(ctx.panelNotice).toBe("저장된 기록 화면을 열었습니다.");

    await openOptionsPage(ctx);
    expect(ctx.panelNotice).toBe("환경 설정 화면을 열었습니다.");

    await openDiagnosticsPage(ctx);
    expect(ctx.panelNotice).toBe("상태 확인 화면을 열었습니다.");

    expect(sendRuntimeMessage).toHaveBeenCalledTimes(3);
  });

  it("opens the last stopped meeting with its lineage and segment", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.lastStoppedHistoryTarget = {
      lineageId: "lineage_stop",
      sessionId: "session_stop_seg2",
    };

    await openLastStoppedHistoryPage(ctx);

    expect(sendRuntimeMessage).toHaveBeenCalledWith({
      type: "OPEN_HISTORY_PAGE",
      lineageId: "lineage_stop",
      sessionId: "session_stop_seg2",
    });
    expect(ctx.panelNotice).toBe("종료한 회의 기록을 열었습니다.");
  });

  it("does not open a meeting page when no stopped session was saved", async () => {
    const ctx = createRuntimeCoreContext();

    await openLastStoppedHistoryPage(ctx);

    expect(sendRuntimeMessage).not.toHaveBeenCalled();
    expect(ctx.panelNotice).toBe("수집 종료 후 저장된 회의가 없습니다.");
  });

  it("throws when opening a page fails in the background", async () => {
    const ctx = createRuntimeCoreContext();
    sendRuntimeMessage.mockResolvedValueOnce({
      ok: false,
      error: "열기 실패",
    } as BackgroundCommandResponse);

    await expect(openHistoryPage(ctx)).rejects.toThrow("열기 실패");
  });
});
