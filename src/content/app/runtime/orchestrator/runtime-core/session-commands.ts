import {
  cloneEntry,
  type ExportFormat,
} from "../../../../../core/subtitle-models";

import { resetLiveCaptureLedgerForNewSegment } from "../../../../../core/live-capture";

import { mapDownloadErrorMessage } from "../../../../../shared/download-errors";
import { applyPersistSuccess } from "../../../../autosave";

import { sendRuntimeMessage } from "../../../../../shared/chrome-api";
import {
  buildCopyText,
  copyTextToClipboard,
  selectCopyEntries,
} from "../../../../../shared/copy-utils";

import { clearAutoStartCooldown } from "../../../../runtime/autostart-cooldown";

import {
  clearFailedStoppedSessionGuard,
  rememberFailedStoppedSession,
} from "../../../../failed-stopped-session";

import {
  buildSegmentCapacityWarningNotice,
  resolveRuntimeSessionSegmentationThresholds,
  resolveSegmentCapacityWarning,
} from "../../../../runtime/segmentation-policy";

import { buildDetachedRunningSessionState } from "../../../../runtime/segment-rollover";

import { isTopFrame } from "../../constants";

import { deriveCommitteeName } from "../helpers";
import type { RuntimeCoreContext } from "./context";
import { reportRuntimeError, setPanelNotice } from "./notices";
import {
  getLivePreviewText,
  setPersistabilityState,
  syncUserInterfaces,
} from "./panel-status";
import { clearRunningPersistTimer } from "./timers";
import { transferCaptureOwnership } from "./ownership";
import { flushQueuedSegmentRolloverEvent } from "./capture-events";
import {
  buildPreparedSessionState,
  buildVisibleOutputEntries,
  buildVisibleSessionRecord,
} from "./snapshots";
import { persistSessionRecord, scheduleRunningPersist } from "./persistence";

/**
 * 종료한 세션이 이미 저장소에 있는지 판정한다. 있으면 History 에서 바꾼 내용이
 * 기준이므로 메모리에 남은 수집 당시 스냅샷을 다시 저장하지 않는다.
 */
function isStoredStoppedSession(ctx: RuntimeCoreContext): boolean {
  return (
    ctx.state.status !== "running" &&
    ctx.state.lastPersistedAt !== null &&
    ctx.failedStoppedSessionGuard.record?.id !== ctx.state.sessionId
  );
}

function withHighlightedEntry(
  ctx: RuntimeCoreContext,
  entryId: string,
): RuntimeCoreContext["state"] {
  return {
    ...ctx.state,
    updatedAt: new Date().toISOString(),
    entries: ctx.state.entries.map((entry) =>
      entry.id === entryId
        ? { ...cloneEntry(entry), highlighted: true }
        : entry,
    ),
  };
}

/** 저장·내보내기·복사 등 사용자 명령 (단일 책임: 명령 실행). */
export async function saveCurrentSessionSnapshotUnlocked(
  ctx: RuntimeCoreContext,
): Promise<{
  saved: boolean;
  message?: string;
}> {
  if (!isTopFrame || buildVisibleOutputEntries(ctx).length === 0) {
    const message = "저장할 자막이 아직 없습니다.";
    setPanelNotice(ctx, message);
    return {
      saved: false,
      message,
    };
  }

  const record = buildVisibleSessionRecord(ctx, "saved");
  if (!record.entries.length) {
    const message = "저장할 자막이 아직 없습니다.";
    setPanelNotice(ctx, message);
    return {
      saved: false,
      message,
    };
  }

  try {
    const saved = await persistSessionRecord(ctx, record);
    if (ctx.failedStoppedSessionGuard.record?.id === saved.id) {
      ctx.failedStoppedSessionGuard = clearFailedStoppedSessionGuard();
    }
    ctx.state = applyPersistSuccess(ctx.state, saved.updatedAt);
    const message = "현재까지 모든 내용을 저장했습니다.";
    setPanelNotice(ctx, message);
    return {
      saved: true,
      message,
    };
  } catch (error) {
    if (ctx.state.status !== "running") {
      ctx.failedStoppedSessionGuard = rememberFailedStoppedSession(
        record,
        error,
      );
    }
    reportRuntimeError(ctx, "세션 저장에 실패했습니다.", error);
    throw error;
  }
}

export async function saveCurrentSessionSnapshot(
  ctx: RuntimeCoreContext,
): Promise<{
  saved: boolean;
  message?: string;
}> {
  return ctx.captureLifecycleLock.run("save", () =>
    saveCurrentSessionSnapshotUnlocked(ctx),
  );
}

