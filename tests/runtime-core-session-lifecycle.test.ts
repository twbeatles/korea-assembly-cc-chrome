import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionRecord } from "../src/core/subtitle-models";

const page = vi.hoisted(() => ({ capture: true }));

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
  "../src/content/app/runtime/orchestrator/runtime-core/ownership",
  () => ({
    claimCaptureOwnershipForStart: vi.fn(),
    releaseCaptureOwnershipForStop: vi.fn(),
    startCaptureOwnershipHeartbeat: vi.fn(),
  }),
);
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/observer-bridge",
  () => ({
    injectObserverScript: vi.fn(),
    dispatchObserverConfig: vi.fn(),
    ensureSubtitleLayerActive: vi.fn(),
  }),
);
vi.mock("../src/content/app/runtime/orchestrator/runtime-core/polling", () => ({
  startLocalPolling: vi.fn(),
  startTopFrameFallback: vi.fn(),
  scheduleTopFrameFallbackTick: vi.fn(),
  runTopFrameFallbackTick: vi.fn(),
}));
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/panel-status",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    syncUserInterfaces: vi.fn(),
  }),
);
vi.mock(
  "../src/content/app/runtime/orchestrator/helpers",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    isCapturePage: () => page.capture,
  }),
);

import { rememberFailedStoppedSession } from "../src/content/failed-stopped-session";
import { createRuntimeCoreContext } from "../src/content/app/runtime/orchestrator/runtime-core/context";
import { persistSessionRecord } from "../src/content/app/runtime/orchestrator/runtime-core/persistence";
import { claimCaptureOwnershipForStart } from "../src/content/app/runtime/orchestrator/runtime-core/ownership";
import { ensureSubtitleLayerActive } from "../src/content/app/runtime/orchestrator/runtime-core/observer-bridge";
import {
  clearSessionAndResetUnlocked,
  ensureCurrentRunningSessionPreservedBeforeReset,
  ensureFailedStoppedSessionResolved,
  performUrlReconcile,
  resetRuntimeState,
  rollOverRunningSessionSegment,
  startCapturePipelineForCurrentPage,
  startCaptureUnlocked,
  stopCapturePipelineForCurrentPage,
  stopCaptureUnlocked,
} from "../src/content/app/runtime/orchestrator/runtime-core/session-lifecycle";

