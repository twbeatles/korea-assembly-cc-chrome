import { useEffect, useRef, useState } from "react";

import { createTab, sendRuntimeMessage } from "../../../shared/chrome-api";
import { copyTextToClipboard } from "../../../shared/copy-utils";
import type {
  ExportFormat,
  SessionRecord,
  StoredSessionRecord,
} from "../../../core/subtitle-models";
import { sortSessionSegments } from "../../../core/session-lineage";
import { filterEntriesByTimeRange } from "../../../core/export-entry-filter";
import {
  mapDownloadErrorMessage,
  resolveDownloadErrorMessage,
} from "../../../shared/download-errors";
import {
  assertSessionLibraryTransferSizeWithinLimit,
  extractBackupSplitInfo,
  parseSessionImportPayload,
  SESSION_LIBRARY_TRANSFER_AGGREGATE_LIMIT_BYTES,
  SESSION_LIBRARY_TRANSFER_AGGREGATE_LIMIT_LABEL,
  summarizeBackupSplitGroups,
  type ParsedBackupSplitInfo,
} from "../../../storage/session-backup";
import { getUtf8ByteLength } from "../../../shared/byte-size";
import {
  assembleBackupFragments,
  parseBackupFragment,
} from "../../../storage/backup-fragments";
import {
  buildSessionLibraryBackupPartExports,
  importSessionRecords,
} from "../../../storage/session-store";
import { buildSessionImportMessage } from "../../history-view-state";
import type {
  LibraryBackupPartExports,
  SessionLongTaskKind,
  SessionLongTaskProgress,
} from "../../../storage/types";
import { getExportFormatLabel } from "../../../shared/ui-labels";
import { readBlobTextWithProgress } from "../../blob-read";
import { downloadPageBlobExport } from "../../page-blob-download";
import {
  canReopenSourceUrl,
  extractCancelledImportSummary,
  isAbortError,
} from "../helpers";
import { useHistoryLongTask } from "./useHistoryLongTask";

interface HistoryTransferDeps {
  selectedSession: SessionRecord | null;
  displaySession: SessionRecord | null;
  selectedLineageId: string;
  availableLineageSessions: SessionRecord[];
  showingLineageView: boolean;
  filenamePattern: string;
  txtExportTimestampsEnabled: boolean;
  txtExportSpeakerEnabled: boolean;
  /** TXT 내보내기에 entry 메모·중요 표시를 포함할지 (Options 설정). */
  txtExportEntryNotesEnabled: boolean;
  isBusy: () => boolean;
  setMessage: React.Dispatch<React.SetStateAction<string>>;
  requestRefresh: (
    messageOnSuccess?: string,
    options?: { preserveMessage?: boolean },
  ) => void;
}

/**
 * 내보내기·가져오기 도메인 (단일 책임: 파일 입출력과 장기 작업).
 */
