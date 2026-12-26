import type { ExportFormat, SessionRecord } from "../core/subtitle-models";
import type {
  ExportPayload,
  PersistReplaySummary,
  SessionExportOptions,
} from "../storage/types";
import type {
  BackgroundCommandMessage,
  BackgroundCommandResponse,
} from "../shared/message-types";

export interface DownloadExportDependencies {
  requestBlobUrl: (content: string, mimeType: string) => Promise<string>;
  downloadByUrl: (url: string, filename: string) => Promise<number>;
  persistBlobDownload: (downloadId: number, blobUrl: string) => Promise<void>;
  revokeBlobUrl: (url: string) => Promise<void>;
  toDataUrl: (content: string, mimeType: string) => string;
  getByteLength?: (content: string) => number;
  dataUrlFallbackMaxBytes?: number;
  createDataUrlFallbackDisabledError?: (byteLength: number) => Error;
  onBlobFallbackError?: (error: unknown) => void;
  /** Blob URL 요청 타임아웃(ms). 미지정 시 기본값을 사용한다. */
  requestBlobUrlTimeoutMs?: number;
}

/** offscreen 문서가 응답하지 않을 때 내보내기가 영원히 멈추지 않도록 한다. */
export const BLOB_REQUEST_TIMEOUT_MS = 15_000;

export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
}

/** content script → SW 의 DOWNLOAD_REQUEST 본문 상한 (data URL fallback 과 동일 계열). */
export const DOWNLOAD_REQUEST_MAX_BYTES = 2 * 1024 * 1024;

/** PERSIST/QUEUE 메시지 세션 페이로드 방어 상한 (entry 개수). */
export const PERSIST_SESSION_RECORD_MAX_ENTRIES = 50_000;
/** persist 메시지 본문 바이트 상한. SW 메모리와 storage.local 을 보호한다. */
export const PERSIST_SESSION_RECORD_MAX_BYTES = 8 * 1024 * 1024;
const PERSIST_SESSION_ID_MAX_LENGTH = 128;

export function getUtf8ContentByteLength(content: string): number {
  return new TextEncoder().encode(content).length;
}

/**
 * background persist 경계 최소 스키마 검증.
 * 상세 정규화는 saveSession/normalizeSessionRecord 가 수행한다.
 */
