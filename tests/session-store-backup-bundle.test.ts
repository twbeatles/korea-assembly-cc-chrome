import { describe, expect, it, vi } from "vitest";
import type { SessionRecord } from "../src/core/subtitle-models";
import {
  assembleBackupFragments,
  parseBackupFragment,
} from "../src/storage/backup-fragments";
import {
  stringifySessionBackupBundleIncrementally,
  stringifySessionBackupBundlePartsIncrementally,
} from "../src/storage/session-store/backup-bundle";
import { getUtf8ByteLength } from "../src/shared/byte-size";
import {
  parseSessionImportPayload,
  SESSION_LIBRARY_TRANSFER_LIMIT_BYTES,
} from "../src/storage/session-backup";

function buildSession(id: string): SessionRecord {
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

describe("session backup bundle", () => {
  it("rejects an incomplete backup when a selected record disappears", async () => {
    await expect(
      stringifySessionBackupBundleIncrementally({
        exportedAt: "2026-11-05T00:00:00.000Z",
        pageSize: 2,
        listSessionsPage: async () => ({
          sessions: [{ id: "a" }, { id: "b" }],
          totalCount: 2,
        }),
        loadSessionsByIds: async () => [buildSession("a")],
      }),
    ).rejects.toThrow("읽기에 실패");
  });
  it("hydrates each paged backup id at most once", async () => {
    const sessions = new Map([
      ["session_a", buildSession("session_a")],
      ["session_b", buildSession("session_b")],
    ]);
    const listSessionsPage = vi.fn(
      async ({ page }: { page: number; pageSize: number }) => {
        if (page === 1) {
          return {
            sessions: [{ id: "session_a" }, { id: "session_a" }],
            totalCount: 2,
          };
        }
        if (page === 2) {
          return {
            sessions: [{ id: "session_a" }, { id: "session_b" }],
            totalCount: 2,
          };
        }
        return {
          sessions: [],
          totalCount: 2,
        };
      },
    );
    const loadSessionsByIds = vi.fn(async (ids: string[]) =>
      ids
        .map((id) => sessions.get(id))
        .filter((session): session is SessionRecord => Boolean(session)),
    );

    const result = await stringifySessionBackupBundleIncrementally({
      exportedAt: "2026-03-10T09:00:00.000Z",
      pageSize: 2,
      listSessionsPage,
      loadSessionsByIds,
    });

    expect(loadSessionsByIds).toHaveBeenNthCalledWith(1, ["session_a"]);
    expect(loadSessionsByIds).toHaveBeenNthCalledWith(2, ["session_b"]);
    expect(loadSessionsByIds).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(result.content).sessions.map(
        (session: SessionRecord) => session.id,
      ),
    ).toEqual(["session_a", "session_b"]);
  });

  it("round-trips an oversized record while rejecting missing and conflicting fragments", async () => {
    const session = buildSession("large-record");
    session.entries[0].text = '한글 🌏 " \\ 자막\n'.repeat(100);
    const result = await stringifySessionBackupBundlePartsIncrementally({
      exportedAt: "2026-03-10T09:00:00.000Z",
      groupId: "oversized",
      pageSize: 1,
      maxPartBytes: 700,
      listSessionsPage: async () => ({
        sessions: [{ id: session.id }],
        totalCount: 1,
      }),
      loadSessionsByIds: async () => [session],
    });
    expect(result.sessionCount).toBe(1);
    const fragments = result.parts.map(({ content }) => {
      expect(getUtf8ByteLength(content)).toBeLessThanOrEqual(700);
      return parseBackupFragment(JSON.parse(content))!;
    });
    expect(fragments.length).toBeGreaterThan(1);
    expect(assembleBackupFragments(fragments.slice(1)).records).toEqual([]);
    const conflicting = {
      ...fragments[0],
      fragment: { ...fragments[0].fragment, content: "conflict" },
    };
    expect(
      assembleBackupFragments([...fragments, conflicting]).records,
    ).toEqual([]);
    const restored = assembleBackupFragments([...fragments].reverse());
    expect(restored.failed).toEqual([]);
    expect(restored.records[0].entries[0].text).toBe(session.entries[0].text);
  });

  it("splits a library into session-bounded parts that old parsers read", async () => {
    const sessions = new Map(
      ["part_a", "part_b", "part_c"].map((id) => [id, buildSession(id)]),
    );
    const listSessionsPage = vi.fn(
      async ({ page, pageSize }: { page: number; pageSize: number }) => {
        const ids = ["part_a", "part_b", "part_c"].slice(
          (page - 1) * pageSize,
          page * pageSize,
        );
        return {
          sessions: ids.map((id) => ({ id })),
          totalCount: 3,
        };
      },
    );
    const loadSessionsByIds = vi.fn(async (ids: string[]) =>
      ids
        .map((id) => sessions.get(id))
        .filter((session): session is SessionRecord => Boolean(session)),
    );

    const result = await stringifySessionBackupBundlePartsIncrementally({
      exportedAt: "2026-03-10T09:00:00.000Z",
      groupId: "testgroup",
      pageSize: 2,
      maxPartBytes: 900,
      listSessionsPage,
      loadSessionsByIds,
    });

    expect(result.sessionCount).toBe(3);
    expect(result.parts.length).toBeGreaterThan(1);
    const seenIds: string[] = [];
    result.parts.forEach((part, index) => {
      expect(getUtf8ByteLength(part.content)).toBeLessThanOrEqual(900);
      const parsed = JSON.parse(part.content) as {
        kind: string;
        version: string;
        split: { groupId: string; part: number; total: number };
        sessions: SessionRecord[];
      };
      expect(parsed.kind).toBe("assembly-subtitle-session-backup");
      expect(parsed.split).toEqual({
        groupId: "testgroup",
        part: index + 1,
        total: result.parts.length,
      });
      // 구버전 파서도 같은 내용을 읽는다.
      const legacy = parseSessionImportPayload(parsed);
      expect(legacy.records.map((record) => record.id)).toEqual(
        parsed.sessions.map((session) => session.id),
      );
      seenIds.push(...parsed.sessions.map((session) => session.id));
      expect(part.sessionCount).toBe(parsed.sessions.length);
    });
    expect(seenIds.sort()).toEqual(["part_a", "part_b", "part_c"]);
  });

  it("rejects a byte limit too small for even a fragment header", async () => {
    const huge = buildSession("huge_session");
    huge.entries = [
      {
        id: "huge_entry",
        text: "가".repeat(1024),
        timestamp: "2026-03-10T09:00:00.000Z",
        startTime: "2026-03-10T09:00:00.000Z",
        endTime: "2026-03-10T09:00:02.000Z",
      },
    ];

    await expect(
      stringifySessionBackupBundlePartsIncrementally({
        exportedAt: "2026-03-10T09:00:00.000Z",
        groupId: "testgroup",
        pageSize: 2,
        maxPartBytes: 64,
        listSessionsPage: async () => ({
          sessions: [{ id: "huge_session" }],
          totalCount: 1,
        }),
        loadSessionsByIds: async () => [huge],
      }),
    ).rejects.toThrow("백업 파트 용량이 헤더보다 작습니다.");

    expect(SESSION_LIBRARY_TRANSFER_LIMIT_BYTES).toBe(25 * 1024 * 1024);
  });
});
