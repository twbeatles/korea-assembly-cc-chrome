import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionRecord } from "../src/core/subtitle-models";
import {
  DOWNLOAD_REQUEST_MAX_BYTES,
  PERSIST_SESSION_RECORD_MAX_BYTES,
  downloadExportWithFallback,
  getUtf8ContentByteLength,
  handleBackgroundCommand,
  isBackgroundCommandMessage,
  isMessageFromOwnExtension,
  isValidPersistSessionRecordPayload,
  withTimeout,
  type BackgroundCommandDependencies,
} from "../src/background/service-worker-commands";
import type { BackgroundCommandMessage } from "../src/shared/message-types";

const TEST_EXTENSION_ID = "test-extension-id";

function ownSender(
  extra: Partial<chrome.runtime.MessageSender> = {},
): chrome.runtime.MessageSender {
  return { id: TEST_EXTENSION_ID, ...extra };
}

function buildSession(
  status: SessionRecord["status"] = "saved",
): SessionRecord {
  return {
    id: "session_background",
    version: "3",
    title: "정무위원회",
    committeeName: "정무위원회",
    sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
    startedAt: "2026-03-10T09:00:00.000Z",
    endedAt: status === "running" ? null : "2026-03-10T09:00:03.000Z",
    createdAt: "2026-03-10T09:00:00.000Z",
    updatedAt: "2026-03-10T09:00:03.000Z",
    subtitleCount: 1,
    charCount: 6,
    status,
    starred: false,
    pinnedAt: null,
    note: "",
    entries: [
      {
        id: "entry_background_1",
        text: "테스트 자막",
        timestamp: "2026-03-10T09:00:01.000Z",
        startTime: "2026-03-10T09:00:01.000Z",
        endTime: "2026-03-10T09:00:02.000Z",
      },
    ],
  };
}

function createDependencies(): BackgroundCommandDependencies {
  return {
    supportsAssemblyPage: vi.fn(() => true),
    waitForTopFrameReady: vi.fn(async () => true),
    injectConfiguredContentScripts: vi.fn(async () => undefined),
    onInjectConfiguredContentScriptsError: vi.fn(),
    getOrCreateStoredFrameForwardNonce: vi.fn(async () => "nonce_1"),
    queueExitPersistRecord: vi.fn(async () => undefined),
    persistSessionRecord: vi.fn(async () => ({
      updatedAt: "2026-03-10T09:00:03.000Z",
    })),
    highlightSessionEntry: vi.fn(async () => ({
      updatedAt: "2026-03-10T09:00:04.000Z",
    })),
    deleteSessionRecord: vi.fn(async () => undefined),
    loadSessionRecord: vi.fn(async () => buildSession("saved")),
    exportSessionRecordData: vi.fn(async () => ({
      filename: "session.txt",
      format: "txt" as const,
      mimeType: "text/plain;charset=utf-8",
      content: "테스트 자막",
    })),
    exportSessionLineageData: vi.fn(async () => ({
      filename: "lineage.txt",
      format: "txt" as const,
      mimeType: "text/plain;charset=utf-8",
      content: "세그먼트 1\n세그먼트 2",
    })),
    downloadExport: vi.fn(async () => 11),
    openHistoryPage: vi.fn(async () => undefined),
    openOptionsPage: vi.fn(async () => undefined),
    openDiagnosticsPage: vi.fn(async () => undefined),
  };
}

