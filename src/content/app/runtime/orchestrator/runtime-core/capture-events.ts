import { createUnconfirmedFallbackGate } from "../../../../unconfirmed-fallback";
import {
  applyKeepalive,
  applyReset,
  commitLiveRow,
} from "../../../../../core/subtitle-pipeline";
import {
  clearLiveCaptureLedger,
  getLiveRow,
  markLiveRowCommitted,
  normalizeCaptureEvent,
  reconcileLiveCapture,
  setLiveRowBaseline,
} from "../../../../../core/live-capture";
import {
  cloneState,
  type SubtitleEntry,
} from "../../../../../core/subtitle-models";
import { MIN_COMPACT_ANCHOR } from "../../../../../core/subtitle-pipeline/types";
import { compactSubtitleText } from "../../../../../core/text-normalizer";
import {
  OBSERVER_BRIDGE_SOURCE,
  PIPELINE_DEFAULTS,
} from "../../../../../shared/constants";

import type {
  ObservedSubtitleRow,
  ObserverBridgeEvent,
} from "../../../../../shared/message-types";

import { RESET_CAPTURE_NOTICE } from "../../../../capture-notice";

import { forwardFrameEvent } from "../../../../frame-coordinator";

import {
  SEGMENT_ROLLOVER_EVENT_QUEUE_SAFETY_MAX,
  drainSegmentEventQueue,
  enqueueBoundedSegmentEvent,
} from "../../../../runtime/segment-event-queue";

import {
  resolveRuntimeSessionSegmentationReason,
  resolveRuntimeSessionSegmentationThresholds,
} from "../../../../runtime/segmentation-policy";

import {
  analyzeCaptureCommit,
  resolveRuntimeCaptureNotice,
} from "../../../../subtitle-event-handler";
import { buildPersistabilityDiagnostics } from "../../../../persistability";
import {
  COMMIT_PENDING_FALLBACK_ON_RESET,
  SUBTITLE_RESET_GRACE_MS,
  isTopFrame,
  localFramePath,
} from "../../constants";

import {
  cloneObserverBridgeEventForReplay,
  deriveCommitteeName,
} from "../helpers";
import type { RuntimeCoreContext } from "./context";
import { clearPendingReset } from "./timers";
import { logDebug, reportRuntimeError, setPanelNotice } from "./notices";
import {
  createEmptyRowDiagnostics,
  setPersistabilityState,
  syncUserInterfaces,
  updateRowDiagnostics,
} from "./panel-status";
import { resolvePreviewPersistability } from "./snapshots";
import { scheduleRunningPersist } from "./persistence";
import {
  clearFallbackCommitCandidate,
  flushFallbackCommitCandidate,
  isFallbackCommitOverdue,
  observeFallbackCommitCandidate,
} from "./fallback-commit";
import { rollOverRunningSessionSegment } from "./session-lifecycle";
import { maybeEmitSegmentCapacityWarning } from "./session-commands";

/** structured/fallback 캡처 이벤트 처리와 라이브 조정 (단일 책임: 이벤트 → 상태). */
interface StructuredRowsApplyResult {
  changed: boolean;
  committed: boolean;
  sawDuplicate: boolean;
  sawFiltered: boolean;
}

export function applyPreviewStateOnly(
  ctx: RuntimeCoreContext,
  previewText: string,
  now: number,
): boolean {
  if (previewText === ctx.state.previewText) {
    return false;
  }

  const next = cloneState(ctx.state);
  next.previewText = previewText;
  next.lastObservedRaw = previewText;
  next.updatedAt = new Date(now).toISOString();
  next.lastObserverEventAt = now;
  ctx.state = next;
  return true;
}

/**
 * 화면 초기화로 ledger 를 비운 뒤 같은 줄이 다시 보일 때 이미 저장한 자막을 찾는다.
 * key 와 본문이 모두 같거나, 충분히 긴 저장 본문이 이어서 늘어난 경우만 같은 줄로 본다.
 */