export function useHistoryTransfer({
  selectedSession,
  displaySession,
  selectedLineageId,
  availableLineageSessions,
  showingLineageView,
  filenamePattern,
  txtExportTimestampsEnabled,
  txtExportSpeakerEnabled,
  txtExportEntryNotesEnabled,
  isBusy,
  setMessage,
  requestRefresh,
}: HistoryTransferDeps) {
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const longTaskAbortControllerRef = useRef<AbortController | null>(null);
  const pendingBackup = useRef<{
    exports: LibraryBackupPartExports;
    nextIndex: number;
  } | null>(null);
  const [resumeBackupAvailable, setResumeBackupAvailable] = useState(false);
  const discardPendingBackup = (): void => {
    pendingBackup.current = null;
    setResumeBackupAvailable(false);
  };
  const {
    longTask,
    beginLongTask,
    updateLongTaskProgress: applyLongTaskProgress,
    requestLongTaskCancel,
    endLongTask,
  } = useHistoryLongTask();
  /** 시간 범위 export (datetime-local 값, 비우면 전체) */
  const [exportTimeFrom, setExportTimeFrom] = useState("");
  const [exportTimeTo, setExportTimeTo] = useState("");
  // 시간 범위는 절대 시각이라 다른 회의에 그대로 적용하면 엉뚱한 구간이나 빈 파일이
  // 나온다. 회의(lineage)가 바뀌면 비운다. 같은 회의의 세그먼트 이동은 유지한다.
  useEffect(() => {
    setExportTimeFrom("");
    setExportTimeTo("");
  }, [selectedLineageId]);

  const updateLongTaskProgress = (progress: SessionLongTaskProgress): void => {
    applyLongTaskProgress(progress);
  };

  const clearLongTaskState = (
    _kind: SessionLongTaskKind,
    controller: AbortController,
  ): void => {
    if (longTaskAbortControllerRef.current === controller) {
      longTaskAbortControllerRef.current = null;
    }
    // longTask 클로저 스테일에 의존하지 않고 항상 종료
    endLongTask();
  };

  const handleCancelLongTask = (): void => {
    if (
      !longTaskAbortControllerRef.current ||
      !longTask ||
      longTask.cancelRequested
    ) {
      return;
    }
    requestLongTaskCancel();
  };

  useEffect(
    () => () => {
      longTaskAbortControllerRef.current?.abort();
      longTaskAbortControllerRef.current = null;
    },
    [],
  );

  const handleReopen = async (): Promise<void> => {
    if (!canReopenSourceUrl(selectedSession?.sourceUrl)) {
      setMessage("지원되는 원본 의사중계 URL이 없습니다.");
      return;
    }

    try {
      await createTab(selectedSession.sourceUrl);
      setMessage("원본 의사중계 페이지를 새 탭으로 열었습니다.");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "원본 페이지를 열지 못했습니다.",
      );
    }
  };

  const resolveExportTimeRange = ():
    { from?: string; to?: string } | undefined => {
    const fromLocal = exportTimeFrom.trim();
    const toLocal = exportTimeTo.trim();
    if (!fromLocal && !toLocal) {
      return undefined;
    }
    // datetime-local 은 로컬 시각 문자열이므로 Date 로 파싱해 ISO 로 보낸다.
    // 잘못된 값은 toISOString() 이 RangeError 를 던지므로 먼저 검사한다.
    const fromMs = fromLocal ? new Date(fromLocal).getTime() : null;
    const toMs = toLocal ? new Date(toLocal).getTime() : null;
    if (fromMs !== null && !Number.isFinite(fromMs)) {
      throw new Error("시작 시각 형식이 올바르지 않습니다.");
    }
    if (toMs !== null && !Number.isFinite(toMs)) {
      throw new Error("종료 시각 형식이 올바르지 않습니다.");
    }
    return {
      from: fromMs !== null ? new Date(fromMs).toISOString() : undefined,
      to: toMs !== null ? new Date(toMs).toISOString() : undefined,
    };
  };

  const handleExport = async (
    format: ExportFormat,
    entries?: SessionRecord["entries"],
  ): Promise<void> => {
    if (!selectedSession || !displaySession) {
      return;
    }

    const isPartialExport = Boolean(entries?.length);
    let timeRange: { from?: string; to?: string } | undefined;
    try {
      timeRange = resolveExportTimeRange();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "시간 범위가 올바르지 않습니다.",
      );
      return;
    }

    if (timeRange) {
      const sourceEntries = entries?.length
        ? entries
        : (displaySession.entries ?? []);
      if (!filterEntriesByTimeRange(sourceEntries, timeRange).length) {
        setMessage(
          "지정한 시간 범위에 해당하는 자막이 없습니다. 시간 범위를 확인하거나 지우세요.",
        );
        return;
      }
    }
    const rangeSuffix = timeRange ? " (시간 범위 적용)" : "";

    try {
      const response = showingLineageView
        ? await sendRuntimeMessage({
            type: "DOWNLOAD_SESSION_LINEAGE_EXPORT",
            lineageId: selectedLineageId,
            format,
            filenamePattern,
            txtExportTimestampsEnabled,
            txtExportSpeakerEnabled,
            txtExportEntryNotesEnabled,
            entryIds: entries?.map((entry) => entry.id),
            timeRange,
          })
        : await sendRuntimeMessage({
            type: "DOWNLOAD_SESSION_EXPORT",
            sessionId: selectedSession.id,
            format,
            filenamePattern,
            txtExportTimestampsEnabled,
            txtExportSpeakerEnabled,
            txtExportEntryNotesEnabled,
            entryIds: entries?.map((entry) => entry.id),
            timeRange,
          });
      if (!response.ok) {
        setMessage(
          mapDownloadErrorMessage(
            response.error,
            isPartialExport ? "partial" : "single-session",
          ) || "파일 저장을 시작하지 못했습니다.",
        );
        return;
      }

      if (entries?.length) {
        setMessage(
          `${
            showingLineageView ? "연속 캡처 전체에서 " : ""
          }선택한 ${entries.length}줄 ${getExportFormatLabel(format)} 저장을 시작했습니다.${rangeSuffix}`,
        );
        return;
      }

      setMessage(
        (showingLineageView
          ? `연속 캡처 전체 ${getExportFormatLabel(format)} 저장을 시작했습니다.`
          : `${getExportFormatLabel(format)} 파일 저장을 시작했습니다.`) +
          rangeSuffix,
      );
    } catch (error) {
      setMessage(
        resolveDownloadErrorMessage(
          error,
          "파일 저장을 시작하지 못했습니다.",
          entries?.length ? "partial" : "single-session",
        ),
      );
    }
  };

  const handleSplitLineageExport = async (
    format: ExportFormat,
  ): Promise<void> => {
    if (!selectedLineageId || availableLineageSessions.length <= 1) {
      return;
    }

    try {
      const segments = sortSessionSegments(availableLineageSessions);
      for (const [index, segment] of segments.entries()) {
        const response = await sendRuntimeMessage({
          type: "DOWNLOAD_SESSION_EXPORT",
          sessionId: segment.id,
          format,
          filenamePattern,
          txtExportTimestampsEnabled,
          txtExportSpeakerEnabled,
          txtExportEntryNotesEnabled,
          filenameSuffix: `segment-${String(index + 1).padStart(3, "0")}`,
        });
        if (!response.ok) {
          setMessage(
            mapDownloadErrorMessage(response.error) ||
              `세그먼트 ${index + 1} 저장을 시작하지 못했습니다.`,
          );
          return;
        }
      }

      setMessage(
        `연속 캡처 ${segments.length}개 세그먼트의 ${getExportFormatLabel(format)} 분할 저장을 시작했습니다.`,
      );
    } catch (error) {
      setMessage(
        resolveDownloadErrorMessage(error, "분할 저장을 시작하지 못했습니다."),
      );
    }
  };

  const handleCopy = async (text: string, label: string): Promise<void> => {
    try {
      await copyTextToClipboard(text);
      setMessage(label);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "텍스트 복사에 실패했습니다.",
      );
    }
  };

  const handleBackupAll = async (): Promise<void> => {
    if (isBusy() || longTaskAbortControllerRef.current) return;
    const controller = beginLongTask(
      "backup",
      "전체 JSON 백업을 준비하고 있습니다.",
    );
    longTaskAbortControllerRef.current = controller;

    try {
      const progress = pendingBackup.current ?? {
        exports: await buildSessionLibraryBackupPartExports({
          signal: controller.signal,
          onProgress: updateLongTaskProgress,
        }),
        nextIndex: 0,
      };
      const partExports = progress.exports;
      if (!partExports.sessionCount) {
        setMessage("백업할 기록이 없습니다.");
        return;
      }

      pendingBackup.current = progress;
      for (
        ;
        progress.nextIndex < partExports.parts.length;
        progress.nextIndex += 1
      ) {
        const part = partExports.parts[progress.nextIndex];
        updateLongTaskProgress({
          kind: "backup",
          phase: "download",
          completed: partExports.sessionCount,
          total: partExports.sessionCount,
          message:
            partExports.totalParts > 1
              ? `전체 JSON 백업 다운로드 중입니다. (파트 ${part.part} / ${part.total})`
              : `전체 JSON 백업 다운로드를 준비하고 있습니다. (${partExports.sessionCount} / ${partExports.sessionCount})`,
        });
        if (controller.signal.aborted) {
          throw new DOMException("백업을 취소했습니다.", "AbortError");
        }

        try {
          await downloadPageBlobExport(part.payload, {
            waitForCompletion: true,
            signal: controller.signal,
          });
        } catch (error) {
          if (isAbortError(error)) throw error;
          setResumeBackupAvailable(true);
          setMessage(
            partExports.totalParts > 1
              ? `전체 JSON 백업 ${progress.nextIndex}/${partExports.totalParts}개 파트를 처리했습니다. ${part.part}번째 파트 저장에 실패했습니다: ${
                  error instanceof Error
                    ? error.message
                    : "다운로드를 시작하지 못했습니다."
                } 남은 백업 다운로드를 눌러 이어서 저장하세요.`
              : resolveDownloadErrorMessage(
                  error,
                  "전체 JSON 백업에 실패했습니다.",
                  "library",
                ),
          );
          return;
        }
      }

      discardPendingBackup();
      setMessage(
        partExports.totalParts > 1
          ? `저장된 기록 ${partExports.sessionCount}건을 ${partExports.totalParts}개 파일로 나눠 JSON 백업을 시작했습니다.`
          : `저장된 기록 ${partExports.sessionCount}건의 JSON 백업을 시작했습니다.`,
      );
    } catch (error) {
      if (isAbortError(error)) {
        discardPendingBackup();
        setMessage("전체 JSON 백업을 취소했습니다.");
        return;
      }

      setMessage(
        resolveDownloadErrorMessage(
          error,
          "전체 JSON 백업에 실패했습니다.",
          "library",
        ),
      );
    } finally {
      clearLongTaskState("backup", controller);
    }
  };

  const jsonTaskLocked = (): boolean => isBusy() || longTask !== null;
  const jsonTaskBusyMessage =
    "다른 JSON 작업이 진행 중입니다. 완료된 후 다시 시도해주세요.";

  const handleImportClick = (): void => {
    if (jsonTaskLocked()) {
      setMessage(jsonTaskBusyMessage);
      return;
    }

    importInputRef.current?.click();
  };

  const handleImportChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length) {
      return;
    }
    if (jsonTaskLocked()) {
      setMessage(jsonTaskBusyMessage);
      return;
    }

    const totalBytes = files.reduce((sum, file) => sum + (file.size || 0), 0);
    if (totalBytes > SESSION_LIBRARY_TRANSFER_AGGREGATE_LIMIT_BYTES) {
      setMessage(
        `가져올 파일 합계가 ${SESSION_LIBRARY_TRANSFER_AGGREGATE_LIMIT_LABEL}를 넘습니다. ` +
          "파일을 나눠서 가져오세요.",
      );
      return;
    }

    const controller = beginLongTask(
      "import",
      files.length > 1
        ? `JSON 파일을 읽고 있습니다. (1 / ${files.length})`
        : "JSON 파일을 읽고 있습니다.",
    );
    longTaskAbortControllerRef.current = controller;
    let invalidCount = 0;
    const records: StoredSessionRecord[] = [];
    const failedFiles: string[] = [];
    const splitInfos: ParsedBackupSplitInfo[] = [];
    const fragments: NonNullable<ReturnType<typeof parseBackupFragment>>[] = [];

    try {
      for (const [index, file] of files.entries()) {
        const fileLabel = file.name || `파일 ${index + 1}`;
        assertSessionLibraryTransferSizeWithinLimit(file.size, "JSON 가져오기");
        const fileText = await readBlobTextWithProgress(file, {
          signal: controller.signal,
          onProgress: ({ completed, total }) => {
            updateLongTaskProgress({
              kind: "import",
              phase: "read",
              completed: index,
              total: files.length,
              message:
                files.length > 1
                  ? `JSON 파일을 읽고 있습니다. (${index + 1} / ${files.length})`
                  : total
                    ? `JSON 파일을 읽고 있습니다. (${completed} / ${total})`
                    : "JSON 파일을 읽고 있습니다.",
            });
          },
        });
        assertSessionLibraryTransferSizeWithinLimit(
          getUtf8ByteLength(fileText),
          "JSON 가져오기",
        );
        if (controller.signal.aborted) {
          setMessage("JSON 가져오기를 취소했습니다.");
          return;
        }

        updateLongTaskProgress({
          kind: "import",
          phase: "sanitize",
          completed: index,
          total: files.length,
          message:
            files.length > 1
              ? `가져올 기록을 정리하고 있습니다. (${index + 1} / ${files.length})`
              : "가져올 기록을 정리하고 있습니다.",
        });
        try {
          const parsed = JSON.parse(fileText) as unknown;
          const fragment = parseBackupFragment(parsed);
          if (fragment) {
            fragments.push(fragment);
            splitInfos.push(fragment.split);
            continue;
          }
          const importPayload = parseSessionImportPayload(parsed);
          records.push(...importPayload.records);
          invalidCount += importPayload.invalidCount;
          const splitInfo = extractBackupSplitInfo(parsed);
          if (splitInfo) {
            splitInfos.push(splitInfo);
          }
        } catch (error) {
          if (isAbortError(error) || controller.signal.aborted) {
            throw error;
          }
          failedFiles.push(
            `${fileLabel}(${error instanceof Error ? error.message : "형식이 올바르지 않습니다."})`,
          );
        }
      }

      const reassembled = assembleBackupFragments(fragments);
      records.push(...reassembled.records);
      if (!records.length && invalidCount === 0) {
        setMessage(
          reassembled.failed.length
            ? `대용량 기록을 가져오지 못했습니다. 같은 기록의 모든 파트를 선택하세요. ${reassembled.failed.join(", ")}`
            : failedFiles.length
              ? `JSON 가져오기에 실패했습니다: ${failedFiles.join(", ")}`
              : "가져올 기록이 없습니다.",
        );
        return;
      }

      const suffixNotes: string[] = [];
      if (reassembled.failed.length) {
        suffixNotes.push(
          `모든 파트가 확인되지 않은 대용량 기록은 건너뛰었습니다. ${reassembled.failed.join(", ")}.`,
        );
      }
      for (const group of summarizeBackupSplitGroups(splitInfos)) {
        if (!group.complete) {
          suffixNotes.push(
            `분할 백업 그룹 ${group.groupId}의 ${group.parts.length}/${group.total}개 파트만 확인되어 일부 기록이 누락됐을 수 있습니다(확인된 파트: ${group.parts.join(", ")}).`,
          );
        }
      }
      if (failedFiles.length) {
        suffixNotes.push(`읽지 못한 파일: ${failedFiles.join(", ")}.`);
      }
      const suffix = suffixNotes.length ? ` ${suffixNotes.join(" ")}` : "";

      const summary = await importSessionRecords(records, {
        signal: controller.signal,
        onProgress: updateLongTaskProgress,
      });
      requestRefresh(
        `${buildSessionImportMessage({ ...summary, invalidCount })}${suffix}`,
      );
    } catch (error) {
      if (isAbortError(error)) {
        const cancelledSummary = extractCancelledImportSummary(error);
        const cancelledSummaryData = cancelledSummary ?? {
          addedCount: 0,
          updatedCount: 0,
          keptCount: 0,
          failedCount: 0,
        };
        const hasMeaningfulCancelledSummary =
          cancelledSummaryData.addedCount > 0 ||
          cancelledSummaryData.updatedCount > 0 ||
          cancelledSummaryData.keptCount > 0 ||
          cancelledSummaryData.failedCount > 0 ||
          invalidCount > 0;

        if (!hasMeaningfulCancelledSummary) {
          setMessage("JSON 가져오기를 취소했습니다.");
          return;
        }

        const cancelledMessage = buildSessionImportMessage({
          ...cancelledSummaryData,
          invalidCount,
          cancelled: true,
        });

        if (
          cancelledSummaryData.addedCount > 0 ||
          cancelledSummaryData.updatedCount > 0
        ) {
          requestRefresh(cancelledMessage);
        } else {
          setMessage(cancelledMessage);
        }
        return;
      }

      setMessage(
        error instanceof Error
          ? error.message
          : "JSON 가져오기에 실패했습니다.",
      );
    } finally {
      clearLongTaskState("import", controller);
    }
  };

  return {
    importInputRef,
    longTask,
    exportTimeFrom,
    setExportTimeFrom,
    exportTimeTo,
    setExportTimeTo,
    handleReopen,
    handleExport,
    handleSplitLineageExport,
    handleCopy,
    handleBackupAll,
    resumeBackupAvailable,
    discardPendingBackup,
    handleImportClick,
    handleImportChange,
    handleCancelLongTask,
  };
}
