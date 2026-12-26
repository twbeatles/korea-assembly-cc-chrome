/* eslint-disable @typescript-eslint/no-unused-vars */
import { compareIsoTimestamps } from "../../../shared/timestamps";
import { compareCaptureSnapshots } from "../../capture-snapshot-order";
import { serializeEntry } from "../entry-chunks";
import {
  enqueueSessionWrite,
  resetSessionWriteQueuesForTests,
} from "../../session-write-queue";
import {
  applySessionContentPatch,
  applySessionMetadataPatch,
  isStaleCaptureSnapshot,
  isStructuralEntryPatch,
  mergeCaptureSnapshotWithStoredEdits,
  mergeEditableSessionMetadata,
  normalizeEntries,
  normalizeImportedSessionStatus,
  normalizeSessionRecord,
} from "../normalize";
import {
  normalizeSearchToken,
  sessionMatchesSearchFilters,
} from "../search-helpers";

import {
  resolveSessionLineageId,
  resolveSessionSegmentNumber,
} from "../../../core/subtitle-models";
import {
  mergeSessionSegments,
  sortSessionSegments,
} from "../../../core/session-lineage";
import {
  cloneSessionRecord,
  getSessionCharCount,
  type ExportFormat,
  type SessionRecord,
  type StoredSessionRecord,
} from "../../../core/subtitle-models";
import {
  clearQueuedExitPersistRecord,
  clearQueuedExitPersistRecordsUpTo,
  listQueuedExitPersistRecords,
  resetPersistRecoveryStateForTests,
} from "../../persist-recovery";
import { isSessionDeleted } from "../../persist-recovery";
import {
  createExtensionContextInvalidatedError,
  hasExtensionContextInvalidated,
  isExtensionContextInvalidatedError,
  markExtensionContextInvalidated,
  resetExtensionContextInvalidationForTests,
} from "../../../shared/extension-context";
import { buildSessionBackupFilename } from "../../session-backup";
import { createRandomToken } from "../../../shared/random-token";
import {
  SESSION_DB_SCHEMA_VERSION,
  SESSION_DB_NAME,
  SESSION_RECORD_VERSION,
  SESSION_LIBRARY_REVISION_STORAGE_KEY,
  SESSION_STORE_NAME,
} from "../../../shared/constants";
import type {
  BuildSessionLibraryBackupExportOptions,
  ExportPayload,
  ImportSessionRecordsOptions,
  LibraryBackupExport,
  PersistReplaySummary,
  SessionExportOptions,
  SessionContentPatch,
  SessionMetadataPatch,
  SessionSearchOptions,
  SessionSearchPageResult,
  SessionSearchResult,
  SessionLongTaskProgress,
  SessionImportSummary,
  SessionLibraryOverview,
  SessionLibraryPreview,
  SessionLineagePageResult,
  SessionLineageSummary,
  SessionListOptions,
  SessionPageOptions,
  SessionPageResult,
  StartupCleanupSummary,
} from "../../types";
import {
  buildSessionEntryChunkKey,
  buildSessionEntryChunks,
  getChunkDigests,
  hasChunkedSessionEntries,
  hydrateChunkedSessionRecord,
  SESSION_ENTRY_CHUNK_INDEX_NAME,
  SESSION_ENTRY_CHUNK_SIZE,
  SESSION_ENTRY_CHUNK_STORE_NAME,
  stripSessionEntries,
  toEntrylessSessionRecord,
  type ChunkedSessionMetadataRecord,
  type SessionEntryChunkRecord,
} from "../entry-chunks";
import { stringifySessionBackupBundleIncrementally } from "../backup-bundle";
import { createSessionExportPayload } from "../export-payload";