export function findReobservedRowEntry(
  entries: SubtitleEntry[],
  key: string,
  text: string,
): SubtitleEntry | undefined {
  const compact = compactSubtitleText(text);
  const entry = entries
    .slice(-PIPELINE_DEFAULTS.liveLedgerMaxRows)
    .findLast((candidate) => candidate.sourceNodeKey === key);
  if (!entry) {
    return undefined;
  }
  const stored = compactSubtitleText(entry.originalText ?? entry.text);
  return stored === compact ||
    (stored.length >= MIN_COMPACT_ANCHOR && compact.startsWith(stored))
    ? entry
    : undefined;
}

export function applyStructuredRowsEvent(
  ctx: RuntimeCoreContext,
  rows: ObservedSubtitleRow[],
  previewText: string,
  now: number,
  selector?: string,
  framePath?: number[],
): StructuredRowsApplyResult {
  const captureEvent = normalizeCaptureEvent({
    raw: previewText,
    rows,
    selector,
    framePath,
    timestamp: now,
  });
  const reconciliation = reconcileLiveCapture(
    ctx.liveCaptureLedger,
    captureEvent,
  );
  // 구조화 수집이 이어지는 중에 새 key 로 나온 줄은 같은 말이어도 별도 발언이다.
  // 수집 시작·초기화·fallback 직후의 첫 묶음만 이미 저장한 내용과 비교한다
  // (데스크톱 `_process_structured_preview` 와 같은 규칙).
  const wasStructured = ctx.liveCaptureLedger.captureMode === "structured";
  const initialBaseline = ctx.state.confirmedCompact;
  ctx.liveCaptureLedger = reconciliation.ledger;

  let changed =
    reconciliation.changed ||
    applyPreviewStateOnly(ctx, captureEvent.previewText, now);
  let committed = false;
  let sawDuplicate = false;
  let sawFiltered = false;

  reconciliation.rowChanges.forEach((rowChange) => {
    let liveRow = getLiveRow(ctx.liveCaptureLedger, rowChange.key);
    if (!liveRow) {
      return;
    }

    if (liveRow.baselineCompact === null) {
      ctx.liveCaptureLedger = setLiveRowBaseline(
        ctx.liveCaptureLedger,
        rowChange.key,
        wasStructured && rowChange.isNew ? "" : initialBaseline,
      );
      const reobserved = wasStructured
        ? undefined
        : findReobservedRowEntry(
            ctx.state.entries,
            rowChange.key,
            liveRow.text,
          );
      if (reobserved) {
        ctx.liveCaptureLedger = markLiveRowCommitted(
          setLiveRowBaseline(ctx.liveCaptureLedger, rowChange.key, ""),
          rowChange.key,
          reobserved.id,
        );
        if (
          compactSubtitleText(reobserved.text) ===
          compactSubtitleText(liveRow.text)
        ) {
          sawDuplicate = true;
          return;
        }
      }
      liveRow = getLiveRow(ctx.liveCaptureLedger, rowChange.key);
      if (!liveRow) {
        return;
      }
    }

    const result = commitLiveRow(
      ctx.state,
      liveRow.text,
      captureEvent.previewText,
      now,
      ctx.settings,
      {
        selector,
        framePath,
        sourceNodeKey: liveRow.key,
        sourceCaptureMode: "structured",
        speakerColor: liveRow.speakerColor || undefined,
        speakerChannel: liveRow.speakerChannel,
        entryId: liveRow.committedEntryId ?? undefined,
        baselineCompact: liveRow.baselineCompact ?? ctx.state.confirmedCompact,
      },
    );
    committed =
      committed ||
      Boolean(result.appendedEntry) ||
      result.reason === "row_append" ||
      result.reason === "row_update";
    sawDuplicate =
      sawDuplicate || Boolean(result.reason?.includes("duplicate"));
    sawFiltered = sawFiltered || Boolean(result.reason?.includes("filtered"));

    if (result.changed) {
      ctx.state = result.state;
      changed = true;
    }

    if (!liveRow.committedEntryId && result.appendedEntry) {
      ctx.liveCaptureLedger = markLiveRowCommitted(
        ctx.liveCaptureLedger,
        rowChange.key,
        result.appendedEntry.id,
      );
    }
  });

  return {
    changed,
    committed,
    sawDuplicate,
    sawFiltered,
  };
}