describe("service worker command helpers", () => {
  beforeEach(() => {
    vi.stubGlobal("chrome", {
      runtime: { id: TEST_EXTENSION_ID },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("requires a matching sender extension id", () => {
    expect(isMessageFromOwnExtension(ownSender())).toBe(true);
    expect(isMessageFromOwnExtension({} as chrome.runtime.MessageSender)).toBe(
      false,
    );
    expect(isMessageFromOwnExtension({ id: "other-extension" })).toBe(false);
  });

  it("highlights one stored entry and rejects malformed targets", async () => {
    const dependencies = createDependencies();
    const message = {
      type: "HIGHLIGHT_SESSION_ENTRY" as const,
      sessionId: "session_background",
      entryId: "entry_background_1",
    };
    expect(isBackgroundCommandMessage(message)).toBe(true);
    await expect(
      handleBackgroundCommand(message, ownSender(), dependencies),
    ).resolves.toEqual({ ok: true, updatedAt: "2026-03-10T09:00:04.000Z" });
    await expect(
      handleBackgroundCommand(
        { ...message, entryId: "" },
        ownSender(),
        dependencies,
      ),
    ).resolves.toMatchObject({ ok: false });
    expect(dependencies.highlightSessionEntry).toHaveBeenCalledTimes(1);
  });

  it("recognizes supported background command messages", () => {
    expect(isBackgroundCommandMessage({ type: "OPEN_HISTORY_PAGE" })).toBe(
      true,
    );
    expect(isBackgroundCommandMessage({ type: "UNKNOWN" })).toBe(false);
    expect(isBackgroundCommandMessage(null)).toBe(false);
  });

  it("validates persist session record payloads at the SW boundary", () => {
    expect(isValidPersistSessionRecordPayload(buildSession("stopped"))).toBe(
      true,
    );
    expect(isValidPersistSessionRecordPayload(null)).toBe(false);
    expect(
      isValidPersistSessionRecordPayload({
        id: "",
        status: "stopped",
        entries: [],
      }),
    ).toBe(false);
    expect(
      isValidPersistSessionRecordPayload({
        id: "x",
        status: "stopped",
        updatedAt: "2026-03-10T09:00:00.000Z",
        entries: "nope",
      }),
    ).toBe(false);
    expect(
      isValidPersistSessionRecordPayload({
        ...buildSession("stopped"),
        id: "i".repeat(200),
      }),
    ).toBe(false);
    expect(PERSIST_SESSION_RECORD_MAX_BYTES).toBeGreaterThan(1024 * 1024);
  });

  it("rejects malformed PERSIST_SESSION_RECORD messages", async () => {
    const dependencies = createDependencies();
    const response = await handleBackgroundCommand(
      {
        type: "PERSIST_SESSION_RECORD",
        record: { id: "" } as SessionRecord,
      },
      ownSender(),
      dependencies,
    );
    expect(response).toEqual({
      ok: false,
      error: "세션 저장 페이로드가 올바르지 않습니다.",
    });
    expect(dependencies.persistSessionRecord).not.toHaveBeenCalled();
  });

  it("injects content scripts only after an initial readiness miss", async () => {
    const dependencies = createDependencies();
    (dependencies.waitForTopFrameReady as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const response = await handleBackgroundCommand(
      {
        type: "ENSURE_CONTENT_SCRIPT",
        tabId: 9,
        url: "https://assembly.webcast.go.kr/main/player.asp",
      },
      ownSender(),
      dependencies,
    );

    expect(response).toEqual({ ok: true, ready: true, requiresReload: false });
    expect(dependencies.injectConfiguredContentScripts).toHaveBeenCalledWith(9);
  });

  it("accepts the assembly home page before reinjection", async () => {
    const dependencies = createDependencies();

    const response = await handleBackgroundCommand(
      {
        type: "ENSURE_CONTENT_SCRIPT",
        tabId: 9,
        url: "https://assembly.webcast.go.kr/main/",
      },
      ownSender(),
      dependencies,
    );

    expect(response).toEqual({ ok: true, ready: true, requiresReload: false });
    expect(dependencies.injectConfiguredContentScripts).not.toHaveBeenCalled();
  });

  it("rejects non-assembly pages before reinjection", async () => {
    const dependencies = createDependencies();
    (
      dependencies.supportsAssemblyPage as ReturnType<typeof vi.fn>
    ).mockReturnValue(false);

    const response = await handleBackgroundCommand(
      {
        type: "ENSURE_CONTENT_SCRIPT",
        tabId: 9,
        url: "https://example.com/",
      },
      ownSender(),
      dependencies,
    );

    expect(response).toEqual({
      ok: false,
      error: "국회 의사중계 사이트에서만 동작합니다.",
    });
    expect(dependencies.injectConfiguredContentScripts).not.toHaveBeenCalled();
  });

  it("requests reload when the page still is not ready after reinjection", async () => {
    const dependencies = createDependencies();
    (
      dependencies.waitForTopFrameReady as ReturnType<typeof vi.fn>
    ).mockResolvedValue(false);

    const response = await handleBackgroundCommand(
      {
        type: "ENSURE_CONTENT_SCRIPT",
        tabId: 9,
        url: "https://assembly.webcast.go.kr/main/player.asp",
      },
      ownSender(),
      dependencies,
    );

    expect(response).toEqual({ ok: true, ready: false, requiresReload: true });
    expect(dependencies.injectConfiguredContentScripts).toHaveBeenCalledTimes(
      1,
    );
  });

  it("rejects oversized DOWNLOAD_REQUEST payloads", async () => {
    const dependencies = createDependencies();
    const oversized = "가".repeat(
      Math.ceil(DOWNLOAD_REQUEST_MAX_BYTES / 2) + 1,
    );

    expect(getUtf8ContentByteLength(oversized)).toBeGreaterThan(
      DOWNLOAD_REQUEST_MAX_BYTES,
    );

    const response = await handleBackgroundCommand(
      {
        type: "DOWNLOAD_REQUEST",
        filename: "huge.txt",
        content: oversized,
        mimeType: "text/plain;charset=utf-8",
      },
      ownSender(),
      dependencies,
    );

    expect(response.ok).toBe(false);
    if (!response.ok) {
      expect(response.error).toContain("너무 큽니다");
    }
    expect(dependencies.downloadExport).not.toHaveBeenCalled();
  });

  it("accepts DOWNLOAD_REQUEST under the size limit", async () => {
    const dependencies = createDependencies();
    const response = await handleBackgroundCommand(
      {
        type: "DOWNLOAD_REQUEST",
        filename: "ok.txt",
        content: "짧은 본문",
        mimeType: "text/plain;charset=utf-8",
      },
      ownSender(),
      dependencies,
    );

    expect(response).toEqual({ ok: true, downloadId: 11 });
    expect(dependencies.downloadExport).toHaveBeenCalledWith(
      "ok.txt",
      "짧은 본문",
      "text/plain;charset=utf-8",
    );
  });

  it("normalizes diagnostics and persistence commands through injected dependencies", async () => {
    const dependencies = createDependencies();
    const record = buildSession("running");
    const queued = await handleBackgroundCommand(
      {
        type: "QUEUE_EXIT_PERSIST_RECORD",
        record: buildSession("stopped"),
      },
      ownSender(),
      dependencies,
    );

    const persisted = await handleBackgroundCommand(
      {
        type: "PERSIST_SESSION_RECORD",
        record,
      },
      ownSender(),
      dependencies,
    );
    const diagnostics = await handleBackgroundCommand(
      {
        type: "OPEN_DIAGNOSTICS_PAGE",
      },
      ownSender({
        tab: {
          id: 77,
        } as chrome.tabs.Tab,
      }),
      dependencies,
    );

    expect(queued).toEqual({ ok: true });
    expect(dependencies.queueExitPersistRecord).toHaveBeenCalledWith(
      expect.objectContaining({ status: "stopped" }),
    );
    expect(persisted).toEqual({
      ok: true,
      updatedAt: "2026-03-10T09:00:03.000Z",
    });
    expect(dependencies.persistSessionRecord).toHaveBeenCalledWith(record);
    expect(diagnostics).toEqual({ ok: true });
    expect(dependencies.openDiagnosticsPage).toHaveBeenCalledWith(77);
  });

  it("loads a stored session and downloads an export through the background command", async () => {
    const dependencies = createDependencies();

    const response = await handleBackgroundCommand(
      {
        type: "DOWNLOAD_SESSION_EXPORT",
        sessionId: "session_background",
        format: "txt",
        filenamePattern: "{date}_{committee}_{time}",
        txtExportTimestampsEnabled: true,
        entryIds: ["entry_background_1"],
      },
      ownSender(),
      dependencies,
    );

    expect(response).toEqual({ ok: true, downloadId: 11 });
    expect(dependencies.loadSessionRecord).toHaveBeenCalledWith(
      "session_background",
    );
    expect(dependencies.exportSessionRecordData).toHaveBeenCalledWith(
      expect.objectContaining({ id: "session_background" }),
      "txt",
      expect.objectContaining({
        filenamePattern: "{date}_{committee}_{time}",
        txtExportTimestampsEnabled: true,
        entries: [expect.objectContaining({ id: "entry_background_1" })],
      }),
    );
  });

  it("downloads a merged lineage export through the background command", async () => {
    const dependencies = createDependencies();

    const response = await handleBackgroundCommand(
      {
        type: "DOWNLOAD_SESSION_LINEAGE_EXPORT",
        lineageId: "lineage_background",
        format: "txt",
        filenamePattern: "{date}_{committee}_{time}",
        txtExportTimestampsEnabled: true,
        entryIds: ["entry_background_1"],
      },
      ownSender(),
      dependencies,
    );

    expect(response).toEqual({ ok: true, downloadId: 11 });
    expect(dependencies.exportSessionLineageData).toHaveBeenCalledWith(
      "lineage_background",
      "txt",
      expect.objectContaining({
        filenamePattern: "{date}_{committee}_{time}",
        txtExportTimestampsEnabled: true,
        entryIds: ["entry_background_1"],
      }),
    );
  });

  it("returns a nonce error when the sender tab is missing", async () => {
    const response = await handleBackgroundCommand(
      {
        type: "GET_FRAME_FORWARD_NONCE",
      },
      ownSender(),
      createDependencies(),
    );

    expect(response).toEqual({
      ok: false,
      error: "탭 정보를 확인하지 못했습니다.",
    });
  });

  it("prefers blob downloads and persists their revocation metadata", async () => {
    const requestBlobUrl = vi.fn(async () => "blob:test");
    const downloadByUrl = vi.fn(async () => 33);
    const persistBlobDownload = vi.fn(async () => undefined);

    const downloadId = await downloadExportWithFallback(
      "session.json",
      "{}",
      "application/json",
      {
        requestBlobUrl,
        downloadByUrl,
        persistBlobDownload,
        revokeBlobUrl: vi.fn(async () => undefined),
        toDataUrl: vi.fn(() => "data:test"),
      },
    );

    expect(downloadId).toBe(33);
    expect(downloadByUrl).toHaveBeenCalledWith("blob:test", "session.json");
    expect(persistBlobDownload).toHaveBeenCalledWith(33, "blob:test");
  });

  it("falls back to a data URL when blob export fails", async () => {
    const downloadByUrl = vi.fn(async () => 34);
    downloadByUrl.mockRejectedValueOnce(new Error("blob download failed"));
    const revokeBlobUrl = vi.fn(async () => undefined);
    const onBlobFallbackError = vi.fn();

    const downloadId = await downloadExportWithFallback(
      "session.json",
      "{}",
      "application/json",
      {
        requestBlobUrl: vi.fn(async () => "blob:test"),
        downloadByUrl,
        persistBlobDownload: vi.fn(async () => undefined),
        revokeBlobUrl,
        toDataUrl: vi.fn(() => "data:application/json;base64,e30="),
        onBlobFallbackError,
      },
    );

    expect(downloadId).toBe(34);
    expect(revokeBlobUrl).toHaveBeenCalledWith("blob:test");
    expect(onBlobFallbackError).toHaveBeenCalled();
    expect(downloadByUrl).toHaveBeenLastCalledWith(
      "data:application/json;base64,e30=",
      "session.json",
    );
  });

  it("does not retry the download when blob metadata persistence fails after download succeeds", async () => {
    const requestBlobUrl = vi.fn(async () => "blob:test");
    const downloadByUrl = vi.fn(async () => 35);
    const persistBlobDownload = vi.fn(async () => {
      throw new Error("persist failed");
    });
    const toDataUrl = vi.fn(() => "data:test");

    const downloadId = await downloadExportWithFallback(
      "session.json",
      "{}",
      "application/json",
      {
        requestBlobUrl,
        downloadByUrl,
        persistBlobDownload,
        revokeBlobUrl: vi.fn(async () => undefined),
        toDataUrl,
        onBlobFallbackError: vi.fn(),
      },
    );

    expect(downloadId).toBe(35);
    expect(downloadByUrl).toHaveBeenCalledTimes(1);
    expect(downloadByUrl).toHaveBeenCalledWith("blob:test", "session.json");
    expect(toDataUrl).not.toHaveBeenCalled();
  });

  it("rejects a promise that never settles after the timeout", async () => {
    await expect(
      withTimeout(new Promise(() => undefined), 20, "hang check"),
    ).rejects.toThrow("hang check");
    await expect(withTimeout(Promise.resolve("ok"), 500, "fast")).resolves.toBe(
      "ok",
    );
  });

  it("falls back after the Blob timeout and revokes the late URL", async () => {
    const downloadByUrl = vi.fn(async () => 37);
    const onBlobFallbackError = vi.fn();
    const revokeBlobUrl = vi.fn(async () => undefined);
    let resolveLateBlob!: (url: string) => void;
    const lateBlob = new Promise<string>((resolve) => {
      resolveLateBlob = resolve;
    });

    const downloadId = await downloadExportWithFallback(
      "session.json",
      "{}",
      "application/json",
      {
        requestBlobUrl: () => lateBlob,
        downloadByUrl,
        persistBlobDownload: vi.fn(async () => undefined),
        revokeBlobUrl,
        toDataUrl: vi.fn(() => "data:application/json;base64,e30="),
        onBlobFallbackError,
        requestBlobUrlTimeoutMs: 20,
      },
    );

    expect(downloadId).toBe(37);
    expect(onBlobFallbackError).toHaveBeenCalled();
    expect(downloadByUrl).toHaveBeenLastCalledWith(
      "data:application/json;base64,e30=",
      "session.json",
    );
    resolveLateBlob("blob:late");
    await vi.waitFor(() => expect(revokeBlobUrl).toHaveBeenCalledOnce());
    expect(revokeBlobUrl).toHaveBeenCalledWith("blob:late");
    expect(downloadByUrl).toHaveBeenCalledOnce();
  });

  it("does not fall back to a data URL when the payload is too large", async () => {
    const toDataUrl = vi.fn(() => "data:test");

    await expect(
      downloadExportWithFallback(
        "session.json",
        "가".repeat(1024 * 1024),
        "application/json",
        {
          requestBlobUrl: vi.fn(async () => {
            throw new Error("blob unavailable");
          }),
          downloadByUrl: vi.fn(async () => 36),
          persistBlobDownload: vi.fn(async () => undefined),
          revokeBlobUrl: vi.fn(async () => undefined),
          toDataUrl,
          getByteLength: () => 3 * 1024 * 1024,
          dataUrlFallbackMaxBytes: 2 * 1024 * 1024,
          createDataUrlFallbackDisabledError: () =>
            new Error("Data URL fallback disabled for large export"),
        },
      ),
    ).rejects.toThrow("Data URL fallback disabled for large export");

    expect(toDataUrl).not.toHaveBeenCalled();
  });

  it("retries persist replay through the background command", async () => {
    const retryPersistReplay = vi.fn(async () => ({
      queuedCount: 1,
      replayedCount: 1,
      skippedCount: 0,
      failedCount: 0,
    }));
    const dependencies = { ...createDependencies(), retryPersistReplay };

    const response = await handleBackgroundCommand(
      { type: "RETRY_PERSIST_REPLAY" },
      ownSender(),
      dependencies,
    );

    expect(retryPersistReplay).toHaveBeenCalledTimes(1);
    expect(response).toEqual({
      ok: true,
      replaySummary: {
        queuedCount: 1,
        replayedCount: 1,
        skippedCount: 0,
        failedCount: 0,
      },
    });
  });

  it("forwards history deep-link targets to the opener", async () => {
    const openHistoryPage = vi.fn(async () => undefined);
    const dependencies = { ...createDependencies(), openHistoryPage };

    const response = await handleBackgroundCommand(
      {
        type: "OPEN_HISTORY_PAGE",
        lineageId: "lineage_stop",
        sessionId: "session_stop_seg2",
      },
      ownSender(),
      dependencies,
    );

    expect(response).toEqual({ ok: true });
    expect(openHistoryPage).toHaveBeenCalledWith({
      lineageId: "lineage_stop",
      sessionId: "session_stop_seg2",
    });
  });

  it("opens plain history when deep-link targets are invalid", async () => {
    const openHistoryPage = vi.fn(async () => undefined);
    const dependencies = { ...createDependencies(), openHistoryPage };

    const response = await handleBackgroundCommand(
      {
        type: "OPEN_HISTORY_PAGE",
        lineageId: "   ",
        sessionId: 42,
      } as unknown as BackgroundCommandMessage,
      ownSender(),
      dependencies,
    );

    expect(response).toEqual({ ok: true });
    expect(openHistoryPage).toHaveBeenCalledWith(undefined);
  });

  it("rejects persist replay retry when the retry path is unavailable", async () => {
    const response = await handleBackgroundCommand(
      { type: "RETRY_PERSIST_REPLAY" },
      ownSender(),
      createDependencies(),
    );

    expect(response).toEqual({
      ok: false,
      error: "복구 재시도 경로를 사용할 수 없습니다.",
    });
  });

  it("accepts the known background command payload union", () => {
    const commands: BackgroundCommandMessage[] = [
      { type: "RETRY_PERSIST_REPLAY" },
      { type: "OPEN_HISTORY_PAGE" },
      { type: "OPEN_OPTIONS_PAGE" },
      { type: "OPEN_DIAGNOSTICS_PAGE", tabId: 5 },
      { type: "QUEUE_EXIT_PERSIST_RECORD", record: buildSession("stopped") },
      { type: "DELETE_SESSION_RECORD", sessionId: "session_1" },
      {
        type: "DOWNLOAD_REQUEST",
        filename: "session.json",
        content: "{}",
        mimeType: "application/json",
      },
      {
        type: "DOWNLOAD_SESSION_EXPORT",
        sessionId: "session_1",
        format: "json",
      },
      {
        type: "DOWNLOAD_SESSION_LINEAGE_EXPORT",
        lineageId: "lineage_1",
        format: "json",
      },
    ];

    expect(
      commands.every((command) => isBackgroundCommandMessage(command)),
    ).toBe(true);
  });

  it("rejects commands from senders whose extension id does not match this extension", async () => {
    const dependencies = createDependencies();
    const originalRuntime = (globalThis as { chrome?: typeof chrome }).chrome
      ?.runtime;
    (globalThis as { chrome?: { runtime?: { id?: string } } }).chrome = {
      runtime: { id: "expected-extension-id" },
    } as unknown as typeof chrome;

    try {
      const response = await handleBackgroundCommand(
        { type: "OPEN_HISTORY_PAGE" } as BackgroundCommandMessage,
        { id: "some-other-extension" },
        dependencies,
      );

      expect(response).toEqual({
        ok: false,
        error: "외부 발신자의 명령을 거부했습니다.",
      });
      expect(dependencies.openHistoryPage).not.toHaveBeenCalled();
    } finally {
      if (originalRuntime) {
        (
          globalThis as { chrome?: { runtime?: typeof chrome.runtime } }
        ).chrome = {
          runtime: originalRuntime,
        } as unknown as typeof chrome;
      } else {
        delete (globalThis as { chrome?: unknown }).chrome;
      }
    }
  });
});
