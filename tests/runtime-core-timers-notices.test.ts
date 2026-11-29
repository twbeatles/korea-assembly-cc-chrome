import { afterEach, describe, expect, it, vi } from "vitest";

import { OBSERVER_STOP_EVENT } from "../src/shared/constants";
import type { ObserverBridgeEvent } from "../src/shared/message-types";
import { resetExtensionContextInvalidationForTests } from "../src/shared/extension-context";

vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/panel-status",
  () => ({
    updateInPagePanel: vi.fn(),
    syncUserInterfaces: vi.fn(),
  }),
);
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/ownership",
  () => ({
    releaseCaptureOwnershipForStop: vi.fn(),
  }),
);

import { createRuntimeCoreContext } from "../src/content/app/runtime/orchestrator/runtime-core/context";
import {
  clearCaptureOwnershipHeartbeat,
  clearFallbackCommitTimer,
  clearFrameForwardNonceRefresh,
  clearLocalPolling,
  clearPendingReset,
  clearRunningPersistTimer,
  clearTopFallbackTimer,
  clearUrlChangePolling,
} from "../src/content/app/runtime/orchestrator/runtime-core/timers";
import {
  logDebug,
  reportRuntimeError,
  setPanelNotice,
  shouldShowPanelNotice,
  shutdownForInvalidatedContext,
} from "../src/content/app/runtime/orchestrator/runtime-core/notices";
import {
  cloneObserverBridgeEventForReplay,
  createObserverBridgeToken,
  deriveCommitteeName,
  isCapturePage,
  resolveDefaultPanelNotice,
} from "../src/content/app/runtime/orchestrator/helpers";
import { NON_CAPTURE_PAGE_NOTICE } from "../src/content/app/runtime/constants";

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  resetExtensionContextInvalidationForTests();
});

function runningContext() {
  const ctx = createRuntimeCoreContext();
  ctx.state.status = "running";
  return ctx;
}

describe("runtime-core timers", () => {
  it("clears each scheduled timer and resets run flags", () => {
    const ctx = createRuntimeCoreContext();
    ctx.localPollingTimer = window.setInterval(() => {}, 1000);
    ctx.topFallbackTimer = window.setTimeout(() => {}, 1000);
    ctx.fallbackCommitTimer = window.setTimeout(() => {}, 1000);
    ctx.frameForwardNonceRefreshTimer = window.setInterval(() => {}, 1000);
    ctx.urlChangePollingTimer = window.setInterval(() => {}, 1000);
    ctx.pendingResetTimer = window.setTimeout(() => {}, 1000);
    ctx.captureOwnershipHeartbeatTimer = window.setInterval(() => {}, 1000);
    ctx.persistTimer = window.setTimeout(() => {}, 1000);
    ctx.pendingRunningPersistSince = 123;
    ctx.pendingRunningPersistTrigger = "commit";

    clearLocalPolling(ctx);
    clearTopFallbackTimer(ctx);
    clearFallbackCommitTimer(ctx);
    clearFrameForwardNonceRefresh(ctx);
    clearUrlChangePolling(ctx);
    clearPendingReset(ctx);
    clearCaptureOwnershipHeartbeat(ctx);
    clearRunningPersistTimer(ctx);

    expect(ctx.localPollingTimer).toBeNull();
    expect(ctx.topFallbackTimer).toBeNull();
    expect(ctx.fallbackCommitTimer).toBeNull();
    expect(ctx.frameForwardNonceRefreshTimer).toBeNull();
    expect(ctx.urlChangePollingTimer).toBeNull();
    expect(ctx.pendingResetTimer).toBeNull();
    expect(ctx.captureOwnershipHeartbeatTimer).toBeNull();
    expect(ctx.persistTimer).toBeNull();
    expect(ctx.pendingRunningPersistSince).toBeNull();
    expect(ctx.pendingRunningPersistTrigger).toBeNull();
  });

  it("tolerates clearing timers that were never armed", () => {
    const ctx = createRuntimeCoreContext();

    expect(() => {
      clearLocalPolling(ctx);
      clearTopFallbackTimer(ctx);
      clearFallbackCommitTimer(ctx);
      clearFrameForwardNonceRefresh(ctx);
      clearUrlChangePolling(ctx);
      clearPendingReset(ctx);
      clearCaptureOwnershipHeartbeat(ctx);
      clearRunningPersistTimer(ctx);
    }).not.toThrow();
  });
});