function entryRecord(id: string): SessionRecord {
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
    status: "stopped",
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

function confirmMock(value: boolean) {
  return vi.spyOn(window, "confirm").mockReturnValue(value);
}

beforeEach(() => {
  page.capture = true;
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.sessionStorage?.clear();
});

describe("runtime-core session lifecycle", () => {
  it("resets runtime state to a fresh capture", () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    ctx.topFallbackMissStreak = 9;
    ctx.segmentRolloverInFlight = true;

    resetRuntimeState(ctx);

    expect(ctx.state.status).toBe("idle");
    expect(ctx.topFallbackMissStreak).toBe(0);
    expect(ctx.segmentRolloverInFlight).toBe(false);
    expect(ctx.queuedSegmentRolloverEvents).toEqual([]);
  });

  it("stops the capture pipeline for pages without support", () => {
    const ctx = createRuntimeCoreContext();
    ctx.capturePipelineStarted = true;
    const stopped: string[] = [];
    window.addEventListener("assembly-subtitle-observer:stop", () => {
      stopped.push("stop");
    });

    stopCapturePipelineForCurrentPage(ctx);

    expect(ctx.capturePipelineStarted).toBe(false);
    expect(stopped).toEqual(["stop"]);
  });

  it("refuses to start capture outside supported pages", async () => {
    page.capture = false;
    const ctx = createRuntimeCoreContext();

    await startCaptureUnlocked(ctx);

    expect(ctx.state.status).not.toBe("running");
    expect(ctx.panelNotice).toContain("플레이어 페이지에서만");
  });

  it("ignores duplicate starts while already running", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";

    await startCaptureUnlocked(ctx);

    expect(ctx.panelNotice).toContain("이미 실행 중");
    expect(persistSessionRecord).not.toHaveBeenCalled();
  });

  it("starts capture end to end on a supported page", async () => {
    const ctx = createRuntimeCoreContext();
    document.title = "국회 본회의";
    vi.mocked(claimCaptureOwnershipForStart).mockResolvedValueOnce(false);
    vi.mocked(ensureSubtitleLayerActive).mockResolvedValueOnce(true);

    await startCaptureUnlocked(ctx);

    expect(ctx.state.status).toBe("running");
    expect(ctx.state.committeeName).toBe("국회 본회의");
    expect(ctx.panelNotice).toContain("자막 수집을 시작했습니다");
  });

  it("warns when another tab is already capturing", async () => {
    const ctx = createRuntimeCoreContext();
    vi.mocked(claimCaptureOwnershipForStart).mockResolvedValueOnce(true);
    vi.mocked(ensureSubtitleLayerActive).mockResolvedValueOnce(true);

    await startCaptureUnlocked(ctx);

    expect(ctx.panelNotice).toContain("다른 탭에서도 수집 중");
  });

  it("resolves empty failure guards without touching storage", async () => {
    const ctx = createRuntimeCoreContext();

    const proceed = await ensureFailedStoppedSessionResolved(ctx, "start");

    expect(proceed).toBe(true);
    expect(persistSessionRecord).not.toHaveBeenCalled();
  });

  it("retries failed stopped sessions before destructive actions", async () => {
    const ctx = createRuntimeCoreContext();
    const record = entryRecord("failed_retry");
    ctx.failedStoppedSessionGuard = rememberFailedStoppedSession(
      record,
      new Error("offline"),
    );
    vi.mocked(persistSessionRecord).mockResolvedValueOnce({
      ...record,
      updatedAt: "2026-03-10T09:00:09.000Z",
    });

    const proceed = await ensureFailedStoppedSessionResolved(ctx, "start");

    expect(proceed).toBe(true);
    expect(persistSessionRecord).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ id: "failed_retry" }),
    );
  });

  it("blocks destructive actions until failed sessions are answered", async () => {
    const ctx = createRuntimeCoreContext();
    const record = entryRecord("failed_keep");
    ctx.failedStoppedSessionGuard = rememberFailedStoppedSession(
      record,
      new Error("offline"),
    );
    vi.mocked(persistSessionRecord).mockRejectedValueOnce(new Error("offline"));
    const confirm = confirmMock(false);

    const proceed = await ensureFailedStoppedSessionResolved(ctx, "clear");
    confirm.mockRestore();

    expect(proceed).toBe(false);
  });

  it("preserves running content before reset and deletes empty sessions", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    ctx.state.sessionId = "empty_running";

    const preserved =
      await ensureCurrentRunningSessionPreservedBeforeReset(ctx);

    expect(preserved).toBe(true);
    const { deletePersistedSession } =
      await import("../src/content/app/runtime/orchestrator/runtime-core/persistence");
    expect(deletePersistedSession).toHaveBeenCalledWith(ctx, "empty_running");
  });

  it("clears the session only after confirmation", async () => {
    const denied = createRuntimeCoreContext();
    const confirm = confirmMock(false);

    await clearSessionAndResetUnlocked(denied);
    confirm.mockRestore();

    expect(denied.state.status).toBe("idle");

    const ctx = createRuntimeCoreContext();
    const confirmAllow = confirmMock(true);
    await clearSessionAndResetUnlocked(ctx);
    confirmAllow.mockRestore();

    expect(ctx.panelNotice).toContain("화면을 비우고");
  });

  it("stops capture by finalizing and persisting the stopped record", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    ctx.state.sessionId = "running_stop";
    ctx.state.entries = [
      {
        id: "entry_stop",
        text: "마지막 자막",
        timestamp: "2026-03-10T09:00:00.000Z",
        startTime: "2026-03-10T09:00:00.000Z",
        endTime: "2026-03-10T09:00:02.000Z",
      },
    ];
    const { persistStoppedSession } =
      await import("../src/content/app/runtime/orchestrator/runtime-core/persistence");

    await stopCaptureUnlocked(ctx);

    expect(ctx.state.status).toBe("stopped");
    expect(persistStoppedSession).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ status: "stopped" }),
    );
    expect(ctx.panelNotice).toBe("자막 수집을 종료했습니다.");
  });

  it("drains queued rollover events on stop without a new rollover", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    ctx.queuedSegmentRolloverEvents = [
      {
        source: "test",
        kind: "subtitle:update",
        timestamp: Date.now(),
        sourceUrl: window.location.href,
        raw: "대기 문장",
      },
    ];

    await stopCaptureUnlocked(ctx);

    expect(ctx.queuedSegmentRolloverEvents).toHaveLength(0);
    expect(ctx.drainingEventsForStop).toBe(false);
  });

  it("ignores reconcile when nothing changed", async () => {
    const ctx = createRuntimeCoreContext();
    const currentUrl = window.location.href;
    ctx.urlReconcileController = (
      await import("../src/content/runtime/url-reconcile")
    ).createUrlReconcileController(currentUrl);

    await performUrlReconcile(ctx, currentUrl);

    expect(persistSessionRecord).not.toHaveBeenCalled();
  });

  it("resets idle state on navigation to a new URL", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "idle";
    const { createUrlReconcileController } =
      await import("../src/content/runtime/url-reconcile");
    ctx.urlReconcileController = createUrlReconcileController(
      "https://old.example/",
    );

    await performUrlReconcile(
      ctx,
      "https://assembly.webcast.go.kr/main/player.asp",
    );

    expect(ctx.state.status).toBe("idle");
  });

  it("rolls running sessions over to a fresh segment", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    ctx.state.sessionId = "seg_1";
    ctx.state.entries = [
      {
        id: "entry_seg",
        text: "분할 자막",
        timestamp: "2026-03-10T09:00:00.000Z",
        startTime: "2026-03-10T09:00:00.000Z",
        endTime: "2026-03-10T09:00:02.000Z",
      },
    ];

    await rollOverRunningSessionSegment(ctx, "entry_limit", Date.now(), 0);

    expect(persistSessionRecord).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ status: "saved" }),
    );
    expect(ctx.segmentRolloverInFlight).toBe(false);
    expect(ctx.state.segmentNumber).toBe(2);
  });

  it("skips rollover when the session has no committed entries", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";

    await rollOverRunningSessionSegment(ctx, "entry_limit");

    expect(persistSessionRecord).not.toHaveBeenCalled();
    expect(ctx.segmentRolloverInFlight).toBe(false);
  });

  it("starts the pipeline and defers autostart through the lifecycle lock", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.settings.autoStartEnabled = false;

    await startCapturePipelineForCurrentPage(ctx);

    expect(ctx.capturePipelineStarted).toBe(true);
    const { startLocalPolling } =
      await import("../src/content/app/runtime/orchestrator/runtime-core/polling");
    expect(startLocalPolling).toHaveBeenCalledWith(ctx);
  });

  it("defers autostart until the lifecycle lock runs it", async () => {
    window.sessionStorage?.clear();
    const ctx = createRuntimeCoreContext();
    ctx.settings.autoStartEnabled = true;
    document.title = "국회 본회의";
    vi.mocked(ensureSubtitleLayerActive).mockResolvedValueOnce(true);

    await startCapturePipelineForCurrentPage(ctx);

    await vi.waitFor(() => {
      expect(ctx.panelNotice).toContain("자막 수집을 시작했습니다");
    });
    expect(ctx.state.status).toBe("running");
  });

  it("stops running sessions before navigating away", async () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    ctx.state.entries = [
      {
        id: "entry_nav",
        text: "이동 전 자막",
        timestamp: "2026-03-10T09:00:00.000Z",
        startTime: "2026-03-10T09:00:00.000Z",
        endTime: "2026-03-10T09:00:02.000Z",
      },
    ];
    ctx.settings.autoStartEnabled = false;
    const { createUrlReconcileController } =
      await import("../src/content/runtime/url-reconcile");
    ctx.urlReconcileController = createUrlReconcileController(
      "https://old.example/",
    );
    const { persistStoppedSession } =
      await import("../src/content/app/runtime/orchestrator/runtime-core/persistence");

    await performUrlReconcile(
      ctx,
      "https://assembly.webcast.go.kr/main/player.asp",
    );

    expect(persistStoppedSession).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ status: "stopped" }),
    );
    expect(ctx.state.status).not.toBe("running");
  });
});