export async function saveAndStartNewSession(
  ctx: RuntimeCoreContext,
): Promise<void> {
  return ctx.captureLifecycleLock.run("save_and_new", async () => {
    if (ctx.state.status !== "running") {
      setPanelNotice(
        ctx,
        "수집 중일 때만 중간 저장 후 새 세션을 시작할 수 있습니다.",
      );
      syncUserInterfaces(ctx);
      return;
    }

    if (ctx.segmentRolloverInFlight) {
      setPanelNotice(
        ctx,
        "자동 분할 저장이 진행 중입니다. 잠시 뒤 다시 시도하세요.",
      );
      syncUserInterfaces(ctx);
      return;
    }

    // 자동 분할과 같은 절차: 저장 응답을 기다리는 동안 들어온 자막은 큐에 두고,
    // 전환을 마친 뒤 새 세션에서 처리한다.
    ctx.segmentRolloverInFlight = true;
    const token = ++ctx.segmentRolloverToken;
    clearRunningPersistTimer(ctx);
    let switched = false;
    try {
      const result = await saveCurrentSessionSnapshotUnlocked(ctx);
      if (
        !result.saved ||
        token !== ctx.segmentRolloverToken ||
        ctx.state.status !== "running"
      ) {
        return;
      }

      const previousSessionId = ctx.state.sessionId;
      ctx.liveCaptureLedger = resetLiveCaptureLedgerForNewSegment(
        ctx.liveCaptureLedger,
        ctx.state.confirmedCompact,
      );
      ctx.state = buildDetachedRunningSessionState(ctx.state, {
        sourceUrl: window.location.href,
        title: document.title,
        committeeName: deriveCommitteeName(document.title),
        nowIso: new Date().toISOString(),
      });
      switched = true;
      ctx.lastStoppedHistoryTarget = null;
      ctx.lastSegmentCapacityWarningReason = null;
      clearAutoStartCooldown(isTopFrame);
      setPersistabilityState(
        ctx,
        getLivePreviewText(ctx).trim() ? "preview_only" : "idle",
      );
      setPanelNotice(ctx, "중간 저장을 마치고 새 세션으로 계속 수집합니다.");
      await transferCaptureOwnership(ctx, previousSessionId);
    } finally {
      if (token === ctx.segmentRolloverToken) {
        ctx.segmentRolloverInFlight = false;
        if (!switched) {
          scheduleRunningPersist(ctx);
        }
        flushQueuedSegmentRolloverEvent(ctx);
      }
      syncUserInterfaces(ctx);
    }
  });
}

export function maybeEmitSegmentCapacityWarning(
  ctx: RuntimeCoreContext,
  now = Date.now(),
): void {
  const warning = resolveSegmentCapacityWarning(
    ctx.state,
    now,
    resolveRuntimeSessionSegmentationThresholds(ctx.settings),
  );
  if (!warning) {
    if (ctx.lastSegmentCapacityWarningReason) {
      ctx.lastSegmentCapacityWarningReason = null;
    }
    return;
  }
  if (ctx.lastSegmentCapacityWarningReason === warning) {
    return;
  }
  ctx.lastSegmentCapacityWarningReason = warning;
  setPanelNotice(ctx, buildSegmentCapacityWarningNotice(warning));
}

export async function highlightLatestCommittedEntry(
  ctx: RuntimeCoreContext,
): Promise<void> {
  const latestEntry = ctx.state.entries[ctx.state.entries.length - 1];
  if (!latestEntry) {
    setPanelNotice(ctx, "중요 표시할 확정 자막이 아직 없습니다.");
    syncUserInterfaces(ctx);
    return;
  }

  if (latestEntry.highlighted) {
    setPanelNotice(ctx, "최신 확정 자막은 이미 중요 표시되어 있습니다.");
    syncUserInterfaces(ctx);
    return;
  }

  if (isStoredStoppedSession(ctx)) {
    try {
      const response = await sendRuntimeMessage({
        type: "HIGHLIGHT_SESSION_ENTRY",
        sessionId: ctx.state.sessionId,
        entryId: latestEntry.id,
      });
      if (!response.ok) {
        throw new Error(response.error);
      }
      ctx.state = withHighlightedEntry(ctx, latestEntry.id);
      setPanelNotice(ctx, "최신 확정 자막을 중요 표시했습니다.");
    } catch (error) {
      reportRuntimeError(ctx, "중요 표시 저장에 실패했습니다.", error);
    }
    syncUserInterfaces(ctx);
    return;
  }

  ctx.state = withHighlightedEntry(ctx, latestEntry.id);
  setPanelNotice(ctx, "최신 확정 자막을 중요 표시했습니다.");

  if (ctx.state.status === "running") {
    scheduleRunningPersist(ctx);
    syncUserInterfaces(ctx);
    return;
  }

  try {
    const saved = await persistSessionRecord(
      ctx,
      buildVisibleSessionRecord(ctx, "stopped"),
    );
    ctx.state = applyPersistSuccess(ctx.state, saved.updatedAt);
  } catch (error) {
    reportRuntimeError(ctx, "중요 표시 저장에 실패했습니다.", error);
  }
  syncUserInterfaces(ctx);
}