export function clearStructuredRuntimeState(ctx: RuntimeCoreContext): void {
  clearPendingReset(ctx);
  clearFallbackCommitCandidate(ctx);
  ctx.liveCaptureLedger = clearLiveCaptureLedger();
  ctx.localLastProbeSignature = "";
  ctx.localHadProbeText = false;
  ctx.latestRowDiagnostics = createEmptyRowDiagnostics();
}

export function scheduleDeferredSubtitleReset(ctx: RuntimeCoreContext): void {
  if (!isTopFrame || ctx.pendingResetTimer || ctx.state.status !== "running") {
    return;
  }

  ctx.pendingResetTimer = window.setTimeout(() => {
    ctx.pendingResetTimer = null;
    if (ctx.state.status !== "running") {
      return;
    }

    if (COMMIT_PENDING_FALLBACK_ON_RESET) {
      flushFallbackCommitCandidate(ctx);
    }
    ctx.state = applyReset(ctx.state, Date.now(), ctx.settings).state;
    setPersistabilityState(ctx, "idle");
    clearStructuredRuntimeState(ctx);
    setPanelNotice(ctx, RESET_CAPTURE_NOTICE);
    syncUserInterfaces(ctx);
  }, SUBTITLE_RESET_GRACE_MS);
}

export function queueSegmentRolloverEvent(
  ctx: RuntimeCoreContext,
  event: ObserverBridgeEvent,
): void {
  const enqueued = enqueueBoundedSegmentEvent(
    ctx.queuedSegmentRolloverEvents,
    cloneObserverBridgeEventForReplay(event),
    SEGMENT_ROLLOVER_EVENT_QUEUE_SAFETY_MAX,
  );
  ctx.queuedSegmentRolloverEvents = enqueued.queue;
  if (enqueued.droppedCount > 0) {
    ctx.segmentRolloverEventsDroppedTotal += enqueued.droppedCount;
    setPanelNotice(
      ctx,
      `세그먼트 전환 중 이벤트가 많아 ${enqueued.droppedCount}건을 버퍼에서 비웠습니다. (누적 ${ctx.segmentRolloverEventsDroppedTotal}건)`,
    );
    logDebug(ctx, "segment rollover event queue overflow", {
      droppedCount: enqueued.droppedCount,
      totalDropped: ctx.segmentRolloverEventsDroppedTotal,
      queueSize: ctx.queuedSegmentRolloverEvents.length,
    });
  }
}

export function flushQueuedSegmentRolloverEvent(ctx: RuntimeCoreContext): void {
  if (ctx.segmentRolloverInFlight || !ctx.queuedSegmentRolloverEvents.length) {
    return;
  }

  ctx.queuedSegmentRolloverEvents = drainSegmentEventQueue(
    ctx.queuedSegmentRolloverEvents,
    (queuedEvent) => {
      handleTopFrameEvent(ctx, queuedEvent);
      return !ctx.segmentRolloverInFlight;
    },
  );
}

/**
 * 진행 중인 전환을 취소하고, 전환을 기다리던 자막을 현재 세션에 반영한다.
 * 종료·페이지 이탈 스냅샷을 만들기 직전에 쓴다.
 */
export function drainQueuedEventsIntoCurrentSession(
  ctx: RuntimeCoreContext,
  now = Date.now(),
): void {
  const wasInFlight = ctx.segmentRolloverInFlight;
  ctx.segmentRolloverToken += 1;
  ctx.segmentRolloverInFlight = false;
  const pending = ctx.queuedSegmentRolloverEvents;
  ctx.queuedSegmentRolloverEvents = [];
  ctx.drainingEventsForStop = true;
  try {
    if (wasInFlight && isFallbackCommitOverdue(ctx, now)) {
      flushFallbackCommitCandidate(ctx, now);
    }
    for (const event of pending) {
      handleTopFrameEvent(ctx, event);
    }
  } finally {
    ctx.drainingEventsForStop = false;
  }
}

export function forwardToTop(
  ctx: RuntimeCoreContext,
  event: ObserverBridgeEvent,
): void {
  forwardFrameEvent(event, {
    isTopFrame,
    frameForwardNonce: ctx.frameForwardNonce,
    handleTopFrameEvent: (event) => handleTopFrameEvent(ctx, event),
  });
}