import {
  LEGACY_FALLBACK_STORAGE_KEY,
  FALLBACK_INDEX_STORAGE_KEY,
  FALLBACK_METADATA_STORAGE_KEY,
  FALLBACK_RECORD_PREFIX,
  storeRuntime,
  memoryFallbackStore,
} from "../globals";
import type {
  IndexedDbAttempt,
  IndexedDbSessionRecord,
  SourcedSessionRecord,
} from "../globals";
import {
  throwIfAborted,
  emitLongTaskProgress,
  createCancelledImportError,
  logStoreError,
} from "../utils";
import {
  toIndexedDbRecord,
  writeChunkedSessionRecord,
  hydrateIndexedDbSessionRecord,
  listIndexedDbSessions,
  listIndexedDbSessionPage,
  listIndexedDbLineageSessions,
  listAllIndexedDbSessions,
  listIndexedDbSessionIds,
} from "../idb/records";
import {
  withRequest,
  withSessionStoresTransaction,
  tryIndexedDb,
} from "../idb/database";
import {
  bumpSessionLibraryRevision,
  stopRunningRecord,
  preserveStoredSessionMetadata,
  throwSessionStoreMutationError,
  writeMutatedSessionRecord,
  writeSessionRecord,
} from "../mutations-internal";
import {
  sortSessions,
  cloneLineageSummary,
  buildSessionLineageSummaries,
  mergeSessionCollections,
  toSessionLibraryPreview,
} from "../lineage-helpers";
import {
  bestEffortDeleteFallbackRecord,
  toSessionMetadataOnly,
  clearChromeFallbackRecordsForTests,
  clearFallbackRecords,
  listFallbackSessionIds,
  saveFallbackRecord,
  loadFallbackRecord,
  listFallbackRecords,
  listFallbackMetadataRecords,
  deleteFallbackRecord,
} from "../fallback/storage";

import {
  getChromeLocalOwnershipStorage,
  isPossiblyCapturingSession,
  readCaptureOwnership,
  type CaptureOwnershipSnapshot,
} from "../../../content/runtime/capture-ownership";
import { loadSession } from "../load-session";
import { listSessionLineageSegments } from "./queries";
import { editedMetadataFields } from "../backend-reconciliation";

export const LIVE_CAPTURE_STRUCTURAL_EDIT_ERROR =
  "수집 중인 기록은 자막을 삭제·병합·분할할 수 없습니다. 멈춘 뒤에 수정하세요.";

const ENTRY_EDIT_CONFLICT =
  "다른 화면에서 자막이 변경되었습니다. 최신 기록을 확인한 뒤 다시 수정하세요.";

function applyEntryEdit(
  entries: SessionRecord["entries"],
  edit: NonNullable<SessionContentPatch["entryEdit"]>,
): SessionRecord["entries"] {
  const current = entries.find((entry) => entry.id === edit.id);
  if (!current) throwSessionStoreMutationError(ENTRY_EDIT_CONFLICT);

  const equals = (left: unknown, right: unknown): boolean =>
    JSON.stringify(left) === JSON.stringify(right);
  const changes = edit.changes;
  for (const field of Object.keys(changes) as (keyof typeof changes)[]) {
    if (
      edit.expected &&
      !equals(current[field], edit.expected[field]) &&
      !equals(current[field], changes[field])
    ) {
      throwSessionStoreMutationError(ENTRY_EDIT_CONFLICT);
    }
  }
  return entries.map((entry) =>
    entry === current
      ? {
          ...entry,
          ...changes,
          originalText:
            changes.text !== undefined && changes.text !== entry.text
              ? (entry.originalText ?? entry.text)
              : entry.originalText,
        }
      : entry,
  );
}

export async function saveSession(
  session: SessionRecord,
  options: {
    clearQueuedUpToUpdatedAt?: string;
    preserveTimestamps?: boolean;
    /**
     * true 이면 잠금 안에서 저장본을 한 번 더 확인하고, 저장소가 이미 더 최신이면
     * 스냅샷 쓰기를 건너뛰고 저장본을 그대로 둔다. replay 의 load-판단과 save-쓰기
     * 사이에 끼어든 최신 저장이 merge 에서 잘려나가는 것을 막는다.
     * 큐 정리는 기존 기준대로 수행하므로 오래된 큐 항목은 그대로 비워진다.
     */
    skipIfStoredNewer?: boolean;
  } = {},
): Promise<SessionRecord> {
  if (hasExtensionContextInvalidated()) {
    throw createExtensionContextInvalidatedError();
  }

  const sessionId = typeof session.id === "string" ? session.id : "";
  return writeMutatedSessionRecord(
    sessionId,
    (latest) => {
      // 늦게 재전송된 이전 스냅샷이 분할·종료 기록을 덮지 않게 한다.
      if (latest && isStaleCaptureSnapshot(session, latest)) {
        return latest;
      }
      if (
        options.skipIfStoredNewer &&
        latest &&
        compareCaptureSnapshots(latest, session) >= 0
      ) {
        return latest;
      }
      const normalized = normalizeSessionRecord(
        {
          ...session,
          captureUpdatedAt: session.captureUpdatedAt ?? session.updatedAt,
          updatedAt:
            options.skipIfStoredNewer &&
            latest &&
            compareIsoTimestamps(latest.updatedAt, session.updatedAt) > 0
              ? latest.updatedAt
              : session.updatedAt,
          status: session.status === "running" ? "saved" : session.status,
        },
        {
          forceStatus: session.status === "running" ? "saved" : session.status,
          preserveTimestamps: options.preserveTimestamps ?? false,
        },
      );
      return mergeCaptureSnapshotWithStoredEdits(normalized, latest);
    },
    {
      captureSnapshot: true,
      acknowledgedCapture: options.clearQueuedUpToUpdatedAt
        ? { ...session, updatedAt: options.clearQueuedUpToUpdatedAt }
        : session,
    },
  );
}

