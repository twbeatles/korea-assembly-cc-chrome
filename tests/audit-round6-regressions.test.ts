import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BackgroundCommandMessage } from "../src/shared/message-types";

// 패널 명령 → 메시지 → 실제 저장소를 잇는다. hold 로 저장 요청의 도착 시점을 늦춘다.
const link = vi.hoisted(() => ({
  hold: null as Promise<void> | null,
  types: [] as string[],
  exported: "",
}));

vi.mock("../src/shared/chrome-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendRuntimeMessage: async (message: BackgroundCommandMessage) => {
    // 요청 시점의 지연 조건을 고정한다. import 뒤에 읽으면 순서가 바뀐다.
    const hold = link.hold;
    link.types.push(message.type);
    const store = await import("../src/storage/session-store");
    try {
      if (message.type === "PERSIST_SESSION_RECORD") {
        const record = structuredClone(message.record);
        await hold;
        const saved =
          record.status === "running"
            ? await store.updateRunningSession(record)
            : await store.saveSession(record);
        return { ok: true, updatedAt: saved.updatedAt };
      }
      if (message.type === "HIGHLIGHT_SESSION_ENTRY") {
        const saved = await store.highlightSessionEntry(
          message.sessionId,
          message.entryId,
        );
        return { ok: true, updatedAt: saved.updatedAt };
      }
      if (message.type === "DOWNLOAD_SESSION_EXPORT") {
        const session = await store.loadSession(message.sessionId);
        if (!session) {
          return { ok: false, error: "내보낼 기록을 찾지 못했습니다." };
        }
        link.exported = (
          await store.exportSessionData(session, message.format)
        ).content;
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  },
}));

import {
  handleTopFrameEvent,
  scheduleDeferredSubtitleReset,
} from "../src/content/app/runtime/orchestrator/runtime-core/capture-events";
import {
  createRuntimeCoreContext,
  type RuntimeCoreContext,
} from "../src/content/app/runtime/orchestrator/runtime-core/context";
import {
  persistStoppedSnapshotForPageExit,
  scheduleRunningPersist,
} from "../src/content/app/runtime/orchestrator/runtime-core/persistence";
import {
  exportCurrentSession,
  highlightLatestCommittedEntry,
  saveAndStartNewSession,
  saveCurrentSessionSnapshot,
} from "../src/content/app/runtime/orchestrator/runtime-core/session-commands";
import {
  rollOverRunningSessionSegment,
  stopCaptureUnlocked,
} from "../src/content/app/runtime/orchestrator/runtime-core/session-lifecycle";
import { commitFallbackCandidate } from "../src/content/app/runtime/orchestrator/runtime-core/fallback-commit";
import { normalizeEntriesForOutput } from "../src/core/output-normalizer";
import type { SessionRecord, SubtitleEntry } from "../src/core/subtitle-models";
import { listQueuedExitPersistRecords } from "../src/storage/persist-recovery";
import {
  buildSessionLibraryBackupExport,
  deleteSession,
  exportSessionData,
  importSessionRecords,
  loadSession,
  resetSessionStoreForTests,
  saveSession,
  updateRunningSession,
  updateSessionContent,
} from "../src/storage/session-store";
import { buildSessionEntryChunks } from "../src/storage/session-store/entry-chunks";

