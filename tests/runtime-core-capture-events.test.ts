import { afterEach, describe, expect, it, vi } from "vitest";

import type { ObserverBridgeEvent } from "../src/shared/message-types";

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
  "../src/content/app/runtime/orchestrator/runtime-core/panel-status",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    syncUserInterfaces: vi.fn(),
  }),
);

import { createRuntimeCoreContext } from "../src/content/app/runtime/orchestrator/runtime-core/context";
import {
  applyPreviewStateOnly,
  applyStructuredRowsEvent,
  clearStructuredRuntimeState,
  flushQueuedSegmentRolloverEvent,
  forwardToTop,
  handleTopFrameEvent,
  queueSegmentRolloverEvent,
  scheduleDeferredSubtitleReset,
} from "../src/content/app/runtime/orchestrator/runtime-core/capture-events";
import { scheduleRunningPersist } from "../src/content/app/runtime/orchestrator/runtime-core/persistence";

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

function runningContext() {
  const ctx = createRuntimeCoreContext();
  const time = new Date().toISOString();
  ctx.state.status = "running";
  ctx.state.startedAt = time;
  ctx.state.createdAt = time;
  return ctx;
}

function updateEvent(
  text: string,
  rows?: ObserverBridgeEvent["rows"],
): ObserverBridgeEvent {
  return {
    source: "test",
    kind: "subtitle:update",
    timestamp: Date.now(),
    sourceUrl: window.location.href,
    raw: text,
    selector: "#viewSubtit .smi_word",
    rows,
  };
}

function stableRow(text: string, key = "row_stable") {
  return {
    nodeKey: key,
    text,
    speakerColor: "",
    speakerChannel: "unknown" as const,
    unstableKey: false,
    nodeKeySource: "class" as const,
  };
}