export const DELETED_SESSION_WRITE_ERROR =
  "삭제된 기록에는 수집 내용을 다시 저장할 수 없습니다.";

export async function updateRunningSession(
  session: SessionRecord,
): Promise<SessionRecord> {
  if (hasExtensionContextInvalidated()) {
    throw createExtensionContextInvalidatedError();
  }

  const sessionId = typeof session.id === "string" ? session.id : "";
  // tombstone 조회는 IDB 트랜잭션을 열기 전(preflight)에 끝낸다. mutator 안에서
  // chrome.storage 를 await 하면 트랜잭션이 auto-commit 되어 첫 autosave 가
  // 매번 폴백 저장소로 우회된다.
  let deletedTombstone = false;
  return writeMutatedSessionRecord(
    sessionId,
    // 삭제된 세션에 대한 autosave 부활을 막는다. 양쪽 백엔드에 기록이 없고
    // tombstone만 남은 경우가 삭제 조건이다. 삭제 후 명시적 복원 경로
    // (saveSession/import/replay)로 기록이 존재하면 통과시키므로,
    // 복원 후 이어지는 수집은 막지 않는다.
    (latest) => {
      if (!latest && deletedTombstone) {
        throwSessionStoreMutationError(DELETED_SESSION_WRITE_ERROR);
      }
      if (latest && isStaleCaptureSnapshot(session, latest)) {
        return latest;
      }
      // 수집 종료(stopped)·분할 저장(saved)이 이미 더 최신 시점으로 기록됐다면
      // 늦게 도착한 running 스냅샷(메시지 재전송 등)으로 되돌리지 않는다.
      // 그대로 쓰면 상태가 running 으로 돌아가고, 스냅샷 기준 병합이 종료 직전
      // 자막을 잘라낸다. 저장본이 더 오래됐다면(예: 시작 정리가 닫은 기록에
      // 새 commit 이 이어지는 경우) 기존처럼 running 으로 갱신한다.
      if (
        latest &&
        latest.status !== "running" &&
        compareCaptureSnapshots(latest, session) > 0
      ) {
        return latest;
      }
      const normalized = normalizeSessionRecord(
        {
          ...session,
          captureUpdatedAt: session.captureUpdatedAt ?? session.updatedAt,
          status: "running",
        },
        {
          forceStatus: "running",
        },
      );
      return mergeCaptureSnapshotWithStoredEdits(normalized, latest);
    },
    {
      captureSnapshot: true,
      preflight: async () => {
        deletedTombstone = sessionId
          ? await isSessionDeleted(sessionId)
          : false;
      },
    },
  );
}

export async function upsertSessionRecord(
  session: SessionRecord,
): Promise<SessionRecord> {
  if (hasExtensionContextInvalidated()) {
    throw createExtensionContextInvalidatedError();
  }

  const record = normalizeSessionRecord(session, {
    forceStatus: session.status,
  });
  return writeSessionRecord(record);
}

export async function updateSessionMetadata(
  sessionId: string,
  patch: SessionMetadataPatch,
): Promise<SessionRecord> {
  if (hasExtensionContextInvalidated()) {
    throw createExtensionContextInvalidatedError();
  }
  if (!sessionId) {
    throw new Error("기록을 찾지 못했습니다.");
  }

  return writeMutatedSessionRecord(
    sessionId,
    (latest) => {
      if (!latest) {
        throwSessionStoreMutationError("기록을 찾지 못했습니다.");
      }
      return applySessionMetadataPatch(latest, patch, new Date().toISOString());
    },
    { editedMetadata: editedMetadataFields(patch) },
  );
}