const T0 = Date.parse("2026-03-10T09:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();

function row(index: number, text: string) {
  return {
    nodeKey: `class:stxt${index}`,
    text,
    speakerColor: "",
    speakerChannel: "primary" as const,
    unstableKey: false,
    nodeKeySource: "class" as const,
  };
}

type Row = ReturnType<typeof row>;

function feed(ctx: RuntimeCoreContext, rows: Row[], timestamp: number): void {
  handleTopFrameEvent(ctx, {
    source: "assembly-subtitle-observer",
    kind: "subtitle:update",
    timestamp,
    sourceUrl: window.location.href,
    raw: rows.at(-1)?.text,
    selector: "#viewSubtit .smi_word",
    rows,
  } as Parameters<typeof handleTopFrameEvent>[1]);
}

function runningContext(): RuntimeCoreContext {
  const ctx = createRuntimeCoreContext();
  ctx.state.status = "running";
  ctx.state.startedAt = at(0);
  ctx.state.createdAt = at(0);
  return ctx;
}

function captureMinutes(texts: string[]): {
  ctx: RuntimeCoreContext;
  rows: Row[];
} {
  const ctx = runningContext();
  const rows: Row[] = [];
  texts.forEach((text, index) => {
    rows.push(row(index, text));
    feed(ctx, [...rows], T0 + index * 60_000);
  });
  return { ctx, rows };
}

const texts = (entries: SubtitleEntry[] | undefined) =>
  entries?.map((entry) => entry.text);
const storedTexts = async (id: string) =>
  texts((await loadSession(id))?.entries);

function entry(id: string, text: string, offsetMs = 0): SubtitleEntry {
  return {
    id,
    text,
    timestamp: at(offsetMs),
    startTime: at(offsetMs),
    endTime: at(offsetMs),
  };
}

function session(
  id: string,
  entries: SubtitleEntry[],
  extra: Partial<SessionRecord> = {},
): SessionRecord {
  return {
    id,
    version: "4",
    title: "회귀 테스트",
    committeeName: "정무위원회",
    sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
    startedAt: at(0),
    endedAt: at(600_000),
    createdAt: at(0),
    updatedAt: at(600_000),
    subtitleCount: entries.length,
    charCount: 0,
    status: "stopped",
    starred: false,
    pinnedAt: null,
    note: "",
    entries,
    ...extra,
  };
}

const SPEECHES = [
  "첫 번째 발언입니다",
  "두 번째 발언입니다",
  "세 번째 발언입니다",
];
const LONG = "의사일정 제1항은 원안대로 가결되었음을 선포합니다 땅땅땅";

beforeEach(async () => {
  link.hold = null;
  link.types = [];
  link.exported = "";
  await resetSessionStoreForTests();
});

describe("ISSUE-001 자막 메타데이터만 바꾼 저장", () => {
  const edits: Array<Partial<SubtitleEntry>> = [
    { highlighted: true },
    { entryNote: "확인 필요" },
    { labels: ["예산"] },
    { speakerLabel: "위원장" },
    { originalText: "수정 전" },
    { sourceEntryIds: ["old"] },
    { sourceCaptureMode: "fallback" },
  ];

  it.each(edits)("재조회해도 %o 가 남는다", async (edit) => {
    await saveSession(session("s", [entry("a", "본문"), entry("b", "다음")]));
    const stored = (await loadSession("s"))!;
    await updateSessionContent("s", {
      entries: stored.entries.map((item) =>
        item.id === "a" ? { ...item, ...edit } : item,
      ),
    });
    expect((await loadSession("s"))!.entries[0]).toMatchObject(edit);
  });

  it("해제와 삭제도 저장한다", async () => {
    await saveSession(
      session("s", [
        { ...entry("a", "본문"), highlighted: true, entryNote: "메모" },
      ]),
    );
    const stored = (await loadSession("s"))!;
    await updateSessionContent("s", {
      entries: [
        { ...stored.entries[0], highlighted: false, entryNote: undefined },
      ],
    });
    const reloaded = (await loadSession("s"))!.entries[0];
    expect(reloaded.highlighted).toBe(false);
    expect(reloaded.entryNote).toBeUndefined();
  });

  it("본문이 같은 최신 JSON 가져오기도 반영한다", async () => {
    await saveSession(session("s", [entry("a", "본문")]));
    await importSessionRecords([
      session("s", [{ ...entry("a", "본문"), entryNote: "가져온 메모" }], {
        updatedAt: "2099-01-01T00:00:00.000Z",
      }),
    ]);
    expect((await loadSession("s"))!.entries[0].entryNote).toBe("가져온 메모");
  });

  it("digest 는 필드 종류와 무관하게 변경을 감지하고 key 순서는 무시한다", () => {
    const digest = (value: SubtitleEntry) =>
      buildSessionEntryChunks("s", [value])[0].digest;
    const base = entry("a", "본문");
    expect(digest({ ...base, futureField: 1 } as SubtitleEntry)).not.toBe(
      digest(base),
    );
    expect(
      digest(
        Object.fromEntries(
          Object.entries(base).toReversed(),
        ) as unknown as SubtitleEntry,
      ),
    ).toBe(digest(base));
  });
});

describe("ISSUE-002 종료 후 패널 명령과 History 구조 편집", () => {
  async function stoppedCapture(): Promise<RuntimeCoreContext> {
    const { ctx } = captureMinutes(SPEECHES);
    await stopCaptureUnlocked(ctx);
    return ctx;
  }

  async function deleteSecond(id: string): Promise<void> {
    const stored = (await loadSession(id))!;
    await updateSessionContent(id, {
      entries: stored.entries.filter((_, index) => index !== 1),
    });
  }

  it("TXT 저장은 저장본을 바꾸지 않고 편집된 내용을 내보낸다", async () => {
    const ctx = await stoppedCapture();
    const id = ctx.state.sessionId;
    await deleteSecond(id);
    link.types = [];

    await exportCurrentSession(ctx, "txt");

    expect(link.types).toEqual(["DOWNLOAD_SESSION_EXPORT"]);
    expect(await storedTexts(id)).toEqual([SPEECHES[0], SPEECHES[2]]);
    expect(link.exported).toBe(`${SPEECHES[0]}\n${SPEECHES[2]}`);
  });

  it("지금 저장은 삭제·병합·분할한 구성을 유지한다", async () => {
    const ctx = await stoppedCapture();
    const id = ctx.state.sessionId;
    const [first, second, third] = (await loadSession(id))!.entries;
    await updateSessionContent(id, {
      entries: [
        {
          ...first,
          id: "merged",
          text: "병합",
          sourceEntryIds: [first.id, second.id],
        },
        { ...third, id: "split1", text: "분할1", sourceEntryIds: [third.id] },
        { ...third, id: "split2", text: "분할2", sourceEntryIds: [third.id] },
      ],
    });

    await saveCurrentSessionSnapshot(ctx);

    expect(await storedTexts(id)).toEqual(["병합", "분할1", "분할2"]);
  });

  it("최신 중요 표시는 해당 자막만 바꾼다", async () => {
    const ctx = await stoppedCapture();
    const id = ctx.state.sessionId;
    await deleteSecond(id);

    await highlightLatestCommittedEntry(ctx);

    const entries = (await loadSession(id))!.entries;
    expect(texts(entries)).toEqual([SPEECHES[0], SPEECHES[2]]);
    expect(entries.map((item) => Boolean(item.highlighted))).toEqual([
      false,
      true,
    ]);
  });

  it("삭제한 기록은 내보내기·중요 표시로 되살아나지 않고 지금 저장으로만 복원된다", async () => {
    const ctx = await stoppedCapture();
    const id = ctx.state.sessionId;
    await deleteSession(id);

    await expect(exportCurrentSession(ctx, "txt")).rejects.toThrow(
      "내보낼 기록을 찾지 못했습니다",
    );
    await highlightLatestCommittedEntry(ctx);
    expect(ctx.panelNotice).toContain("중요 표시 저장에 실패했습니다");
    expect(await loadSession(id)).toBeUndefined();

    await saveCurrentSessionSnapshot(ctx);
    expect(await storedTexts(id)).toEqual(SPEECHES);
  });

  it("구조 편집 뒤에 이어진 새 수집 자막은 붙이고 삭제한 자막은 막는다", async () => {
    await saveSession(session("s", [entry("a", "가"), entry("b", "나")]));
    await updateSessionContent("s", { entries: [entry("a", "가")] });
    await updateRunningSession(
      session("s", [entry("a", "가"), entry("b", "나"), entry("c", "다")], {
        status: "running",
        updatedAt: "2099-01-01T00:00:00.000Z",
      }),
    );
    expect(await storedTexts("s")).toEqual(["가", "다"]);
  });

  it("내부 표식은 JSON 내보내기와 백업에 넣지 않는다", async () => {
    const ctx = await stoppedCapture();
    const id = ctx.state.sessionId;
    await deleteSecond(id);
    const stored = (await loadSession(id))!;
    expect(stored.captureRevision).toBeGreaterThan(0);
    expect(stored.removedEntryIds).toHaveLength(1);

    const outputs = [
      (await exportSessionData(stored, "json")).content,
      (await buildSessionLibraryBackupExport()).payload.content,
    ];
    for (const content of outputs) {
      expect(content).toContain(id);
      expect(content).not.toMatch(/captureRevision|removedEntryIds/);
    }
  });
});

describe("ISSUE-003 새 줄로 나온 반복 발언", () => {
  it("데스크톱과 공유하는 계약에 같은 규칙이 적혀 있다", () => {
    const contract = JSON.parse(
      readFileSync(
        resolve(__dirname, "..", "parity", "capture-contract.json"),
        "utf8",
      ),
    );
    const repeated = [LONG, "다음 안건입니다", LONG];
    const { ctx } = captureMinutes(repeated);
    expect(contract.pipeline.newStableRowIsSeparateUtterance).toBe(true);
    expect(contract.pipeline.linkReobservedRowsAfterReset).toBe(true);
    expect(texts(ctx.state.entries)).toEqual(repeated);
  });

  it("key 가 다르면 같은 말과 앞 발언에 포함된 말을 모두 저장한다", () => {
    const speeches = [
      "이의 없으십니까?",
      "없습니다",
      LONG,
      "이의 없으십니까?",
      "가결되었음을 선포합니다",
      "가결되었음을 선포합니다",
    ];
    const { ctx } = captureMinutes(speeches);
    expect(texts(ctx.state.entries)).toEqual(speeches);
  });

  it("같은 key 의 재전송은 한 번만 저장한다", () => {
    const { ctx, rows } = captureMinutes(SPEECHES);
    feed(ctx, [...rows], T0 + 300_000);
    expect(texts(ctx.state.entries)).toEqual(SPEECHES);
  });

  it("초기화 뒤 같은 화면이 다시 보여도 중복 저장하지 않고 새 줄은 저장한다", () => {
    vi.useFakeTimers();
    try {
      const growing = "세 번째 안건을 설명드리겠습니다";
      const { ctx, rows } = captureMinutes([...SPEECHES.slice(0, 2), growing]);
      scheduleDeferredSubtitleReset(ctx);
      vi.advanceTimersByTime(5_000);
      expect(ctx.state.confirmedCompact).toBe("");

      rows[2] = row(2, `${growing} 이어서 말씀드립니다`);
      rows.push(row(3, SPEECHES[0]));
      feed(ctx, [...rows], T0 + 300_000);

      expect(texts(ctx.state.entries)).toEqual([
        SPEECHES[0],
        SPEECHES[1],
        `${growing} 이어서 말씀드립니다`,
        SPEECHES[0],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("초기화 뒤 key 를 재사용한 다른 발언은 기존 자막을 덮지 않는다", () => {
    vi.useFakeTimers();
    try {
      const { ctx } = captureMinutes(["네", SPEECHES[1]]);
      scheduleDeferredSubtitleReset(ctx);
      vi.advanceTimersByTime(5_000);
      feed(ctx, [row(0, "네트워크 점검을 하겠습니다")], T0 + 300_000);
      expect(texts(ctx.state.entries)).toEqual([
        "네",
        SPEECHES[1],
        "네트워크 점검을 하겠습니다",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fallback 으로 저장한 내용이 구조화 줄로 다시 보이면 중복 저장하지 않는다", () => {
    vi.useFakeTimers({ now: T0 });
    try {
      const ctx = runningContext();
      const raw = `${SPEECHES[0]} ${SPEECHES[1]}`;
      handleTopFrameEvent(ctx, {
        source: "assembly-subtitle-observer",
        kind: "subtitle:update",
        sourceUrl: window.location.href,
        raw,
        timestamp: T0,
      } as Parameters<typeof handleTopFrameEvent>[1]);
      vi.advanceTimersByTime(1_000);
      expect(texts(ctx.state.entries)).toEqual([raw]);

      feed(
        ctx,
        SPEECHES.map((text, index) => row(index, text)),
        T0 + 2_000,
      );
      expect(texts(ctx.state.entries)).toEqual([raw, SPEECHES[2]]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ISSUE-004 내보내기의 반복 문장", () => {
  const record = () =>
    session("s", [
      entry("a", LONG),
      entry("b", "다음 안건을 상정합니다", 30_000),
      entry("c", LONG, 60_000),
      entry("d", LONG, 120_000),
    ]);

  it.each(["txt", "srt", "vtt", "json", "md", "csv"] as const)(
    "%s 는 시간이 지난 뒤의 같은 문장을 모두 남긴다",
    async (format) => {
      const { content } = await exportSessionData(record(), format);
      expect(content.split(LONG)).toHaveLength(4);
    },
  );

  it("짧은 간격의 이월 중복은 문서 형식에서만 정리한다", async () => {
    const carried = session("s", [
      entry("a", LONG),
      entry("b", `${LONG} 이어지는 말`, 2_000),
    ]);
    expect(texts(normalizeEntriesForOutput(carried.entries))).toEqual([
      LONG,
      "이어지는 말",
    ]);
    const { content } = await exportSessionData(carried, "json");
    expect(texts(JSON.parse(content).entries)).toEqual([
      LONG,
      `${LONG} 이어지는 말`,
    ]);
  });

  it("JSON 은 가져오기 왕복 뒤에도 자막이 같다", async () => {
    await saveSession(record());
    const before = (await loadSession("s"))!;
    const { content } = await exportSessionData(before, "json");
    await deleteSession("s");
    await importSessionRecords([JSON.parse(content)]);
    expect((await loadSession("s"))!.entries).toEqual(before.entries);
  });
});

describe("ISSUE-005 늦게 도착한 스냅샷", () => {
  it("분할 저장이 종료 저장보다 늦게 도착해도 종료 기록을 덮지 않는다", async () => {
    const { ctx, rows } = captureMinutes(SPEECHES.slice(0, 2));
    const id = ctx.state.sessionId;
    let release!: () => void;
    link.hold = new Promise((resolve) => {
      release = resolve;
    });
    ctx.segmentRolloverInFlight = true;
    const rollover = rollOverRunningSessionSegment(ctx, "entry_limit");
    rows.push(row(2, SPEECHES[2]));
    feed(ctx, [...rows], T0 + 180_000);
    expect(ctx.queuedSegmentRolloverEvents).toHaveLength(1);

    link.hold = null;
    await stopCaptureUnlocked(ctx);
    release();
    await rollover;

    const stored = (await loadSession(id))!;
    expect(stored.status).toBe("stopped");
    expect(texts(stored.entries)).toEqual(SPEECHES);
  });

  it("History 편집으로 저장 시각이 앞서도 다음 스냅샷은 받아들인다", async () => {
    const make = (count: number, captureRevision: number) =>
      session(
        "s",
        SPEECHES.slice(0, count).map((text, index) => entry(`e${index}`, text)),
        { status: "running", captureRevision },
      );
    await updateRunningSession(make(1, 1));
    const stored = (await loadSession("s"))!;
    await updateSessionContent("s", {
      entries: [{ ...stored.entries[0], entryNote: "메모" }],
    });
    await saveSession({ ...make(3, 2), status: "saved" });

    const reloaded = (await loadSession("s"))!;
    expect(texts(reloaded.entries)).toEqual(SPEECHES);
    expect(reloaded.entries[0].entryNote).toBe("메모");
  });
});

describe("ISSUE-006 중간 저장 후 새 세션", () => {
  it("전환 전후의 모든 줄을 두 기록에 나눠 정확히 한 번씩 저장한다", async () => {
    const { ctx, rows } = captureMinutes(SPEECHES.slice(0, 1));
    const previousId = ctx.state.sessionId;
    let release!: () => void;
    link.hold = new Promise((resolve) => {
      release = resolve;
    });
    const switching = saveAndStartNewSession(ctx);
    await vi.waitFor(() =>
      expect(link.types).toContain("PERSIST_SESSION_RECORD"),
    );
    rows.push(row(1, SPEECHES[1]));
    feed(ctx, [...rows], T0 + 60_000);
    link.hold = null;
    release();
    await switching;
    rows.push(row(2, SPEECHES[2]));
    feed(ctx, [...rows], T0 + 120_000);

    expect(await storedTexts(previousId)).toEqual([SPEECHES[0]]);
    expect(texts(ctx.state.entries)).toEqual(SPEECHES.slice(1));
    expect(ctx.state.sessionId).not.toBe(previousId);
    expect(ctx.state.lineageId).toBe(ctx.state.sessionId);
    expect(ctx.state.segmentNumber).toBe(1);
  });

  it("저장에 실패하면 기존 세션에서 계속 수집하고 대기 자막도 남긴다", async () => {
    const { ctx, rows } = captureMinutes(SPEECHES.slice(0, 1));
    const id = ctx.state.sessionId;
    let fail!: (error: Error) => void;
    link.hold = new Promise((_, reject) => {
      fail = reject;
    });
    const switching = saveAndStartNewSession(ctx);
    const rejected = expect(switching).rejects.toThrow("저장 실패");
    await vi.waitFor(() =>
      expect(link.types).toContain("PERSIST_SESSION_RECORD"),
    );
    rows.push(row(1, SPEECHES[1]));
    feed(ctx, [...rows], T0 + 60_000);
    fail(new Error("저장 실패"));
    await rejected;

    expect(ctx.state.sessionId).toBe(id);
    expect(ctx.segmentRolloverInFlight).toBe(false);
    expect(texts(ctx.state.entries)).toEqual(SPEECHES.slice(0, 2));
  });
});

describe("전환 중 저장 공백", () => {
  it("분할 저장 중 페이지를 닫으면 대기 자막을 종료 큐에 넣는다", async () => {
    const { ctx, rows } = captureMinutes(SPEECHES.slice(0, 2));
    ctx.segmentRolloverInFlight = true;
    rows.push(row(2, SPEECHES[2]));
    feed(ctx, [...rows], T0 + 180_000);

    persistStoppedSnapshotForPageExit(ctx);

    await vi.waitFor(async () => {
      const [queued] = await listQueuedExitPersistRecords();
      expect(texts(queued?.record.entries)).toEqual(SPEECHES);
    });
  });

  it("전환 중에는 fallback 확정을 미뤄 교체될 상태에 남기지 않는다", () => {
    vi.useFakeTimers({ now: T0 });
    try {
      const ctx = runningContext();
      ctx.fallbackCommitCandidate = {
        raw: SPEECHES[0],
        firstSeenAt: T0,
        pendingSince: T0,
        lastSeenAt: T0,
        observationCount: 1,
        token: 1,
      };
      ctx.segmentRolloverInFlight = true;
      expect(commitFallbackCandidate(ctx, 1, T0 + 500)).toBe(false);
      expect(ctx.state.entries).toHaveLength(0);
      ctx.segmentRolloverInFlight = false;
      vi.advanceTimersByTime(200);
      expect(texts(ctx.state.entries)).toEqual([SPEECHES[0]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("autosave 응답이 그 사이 새로 예약된 타이머를 지우지 않는다", async () => {
    const { ctx } = captureMinutes(SPEECHES.slice(0, 1));
    ctx.settings.runningAutoSaveEnabled = true;
    ctx.settings.runningAutoSaveDebounceMs = 250;
    // 수집 이벤트는 과거 시각이므로 대기 시작점을 현재로 다시 잡는다.
    ctx.pendingRunningPersistTrigger = null;
    let release!: () => void;
    link.hold = new Promise((resolve) => {
      release = resolve;
    });
    scheduleRunningPersist(ctx);
    await vi.waitFor(() =>
      expect(link.types).toContain("PERSIST_SESSION_RECORD"),
    );
    ctx.settings.runningAutoSaveDebounceMs = 10_000;
    scheduleRunningPersist(ctx);
    const nextTimer = ctx.persistTimer;
    release();
    await vi.waitFor(() => expect(ctx.state.lastPersistedAt).not.toBeNull());

    expect(ctx.persistTimer).toBe(nextTimer);
    window.clearTimeout(nextTimer!);
  });
});