export function isValidPersistSessionRecordPayload(
  value: unknown,
): value is SessionRecord {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Partial<SessionRecord>;
  if (typeof record.id !== "string" || !record.id.trim()) {
    return false;
  }
  if (record.id.trim().length > PERSIST_SESSION_ID_MAX_LENGTH) {
    return false;
  }
  if (
    record.status !== "running" &&
    record.status !== "stopped" &&
    record.status !== "saved"
  ) {
    return false;
  }
  if (typeof record.updatedAt !== "string" || !record.updatedAt) {
    return false;
  }
  if (!Array.isArray(record.entries)) {
    return false;
  }
  if (record.entries.length > PERSIST_SESSION_RECORD_MAX_ENTRIES) {
    return false;
  }
  try {
    const encoded = JSON.stringify(record);
    if (getUtf8ContentByteLength(encoded) > PERSIST_SESSION_RECORD_MAX_BYTES) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

export async function downloadExportWithFallback(
  filename: string,
  content: string,
  mimeType: string,
  dependencies: DownloadExportDependencies,
): Promise<number> {
  let byteLengthCache: number | null = null;
  const getByteLength = (): number => {
    if (byteLengthCache === null) {
      byteLengthCache = dependencies.getByteLength?.(content) ?? content.length;
    }
    return byteLengthCache;
  };
  const canUseDataUrlFallback = (): boolean =>
    typeof dependencies.dataUrlFallbackMaxBytes !== "number" ||
    getByteLength() <= dependencies.dataUrlFallbackMaxBytes;
  const resolveDataUrlFallbackError = (): Error =>
    dependencies.createDataUrlFallbackDisabledError?.(getByteLength()) ??
    new Error(
      `Data URL fallback disabled for large export (${getByteLength()} bytes)`,
    );

  let blobUrl = "";
  const blobUrlRequest = Promise.resolve().then(() =>
    dependencies.requestBlobUrl(content, mimeType),
  );
  try {
    blobUrl = await withTimeout(
      blobUrlRequest,
      dependencies.requestBlobUrlTimeoutMs ?? BLOB_REQUEST_TIMEOUT_MS,
      "Blob URL request",
    );
  } catch (error) {
    // 타임아웃은 대기만 끊는다. 늦게 생성된 Blob URL 은 아무도 추적하지 않으므로
    // 도착하는 즉시 회수해 offscreen 문서 메모리에 남지 않게 한다.
    void blobUrlRequest
      .then((lateUrl) => dependencies.revokeBlobUrl(lateUrl))
      .catch(() => {});
    dependencies.onBlobFallbackError?.(error);
    if (!canUseDataUrlFallback()) {
      throw resolveDataUrlFallbackError();
    }
    return dependencies.downloadByUrl(
      dependencies.toDataUrl(content, mimeType),
      filename,
    );
  }

  let downloadId: number;
  try {
    downloadId = await dependencies.downloadByUrl(blobUrl, filename);
  } catch (error) {
    await dependencies.revokeBlobUrl(blobUrl);
    dependencies.onBlobFallbackError?.(error);
    if (!canUseDataUrlFallback()) {
      throw resolveDataUrlFallbackError();
    }
    return dependencies.downloadByUrl(
      dependencies.toDataUrl(content, mimeType),
      filename,
    );
  }

  try {
    await dependencies.persistBlobDownload(downloadId, blobUrl);
  } catch (error) {
    console.warn(
      "[background] Blob download metadata persistence failed; keeping runtime mapping only.",
      error,
    );
  }

  return downloadId;
}

export interface BackgroundCommandDependencies {
  saveSettings?: (
    settings: Partial<import("../storage/types").ExtensionSettings>,
  ) => Promise<import("../storage/types").ExtensionSettings>;
  supportsAssemblyPage: (url?: string) => boolean;
  waitForTopFrameReady: (tabId: number) => Promise<boolean>;
  injectConfiguredContentScripts: (tabId: number) => Promise<void>;
  onInjectConfiguredContentScriptsError?: (error: unknown) => void;
  getOrCreateStoredFrameForwardNonce: (tabId: number) => Promise<string>;
  queueExitPersistRecord: (record: SessionRecord) => Promise<void>;
  persistSessionRecord: (
    record: SessionRecord,
  ) => Promise<{ updatedAt: string }>;
  highlightSessionEntry: (
    sessionId: string,
    entryId: string,
  ) => Promise<{ updatedAt: string }>;
  deleteSessionRecord: (sessionId: string) => Promise<void>;
  loadSessionRecord: (sessionId: string) => Promise<SessionRecord | undefined>;
  exportSessionRecordData: (
    session: SessionRecord,
    format: ExportFormat,
    options?: SessionExportOptions,
  ) => Promise<ExportPayload>;
  exportSessionLineageData: (
    lineageId: string,
    format: ExportFormat,
    options?: SessionExportOptions,
  ) => Promise<ExportPayload>;
  downloadExport: (
    filename: string,
    content: string,
    mimeType: string,
  ) => Promise<number>;
  retryPersistReplay?: () => Promise<PersistReplaySummary>;
  openHistoryPage: (target?: {
    lineageId?: string;
    sessionId?: string;
  }) => Promise<void>;
  openOptionsPage: () => Promise<void>;
  openSidePanel?: (tabId?: number) => Promise<void>;
  openDiagnosticsPage: (tabId?: number) => Promise<void>;
}

export function isBackgroundCommandMessage(
  message: unknown,
): message is BackgroundCommandMessage {
  if (!message || typeof message !== "object" || !("type" in message)) {
    return false;
  }

  const type = (message as { type?: string }).type;
  return (
    type === "UPDATE_SETTINGS" ||
    type === "ENSURE_CONTENT_SCRIPT" ||
    type === "GET_FRAME_FORWARD_NONCE" ||
    type === "QUEUE_EXIT_PERSIST_RECORD" ||
    type === "PERSIST_SESSION_RECORD" ||
    type === "HIGHLIGHT_SESSION_ENTRY" ||
    type === "DELETE_SESSION_RECORD" ||
    type === "DOWNLOAD_REQUEST" ||
    type === "DOWNLOAD_SESSION_EXPORT" ||
    type === "DOWNLOAD_SESSION_LINEAGE_EXPORT" ||
    type === "RETRY_PERSIST_REPLAY" ||
    type === "OPEN_HISTORY_PAGE" ||
    type === "OPEN_OPTIONS_PAGE" ||
    type === "OPEN_SIDE_PANEL" ||
    type === "OPEN_DIAGNOSTICS_PAGE"
  );
}

export function isMessageFromOwnExtension(
  sender: chrome.runtime.MessageSender,
): boolean {
  // 운영 빌드에서는 확장 id 가 반드시 있다. sender.id 가 없거나 다르면 거부.
  const ownId = typeof chrome !== "undefined" ? chrome.runtime?.id : undefined;
  if (!ownId) {
    return false;
  }
  return sender.id === ownId;
}

export async function handleBackgroundCommand(
  message: BackgroundCommandMessage,
  sender: chrome.runtime.MessageSender,
  dependencies: BackgroundCommandDependencies,
): Promise<BackgroundCommandResponse> {
  if (!isMessageFromOwnExtension(sender)) {
    return {
      ok: false,
      error: "외부 발신자의 명령을 거부했습니다.",
    };
  }

  switch (message.type) {
    case "UPDATE_SETTINGS": {
      if (
        !dependencies.saveSettings ||
        !message.settings ||
        typeof message.settings !== "object" ||
        Array.isArray(message.settings)
      ) {
        return { ok: false, error: "설정 저장 요청이 올바르지 않습니다." };
      }
      return {
        ok: true,
        settings: await dependencies.saveSettings(message.settings),
      };
    }
    case "ENSURE_CONTENT_SCRIPT":
      if (!dependencies.supportsAssemblyPage(message.url)) {
        return {
          ok: false,
          error: "국회 의사중계 사이트에서만 동작합니다.",
        };
      }
      if (await dependencies.waitForTopFrameReady(message.tabId)) {
        return { ok: true, ready: true, requiresReload: false };
      }

      try {
        await dependencies.injectConfiguredContentScripts(message.tabId);
      } catch (error) {
        dependencies.onInjectConfiguredContentScriptsError?.(error);
      }

      if (await dependencies.waitForTopFrameReady(message.tabId)) {
        return { ok: true, ready: true, requiresReload: false };
      }

      return { ok: true, ready: false, requiresReload: true };
    case "GET_FRAME_FORWARD_NONCE": {
      const tabId = sender.tab?.id;
      if (typeof tabId !== "number") {
        return { ok: false, error: "탭 정보를 확인하지 못했습니다." };
      }
      return {
        ok: true,
        nonce: await dependencies.getOrCreateStoredFrameForwardNonce(tabId),
      };
    }
    case "QUEUE_EXIT_PERSIST_RECORD":
      if (!isValidPersistSessionRecordPayload(message.record)) {
        return {
          ok: false,
          error: "종료 저장 큐 페이로드가 올바르지 않습니다.",
        };
      }
      if (message.record.status !== "stopped") {
        return {
          ok: false,
          error: "종료 저장 큐는 stopped 세션만 허용합니다.",
        };
      }
      await dependencies.queueExitPersistRecord(message.record);
      return { ok: true };
    case "PERSIST_SESSION_RECORD": {
      if (!isValidPersistSessionRecordPayload(message.record)) {
        return { ok: false, error: "세션 저장 페이로드가 올바르지 않습니다." };
      }
      const saved = await dependencies.persistSessionRecord(message.record);
      return { ok: true, updatedAt: saved.updatedAt };
    }
    case "HIGHLIGHT_SESSION_ENTRY": {
      if (
        typeof message.sessionId !== "string" ||
        !message.sessionId.trim() ||
        typeof message.entryId !== "string" ||
        !message.entryId
      ) {
        return {
          ok: false,
          error: "중요 표시할 자막 정보가 올바르지 않습니다.",
        };
      }
      const saved = await dependencies.highlightSessionEntry(
        message.sessionId,
        message.entryId,
      );
      return { ok: true, updatedAt: saved.updatedAt };
    }
    case "DELETE_SESSION_RECORD":
      if (typeof message.sessionId !== "string" || !message.sessionId.trim()) {
        return { ok: false, error: "삭제할 세션 id가 올바르지 않습니다." };
      }
      await dependencies.deleteSessionRecord(message.sessionId);
      return { ok: true };
    case "DOWNLOAD_REQUEST": {
      const content =
        typeof message.content === "string" ? message.content : "";
      const byteLength = getUtf8ContentByteLength(content);
      if (byteLength > DOWNLOAD_REQUEST_MAX_BYTES) {
        return {
          ok: false,
          error: `다운로드 요청 본문이 너무 큽니다 (${byteLength} bytes). 세션/라인리지 내보내기 경로를 사용하세요.`,
        };
      }
      const downloadId = await dependencies.downloadExport(
        message.filename,
        content,
        message.mimeType,
      );
      return { ok: true, downloadId };
    }
    case "DOWNLOAD_SESSION_EXPORT": {
      const session = await dependencies.loadSessionRecord(message.sessionId);
      if (!session) {
        return {
          ok: false,
          error:
            "내보낼 기록을 찾지 못했습니다. 삭제한 기록이라면 중계 화면 패널의 '지금 저장'으로 다시 저장할 수 있습니다.",
        };
      }

      // 전체 선택처럼 선택 수가 많아도 O(n)으로 거르도록 Set 을 쓴다.
      const selectedIds = Array.isArray(message.entryIds)
        ? new Set(message.entryIds)
        : null;
      const selectedEntries = selectedIds
        ? session.entries.filter((entry) => selectedIds.has(entry.id))
        : undefined;
      const payload = await dependencies.exportSessionRecordData(
        session,
        message.format,
        {
          filenamePattern: message.filenamePattern,
          txtExportTimestampsEnabled: message.txtExportTimestampsEnabled,
          txtExportSpeakerEnabled: message.txtExportSpeakerEnabled,
          txtExportEntryNotesEnabled: message.txtExportEntryNotesEnabled,
          filenameSuffix: message.filenameSuffix,
          entries: selectedEntries,
          timeRange: message.timeRange,
        },
      );
      const downloadId = await dependencies.downloadExport(
        payload.filename,
        payload.content,
        payload.mimeType,
      );
      return { ok: true, downloadId };
    }
    case "DOWNLOAD_SESSION_LINEAGE_EXPORT": {
      const payload = await dependencies.exportSessionLineageData(
        message.lineageId,
        message.format,
        {
          filenamePattern: message.filenamePattern,
          txtExportTimestampsEnabled: message.txtExportTimestampsEnabled,
          txtExportSpeakerEnabled: message.txtExportSpeakerEnabled,
          txtExportEntryNotesEnabled: message.txtExportEntryNotesEnabled,
          entryIds: message.entryIds,
          filenameSuffix: message.filenameSuffix,
          timeRange: message.timeRange,
        },
      );
      const downloadId = await dependencies.downloadExport(
        payload.filename,
        payload.content,
        payload.mimeType,
      );
      return { ok: true, downloadId };
    }
    case "RETRY_PERSIST_REPLAY": {
      if (!dependencies.retryPersistReplay) {
        return { ok: false, error: "복구 재시도 경로를 사용할 수 없습니다." };
      }
      const replaySummary = await dependencies.retryPersistReplay();
      return { ok: true, replaySummary };
    }
    case "OPEN_HISTORY_PAGE": {
      const lineageId =
        typeof message.lineageId === "string" &&
        message.lineageId.trim().length > 0 &&
        message.lineageId.length <= 256
          ? message.lineageId
          : undefined;
      const sessionId =
        typeof message.sessionId === "string" &&
        message.sessionId.trim().length > 0 &&
        message.sessionId.length <= 256
          ? message.sessionId
          : undefined;
      await dependencies.openHistoryPage(
        lineageId || sessionId ? { lineageId, sessionId } : undefined,
      );
      return { ok: true };
    }
    case "OPEN_OPTIONS_PAGE":
      await dependencies.openOptionsPage();
      return { ok: true };
    case "OPEN_SIDE_PANEL":
      if (!dependencies.openSidePanel) {
        return { ok: false, error: "사이드 패널 API를 사용할 수 없습니다." };
      }
      await dependencies.openSidePanel(message.tabId ?? sender.tab?.id);
      return { ok: true };
    case "OPEN_DIAGNOSTICS_PAGE":
      await dependencies.openDiagnosticsPage(message.tabId ?? sender.tab?.id);
      return { ok: true };
  }
}