export async function updateSessionLineageMetadata(
  lineageId: string,
  patch: SessionMetadataPatch,
): Promise<SessionRecord[]> {
  const safeLineageId = typeof lineageId === "string" ? lineageId.trim() : "";
  if (!safeLineageId) {
    throw new Error("기록을 찾지 못했습니다.");
  }

  return enqueueSessionWrite(`lineage:${safeLineageId}`, async () => {
    const segments = await listSessionLineageSegments(safeLineageId);
    if (!segments.length) {
      throw new Error("기록을 찾지 못했습니다.");
    }

    const updatedAt = new Date().toISOString();
    const records: SessionRecord[] = [];
    for (const segment of segments) {
      // 세그먼트별 session id 큐로 직렬화 (lineage 큐와 id 가 달라 중첩 가능)
      const saved = await writeMutatedSessionRecord(
        segment.id,
        (latest) =>
          applySessionMetadataPatch(latest ?? segment, patch, updatedAt),
        {
          notifyRevision: false,
          editedMetadata: editedMetadataFields(patch),
        },
      );
      records.push(saved);
    }
    await bumpSessionLibraryRevision();
    return records.map(cloneSessionRecord);
  });
}

export async function updateSessionContent(
  sessionId: string,
  patch: SessionContentPatch,
): Promise<SessionRecord> {
  if (hasExtensionContextInvalidated()) {
    throw createExtensionContextInvalidatedError();
  }
  if (!sessionId) {
    throw new Error("기록을 찾지 못했습니다.");
  }

  // 소유권 스냅샷은 IDB 트랜잭션 전에(preflight) 읽는다.
  let ownershipSnapshot: CaptureOwnershipSnapshot | null = null;
  return writeMutatedSessionRecord(
    sessionId,
    (latest) => {
      if (!latest) {
        throwSessionStoreMutationError("기록을 찾지 못했습니다.");
      }

      // 고아 running 기록(수집 탭이 사라진 기록)은 수집 중으로 보지 않는다.
      if (
        patch.entries !== undefined &&
        isStructuralEntryPatch(latest.entries, patch.entries) &&
        isPossiblyCapturingSession(latest, ownershipSnapshot)
      ) {
        throwSessionStoreMutationError(LIVE_CAPTURE_STRUCTURAL_EDIT_ERROR);
      }

      if (
        patch.expectedEntries &&
        (patch.expectedEntries.length !== latest.entries.length ||
          patch.expectedEntries.some(
            (entry, index) =>
              serializeEntry(entry) !== serializeEntry(latest.entries[index]),
          ))
      ) {
        throwSessionStoreMutationError(ENTRY_EDIT_CONFLICT);
      }
      const entries = patch.entryEdit
        ? applyEntryEdit(latest.entries, patch.entryEdit)
        : patch.entries;
      return applySessionContentPatch(
        latest,
        { ...patch, entries },
        new Date().toISOString(),
      );
    },
    {
      editedMetadata: editedMetadataFields(patch),
      preflight: async () => {
        ownershipSnapshot = await readCaptureOwnership(
          getChromeLocalOwnershipStorage(),
        );
      },
    },
  );
}

/**
 * 저장된 기록의 자막 하나만 중요 표시한다. 종료 후 패널이 메모리의 전체 스냅샷을
 * 다시 저장하지 않도록 최신 저장본에서 해당 자막만 바꾼다.
 */
export async function highlightSessionEntry(
  sessionId: string,
  entryId: string,
): Promise<SessionRecord> {
  return writeMutatedSessionRecord(sessionId, (latest) => {
    if (!latest) {
      throwSessionStoreMutationError("저장된 기록을 찾지 못했습니다.");
    }
    if (!latest.entries.some((entry) => entry.id === entryId)) {
      throwSessionStoreMutationError(
        "이 자막은 저장된 기록에서 삭제·병합·분할되어 중요 표시할 수 없습니다.",
      );
    }
    return applySessionContentPatch(
      latest,
      {
        entries: latest.entries.map((entry) =>
          entry.id === entryId ? { ...entry, highlighted: true } : entry,
        ),
      },
      new Date().toISOString(),
    );
  });
}