describe("runtime-core capture events", () => {
  it("tracks preview text without committing it", () => {
    const ctx = runningContext();

    expect(applyPreviewStateOnly(ctx, "속보", 1000)).toBe(true);
    expect(applyPreviewStateOnly(ctx, "속보", 1000)).toBe(false);
    expect(ctx.state.previewText).toBe("속보");
    expect(ctx.state.entries).toHaveLength(0);
  });

  it("commits stable structured rows to entries", () => {
    const ctx = runningContext();

    const result = applyStructuredRowsEvent(
      ctx,
      [stableRow("첫 문장입니다")],
      "첫 문장입니다",
      Date.now(),
      "#viewSubtit .smi_word",
    );

    expect(result.committed).toBe(true);
    expect(ctx.state.entries.map((entry) => entry.text)).toEqual([
      "첫 문장입니다",
    ]);
  });

  it("refreshes health metadata without touching entries", () => {
    const ctx = runningContext();
    document.title = "국회 본회의";

    handleTopFrameEvent(ctx, {
      source: "test",
      kind: "subtitle:health",
      timestamp: Date.now(),
      sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
      observerActive: true,
    });

    expect(ctx.state.observerActive).toBe(true);
    expect(ctx.state.sourceUrl).toBe(
      "https://assembly.webcast.go.kr/main/player.asp",
    );
    expect(ctx.state.committeeName).toBe("국회 본회의");
    expect(ctx.state.entries).toHaveLength(0);
  });

  it("ignores capture events while not running", () => {
    const ctx = createRuntimeCoreContext();

    handleTopFrameEvent(ctx, updateEvent("무시됨", [stableRow("무시됨")]));

    expect(ctx.state.entries).toHaveLength(0);
  });

  it("defers screen resets past the grace period while running", () => {
    vi.useFakeTimers();
    const ctx = runningContext();
    ctx.state.previewText = "잔상";

    handleTopFrameEvent(ctx, {
      source: "test",
      kind: "subtitle:reset",
      timestamp: Date.now(),
      sourceUrl: window.location.href,
    });

    expect(ctx.pendingResetTimer).not.toBeNull();
    vi.advanceTimersByTime(5000);
    expect(ctx.pendingResetTimer).toBeNull();
    expect(ctx.latestPersistabilityState).toBe("idle");
  });

  it("commits confirmed fallback text and persists on structured rows", () => {
    vi.useFakeTimers();
    const ctx = runningContext();

    handleTopFrameEvent(
      ctx,
      updateEvent("첫 문장입니다", [stableRow("첫 문장입니다")]),
    );

    expect(ctx.state.entries).toHaveLength(1);
    expect(ctx.latestPersistabilityState).toBe("persistable");
    expect(scheduleRunningPersist).toHaveBeenCalledWith(
      ctx,
      "commit",
      expect.any(Number),
    );
  });

  it("rolls over to a new segment once capacity is reached", () => {
    vi.useFakeTimers();
    const ctx = runningContext();
    ctx.settings.segmentPreset = "custom";
    ctx.settings.maxEntriesPerSegment = 1;

    handleTopFrameEvent(
      ctx,
      updateEvent("첫 문장입니다", [stableRow("첫 문장입니다", "row_1")]),
    );
    handleTopFrameEvent(
      ctx,
      updateEvent("둘째 문장입니다", [stableRow("둘째 문장입니다", "row_2")]),
    );

    expect(ctx.segmentRolloverInFlight).toBe(true);
    expect(ctx.panelNotice).toContain("다음 구간으로 전환");
  });

  it("materializes stable fallback text after repeated observation", () => {
    vi.useFakeTimers();
    const ctx = runningContext();

    handleTopFrameEvent(ctx, updateEvent("자막 후보 문장입니다"));
    expect(ctx.state.entries).toHaveLength(0);
    vi.advanceTimersByTime(500);
    handleTopFrameEvent(ctx, updateEvent("자막 후보 문장입니다"));
    vi.advanceTimersByTime(500);

    expect(ctx.state.entries.map((entry) => entry.text)).toContain(
      "자막 후보 문장입니다",
    );
  });

  it("keeps preview-only text out of committed entries", () => {
    vi.useFakeTimers();
    const ctx = runningContext();

    handleTopFrameEvent(ctx, updateEvent(""));
    handleTopFrameEvent(ctx, updateEvent("잠깐 보이는 문장"));

    expect(ctx.state.entries).toHaveLength(0);
    expect(ctx.latestPersistabilityState).toBe("preview_only");
  });

  it("bounds the rollover event queue and reports drops", () => {
    const ctx = runningContext();
    const event = updateEvent("대기 이벤트");

    for (let index = 0; index < 2050; index += 1) {
      queueSegmentRolloverEvent(ctx, event);
    }

    expect(ctx.queuedSegmentRolloverEvents.length).toBeLessThanOrEqual(2048);
    expect(ctx.segmentRolloverEventsDroppedTotal).toBeGreaterThan(0);
    expect(ctx.panelNotice).toContain("버퍼에서 비웠습니다");
  });

  it("drains queued events for stop without starting new rollovers", () => {
    const ctx = runningContext();
    ctx.drainingEventsForStop = false;
    queueSegmentRolloverEvent(ctx, updateEvent("대기 문장"));

    flushQueuedSegmentRolloverEvent(ctx);

    expect(ctx.queuedSegmentRolloverEvents).toHaveLength(0);
  });

  it("forwards frame events to the top-frame handler", () => {
    const ctx = runningContext();
    document.title = "정무위원회";

    forwardToTop(ctx, {
      source: "test",
      kind: "subtitle:health",
      timestamp: Date.now(),
      sourceUrl: window.location.href,
      observerActive: true,
    });

    expect(ctx.state.observerActive).toBe(true);
  });

  it("clears structured runtime state for a fresh capture", () => {
    const ctx = runningContext();
    ctx.localLastProbeSignature = "sig";
    ctx.latestRowDiagnostics = {
      stableRowCount: 1,
      unstableRowCount: 0,
      filteredUnconfirmedCount: 0,
      rowKeySources: {},
    };

    clearStructuredRuntimeState(ctx);

    expect(ctx.localLastProbeSignature).toBe("");
    expect(ctx.latestRowDiagnostics.stableRowCount).toBe(0);
  });

  it("schedules deferred resets only while running", () => {
    const idle = createRuntimeCoreContext();
    scheduleDeferredSubtitleReset(idle);
    expect(idle.pendingResetTimer).toBeNull();

    const running = runningContext();
    scheduleDeferredSubtitleReset(running);
    expect(running.pendingResetTimer).not.toBeNull();
    scheduleDeferredSubtitleReset(running);
  });
});