export async function exportCurrentSession(
  ctx: RuntimeCoreContext,
  format: ExportFormat,
): Promise<void> {
  return ctx.captureLifecycleLock.run("export", () =>
    exportCurrentSessionUnlocked(ctx, format),
  );
}

export async function exportCurrentSessionUnlocked(
  ctx: RuntimeCoreContext,
  format: ExportFormat,
): Promise<void> {
  if (!ctx.state.entries.length) {
    setPanelNotice(ctx, "먼저 자막을 모은 뒤 파일로 저장하세요.");
    syncUserInterfaces(ctx);
    return;
  }

  const sessionId = ctx.state.sessionId;
  if (!isStoredStoppedSession(ctx)) {
    const saved = await persistSessionRecord(
      ctx,
      buildVisibleSessionRecord(
        ctx,
        ctx.state.status === "running" ? "running" : "stopped",
      ),
    );
    if (ctx.failedStoppedSessionGuard.record?.id === saved.id) {
      ctx.failedStoppedSessionGuard = clearFailedStoppedSessionGuard();
    }
    if (saved.id === ctx.state.sessionId) {
      ctx.state = applyPersistSuccess(ctx.state, saved.updatedAt);
    }
  }
  const response = await sendRuntimeMessage({
    type: "DOWNLOAD_SESSION_EXPORT",
    sessionId,
    format,
    filenamePattern: ctx.settings.filenamePattern,
    txtExportTimestampsEnabled: ctx.settings.txtExportTimestampsEnabled,
    txtExportSpeakerEnabled: ctx.settings.txtExportSpeakerEnabled,
    txtExportEntryNotesEnabled: ctx.settings.txtExportEntryNotesEnabled,
  });
  if (!response.ok) {
    throw new Error(
      mapDownloadErrorMessage(response.error, "single-session") ||
        "파일 저장을 시작하지 못했습니다.",
    );
  }
  setPanelNotice(ctx, `${format.toUpperCase()} 파일 저장 창을 열었습니다.`);
  syncUserInterfaces(ctx);
}

export async function copyRecentSessionLines(
  ctx: RuntimeCoreContext,
): Promise<void> {
  const prepared = buildPreparedSessionState(ctx);
  // 실시간 세션에는 speakerLabels 맵이 없으므로 entry channel/label 만 사용
  const copyOptions = {
    limit: ctx.settings.recentCopyLineCount,
    includeSpeaker: ctx.settings.txtExportSpeakerEnabled,
  };
  const copiedEntries = selectCopyEntries(prepared.entries, copyOptions);
  const copyText = buildCopyText(prepared.entries, copyOptions);

  if (!copyText) {
    setPanelNotice(ctx, "복사할 자막이 아직 없습니다.");
    syncUserInterfaces(ctx);
    return;
  }

  await copyTextToClipboard(copyText);
  setPanelNotice(ctx, `최근 ${copiedEntries.length}줄을 복사했습니다.`);
  syncUserInterfaces(ctx);
}

export async function openHistoryPage(ctx: RuntimeCoreContext): Promise<void> {
  const response = await sendRuntimeMessage({ type: "OPEN_HISTORY_PAGE" });
  if (!response.ok) {
    throw new Error(response.error);
  }
  setPanelNotice(ctx, "저장된 기록 화면을 열었습니다.");
  syncUserInterfaces(ctx);
}

export async function openLastStoppedHistoryPage(
  ctx: RuntimeCoreContext,
): Promise<void> {
  const target = ctx.lastStoppedHistoryTarget;
  if (!target) {
    setPanelNotice(ctx, "수집 종료 후 저장된 회의가 없습니다.");
    syncUserInterfaces(ctx);
    return;
  }
  const response = await sendRuntimeMessage({
    type: "OPEN_HISTORY_PAGE",
    lineageId: target.lineageId,
    sessionId: target.sessionId,
  });
  if (!response.ok) {
    throw new Error(response.error);
  }
  setPanelNotice(ctx, "종료한 회의 기록을 열었습니다.");
  syncUserInterfaces(ctx);
}

export async function openOptionsPage(ctx: RuntimeCoreContext): Promise<void> {
  const response = await sendRuntimeMessage({ type: "OPEN_OPTIONS_PAGE" });
  if (!response.ok) {
    throw new Error(response.error);
  }
  setPanelNotice(ctx, "환경 설정 화면을 열었습니다.");
  syncUserInterfaces(ctx);
}

export async function openDiagnosticsPage(
  ctx: RuntimeCoreContext,
): Promise<void> {
  const response = await sendRuntimeMessage({ type: "OPEN_DIAGNOSTICS_PAGE" });
  if (!response.ok) {
    throw new Error(response.error);
  }
  setPanelNotice(ctx, "상태 확인 화면을 열었습니다.");
  syncUserInterfaces(ctx);
}