describe("runtime-core notices", () => {
  it("dedupes identical panel notices", () => {
    const ctx = createRuntimeCoreContext();

    expect(setPanelNotice(ctx, "hello")).toBe(true);
    expect(setPanelNotice(ctx, "hello")).toBe(false);
    expect(ctx.panelNotice).toBe("hello");
  });

  it("shows notices only for non-blank custom text", () => {
    const ctx = createRuntimeCoreContext();

    expect(shouldShowPanelNotice(ctx, "   ")).toBe(false);
    expect(shouldShowPanelNotice(ctx, resolveDefaultPanelNotice())).toBe(false);
    expect(shouldShowPanelNotice(ctx, "수집 중")).toBe(true);
  });

  it("logs debug output only when debug logging is enabled", () => {
    const ctx = createRuntimeCoreContext();
    const spy = vi.spyOn(console, "debug").mockImplementation(() => {});

    try {
      logDebug(ctx, "quiet");
      expect(spy).not.toHaveBeenCalled();

      ctx.settings.debugLogging = true;
      logDebug(ctx, "loud", { a: 1 });
      expect(spy).toHaveBeenCalledWith("[assembly-subtitle]", "loud", {
        a: 1,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("reports runtime errors to the panel notice and popup ports", () => {
    const ctx = runningContext();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const postMessage = vi.fn();
    ctx.popupPorts.add({ postMessage } as unknown as chrome.runtime.Port);

    try {
      reportRuntimeError(ctx, "문제 발생", new Error("boom"));

      expect(ctx.panelNotice).toBe("문제 발생");
      expect(warn).toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "ERROR", message: "문제 발생" }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("shuts down once for an invalidated extension context", () => {
    const ctx = runningContext();
    ctx.localPollingTimer = window.setInterval(() => {}, 1000);
    const stopped = new Promise<void>((resolve) => {
      window.addEventListener(OBSERVER_STOP_EVENT, () => resolve(), {
        once: true,
      });
    });

    shutdownForInvalidatedContext(ctx);

    expect(ctx.extensionContextInvalidated).toBe(true);
    expect(ctx.localPollingTimer).toBeNull();
    expect(ctx.state.observerActive).toBe(false);
    shutdownForInvalidatedContext(ctx);
    return stopped;
  });
});

describe("orchestrator helpers", () => {
  it("resolves notices and tokens for the current page", () => {
    expect(isCapturePage()).toBe(false);
    expect(resolveDefaultPanelNotice()).toBe(NON_CAPTURE_PAGE_NOTICE);

    const first = createObserverBridgeToken();
    const second = createObserverBridgeToken();
    expect(first.length).toBeGreaterThan(0);
    expect(second).not.toBe(first);
  });

  it("clones replay events without sharing row references", () => {
    const event: ObserverBridgeEvent = {
      source: "test",
      kind: "subtitle:update",
      timestamp: 1,
      sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
      raw: "text",
      rows: [
        {
          nodeKey: "k",
          text: "text",
          speakerColor: "",
          speakerChannel: "unknown",
          unstableKey: false,
        },
      ],
      framePath: [0],
    };

    const cloned = cloneObserverBridgeEventForReplay({ ...event });
    expect(cloned).toEqual(event);
    expect(cloned.rows?.[0]).not.toBe(event.rows?.[0]);
    expect(cloned.framePath).not.toBe(event.framePath);
  });

  it("derives committee names without trailing branding", () => {
    expect(deriveCommitteeName("국회 본회의 | 제412회")).toBe("국회 본회의");
    expect(deriveCommitteeName("정무위원회")).toBe("정무위원회");
  });
});
