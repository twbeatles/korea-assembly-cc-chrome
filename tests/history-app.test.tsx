import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_LIBRARY_REVISION_STORAGE_KEY } from "../src/shared/constants";
import type { SessionRecord, SubtitleEntry } from "../src/core/subtitle-models";
import { SESSION_LIBRARY_TRANSFER_LIMIT_BYTES } from "../src/storage/session-backup";
import type { SessionContentPatch } from "../src/storage/types";
import { useHistoryTransfer } from "../src/history/app/hooks/useHistoryTransfer";

const chromeApiMocks = vi.hoisted(() => ({
  createTab: vi.fn(),
  sendRuntimeMessage: vi.fn(),
}));

const pageBlobDownloadMocks = vi.hoisted(() => ({
  downloadPageBlobExport: vi.fn(),
}));

const settingsStoreMocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
}));

const sessionStoreMocks = vi.hoisted(() => {
  class SearchSupersededError extends Error {
    constructor(message = "검색 중에 기록 목록이 바뀌어 검색을 중단했습니다.") {
      super(message);
      this.name = "SearchSupersededError";
    }
  }
  return {
    SearchSupersededError,
    buildSessionLibraryBackupExport: vi.fn(),
    buildSessionLibraryBackupPartExports: vi.fn(),
    closeOrphanedRunningSessions: vi.fn(async () => ({
      detectedCount: 0,
      closedCount: 0,
      failedCount: 0,
    })),
    deleteAllSessions: vi.fn(),
    deleteSessionLineage: vi.fn(),
    deleteSession: vi.fn(),
    exportSessionData: vi.fn(),
    filterSessionEntriesByTimeRange: vi.fn(() => undefined),
    getSessionLibraryOverview: vi.fn(),
    importSessionRecords: vi.fn(),
    listSessionLineagesPage: vi.fn(),
    listSessionLineageSegments: vi.fn(),
    listSessionsPage: vi.fn(),
    loadSession: vi.fn(),
    loadSessionsByIds: vi.fn(),
    searchSessionLineagesPage: vi.fn(),
    searchSessions: vi.fn(),
    SESSION_NOTE_MAX_LENGTH: 4096,
    updateSessionContent: vi.fn(),
    updateSessionMetadata: vi.fn(),
    updateSessionLineageMetadata: vi.fn(),
  };
});

vi.mock("../src/shared/chrome-api", () => chromeApiMocks);
vi.mock("../src/history/page-blob-download", () => pageBlobDownloadMocks);
vi.mock("../src/storage/settings-store", () => settingsStoreMocks);
vi.mock("../src/storage/session-store", () => sessionStoreMocks);

import App from "../src/history/App";

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return {
    promise,
    resolve,
    reject,
  };
}

function buildSession(overrides: Partial<SessionRecord> = {}) {
  return {
    ...buildSessionBase(),
    ...overrides,
  };
}

function buildSessionBase(): SessionRecord {
  return {
    id: "session_history_1",
    version: "3",
    title: "정무위",
    committeeName: "정무위원회",
    sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
    startedAt: "2026-03-10T09:00:00.000Z",
    endedAt: "2026-03-10T09:00:03.000Z",
    createdAt: "2026-03-10T09:00:00.000Z",
    updatedAt: "2026-03-10T09:00:03.000Z",
    subtitleCount: 1,
    charCount: 8,
    status: "saved" as const,
    starred: false,
    pinnedAt: null,
    note: "",
    entries: [
      {
        id: "entry_1",
        text: "테스트 자막",
        timestamp: "2026-03-10T09:00:00.000Z",
        startTime: "2026-03-10T09:00:00.000Z",
        endTime: "2026-03-10T09:00:02.000Z",
      },
    ],
  };
}

function buildLineageSummary(session: SessionRecord) {
  const lineageId = session.lineageId ?? session.id;
  return {
    lineageId,
    representativeSessionId: session.id,
    title: session.title,
    committeeName: session.committeeName,
    sourceUrl: session.sourceUrl,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    updatedAt: session.updatedAt,
    segmentCount: 1,
    subtitleCount: session.subtitleCount,
    charCount: session.charCount,
    status: session.status,
    starred: session.starred,
    pinnedAt: session.pinnedAt,
    note: session.note,
    sessionIds: [session.id],
    representativeSession: session,
  };
}

