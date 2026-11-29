import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const page = vi.hoisted(() => ({ capture: true }));

vi.mock("../src/shared/chrome-api", () => ({
  sendRuntimeMessage: vi.fn(async () => ({ ok: true })),
}));
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/observer-bridge",
  () => ({
    dispatchObserverConfig: vi.fn(),
    requestSubtitleLayerActivation: vi.fn(),
  }),
);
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

import { createRuntimeCoreContext } from "../src/content/app/runtime/orchestrator/runtime-core/context";
import {
  bindVisibilityPollingAdjust,
  getEffectivePollingIntervalMs,
  refreshPollingAfterVisibilityChange,
  runTopFrameFallbackTick,
  scheduleTopFrameFallbackTick,
  startLocalPolling,
  startTopFrameFallback,
} from "../src/content/app/runtime/orchestrator/runtime-core/polling";
import {
  dispatchObserverConfig,
  requestSubtitleLayerActivation,
} from "../src/content/app/runtime/orchestrator/runtime-core/observer-bridge";

beforeEach(() => {
  page.capture = true;
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function runningContext() {
  const ctx = createRuntimeCoreContext();
  const time = new Date().toISOString();
  ctx.state.status = "running";
  ctx.state.startedAt = time;
  ctx.state.createdAt = time;
  return ctx;
}

describe("runtime-core polling", () => {
  it("derives the polling interval from settings and visibility", () => {
    const ctx = createRuntimeCoreContext();

    expect(getEffectivePollingIntervalMs(ctx)).toBeGreaterThan(0);
  });

  it("skips local polling outside supported pages", () => {
    page.capture = false;
    const ctx = runningContext();

    startLocalPolling(ctx);

    expect(ctx.localPollingTimer).toBeNull();
  });

  it("polls the local document for fresh subtitle text", () => {
    vi.useFakeTimers();
    try {
      const ctx = runningContext();
      document.body.innerHTML =
        '<div id="viewSubtit"><span class="smi_word">실시간 자막</span></div>';
      ctx.state.currentSelector = "#viewSubtit .smi_word";

      startLocalPolling(ctx);
      expect(ctx.localPollingTimer).not.toBeNull();
      vi.advanceTimersByTime(5000);

      expect(ctx.state.lastObservedRaw).toContain("실시간 자막");
    } finally {
      vi.useRealTimers();
    }
  });

  it("emits a reset when previously seen subtitle text disappears", () => {
    vi.useFakeTimers();
    try {
      const ctx = runningContext();
      document.body.innerHTML =
        '<div id="viewSubtit"><span class="smi_word">사라질 자막</span></div>';
      ctx.state.currentSelector = "#viewSubtit .smi_word";

      startLocalPolling(ctx);
      vi.advanceTimersByTime(1000);
      expect(ctx.localHadProbeText).toBe(true);

      document.body.innerHTML = "";
      vi.advanceTimersByTime(1000);

      expect(ctx.localHadProbeText).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reschedules the top fallback tick while not running", () => {
    vi.useFakeTimers();
    try {
      const ctx = createRuntimeCoreContext();
      ctx.topFallbackMissStreak = 4;

      runTopFrameFallbackTick(ctx);

      expect(ctx.topFallbackMissStreak).toBe(0);
      expect(ctx.topFallbackTimer).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts top fallback misses while running without fresh events", () => {
    vi.useFakeTimers();
    try {
      const ctx = runningContext();
      ctx.state.lastObserverEventAt = Date.now() - 100_000;
      ctx.state.currentSelector = "#viewSubtit .smi_word";
      document.body.innerHTML = "";

      runTopFrameFallbackTick(ctx);

      expect(ctx.topFallbackMissStreak).toBe(1);
      expect(requestSubtitleLayerActivation).toHaveBeenCalledWith(ctx);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts the top fallback loop on supported pages", () => {
    vi.useFakeTimers();
    try {
      const ctx = runningContext();
      ctx.topFallbackMissStreak = 5;

      startTopFrameFallback(ctx);

      expect(ctx.topFallbackMissStreak).toBe(0);
      expect(ctx.topFallbackTimer).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes polling on visibility change while capturing", () => {
    const ctx = runningContext();

    refreshPollingAfterVisibilityChange(ctx);

    expect(ctx.localPollingTimer).not.toBeNull();
    expect(dispatchObserverConfig).toHaveBeenCalledWith(ctx);
    expect(ctx.topFallbackTimer).not.toBeNull();
  });

  it("rebinds polling when the document visibility changes", () => {
    const ctx = runningContext();

    bindVisibilityPollingAdjust(ctx);
    document.dispatchEvent(new Event("visibilitychange"));

    expect(ctx.localPollingTimer).not.toBeNull();
    expect(ctx.topFallbackTimer).not.toBeNull();
  });

  it("ignores visibility refreshes for invalidated contexts", () => {
    const ctx = runningContext();
    ctx.extensionContextInvalidated = true;

    refreshPollingAfterVisibilityChange(ctx);

    expect(ctx.localPollingTimer).toBeNull();
    expect(ctx.topFallbackTimer).toBeNull();
  });

  it("skips scheduling for invalidated contexts", () => {
    const ctx = runningContext();
    ctx.extensionContextInvalidated = true;

    scheduleTopFrameFallbackTick(ctx, 100);
    startTopFrameFallback(ctx);

    expect(ctx.topFallbackTimer).toBeNull();
  });
});
