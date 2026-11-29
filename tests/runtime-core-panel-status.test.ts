import { describe, expect, it, vi } from "vitest";

import { createRuntimeCoreContext } from "../src/content/app/runtime/orchestrator/runtime-core/context";
import {
  broadcastPopupState,
  buildStatusSnapshot,
  canClearCurrentSession,
  canClearCurrentSession as canClear,
  createEmptyRowDiagnostics,
  getCaptureMode,
  getLivePreviewText,
  getLivePreviewTextForDisplay,
  getPanelLiveRows,
  setFallbackCommitState,
  setPersistabilityState,
  syncPortState,
  syncUserInterfaces,
  updateInPagePanel,
  updateRowDiagnostics,
} from "../src/content/app/runtime/orchestrator/runtime-core/panel-status";

function entry(id: string, text: string) {
  return {
    id,
    text,
    timestamp: "2026-03-10T09:00:00.000Z",
    startTime: "2026-03-10T09:00:00.000Z",
    endTime: "2026-03-10T09:00:02.000Z",
  };
}

describe("runtime-core panel status", () => {
  it("reads live rows, preview text, and capture mode from context", () => {
    const ctx = createRuntimeCoreContext();

    expect(getPanelLiveRows(ctx)).toEqual([]);
    expect(getLivePreviewText(ctx)).toBe("");
    expect(getLivePreviewTextForDisplay(ctx)).toBe("");
    expect(getCaptureMode(ctx)).toBe(ctx.liveCaptureLedger.captureMode);
  });

  it("derives committed live rows from visible entries", () => {
    const ctx = createRuntimeCoreContext();
    ctx.state.entries = [
      entry("entry_1", "첫 문장"),
      entry("entry_2", "둘 문장"),
    ];

    const rows = getPanelLiveRows(ctx);

    expect(rows.map((row) => row.text)).toEqual(["첫 문장", "둘 문장"]);
  });

  it("stores persistability, fallback, and row diagnostics", () => {
    const ctx = createRuntimeCoreContext();

    setPersistabilityState(ctx, "persistable");
    setFallbackCommitState(ctx, "stable");
    updateRowDiagnostics(
      ctx,
      [
        {
          nodeKey: "a",
          text: "가",
          speakerColor: "",
          speakerChannel: "unknown" as const,
          unstableKey: false,
          nodeKeySource: "attribute",
        },
        {
          nodeKey: "b",
          text: "나",
          speakerColor: "",
          speakerChannel: "unknown" as const,
          unstableKey: true,
          nodeKeySource: "generated",
        },
        {
          nodeKey: "c",
          text: "다",
          speakerColor: "",
          speakerChannel: "unknown" as const,
          unstableKey: false,
        },
      ],
      2,
    );

    expect(ctx.latestPersistabilityState).toBe("persistable");
    expect(ctx.latestFallbackCommitState).toBe("stable");
    expect(ctx.latestRowDiagnostics).toEqual({
      stableRowCount: 2,
      unstableRowCount: 1,
      filteredUnconfirmedCount: 2,
      rowKeySources: { attribute: 2, generated: 1 },
    });
    expect(createEmptyRowDiagnostics()).toEqual({
      stableRowCount: 0,
      unstableRowCount: 0,
      filteredUnconfirmedCount: 0,
      rowKeySources: {},
    });
  });

  it("builds snapshots carrying the selector miss streak", () => {
    const ctx = createRuntimeCoreContext();
    ctx.topFallbackMissStreak = 7;

    const snapshot = buildStatusSnapshot(ctx);

    expect(snapshot.diagnostics.selectorMissStreak).toBe(7);
    expect(snapshot.diagnostics.structureWarning).toBe("");
    expect(snapshot.subtitleCount).toBe(0);
  });

  it("gates session clearing on running state, entries, or notices", () => {
    const idle = createRuntimeCoreContext();
    expect(canClearCurrentSession(idle)).toBe(false);
    expect(canClear(idle, false)).toBe(false);

    const withEntry = createRuntimeCoreContext();
    withEntry.state.entries = [entry("entry_1", "문장")];
    expect(canClearCurrentSession(withEntry)).toBe(true);

    const running = createRuntimeCoreContext();
    running.state.status = "running";
    expect(canClearCurrentSession(running)).toBe(true);

    const noticed = createRuntimeCoreContext();
    expect(canClear(noticed, true)).toBe(true);
  });

  it("syncs interfaces without a panel or ports", () => {
    const ctx = createRuntimeCoreContext();

    expect(updateInPagePanel(ctx)).toBeUndefined();
    expect(syncUserInterfaces(ctx)).toBeUndefined();
    expect(broadcastPopupState(ctx)).toBeUndefined();
  });

  it("posts status snapshots to connected popup ports", () => {
    const ctx = createRuntimeCoreContext();
    const postMessage = vi.fn();
    const port = { postMessage } as unknown as chrome.runtime.Port;
    ctx.popupPorts.add(port);

    broadcastPopupState(ctx);
    syncPortState(ctx, port);

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "CAPTURE_STATUS" }),
    );
  });
});