describe("history app", () => {
  const storageListeners: Array<
    (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => void
  > = [];

  beforeEach(() => {
    vi.clearAllMocks();
    storageListeners.length = 0;

    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: {
        storage: {
          onChanged: {
            addListener: vi.fn((listener) => {
              storageListeners.push(listener);
            }),
            removeListener: vi.fn((listener) => {
              const index = storageListeners.indexOf(listener);
              if (index >= 0) {
                storageListeners.splice(index, 1);
              }
            }),
          },
        },
      },
    });

    vi.spyOn(window, "confirm").mockReturnValue(true);

    settingsStoreMocks.getSettings.mockResolvedValue({
      autoScroll: true,
      segmentPreset: "balanced",
      keepaliveIntervalMs: 1000,
      pollingFallbackIntervalMs: 200,
      maxBufferLength: 50000,
      maxEntriesPerSegment: 2000,
      maxCharsPerSegment: 120000,
      maxSegmentDurationMinutes: 90,
      noiseFilterEnabled: true,
      recentDuplicateMinLength: 8,
      filenamePattern: "{date}_{committee}_{time}",
      txtExportTimestampsEnabled: false,
      txtExportSpeakerEnabled: false,
      txtExportEntryNotesEnabled: false,
      panelSpeakerHighlightEnabled: false,
      runningAutoSaveEnabled: true,
      runningAutoSaveDebounceMs: 800,
      recentCopyLineCount: 5,
      debugLogging: false,
      autoStartEnabled: true,
      filterUnconfirmedEnabled: true,
    });

    const session = buildSession();
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(session)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionsPage.mockResolvedValue({
      sessions: [session],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(session)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.loadSession.mockResolvedValue(session);
    sessionStoreMocks.listSessionLineageSegments.mockResolvedValue([session]);
    sessionStoreMocks.loadSessionsByIds.mockImplementation(
      async (ids: string[]) => (ids.includes(session.id) ? [session] : []),
    );
    sessionStoreMocks.searchSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(session)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.getSessionLibraryOverview.mockResolvedValue({
      totalCount: 1,
      previewSessions: [
        {
          id: session.id,
          title: session.title,
          committeeName: session.committeeName,
          updatedAt: session.updatedAt,
        },
      ],
    });
    sessionStoreMocks.deleteAllSessions.mockResolvedValue(undefined);
    sessionStoreMocks.deleteSessionLineage.mockResolvedValue(undefined);
    sessionStoreMocks.buildSessionLibraryBackupExport.mockResolvedValue({
      sessionCount: 1,
      payload: {
        filename: "backup.json",
        format: "json",
        mimeType: "application/json;charset=utf-8",
        content: "{}",
      },
    });
    sessionStoreMocks.buildSessionLibraryBackupPartExports.mockResolvedValue({
      groupId: "group_single",
      totalParts: 1,
      sessionCount: 1,
      parts: [
        {
          part: 1,
          total: 1,
          sessionCount: 1,
          payload: {
            filename: "backup.json",
            format: "json",
            mimeType: "application/json;charset=utf-8",
            content: "[]",
          },
        },
      ],
    });
    sessionStoreMocks.updateSessionMetadata.mockResolvedValue(session);
    sessionStoreMocks.updateSessionLineageMetadata.mockResolvedValue([session]);
    chromeApiMocks.sendRuntimeMessage.mockResolvedValue({ ok: true });
    pageBlobDownloadMocks.downloadPageBlobExport.mockResolvedValue(101);
  });

  it("shows a user-facing error when reopening the source page fails", async () => {
    chromeApiMocks.createTab.mockRejectedValueOnce(new Error("reopen failed"));

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });
    fireEvent.click(screen.getByRole("button", { name: "원본 페이지 열기" }));

    await waitFor(() => {
      expect(screen.getByText("reopen failed")).toBeTruthy();
    });
  });

  it("jumps from a search hit to the matching entry in its segment", async () => {
    const segmentOne = buildSession({
      id: "search_seg_1",
      lineageId: "search_lineage",
      segmentNumber: 1,
      title: "정무위",
      committeeName: "정무위원회",
      entries: [
        {
          id: "search_plain_entry",
          text: "평범한 발언",
          timestamp: "2026-03-10T09:00:00.000Z",
          startTime: "2026-03-10T09:00:00.000Z",
          endTime: "2026-03-10T09:00:02.000Z",
        },
      ],
    });
    const segmentTwo = buildSession({
      id: "search_seg_2",
      lineageId: "search_lineage",
      segmentNumber: 2,
      title: "정무위",
      committeeName: "정무위원회",
      entries: [
        {
          id: "search_hit_entry",
          text: "예산안 질의 발언",
          timestamp: "2026-03-10T09:00:00.000Z",
          startTime: "2026-03-10T09:00:00.000Z",
          endTime: "2026-03-10T09:00:02.000Z",
        },
      ],
    });
    const summary = buildLineageSummary(segmentOne);
    summary.segmentCount = 2;
    summary.sessionIds = [segmentOne.id, segmentTwo.id];
    sessionStoreMocks.searchSessionLineagesPage.mockResolvedValue({
      lineages: [summary],
      totalCount: 1,
      page: 1,
      pageSize: 200,
      hits: {
        search_lineage: {
          sessionId: "search_seg_2",
          entryId: "search_hit_entry",
          field: "entry",
          snippet: "예산안 질의 발언",
          segmentNumber: 2,
        },
      },
    });
    sessionStoreMocks.listSessionLineageSegments.mockResolvedValue([
      segmentOne,
      segmentTwo,
    ]);

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });

    fireEvent.change(
      screen.getByRole("searchbox", { name: "전체 기록 검색" }),
      { target: { value: "예산안" } },
    );
    await screen.findByText(/일치 자막.*분할 2/);

    fireEvent.click(screen.getByRole("button", { name: /예산안 질의 발언/ }));
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("data-entry-id")).toBe(
        "search_hit_entry",
      );
    });
  });

  it("disables reopen when source url is not a supported assembly player url", async () => {
    const unsupportedSession = buildSession({
      sourceUrl: "https://example.com/not-supported",
    });
    sessionStoreMocks.listSessionsPage.mockResolvedValueOnce({
      sessions: [unsupportedSession],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValueOnce({
      lineages: [buildLineageSummary(unsupportedSession)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.loadSession.mockResolvedValueOnce(unsupportedSession);
    sessionStoreMocks.loadSessionsByIds.mockImplementationOnce(
      async (ids: string[]) =>
        ids.includes(unsupportedSession.id) ? [unsupportedSession] : [],
    );

    render(<App />);
    const reopenButton = await screen.findByRole("button", {
      name: "원본 페이지 열기",
    });

    expect((reopenButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(reopenButton);
    expect(chromeApiMocks.createTab).not.toHaveBeenCalled();
  });

  it("shows a segment badge for segmented session records", async () => {
    const segmentedSession = buildSession({
      id: "session_segmented_2",
      lineageId: "lineage_segmented",
      segmentNumber: 2,
    });
    sessionStoreMocks.listSessionsPage.mockResolvedValueOnce({
      sessions: [segmentedSession],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValueOnce({
      lineages: [buildLineageSummary(segmentedSession)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.loadSession.mockResolvedValueOnce(segmentedSession);
    sessionStoreMocks.loadSessionsByIds.mockImplementationOnce(
      async (ids: string[]) =>
        ids.includes(segmentedSession.id) ? [segmentedSession] : [],
    );

    render(<App />);

    const badges = await screen.findAllByText("세그먼트 2");
    expect(badges.length).toBeGreaterThan(0);
  });

  it("switches to lineage-wide export when the merged lineage view is enabled", async () => {
    const segmentOne = buildSession({
      id: "lineage_history",
      title: "국회 본회의",
      committeeName: "정무위원회",
      lineageId: "lineage_history",
      segmentNumber: 1,
      entries: [
        {
          id: "entry_segment_1",
          text: "첫 번째 세그먼트",
          timestamp: "2026-03-10T09:00:00.000Z",
          startTime: "2026-03-10T09:00:00.000Z",
          endTime: "2026-03-10T09:00:02.000Z",
        },
      ],
      subtitleCount: 1,
      charCount: 9,
    });
    const segmentTwo = buildSession({
      id: "lineage_history_2",
      title: "국회 본회의",
      committeeName: "정무위원회",
      startedAt: "2026-03-10T09:10:00.000Z",
      endedAt: "2026-03-10T09:12:00.000Z",
      createdAt: "2026-03-10T09:10:00.000Z",
      updatedAt: "2026-03-10T09:12:00.000Z",
      lineageId: "lineage_history",
      segmentNumber: 2,
      entries: [
        {
          id: "entry_segment_2",
          text: "두 번째 세그먼트",
          timestamp: "2026-03-10T09:11:00.000Z",
          startTime: "2026-03-10T09:11:00.000Z",
          endTime: "2026-03-10T09:11:02.000Z",
        },
      ],
      subtitleCount: 1,
      charCount: 9,
    });

    sessionStoreMocks.listSessionsPage.mockResolvedValueOnce({
      sessions: [segmentOne, segmentTwo],
      totalCount: 2,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValueOnce({
      lineages: [
        {
          ...buildLineageSummary(segmentTwo),
          lineageId: "lineage_history",
          representativeSessionId: segmentOne.id,
          representativeSession: segmentOne,
          segmentCount: 2,
          subtitleCount: 2,
          charCount: 18,
          sessionIds: [segmentOne.id, segmentTwo.id],
        },
      ],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.loadSession.mockResolvedValueOnce(segmentOne);
    sessionStoreMocks.listSessionLineageSegments.mockResolvedValueOnce([
      segmentOne,
      segmentTwo,
    ]);
    sessionStoreMocks.loadSessionsByIds.mockImplementationOnce(
      async (ids: string[]) =>
        [segmentOne, segmentTwo].filter((session) => ids.includes(session.id)),
    );

    render(<App />);

    await screen.findByRole("button", { name: "현재 세그먼트 보기" });
    fireEvent.click(screen.getByRole("button", { name: "텍스트(TXT)" }));

    await waitFor(() => {
      expect(chromeApiMocks.sendRuntimeMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "DOWNLOAD_SESSION_LINEAGE_EXPORT",
          lineageId: "lineage_history",
          format: "txt",
        }),
      );
    });
  });

  it("shows a user-facing error when exporting fails", async () => {
    chromeApiMocks.sendRuntimeMessage.mockRejectedValueOnce(
      new Error("export failed"),
    );

    render(<App />);
    await screen.findByRole("button", { name: "텍스트(TXT)" });
    fireEvent.click(screen.getByRole("button", { name: "텍스트(TXT)" }));

    await waitFor(() => {
      expect(screen.getByText("export failed")).toBeTruthy();
    });
  });

  it("maps oversized download request errors to a user-facing export message", async () => {
    chromeApiMocks.sendRuntimeMessage.mockResolvedValueOnce({
      ok: false,
      error: "Message length exceeded",
    });

    render(<App />);
    await screen.findByRole("button", { name: "텍스트(TXT)" });
    fireEvent.click(screen.getByRole("button", { name: "텍스트(TXT)" }));

    await waitFor(() => {
      const message = screen.getByText(
        (content) =>
          content.includes("저장 요청을 전송하지 못했습니다") &&
          content.includes("부분 저장을 시도해 주세요"),
      );
      expect(message).toBeTruthy();
    });
  });

  it("passes the TXT timestamp setting through when exporting", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "텍스트(TXT)" });
    fireEvent.click(screen.getByRole("button", { name: "텍스트(TXT)" }));

    await waitFor(() => {
      expect(chromeApiMocks.sendRuntimeMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "DOWNLOAD_SESSION_EXPORT",
          sessionId: "session_history_1",
          format: "txt",
          filenamePattern: "{date}_{committee}_{time}",
          txtExportTimestampsEnabled: false,
          txtExportEntryNotesEnabled: false,
          entryIds: undefined,
        }),
      );
    });
  });

  it("does not download an empty file when the time range matches nothing", async () => {
    const session = buildSession();
    const setMessage = vi.fn();
    const { result } = renderHook(() =>
      useHistoryTransfer({
        selectedSession: session,
        displaySession: session,
        selectedLineageId: session.id,
        availableLineageSessions: [session],
        showingLineageView: false,
        filenamePattern: "{date}_{committee}",
        txtExportTimestampsEnabled: false,
        txtExportSpeakerEnabled: false,
        txtExportEntryNotesEnabled: false,
        isBusy: () => false,
        setMessage,
        requestRefresh: vi.fn(),
      }),
    );
    act(() => {
      result.current.setExportTimeFrom("2099-01-01T00:01");
    });
    await act(async () => {
      await result.current.handleExport("txt");
    });
    expect(setMessage).toHaveBeenCalledWith(
      expect.stringContaining("지정한 시간 범위에 해당하는 자막이 없습니다"),
    );
    expect(chromeApiMocks.sendRuntimeMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "DOWNLOAD_SESSION_EXPORT" }),
    );
  });

  it("passes the entry note export setting through when exporting", async () => {
    const baseSettings = await settingsStoreMocks.getSettings();
    settingsStoreMocks.getSettings.mockResolvedValue({
      ...baseSettings,
      txtExportEntryNotesEnabled: true,
    });
    render(<App />);
    await screen.findByRole("button", { name: "텍스트(TXT)" });
    // 설정 로드 effect 가 반영된 뒤 내보낸다.
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: "텍스트(TXT)" }));

    await waitFor(() => {
      expect(chromeApiMocks.sendRuntimeMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "DOWNLOAD_SESSION_EXPORT",
          format: "txt",
          txtExportEntryNotesEnabled: true,
        }),
      );
    });
  });

  it("uses the library overview helper for delete-all confirmation", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });
    await screen.findByRole("button", { name: "전체 삭제" });
    fireEvent.click(screen.getByRole("button", { name: "전체 삭제" }));

    await waitFor(() => {
      expect(sessionStoreMocks.getSessionLibraryOverview).toHaveBeenCalled();
      expect(sessionStoreMocks.deleteAllSessions).toHaveBeenCalled();
    });
  });

  it("uses the backup export helper for full-library JSON backup", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "전체 JSON 백업" });
    fireEvent.click(screen.getByRole("button", { name: "전체 JSON 백업" }));

    await waitFor(() => {
      expect(
        sessionStoreMocks.buildSessionLibraryBackupPartExports,
      ).toHaveBeenCalled();
      expect(pageBlobDownloadMocks.downloadPageBlobExport).toHaveBeenCalledWith(
        expect.objectContaining({
          filename: "backup.json",
        }),
        expect.objectContaining({ waitForCompletion: true }),
      );
      expect(chromeApiMocks.sendRuntimeMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({
          type: "DOWNLOAD_REQUEST",
        }),
      );
    });
  });

  it("downloads every part of a split backup in order", async () => {
    const partPayload = (part: number) => ({
      filename: `backup_part0${part}of02.json`,
      format: "json",
      mimeType: "application/json;charset=utf-8",
      content: `{"part":${part}}`,
    });
    sessionStoreMocks.buildSessionLibraryBackupPartExports.mockResolvedValue({
      groupId: "group_split",
      totalParts: 2,
      sessionCount: 4,
      parts: [
        { part: 1, total: 2, sessionCount: 2, payload: partPayload(1) },
        { part: 2, total: 2, sessionCount: 2, payload: partPayload(2) },
      ],
    });
    pageBlobDownloadMocks.downloadPageBlobExport.mockResolvedValue(undefined);

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });

    fireEvent.click(screen.getByRole("button", { name: "전체 JSON 백업" }));

    await waitFor(() =>
      expect(
        pageBlobDownloadMocks.downloadPageBlobExport,
      ).toHaveBeenCalledTimes(2),
    );
    expect(
      pageBlobDownloadMocks.downloadPageBlobExport,
    ).toHaveBeenNthCalledWith(
      1,
      partPayload(1),
      expect.objectContaining({ waitForCompletion: true }),
    );
    expect(
      pageBlobDownloadMocks.downloadPageBlobExport,
    ).toHaveBeenNthCalledWith(
      2,
      partPayload(2),
      expect.objectContaining({ waitForCompletion: true }),
    );
    await screen.findByText(
      "저장된 기록 4건을 2개 파일로 나눠 JSON 백업을 시작했습니다.",
    );
  });

  it("resumes a backup at the failed part without regenerating already saved parts", async () => {
    const parts = [1, 2, 3].map((part) => ({
      part,
      total: 3,
      sessionCount: 1,
      payload: {
        filename: `part-${part}.json`,
        format: "json",
        mimeType: "application/json",
        content: "{}",
      },
    }));
    sessionStoreMocks.buildSessionLibraryBackupPartExports.mockResolvedValue({
      groupId: "resume",
      totalParts: 3,
      sessionCount: 3,
      parts,
    });
    pageBlobDownloadMocks.downloadPageBlobExport
      .mockResolvedValueOnce(101)
      .mockRejectedValueOnce(new Error("interrupted"));
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "전체 JSON 백업" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "남은 백업 다운로드" }),
    );
    await screen.findByText(
      "저장된 기록 3건을 3개 파일로 나눠 JSON 백업을 시작했습니다.",
    );
    expect(
      sessionStoreMocks.buildSessionLibraryBackupPartExports,
    ).toHaveBeenCalledTimes(1);
    expect(
      pageBlobDownloadMocks.downloadPageBlobExport.mock.calls.map(
        ([payload]) => payload.filename,
      ),
    ).toEqual(["part-1.json", "part-2.json", "part-2.json", "part-3.json"]);
  });

  it("imports records from every selected JSON file at once", async () => {
    const bundle = (ids: string[]) => ({
      kind: "assembly-subtitle-session-backup",
      version: "1",
      exportedAt: "2026-03-10T09:00:00.000Z",
      sessions: ids.map((id) => buildSession({ id })),
    });
    sessionStoreMocks.importSessionRecords.mockResolvedValue({
      addedCount: 2,
      updatedCount: 0,
      keptCount: 0,
      failedCount: 0,
    });

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });

    const fileOne = {
      name: "backup_part01of02.json",
      size: 128,
      text: vi.fn(async () => JSON.stringify(bundle(["session_import_1"]))),
    };
    const fileTwo = {
      name: "backup_part02of02.json",
      size: 128,
      text: vi.fn(async () => JSON.stringify(bundle(["session_import_2"]))),
    };
    const importInput = document.querySelector(
      ".hidden-file-input",
    ) as HTMLInputElement | null;
    expect(importInput).not.toBeNull();
    fireEvent.change(importInput!, {
      target: { files: [fileOne, fileTwo] },
    });

    await waitFor(() =>
      expect(sessionStoreMocks.importSessionRecords).toHaveBeenCalledTimes(1),
    );
    const imported = sessionStoreMocks.importSessionRecords.mock.calls[0]?.[0];
    expect(imported.map((record: { id: string }) => record.id).sort()).toEqual([
      "session_import_1",
      "session_import_2",
    ]);
    await screen.findByText(/JSON 가져오기를 완료했습니다. 추가 2건/);
  });

  it("refuses an import batch over the aggregate size limit before reading", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });

    const bigFileOne = {
      name: "big_part01of02.json",
      size: 60 * 1024 * 1024,
      text: vi.fn(async () => "{}"),
    };
    const bigFileTwo = {
      name: "big_part02of02.json",
      size: 60 * 1024 * 1024,
      text: vi.fn(async () => "{}"),
    };
    const importInput = document.querySelector(
      ".hidden-file-input",
    ) as HTMLInputElement | null;
    expect(importInput).not.toBeNull();
    fireEvent.change(importInput!, {
      target: { files: [bigFileOne, bigFileTwo] },
    });

    await screen.findByText(/가져올 파일 합계가 100 MiB를 넘습니다/);
    expect(bigFileOne.text).not.toHaveBeenCalled();
    expect(bigFileTwo.text).not.toHaveBeenCalled();
    expect(sessionStoreMocks.importSessionRecords).not.toHaveBeenCalled();
  });

  it("imports the readable parts and names the broken file", async () => {
    sessionStoreMocks.importSessionRecords.mockResolvedValue({
      addedCount: 1,
      updatedCount: 0,
      keptCount: 0,
      failedCount: 0,
    });

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });

    const brokenFile = {
      name: "broken.json",
      size: 16,
      text: vi.fn(async () => "{ not json"),
    };
    const goodFile = {
      name: "good.json",
      size: 128,
      text: vi.fn(async () =>
        JSON.stringify({
          kind: "assembly-subtitle-session-backup",
          version: "1",
          exportedAt: "2026-03-10T09:00:00.000Z",
          sessions: [buildSession({ id: "session_import_good" })],
        }),
      ),
    };
    const importInput = document.querySelector(
      ".hidden-file-input",
    ) as HTMLInputElement | null;
    expect(importInput).not.toBeNull();
    fireEvent.change(importInput!, {
      target: { files: [brokenFile, goodFile] },
    });

    await waitFor(() =>
      expect(sessionStoreMocks.importSessionRecords).toHaveBeenCalledTimes(1),
    );
    await screen.findByText(/읽지 못한 파일: broken\.json/);
  });

  it("shows backup progress, locks only JSON tasks, and supports cancellation", async () => {
    const deferred = createDeferred<{
      groupId: string;
      totalParts: number;
      sessionCount: number;
      parts: Array<{
        part: number;
        total: number;
        sessionCount: number;
        payload: {
          filename: string;
          format: "json";
          mimeType: string;
          content: string;
        };
      }>;
    }>();
    sessionStoreMocks.buildSessionLibraryBackupPartExports.mockImplementationOnce(
      async (options) => {
        options?.onProgress?.({
          kind: "backup",
          phase: "collect",
          completed: 1,
          total: 3,
          message: "전체 JSON 백업을 준비하고 있습니다. (1 / 3)",
        });
        return deferred.promise;
      },
    );

    render(<App />);
    const backupButton = await screen.findByRole("button", {
      name: "전체 JSON 백업",
    });
    const importButton = screen.getByRole("button", { name: "JSON 가져오기" });
    const deleteAllButton = screen.getByRole("button", { name: "전체 삭제" });

    fireEvent.click(backupButton);

    await waitFor(() => {
      expect(backupButton.hasAttribute("disabled")).toBe(true);
      expect(importButton.hasAttribute("disabled")).toBe(true);
      expect(deleteAllButton.hasAttribute("disabled")).toBe(false);
      expect(screen.getByText("단계: 기록 수집")).toBeTruthy();
      expect(screen.getByText("진행: 1 / 3")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "취소" }));

    await waitFor(() => {
      expect(
        sessionStoreMocks.buildSessionLibraryBackupPartExports,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          signal: expect.objectContaining({ aborted: true }),
        }),
      );
    });
    deferred.reject(new DOMException("backup aborted", "AbortError"));

    await waitFor(() => {
      expect(backupButton.hasAttribute("disabled")).toBe(false);
      expect(importButton.hasAttribute("disabled")).toBe(false);
      expect(screen.getByText("전체 JSON 백업을 취소했습니다.")).toBeTruthy();
    });
  });

  it("shows a busy message instead of silently dropping a JSON import during another JSON task", async () => {
    const deferred = createDeferred<void>();
    sessionStoreMocks.deleteAllSessions.mockImplementationOnce(
      () => deferred.promise,
    );

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });
    fireEvent.click(await screen.findByRole("button", { name: "전체 삭제" }));

    await waitFor(() => {
      expect(
        (
          document.querySelector(
            ".hidden-file-input",
          ) as HTMLInputElement | null
        )?.disabled,
      ).toBe(true);
    });

    const importInput = document.querySelector(
      ".hidden-file-input",
    ) as HTMLInputElement | null;
    expect(importInput).not.toBeNull();
    fireEvent.change(importInput!, {
      target: {
        files: [{ name: "roundtrip.json" }],
      },
    });

    await waitFor(() => {
      expect(
        screen.getByText(
          "다른 JSON 작업이 진행 중입니다. 완료된 후 다시 시도해주세요.",
        ),
      ).toBeTruthy();
    });
    expect(sessionStoreMocks.importSessionRecords).not.toHaveBeenCalled();

    deferred.resolve(undefined);

    await waitFor(() => {
      expect(
        screen.getByText("저장된 기록 1건을 모두 삭제했습니다."),
      ).toBeTruthy();
    });
  });

  it("shows a partial import summary when JSON import is cancelled after some writes", async () => {
    const deferred = createDeferred<{
      addedCount: number;
      updatedCount: number;
      keptCount: number;
      failedCount: number;
    }>();
    sessionStoreMocks.importSessionRecords.mockImplementationOnce(
      async (_records, options) => {
        options?.onProgress?.({
          kind: "import",
          phase: "write",
          completed: 1,
          total: 2,
          message: "JSON 가져오기를 진행하고 있습니다. (1 / 2)",
        });
        return deferred.promise;
      },
    );

    render(<App />);
    await screen.findByRole("button", { name: "JSON 가져오기" });

    const importInput = document.querySelector(
      ".hidden-file-input",
    ) as HTMLInputElement | null;
    expect(importInput).not.toBeNull();

    const file = {
      name: "backup.json",
      type: "application/json",
      text: vi.fn().mockResolvedValue(
        JSON.stringify({
          kind: "assembly-subtitle-session-backup",
          version: "1",
          exportedAt: "2026-03-10T09:00:00.000Z",
          sessions: [
            buildSession({
              id: "session_import_a",
              updatedAt: "2026-03-10T09:00:04.000Z",
            }),
            buildSession({
              id: "session_import_b",
              updatedAt: "2026-03-10T09:00:05.000Z",
            }),
          ],
        }),
      ),
    } as unknown as File;

    fireEvent.change(importInput!, {
      target: {
        files: [file],
      },
    });

    await waitFor(() => {
      expect(screen.getByText("단계: 기록 저장")).toBeTruthy();
      expect(screen.getByText("진행: 1 / 2")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "취소" }));

    await waitFor(() => {
      expect(sessionStoreMocks.importSessionRecords).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          signal: expect.objectContaining({ aborted: true }),
        }),
      );
    });

    deferred.reject(
      Object.assign(new DOMException("import aborted", "AbortError"), {
        summary: {
          addedCount: 1,
          updatedCount: 0,
          keptCount: 0,
          failedCount: 0,
        },
      }),
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          "JSON 가져오기를 취소했습니다. 추가 1건 / 갱신 0건 / 유지 0건 / 실패 0건 / 무효 0건",
        ),
      ).toBeTruthy();
    });
  });

  it("shows a cancellation message when import is aborted during the read phase", async () => {
    const firstChunk = createDeferred<ArrayBuffer>();

    render(<App />);
    await screen.findByRole("button", { name: "JSON 가져오기" });

    const importInput = document.querySelector(
      ".hidden-file-input",
    ) as HTMLInputElement | null;
    expect(importInput).not.toBeNull();

    const file = {
      name: "backup.json",
      type: "application/json",
      size: 8,
      slice: vi.fn((start: number, end: number) => ({
        arrayBuffer: vi.fn(() => {
          if (start === 0 && end === 8) {
            return firstChunk.promise;
          }
          return Promise.resolve(new ArrayBuffer(0));
        }),
      })),
      text: vi.fn(),
    } as unknown as File;

    fireEvent.change(importInput!, {
      target: {
        files: [file],
      },
    });

    await screen.findByRole("button", { name: "취소" });
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    firstChunk.resolve(new TextEncoder().encode('{"a":1}').buffer);

    await waitFor(() => {
      expect(screen.getByText("JSON 가져오기를 취소했습니다.")).toBeTruthy();
    });
    expect(sessionStoreMocks.importSessionRecords).not.toHaveBeenCalled();
  });

  it("blocks oversized JSON imports before parsing or writing", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "JSON 가져오기" });

    const importInput = document.querySelector(
      ".hidden-file-input",
    ) as HTMLInputElement | null;
    expect(importInput).not.toBeNull();

    const file = {
      name: "oversized.json",
      type: "application/json",
      size: SESSION_LIBRARY_TRANSFER_LIMIT_BYTES + 1,
      text: vi.fn(),
    } as unknown as File;

    fireEvent.change(importInput!, {
      target: {
        files: [file],
      },
    });

    await waitFor(() => {
      expect(
        screen.getByText(
          /JSON 가져오기 작업은 25 MiB 이하에서만 지원합니다\..*각 세그먼트 전체/,
        ),
      ).toBeTruthy();
    });
    expect(sessionStoreMocks.importSessionRecords).not.toHaveBeenCalled();
  });

  it("uses the metadata update helper for favorites and notes", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "즐겨찾기 추가" });

    fireEvent.click(screen.getByRole("button", { name: "즐겨찾기 추가" }));

    await waitFor(() => {
      expect(
        sessionStoreMocks.updateSessionLineageMetadata,
      ).toHaveBeenCalledWith(
        "session_history_1",
        expect.objectContaining({
          starred: true,
          pinnedAt: expect.any(String),
        }),
      );
    });

    const noteInput = document.querySelector(
      "textarea",
    ) as HTMLTextAreaElement | null;
    expect(noteInput).not.toBeNull();
    fireEvent.change(noteInput!, { target: { value: "새 메모" } });
    fireEvent.click(screen.getByRole("button", { name: "메모 저장" }));

    await waitFor(() => {
      expect(
        sessionStoreMocks.updateSessionLineageMetadata,
      ).toHaveBeenCalledWith(
        "session_history_1",
        expect.objectContaining({
          note: "새 메모",
        }),
      );
    });
  });

  it("keeps a dirty note draft when the session library revision refreshes the same selection", async () => {
    render(<App />);
    const notePlaceholder = "이 기록에 대한 메모를 남겨두세요.";
    const noteInput = await screen.findByPlaceholderText(notePlaceholder);
    fireEvent.change(noteInput, { target: { value: "draft note" } });
    await screen.findByDisplayValue("draft note");

    sessionStoreMocks.listSessionLineagesPage.mockResolvedValueOnce({
      lineages: [
        buildLineageSummary(
          buildSession({
            note: "saved note",
            updatedAt: "2026-03-10T09:00:10.000Z",
          }),
        ),
      ],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });

    await act(async () => {
      storageListeners.forEach((listener) =>
        listener(
          {
            [SESSION_LIBRARY_REVISION_STORAGE_KEY]: {
              oldValue: "old",
              newValue: "new",
            },
          },
          "local",
        ),
      );
    });

    await waitFor(() => {
      expect(sessionStoreMocks.listSessionLineagesPage).toHaveBeenCalledTimes(
        2,
      );
    });
    expect(screen.getByDisplayValue("draft note")).toBe(noteInput);
  });

  it("discards a dirty note draft after confirmed refresh", async () => {
    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });
    await screen.findByRole("button", { name: "목록 새로고침" });

    const noteInput = document.querySelector(
      "textarea",
    ) as HTMLTextAreaElement | null;
    expect(noteInput).not.toBeNull();
    fireEvent.change(noteInput!, { target: { value: "draft note" } });

    fireEvent.click(screen.getByRole("button", { name: "목록 새로고침" }));

    await waitFor(() => {
      expect(noteInput?.value).toBe("");
    });
  });

  it("discards a dirty note draft after confirmed filter change when the same session remains selected", async () => {
    const starredSession = buildSession({
      starred: true,
    });

    sessionStoreMocks.listSessionsPage.mockImplementation(async () => ({
      sessions: [starredSession],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    }));
    sessionStoreMocks.listSessionLineagesPage.mockImplementation(async () => ({
      lineages: [buildLineageSummary(starredSession)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    }));
    sessionStoreMocks.loadSession.mockResolvedValue(starredSession);
    sessionStoreMocks.loadSessionsByIds.mockImplementation(
      async (ids: string[]) =>
        ids.includes(starredSession.id) ? [starredSession] : [],
    );

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });
    await screen.findByRole("button", { name: "즐겨찾기만 보기" });

    const noteInput = document.querySelector(
      "textarea",
    ) as HTMLTextAreaElement | null;
    expect(noteInput).not.toBeNull();
    fireEvent.change(noteInput!, { target: { value: "draft note" } });

    fireEvent.click(screen.getByRole("button", { name: "즐겨찾기만 보기" }));

    await waitFor(() => {
      expect(noteInput?.value).toBe("");
    });
  });

  it("uses lineage-first search when history filters are active", async () => {
    const matchedSession = buildSession({
      id: "session_search_match",
      title: "민생 예산",
      committeeName: "민생 예산",
      tags: ["예산"],
      category: "재정",
    });
    sessionStoreMocks.searchSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(matchedSession)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });

    fireEvent.change(
      screen.getByPlaceholderText("전체 기록에서 제목, 메모, 자막 찾기"),
      {
        target: { value: "민생" },
      },
    );
    fireEvent.change(screen.getByPlaceholderText("태그 필터"), {
      target: { value: "예산" },
    });
    fireEvent.change(screen.getByPlaceholderText("카테고리 필터"), {
      target: { value: "재정" },
    });

    await waitFor(() => {
      expect(sessionStoreMocks.searchSessionLineagesPage).toHaveBeenCalledWith(
        expect.objectContaining({
          query: "민생",
          tag: "예산",
          category: "재정",
          highlightedOnly: false,
          starredOnly: false,
        }),
      );
    });
    expect(screen.getAllByText("민생 예산").length).toBeGreaterThan(0);
  });

  it("disables structural entry edits while a selected session is still capturing", async () => {
    const session = buildSession({
      status: "running",
      updatedAt: new Date().toISOString(),
      endedAt: null,
      subtitleCount: 2,
      entries: [
        {
          id: "entry_1",
          text: "첫번째",
          timestamp: "2026-03-10T09:00:00.000Z",
          startTime: "2026-03-10T09:00:00.000Z",
          endTime: "2026-03-10T09:00:01.000Z",
        },
        {
          id: "entry_2",
          text: "두번째",
          timestamp: "2026-03-10T09:00:01.000Z",
          startTime: "2026-03-10T09:00:01.000Z",
          endTime: "2026-03-10T09:00:02.000Z",
        },
      ],
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(session)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.loadSession.mockResolvedValue(session);
    sessionStoreMocks.listSessionLineageSegments.mockResolvedValue([session]);
    sessionStoreMocks.loadSessionsByIds.mockImplementation(
      async (ids: string[]) => (ids.includes(session.id) ? [session] : []),
    );

    render(<App />);
    const firstCheckbox = await screen.findByLabelText("첫번째 항목 선택");
    // 고른 항목이 없으면 선택 전용 버튼을 보이지 않는다.
    expect(screen.queryByRole("button", { name: "선택 병합" })).toBeNull();
    fireEvent.click(firstCheckbox);
    fireEvent.click(screen.getByLabelText("두번째 항목 선택"));

    expect(
      (screen.getByRole("button", { name: "선택 병합" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "선택 분할" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    const entryDeleteButton = screen
      .getAllByRole("button", { name: "선택 삭제" })
      .find((button) =>
        button.getAttribute("title")?.includes("수집 중인 기록"),
      );
    expect((entryDeleteButton as HTMLButtonElement | undefined)?.disabled).toBe(
      true,
    );
    expect(screen.getByText(/수집 중인 기록입니다/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "삭제" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (
        screen.getAllByRole("button", {
          name: "중요 표시",
        })[0] as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (screen.getAllByRole("button", { name: "수정" })[0] as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("saves inline entry text, speaker, labels, and note metadata", async () => {
    const session = buildSession({
      speakerLabels: { primary: "위원장" },
      entries: [
        {
          ...buildSessionBase().entries[0],
          speakerChannel: "primary" as const,
        },
      ],
    });
    sessionStoreMocks.listSessionsPage.mockResolvedValue({
      sessions: [session],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(session)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.loadSession.mockResolvedValue(session);
    sessionStoreMocks.loadSessionsByIds.mockImplementation(
      async (ids: string[]) => (ids.includes(session.id) ? [session] : []),
    );
    sessionStoreMocks.updateSessionContent.mockImplementationOnce(
      async (_sessionId: string, patch: SessionContentPatch) => ({
        ...session,
        entries: patch.entries ?? session.entries,
        subtitleCount: patch.entries?.length ?? session.entries.length,
        charCount: (patch.entries ?? session.entries).reduce(
          (total: number, entry: SubtitleEntry) => total + entry.text.length,
          0,
        ),
        updatedAt: "2026-03-10T09:00:04.000Z",
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "수정" }));

    fireEvent.change(screen.getByDisplayValue("테스트 자막"), {
      target: { value: "수정된 자막" },
    });
    fireEvent.change(screen.getByPlaceholderText("이 자막의 발언자 이름"), {
      target: { value: "위원장" },
    });
    fireEvent.change(screen.getByPlaceholderText("라벨을 쉼표로 구분"), {
      target: { value: "핵심, 검토" },
    });
    fireEvent.change(screen.getByPlaceholderText("이 자막의 메모"), {
      target: { value: "후속 확인" },
    });
    fireEvent.click(screen.getByRole("button", { name: "수정 저장" }));

    await waitFor(() => {
      expect(sessionStoreMocks.updateSessionContent).toHaveBeenCalledWith(
        "session_history_1",
        expect.objectContaining({
          entryEdit: {
            id: "entry_1",
            expected: expect.objectContaining({ text: "테스트 자막" }),
            changes: {
              text: "수정된 자막",
              speakerLabel: "위원장",
              entryNote: "후속 확인",
              labels: ["핵심", "검토"],
            },
          },
        }),
      );
    });
  });

  it("blocks non-contiguous entry merge in the history UI", async () => {
    const session = buildSession({
      subtitleCount: 3,
      charCount: 9,
      entries: [
        {
          id: "entry_1",
          text: "첫번째",
          timestamp: "2026-03-10T09:00:00.000Z",
          startTime: "2026-03-10T09:00:00.000Z",
          endTime: "2026-03-10T09:00:01.000Z",
        },
        {
          id: "entry_2",
          text: "두번째",
          timestamp: "2026-03-10T09:00:01.000Z",
          startTime: "2026-03-10T09:00:01.000Z",
          endTime: "2026-03-10T09:00:02.000Z",
        },
        {
          id: "entry_3",
          text: "세번째",
          timestamp: "2026-03-10T09:00:02.000Z",
          startTime: "2026-03-10T09:00:02.000Z",
          endTime: "2026-03-10T09:00:03.000Z",
        },
      ],
    });
    sessionStoreMocks.listSessionsPage.mockResolvedValue({
      sessions: [session],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(session)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.loadSession.mockResolvedValue(session);

    render(<App />);
    fireEvent.click(await screen.findByLabelText("첫번째 항목 선택"));
    fireEvent.click(screen.getByLabelText("세번째 항목 선택"));
    fireEvent.click(screen.getByRole("button", { name: "선택 병합" }));

    await screen.findByText("연속된 자막만 병합할 수 있습니다.");
    expect(sessionStoreMocks.updateSessionContent).not.toHaveBeenCalled();
  });

  it("splits one selected entry through the inline split editor", async () => {
    const session = buildSession({
      entries: [
        {
          ...buildSessionBase().entries[0],
          text: "첫 문장 둘째 문장",
        },
      ],
    });
    sessionStoreMocks.listSessionsPage.mockResolvedValue({
      sessions: [session],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(session)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.loadSession.mockResolvedValue(session);
    sessionStoreMocks.updateSessionContent.mockImplementationOnce(
      async (_sessionId: string, patch: SessionContentPatch) => ({
        ...session,
        entries: patch.entries ?? session.entries,
        subtitleCount: patch.entries?.length ?? session.entries.length,
        charCount: (patch.entries ?? session.entries).reduce(
          (total: number, entry: SubtitleEntry) => total + entry.text.length,
          0,
        ),
        updatedAt: "2026-03-10T09:00:04.000Z",
      }),
    );

    render(<App />);
    fireEvent.click(
      await screen.findByLabelText("첫 문장 둘째 문장 항목 선택"),
    );
    fireEvent.click(screen.getByRole("button", { name: "선택 분할" }));

    const splitInput = await screen.findByDisplayValue("첫 문장 둘째 문장");
    fireEvent.change(splitInput, { target: { value: "첫 문장\n둘째 문장" } });
    fireEvent.click(screen.getByRole("button", { name: "분할 저장" }));

    await waitFor(() => {
      const patch = sessionStoreMocks.updateSessionContent.mock.calls[0]?.[1];
      expect(patch.entries).toHaveLength(2);
      expect(patch.entries[0]).toEqual(
        expect.objectContaining({
          text: "첫 문장",
          sourceEntryIds: ["entry_1"],
          startTime: "2026-03-10T09:00:00.000Z",
          endTime: "2026-03-10T09:00:01.000Z",
        }),
      );
      expect(patch.entries[1]).toEqual(
        expect.objectContaining({
          text: "둘째 문장",
          sourceEntryIds: ["entry_1"],
          startTime: "2026-03-10T09:00:01.000Z",
          endTime: "2026-03-10T09:00:02.000Z",
        }),
      );
    });
  });

  it("opens the stopped meeting segment from a history deep link", async () => {
    window.history.replaceState(
      {},
      "",
      "/history.html?lineageId=deeplink_lineage&sessionId=deeplink_seg_2",
    );
    try {
      const segmentOne = buildSession({
        id: "deeplink_seg_1",
        lineageId: "deeplink_lineage",
        segmentNumber: 1,
        entries: [
          {
            id: "deeplink_entry_1",
            text: "종료 전 발언",
            timestamp: "2026-03-10T09:00:00.000Z",
            startTime: "2026-03-10T09:00:00.000Z",
            endTime: "2026-03-10T09:00:02.000Z",
          },
        ],
      });
      const segmentTwo = buildSession({
        id: "deeplink_seg_2",
        lineageId: "deeplink_lineage",
        segmentNumber: 2,
        entries: [
          {
            id: "deeplink_entry_2",
            text: "종료 후 발언",
            timestamp: "2026-03-10T09:00:00.000Z",
            startTime: "2026-03-10T09:00:00.000Z",
            endTime: "2026-03-10T09:00:02.000Z",
          },
        ],
      });
      sessionStoreMocks.listSessionLineagesPage.mockResolvedValue({
        lineages: [buildLineageSummary(segmentOne)],
        totalCount: 1,
        page: 1,
        pageSize: 200,
      });
      sessionStoreMocks.listSessionLineageSegments.mockResolvedValue([
        segmentOne,
        segmentTwo,
      ]);

      render(<App />);
      await screen.findByText("종료한 회의 기록을 열었습니다.");
      await screen.findByText("종료 후 발언");
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("keeps the list when a history deep link target is gone", async () => {
    window.history.replaceState(
      {},
      "",
      "/history.html?lineageId=missing_lineage&sessionId=missing_seg",
    );
    try {
      sessionStoreMocks.listSessionLineageSegments.mockResolvedValue([]);

      render(<App />);
      await screen.findByText("요청한 기록을 찾지 못해 목록을 보여줍니다.");
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("does not query the search path for a single-character filter", async () => {
    const session = buildSession();
    sessionStoreMocks.listSessionsPage.mockResolvedValue({
      sessions: [session],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(session)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });
    fireEvent.change(
      screen.getByRole("searchbox", { name: "전체 기록 검색" }),
      { target: { value: "민" } },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    expect(sessionStoreMocks.searchSessionLineagesPage).not.toHaveBeenCalled();
    expect(sessionStoreMocks.listSessionLineagesPage).toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "원본 페이지 열기" }),
    ).toBeTruthy();
  });

  it("keeps the list and stays silent when a search is aborted", async () => {
    const session = buildSession();
    sessionStoreMocks.listSessionsPage.mockResolvedValue({
      sessions: [session],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(session)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.searchSessionLineagesPage.mockRejectedValueOnce(
      new DOMException("중단됨", "AbortError"),
    );

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });
    fireEvent.change(
      screen.getByRole("searchbox", { name: "전체 기록 검색" }),
      { target: { value: "민생" } },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect(sessionStoreMocks.searchSessionLineagesPage).toHaveBeenCalled();
    expect(screen.queryByText(/검색에 실패했습니다/)).toBeNull();
    expect(screen.queryByText(/기록 목록을 읽지 못했습니다/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "원본 페이지 열기" }),
    ).toBeTruthy();
  });

  it("keeps the list and stays silent when a search is superseded", async () => {
    const session = buildSession();
    sessionStoreMocks.listSessionsPage.mockResolvedValue({
      sessions: [session],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.listSessionLineagesPage.mockResolvedValue({
      lineages: [buildLineageSummary(session)],
      totalCount: 1,
      page: 1,
      pageSize: 200,
    });
    sessionStoreMocks.searchSessionLineagesPage.mockRejectedValueOnce(
      new sessionStoreMocks.SearchSupersededError(),
    );

    render(<App />);
    await screen.findByRole("button", { name: "원본 페이지 열기" });
    fireEvent.change(
      screen.getByRole("searchbox", { name: "전체 기록 검색" }),
      { target: { value: "민생" } },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect(sessionStoreMocks.searchSessionLineagesPage).toHaveBeenCalled();
    expect(screen.queryByText(/검색에 실패했습니다/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "원본 페이지 열기" }),
    ).toBeTruthy();
  });
});