export function handleTopFrameEvent(
  ctx: RuntimeCoreContext,
  event: ObserverBridgeEvent,
): void {
  if (!isTopFrame) {
    return;
  }

  try {
    ctx.state.observerActive = Boolean(event.observerActive);
    if (event.selector) {
      ctx.state.currentSelector = event.selector;
    }
    if (event.framePath) {
      ctx.state.currentFramePath = [...event.framePath];
    }

    const now = event.timestamp || Date.now();
    if (event.kind === "subtitle:health") {
      ctx.state.lastObserverEventAt = now;
      // SPA-like in-page navigation can change the URL/title without
      // re-bootstrapping the content script. Refresh the cached source
      // metadata on health pings so saved snapshots reflect the current
      // page even if no subtitle:update has arrived yet.
      if (typeof event.sourceUrl === "string" && event.sourceUrl) {
        ctx.state.sourceUrl = event.sourceUrl;
      }
      const currentTitle = document.title;
      if (currentTitle && currentTitle !== ctx.state.title) {
        ctx.state.title = currentTitle;
        ctx.state.committeeName = deriveCommitteeName(currentTitle);
      }
      return;
    }

    if (ctx.state.status !== "running") {
      return;
    }

    if (ctx.segmentRolloverInFlight) {
      queueSegmentRolloverEvent(ctx, event);
      return;
    }

    if (event.kind === "subtitle:reset") {
      if (COMMIT_PENDING_FALLBACK_ON_RESET) {
        flushFallbackCommitCandidate(ctx, now);
      }
      scheduleDeferredSubtitleReset(ctx);
      return;
    }

    clearPendingReset(ctx);
    const captureEvent = normalizeCaptureEvent({
      raw: event.raw,
      rows: event.rows,
      selector: event.selector,
      framePath: event.framePath,
      timestamp: now,
    });
    if (!captureEvent.previewText) {
      setPersistabilityState(ctx, "idle");
      return;
    }

    const captureCommit = analyzeCaptureCommit(captureEvent);
    updateRowDiagnostics(
      ctx,
      captureEvent.rows,
      event.filteredUnconfirmedCount ?? 0,
    );

    if (captureCommit.shouldCommit) {
      clearFallbackCommitCandidate(ctx);
      ctx.localPollingUnconfirmedFallbackGate = createUnconfirmedFallbackGate();
      ctx.topFallbackUnconfirmedFallbackGate = createUnconfirmedFallbackGate();
      const structuredResult = applyStructuredRowsEvent(
        ctx,
        captureCommit.stableRows,
        captureCommit.previewText,
        now,
        event.selector,
        event.framePath,
      );
      const persistabilityState = structuredResult.committed
        ? "persistable"
        : captureCommit.hasUnstableRows && captureCommit.stableRows.length === 0
          ? "unstable_only"
          : structuredResult.sawFiltered
            ? "filtered"
            : structuredResult.sawDuplicate
              ? "duplicate"
              : "preview_only";
      setPersistabilityState(ctx, persistabilityState);
      const persistability =
        buildPersistabilityDiagnostics(persistabilityState);
      const noticeChanged = setPanelNotice(
        ctx,
        resolveRuntimeCaptureNotice({
          captureMode: captureEvent.captureMode,
          observerActive: ctx.state.observerActive,
          hasStableRows: captureCommit.shouldCommit,
          lastCommittedResetAt: ctx.state.lastCommittedResetAt,
          now,
          persistabilityState: persistability.state,
          persistabilityHint: persistability.hint,
        }),
      );
      if (
        !structuredResult.changed &&
        captureEvent.previewText === ctx.state.lastObservedRaw &&
        (!ctx.state.lastKeepaliveAt ||
          now - ctx.state.lastKeepaliveAt >= ctx.settings.keepaliveIntervalMs)
      ) {
        const keepalive = applyKeepalive(
          ctx.state,
          now,
          captureEvent.previewText,
        );
        ctx.state = keepalive.state;
        if (keepalive.changed) {
          scheduleRunningPersist(ctx, "keepalive", now);
        }
        syncUserInterfaces(ctx);
        return;
      }
      if (structuredResult.committed) {
        const segmentationReason = resolveRuntimeSessionSegmentationReason(
          ctx.state,
          now,
          resolveRuntimeSessionSegmentationThresholds(ctx.settings),
        );
        if (segmentationReason && !ctx.drainingEventsForStop) {
          ctx.lastSegmentCapacityWarningReason = null;
          // 큐를 비우지 않는다 — 이전 잔여·경합 이벤트는 롤오버 후 flush 로 재생한다.
          ctx.segmentRolloverInFlight = true;
          const rolloverToken = ++ctx.segmentRolloverToken;
          setPanelNotice(
            ctx,
            "현재 세그먼트를 저장하고 다음 구간으로 전환하고 있습니다.",
          );
          syncUserInterfaces(ctx);
          void rollOverRunningSessionSegment(
            ctx,
            segmentationReason,
            now,
            rolloverToken,
          );
          return;
        }
        maybeEmitSegmentCapacityWarning(ctx, now);
        scheduleRunningPersist(ctx, "commit", now);
      }
      if (structuredResult.changed || noticeChanged) {
        syncUserInterfaces(ctx);
      }
      return;
    }

    const persistabilityState =
      captureCommit.hasUnstableRows && captureCommit.stableRows.length === 0
        ? "unstable_only"
        : resolvePreviewPersistability(ctx, captureEvent.previewText, now);
    setPersistabilityState(ctx, persistabilityState);
    const persistability = buildPersistabilityDiagnostics(persistabilityState);
    const noticeChanged = setPanelNotice(
      ctx,
      resolveRuntimeCaptureNotice({
        captureMode: captureEvent.captureMode,
        observerActive: ctx.state.observerActive,
        hasStableRows: captureCommit.shouldCommit,
        lastCommittedResetAt: ctx.state.lastCommittedResetAt,
        now,
        persistabilityState: persistability.state,
        persistabilityHint: persistability.hint,
        unconfirmedFallbackBlockStreak: Math.max(
          ctx.localPollingUnconfirmedFallbackGate.blockStreak,
          ctx.topFallbackUnconfirmedFallbackGate.blockStreak,
        ),
      }),
    );

    const fallbackReconciliation = reconcileLiveCapture(ctx.liveCaptureLedger, {
      ...captureEvent,
      rows: [],
      captureMode: "fallback",
    });
    ctx.liveCaptureLedger = fallbackReconciliation.ledger;
    const normalized = captureEvent.previewText;
    if (!normalized) {
      return;
    }

    if (
      normalized === ctx.state.lastObservedRaw &&
      (!ctx.state.lastKeepaliveAt ||
        now - ctx.state.lastKeepaliveAt >= ctx.settings.keepaliveIntervalMs)
    ) {
      const keepalive = applyKeepalive(ctx.state, now, normalized);
      ctx.state = keepalive.state;
      if (keepalive.changed) {
        scheduleRunningPersist(ctx, "keepalive", now);
      }
      syncUserInterfaces(ctx);
      return;
    }

    const previewChanged = applyPreviewStateOnly(ctx, normalized, now);
    const fallbackCommitted = observeFallbackCommitCandidate(
      ctx,
      normalized,
      now,
      event.selector,
      event.framePath,
    );
    if (fallbackReconciliation.changed || previewChanged || noticeChanged) {
      syncUserInterfaces(ctx);
    }
    if (fallbackCommitted) {
      return;
    }
  } catch (error) {
    reportRuntimeError(
      ctx,
      "자막 파이프라인 처리 중 오류가 발생했습니다.",
      error,
    );
  }
}

export function emitLocalProbeEvent(
  ctx: RuntimeCoreContext,
  kind: "subtitle:update" | "subtitle:reset",
  raw?: string,
  selector?: string,
  rows?: ObservedSubtitleRow[],
  filteredUnconfirmedCount = 0,
): void {
  forwardToTop(ctx, {
    source: OBSERVER_BRIDGE_SOURCE,
    token: ctx.observerBridgeToken,
    kind,
    raw,
    rows,
    selector,
    framePath: localFramePath,
    timestamp: Date.now(),
    sourceUrl: window.location.href,
    observerActive: false,
    filteredUnconfirmedCount,
  });
}
