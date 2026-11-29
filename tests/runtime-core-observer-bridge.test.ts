import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FRAME_FORWARD_NONCE_RESYNC_INTERVAL_MS,
  injectedScriptId,
} from "../src/content/app/runtime/constants";
import { OBSERVER_CONFIG_EVENT } from "../src/shared/constants";

const page = vi.hoisted(() => ({ capture: true }));
const sendRuntimeMessage = vi.hoisted(() => vi.fn());

vi.mock("../src/shared/chrome-api", () => ({
  sendRuntimeMessage,
}));
vi.mock(
  "../src/content/app/runtime/orchestrator/helpers",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    isCapturePage: () => page.capture,
  }),
);

import { isCapturePage as isCapturePageProbe } from "../src/content/app/runtime/orchestrator/helpers";
import { createRuntimeCoreContext } from "../src/content/app/runtime/orchestrator/runtime-core/context";
import { scheduleTopFrameFallbackTick } from "../src/content/app/runtime/orchestrator/runtime-core/polling";
import {
  dispatchObserverConfig,
  ensureFrameForwardNonce,
  ensureSubtitleLayerActive,
  injectObserverScript,
  refreshFrameForwardNonce,
  requestFrameForwardNonceResync,
  requestSubtitleLayerActivation,
  startFrameForwardNonceRefresh,
  triggerImmediateTopFallbackProbe,
} from "../src/content/app/runtime/orchestrator/runtime-core/observer-bridge";
import type { BackgroundCommandResponse } from "../src/shared/message-types";

function defineChromeMock(): void {
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      runtime: {
        getURL: (path: string) => `chrome-extension://test-id/${path}`,
      },
    },
  });
}

function cleanupInjectedScripts(): void {
  document
    .querySelectorAll(`script#${CSS.escape(injectedScriptId)}`)
    .forEach((node) => node.remove());
}

beforeEach(() => {
  page.capture = true;
  defineChromeMock();
  sendRuntimeMessage.mockReset();
  sendRuntimeMessage.mockResolvedValue({
    ok: true,
    nonce: "nonce-1",
  } as BackgroundCommandResponse);
  cleanupInjectedScripts();
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  cleanupInjectedScripts();
});

