import type { ExportPayload } from "../storage/types";

/** saveAs 대화상자·대형 파일 전송을 고려한 안전망. complete 전 정상 경로에서는 사용하지 않는다. */
export const DEFAULT_REVOKE_TIMEOUT_MS = 10 * 60 * 1000;
/** downloads API 없는 anchor fallback 전용 최소 유지 시간 */
export const ANCHOR_FALLBACK_REVOKE_TIMEOUT_MS = 2 * 60 * 1000;

interface PageBlobDownloadDependencies {
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
  setTimeoutFn?: (callback: () => void, delayMs: number) => number;
  clearTimeoutFn?: (timerId: number) => void;
  documentRef?: Document;
  chromeDownloads?: typeof chrome.downloads;
  chromeRuntime?: typeof chrome.runtime;
  revokeTimeoutMs?: number;
  anchorRevokeTimeoutMs?: number;
  waitForCompletion?: boolean;
  signal?: AbortSignal;
}

function fallbackAnchorDownload(
  url: string,
  filename: string,
  documentRef: Document,
): void {
  const anchor = documentRef.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  documentRef.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export function downloadPageBlobExport(
  payload: Pick<ExportPayload, "filename" | "mimeType" | "content">,
  dependencies: PageBlobDownloadDependencies = {},
): Promise<number | null> {
  const createObjectUrl =
    dependencies.createObjectUrl ?? URL.createObjectURL.bind(URL);
  const revokeObjectUrl =
    dependencies.revokeObjectUrl ?? URL.revokeObjectURL.bind(URL);
  const setTimeoutFn =
    dependencies.setTimeoutFn ??
    ((callback, delayMs) => window.setTimeout(callback, delayMs));
  const clearTimeoutFn =
    dependencies.clearTimeoutFn ?? ((timerId) => window.clearTimeout(timerId));
  const documentRef =
    dependencies.documentRef ??
    (typeof document !== "undefined" ? document : undefined);
  const chromeDownloads =
    dependencies.chromeDownloads ??
    (typeof chrome !== "undefined" ? chrome.downloads : undefined);
  const chromeRuntime =
    dependencies.chromeRuntime ??
    (typeof chrome !== "undefined" ? chrome.runtime : undefined);
  const revokeTimeoutMs =
    dependencies.revokeTimeoutMs ?? DEFAULT_REVOKE_TIMEOUT_MS;
  const anchorRevokeTimeoutMs =
    dependencies.anchorRevokeTimeoutMs ?? ANCHOR_FALLBACK_REVOKE_TIMEOUT_MS;
  const blob = new Blob([payload.content], { type: payload.mimeType });
  const blobUrl = createObjectUrl(blob);

  return new Promise((resolve, reject) => {
    let settled = false;
    let downloadId: number | null = null;
    let timerId: number | null = null;
    let listenerAttached = false;
    let cleaned = false;
    const waitForCompletion =
      dependencies.waitForCompletion && Boolean(chromeDownloads?.onChanged);
    const signal = dependencies.signal;

    const cleanup = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      signal?.removeEventListener("abort", handleAbort);
      if (timerId !== null) {
        clearTimeoutFn(timerId);
        timerId = null;
      }
      if (listenerAttached && chromeDownloads?.onChanged) {
        chromeDownloads.onChanged.removeListener(handleDownloadChanged);
        listenerAttached = false;
      }
      revokeObjectUrl(blobUrl);
    };

    const armSafetyTimer = (timeoutMs: number): void => {
      if (timerId !== null) {
        clearTimeoutFn(timerId);
      }
      timerId = setTimeoutFn(() => {
        timerId = null;
        if (waitForCompletion) {
          settleReject(new Error("다운로드 완료를 확인하지 못했습니다."));
        } else {
          cleanup();
        }
      }, timeoutMs);
    };

    const settleResolve = (value: number | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(value);
    };

    const settleReject = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };

    function handleAbort(): void {
      if (downloadId !== null && chromeDownloads?.cancel) {
        void chromeDownloads.cancel(downloadId).catch(() => {});
      }
      settleReject(new DOMException("다운로드를 취소했습니다.", "AbortError"));
    }

    function handleTerminalState(state: string): void {
      if (state === "complete") {
        settleResolve(downloadId);
        cleanup();
      } else if (state === "interrupted") {
        settleReject(new Error("다운로드가 중단되었습니다."));
        cleanup();
      }
    }

    function handleDownloadChanged(
      delta: chrome.downloads.DownloadDelta,
    ): void {
      if (
        downloadId === null ||
        delta.id !== downloadId ||
        !delta.state?.current
      ) {
        return;
      }
      handleTerminalState(delta.state.current);
    }

    if (signal?.aborted) {
      handleAbort();
      return;
    }
    signal?.addEventListener("abort", handleAbort, { once: true });

    if (!chromeDownloads?.download) {
      if (!documentRef) {
        settleReject(new Error("페이지 다운로드를 시작할 수 없습니다."));
        return;
      }
      fallbackAnchorDownload(blobUrl, payload.filename, documentRef);
      armSafetyTimer(anchorRevokeTimeoutMs);
      settleResolve(null);
      return;
    }

    if (chromeDownloads.onChanged) {
      chromeDownloads.onChanged.addListener(handleDownloadChanged);
      listenerAttached = true;
    }
    chromeDownloads.download(
      {
        url: blobUrl,
        filename: payload.filename,
        saveAs: true,
        conflictAction: "uniquify",
      },
      (nextDownloadId) => {
        const lastError = chromeRuntime?.lastError;
        if (lastError) {
          settleReject(new Error(lastError.message));
          return;
        }
        if (typeof nextDownloadId !== "number") {
          settleReject(new Error("다운로드를 시작하지 못했습니다."));
          return;
        }

        downloadId = nextDownloadId;
        if (signal?.aborted) {
          handleAbort();
          return;
        }
        // 시작 성공 후에만 안전망 타이머를 건다. 정상 종료는 onChanged complete.
        armSafetyTimer(revokeTimeoutMs);
        if (!waitForCompletion) {
          settleResolve(nextDownloadId);
        } else if (chromeDownloads.search) {
          // A small file may complete before its ID arrives in the callback.
          void chromeDownloads.search({ id: nextDownloadId }).then(
            ([item]) => {
              if (item) handleTerminalState(item.state);
            },
            () => {},
          );
        }
      },
    );
  });
}
