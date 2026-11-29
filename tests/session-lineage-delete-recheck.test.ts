import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionRecord } from "../src/core/subtitle-models";

const listHarness = vi.hoisted(() => ({
  calls: 0,
  ghost: null as SessionRecord | null,
  ghostOnCall: new Set<number>(),
}));

vi.mock(
  "../src/storage/session-store/public-api/queries",
  async (importOriginal) => {
    const mod =
      await importOriginal<
        typeof import("../src/storage/session-store/public-api/queries")
      >();
    return {
      ...mod,
      listSessionLineageSegments: async (
        lineageId: string,
      ): Promise<SessionRecord[]> => {
        listHarness.calls += 1;
        const real = await mod.listSessionLineageSegments(lineageId);
        if (
          listHarness.ghost &&
          listHarness.ghostOnCall.has(listHarness.calls) &&
          !real.some((record) => record.id === listHarness.ghost?.id)
        ) {
          return [...real, listHarness.ghost];
        }
        return real;
      },
    };
  },
);

import {
  deleteSessionLineage,
  loadSession,
  resetSessionStoreForTests,
  saveSession,
} from "../src/storage/session-store";

function buildSegment(
  id: string,
  lineageId: string,
  segmentNumber: number,
): SessionRecord {
  return {
    id,
    version: "3",
    title: "법사위",
    committeeName: "법제사법위원회",
    sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
    startedAt: "2026-03-10T09:00:00.000Z",
    endedAt: "2026-03-10T09:00:03.000Z",
    createdAt: "2026-03-10T09:00:00.000Z",
    updatedAt: "2026-03-10T09:00:03.000Z",
    subtitleCount: 1,
    charCount: 8,
    status: "saved",
    starred: false,
    pinnedAt: null,
    note: "",
    lineageId,
    segmentNumber,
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

describe("session lineage delete recheck", () => {
  beforeEach(async () => {
    listHarness.calls = 0;
    listHarness.ghost = null;
    listHarness.ghostOnCall = new Set<number>();
    await resetSessionStoreForTests();
  });

  it("deletes a segment that appears after the first listing", async () => {
    await saveSession(buildSegment("seg_recheck_1", "lineage_recheck", 1));
    listHarness.ghost = buildSegment("ghost_seg", "lineage_recheck", 99);
    listHarness.ghostOnCall = new Set([2]);

    await deleteSessionLineage("lineage_recheck");

    expect(listHarness.calls).toBeGreaterThanOrEqual(3);
    expect(await loadSession("seg_recheck_1")).toBeUndefined();
  });

  it("fails loudly instead of looping when leftovers never disappear", async () => {
    await saveSession(buildSegment("seg_stuck_1", "lineage_stuck", 1));
    listHarness.ghost = buildSegment("ghost_stuck", "lineage_stuck", 99);
    listHarness.ghostOnCall = new Set([2, 3, 4, 5, 6]);

    await expect(deleteSessionLineage("lineage_stuck")).rejects.toThrow("일부");

    expect(listHarness.calls).toBeLessThanOrEqual(6);
  });
});