describe("runtime-core observer bridge", () => {
  it("stores refreshed frame forward nonces", async () => {
    const ctx = createRuntimeCoreContext();

    await refreshFrameForwardNonce(ctx);

    expect(ctx.frameForwardNonce).toBe("nonce-1");
    await ensureFrameForwardNonce(ctx);
    expect(ctx.frameForwardNonce).toBe("nonce-1");
  });

  it("throws when the nonce response is not usable", async () => {
    const ctx = createRuntimeCoreContext();
    sendRuntimeMessage.mockResolvedValueOnce({
      ok: true,
    } as BackgroundCommandResponse);

    await expect(refreshFrameForwardNonce(ctx)).rejects.toThrow(
      "프레임 전달 토큰을 받지 못했습니다.",
    );

    sendRuntimeMessage.mockResolvedValueOnce({
      ok: false,
      error: "nonce 실패",
    } as BackgroundCommandResponse);
    await expect(refreshFrameForwardNonce(ctx)).rejects.toThrow("nonce 실패");
  });

  it("resyncs nonces once per in-flight request", async () => {
    const ctx = createRuntimeCoreContext();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    sendRuntimeMessage.mockImplementationOnce(() => gate);

    requestFrameForwardNonceResync(ctx);
    requestFrameForwardNonceResync(ctx);
    expect(ctx.frameForwardNonceRefreshInFlight).toBe(true);

    release();
    await vi.waitFor(() => {
      expect(ctx.frameForwardNonceRefreshInFlight).toBe(false);
    });
    expect(sendRuntimeMessage).toHaveBeenCalledTimes(1);
  });

  it("reports loud resync failures to the panel notice", async () => {
    const ctx = createRuntimeCoreContext();
    sendRuntimeMessage.mockRejectedValueOnce(new Error("offline"));

    requestFrameForwardNonceResync(ctx, false);

    await vi.waitFor(() => {
      expect(ctx.panelNotice).toBe(
        "프레임 전달 보안 토큰을 다시 확인하지 못했습니다.",
      );
    });
  });

  it("skips resync for invalidated contexts", () => {
    const ctx = createRuntimeCoreContext();
    ctx.extensionContextInvalidated = true;

    requestFrameForwardNonceResync(ctx);

    expect(sendRuntimeMessage).not.toHaveBeenCalled();
  });

  it("refreshes nonces on an interval", () => {
    vi.useFakeTimers();
    try {
      const ctx = createRuntimeCoreContext();

      startFrameForwardNonceRefresh(ctx);

      expect(ctx.frameForwardNonceRefreshTimer).not.toBeNull();
      vi.advanceTimersByTime(FRAME_FORWARD_NONCE_RESYNC_INTERVAL_MS);
      expect(sendRuntimeMessage).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("probes the top fallback immediately on demand", () => {
    vi.useFakeTimers();
    try {
      const ctx = createRuntimeCoreContext();

      triggerImmediateTopFallbackProbe(ctx);

      expect(ctx.topFallbackMissStreak).toBe(1);
      expect(ctx.topFallbackTimer).not.toBeNull();

      const invalidated = createRuntimeCoreContext();
      invalidated.extensionContextInvalidated = true;
      triggerImmediateTopFallbackProbe(invalidated);
      expect(invalidated.topFallbackTimer).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("dispatches observer config with selectors and token", () => {
    const ctx = createRuntimeCoreContext();
    ctx.observerBridgeToken = "";
    const seen: Array<{ selectors: unknown; token: string }> = [];
    const listener = (event: Event) => {
      seen.push(
        (event as CustomEvent).detail as { selectors: unknown; token: string },
      );
    };
    window.addEventListener(OBSERVER_CONFIG_EVENT, listener);
    try {
      page.capture = false;
      dispatchObserverConfig(ctx);
      expect(seen).toHaveLength(0);

      page.capture = true;
      expect(isCapturePageProbe()).toBe(true);
      dispatchObserverConfig(ctx);
      expect(seen).toHaveLength(1);
      expect(seen[0].token).not.toBe("");
      expect(ctx.observerBridgeToken).toBe(seen[0].token);
    } finally {
      window.removeEventListener(OBSERVER_CONFIG_EVENT, listener);
    }
  });

  it("activates the subtitle layer and reports its absence", async () => {
    vi.useFakeTimers();
    try {
      const ctx = createRuntimeCoreContext();
      const before = Date.now();
      requestSubtitleLayerActivation(ctx);
      expect(ctx.lastSubtitleActivationAttemptAt).toBeGreaterThanOrEqual(
        before,
      );

      const pending = ensureSubtitleLayerActive(ctx);
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("injects the observer script once and reuses it", async () => {
    const ctx = createRuntimeCoreContext();
    const seen: Event[] = [];
    const listener = (event: Event) => {
      seen.push(event);
    };
    window.addEventListener(OBSERVER_CONFIG_EVENT, listener);
    try {
      const pending = injectObserverScript(ctx);
      const script = document.getElementById(
        injectedScriptId,
      ) as HTMLScriptElement | null;
      expect(script?.src).toBe(
        "chrome-extension://test-id/injected-observer.js",
      );

      script?.dispatchEvent(new Event("load"));
      await pending;
      expect(seen).toHaveLength(1);

      await injectObserverScript(ctx);
      expect(seen).toHaveLength(2);
    } finally {
      window.removeEventListener(OBSERVER_CONFIG_EVENT, listener);
    }
  });

  it("rejects when the observer script fails to load", async () => {
    const ctx = createRuntimeCoreContext();

    const pending = injectObserverScript(ctx);
    const script = document.getElementById(
      injectedScriptId,
    ) as HTMLScriptElement | null;
    expect(script).not.toBeNull();
    script?.dispatchEvent(new Event("error"));

    await expect(pending).rejects.toThrow("Failed to inject observer bridge");
  });

  it("schedules real fallback ticks behind the probe trigger", () => {
    vi.useFakeTimers();
    try {
      const ctx = createRuntimeCoreContext();

      scheduleTopFrameFallbackTick(ctx, 0);

      expect(ctx.topFallbackTimer).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
