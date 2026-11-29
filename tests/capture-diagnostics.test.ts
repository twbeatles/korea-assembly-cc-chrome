import {
  buildCaptureDiagnostics,
  formatCaptureDiagnosticsFramePath,
  getPersistabilityUserMessage,
  resolveCaptureSourceLabel,
  resolveStructureWarning,
  SELECTOR_MISS_STRUCTURE_WARNING_THRESHOLD,
} from "../src/shared/capture-diagnostics";

describe("capture diagnostics helpers", () => {
  it("resolves human-facing source labels from capture mode", () => {
    expect(resolveCaptureSourceLabel("structured", true)).toBe("structured");
    expect(resolveCaptureSourceLabel("fallback", true)).toBe("fallback");
    expect(resolveCaptureSourceLabel("fallback", false)).toBe("polling");
    expect(resolveCaptureSourceLabel("idle", false)).toBe("대기 중");
  });

  it("formats frame paths and builds immutable diagnostic snapshots", () => {
    const diagnostics = buildCaptureDiagnostics({
      captureMode: "structured",
      observerActive: true,
      currentSelector: "#viewSubtit",
      currentFramePath: [0, 2],
      persistabilityState: "persistable",
      persistabilityHint: "저장 가능한 확정 자막이 누적되고 있습니다.",
      segment: {
        lineageId: "lineage_1",
        segmentNumber: 2,
        entryCount: 10,
        charCount: 120,
        elapsedMs: 1000,
        maxEntriesPerSegment: 2000,
        maxCharsPerSegment: 120000,
        maxDurationMs: 5400000,
        remainingEntries: 1990,
        remainingChars: 119880,
        remainingDurationMs: 5399000,
      },
      exportEstimates: {
        txtBytes: 120,
        srtBytes: 220,
        vttBytes: 240,
        jsonBytes: 420,
        txtIncludesTimestamps: false,
      },
      segmentRollover: {
        inFlight: true,
        queueSize: 3,
        queueMax: 128,
        droppedTotal: 2,
      },
    });

    expect(formatCaptureDiagnosticsFramePath([])).toBe("top");
    expect(formatCaptureDiagnosticsFramePath([0, 2])).toBe("0 > 2");
    expect(diagnostics).toEqual({
      captureMode: "structured",
      observerActive: true,
      currentSelector: "#viewSubtit",
      currentFramePath: [0, 2],
      sourceLabel: "structured",
      persistabilityState: "persistable",
      persistabilityHint: "저장 가능한 확정 자막이 누적되고 있습니다.",
      health: "good",
      healthLabel: "좋음",
      healthHint: "자막이 안정적으로 수집되고 있습니다.",
      estimatedBytes: 0,
      sizeWarning: "",
      stableRowCount: 0,
      unstableRowCount: 0,
      filteredUnconfirmedCount: 0,
      rowKeySources: {},
      fallbackCommitState: "idle",
      selectorMissStreak: 0,
      structureWarning: "",
      segment: {
        lineageId: "lineage_1",
        segmentNumber: 2,
        entryCount: 10,
        charCount: 120,
        elapsedMs: 1000,
        maxEntriesPerSegment: 2000,
        maxCharsPerSegment: 120000,
        maxDurationMs: 5400000,
        remainingEntries: 1990,
        remainingChars: 119880,
        remainingDurationMs: 5399000,
      },
      exportEstimates: {
        txtBytes: 120,
        srtBytes: 220,
        vttBytes: 240,
        jsonBytes: 420,
        txtIncludesTimestamps: false,
      },
      segmentRollover: {
        inFlight: true,
        queueSize: 3,
        queueMax: 128,
        droppedTotal: 2,
      },
    });
  });

  it("maps persistability states to user-facing messages", () => {
    expect(getPersistabilityUserMessage("preview_only")).toContain("확정 전");
    expect(getPersistabilityUserMessage("duplicate")).toContain("중복");
  });

  it("warns about possible site structure changes on sustained selector misses", () => {
    expect(
      resolveStructureWarning({
        captureMode: "structured",
        observerActive: true,
        selectorMissStreak: 100,
      }),
    ).toBe("");
    expect(
      resolveStructureWarning({
        captureMode: "fallback",
        observerActive: true,
        selectorMissStreak: SELECTOR_MISS_STRUCTURE_WARNING_THRESHOLD - 1,
      }),
    ).toBe("");
    expect(
      resolveStructureWarning({
        captureMode: "fallback",
        observerActive: true,
        selectorMissStreak: SELECTOR_MISS_STRUCTURE_WARNING_THRESHOLD,
      }),
    ).toContain("구조가 바뀌었을 수 있습니다");
    expect(
      resolveStructureWarning({
        captureMode: "fallback",
        observerActive: false,
        selectorMissStreak: SELECTOR_MISS_STRUCTURE_WARNING_THRESHOLD,
      }),
    ).toContain("구조가 바뀌었을 수 있습니다");
    expect(
      resolveStructureWarning({
        captureMode: "idle",
        observerActive: false,
        selectorMissStreak: 100,
      }),
    ).toBe("");
  });

  it("carries the miss streak and warning through the diagnostics snapshot", () => {
    const diagnostics = buildCaptureDiagnostics({
      captureMode: "fallback",
      observerActive: false,
      currentSelector: "#viewSubtit",
      currentFramePath: [],
      selectorMissStreak: SELECTOR_MISS_STRUCTURE_WARNING_THRESHOLD,
    });

    expect(diagnostics.selectorMissStreak).toBe(
      SELECTOR_MISS_STRUCTURE_WARNING_THRESHOLD,
    );
    expect(diagnostics.structureWarning).toContain(
      "구조가 바뀌었을 수 있습니다",
    );
  });
});
