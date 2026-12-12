/* eslint-disable @typescript-eslint/no-unused-vars */
import {
  enqueueSessionWrite,
  resetSessionWriteQueuesForTests,
} from "../../session-write-queue";
import {
  applySessionContentPatch,
  applySessionMetadataPatch,
  mergeEditableSessionMetadata,
  normalizeEntries,
  normalizeImportedSessionStatus,
  normalizeSessionRecord,
} from "../normalize";
import {
  normalizeSearchToken,
  sessionMatchesSearchFilters,
} from "../search-helpers";
import { bumpSearchEpoch } from "../search-epoch";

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
  markSessionDeleted,
  resetPersistRecoveryStateForTests,
} from "../../persist-recovery";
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

import { listSessionLineageSegments } from "./queries";
import {
  CAPTURE_OWNERSHIP_STALE_MS,
  getChromeLocalOwnershipStorage,
  isPossiblyCapturingSession,
  readCaptureOwnership,
  resolveLiveCaptureSessionIds,
  type CaptureOwnershipSnapshot,
} from "../../../content/runtime/capture-ownership";

export async function deleteSession(id: string): Promise<void> {
  if (!id) {
    return;
  }
  return enqueueSessionWrite(id, () => deleteSessionUnlocked(id));
}

async function deleteSessionUnlocked(id: string): Promise<void> {
  const fallback = await loadFallbackRecord(id);
  const indexedDbResult = await tryIndexedDb(async () => {
    await withSessionStoresTransaction(
      "readwrite",
      async ({ sessionStore, chunkStore }) => {
        const record = (await withRequest(sessionStore.get(id))) as
          IndexedDbSessionRecord | undefined;
        const chunkCount =
          typeof record?.entryChunkCount === "number" &&
          record.entryChunkCount >= 0
            ? record.entryChunkCount
            : 0;
        await Promise.all([
          withRequest(sessionStore.delete(id)),
          ...Array.from({ length: chunkCount }, (_value, index) =>
            withRequest(
              chunkStore.delete(buildSessionEntryChunkKey(id, index)),
            ),
          ),
        ]);
      },
    );
    return true;
  });

  if (!indexedDbResult.ok && (indexedDbResult.error || !fallback)) {
    throw new Error(
      "IndexedDB 기록 삭제를 확인하지 못했습니다. 잠시 후 다시 시도하세요.",
      { cause: indexedDbResult.error },
    );
  }
  await deleteFallbackRecord(id);
  await clearQueuedExitPersistRecord(id);
  await markSessionDeleted(id);
  await bumpSessionLibraryRevision();
  bumpSearchEpoch();
}

export const LIVE_CAPTURE_LINEAGE_DELETE_ERROR =
  "수집 중인 회의는 삭제할 수 없습니다. 수집을 종료한 뒤 다시 시도하세요.";
export const LIVE_CAPTURE_DELETE_ALL_ERROR =
  "수집 중인 세션이 있어 전체 삭제를 할 수 없습니다. 수집을 종료한 뒤 다시 시도하세요.";
const LINEAGE_DELETE_PARTIAL_ERROR =
  "삭제 중 새 기록이 추가되어 일부가 남았습니다. 다시 삭제해 주세요.";
const LINEAGE_DELETE_RECHECK_ROUNDS = 3;

async function readOwnershipSnapshotForGuard(): Promise<CaptureOwnershipSnapshot | null> {
  try {
    return await readCaptureOwnership(getChromeLocalOwnershipStorage());
  } catch {
    // 소유권 조회 실패 시 persisted running 판정만으로 가드한다.
    return null;
  }
}

/**
 * 소유권 heartbeat 와 persisted `running` 상태를 함께 본다. heartbeat 만 보면
 * 숨김·무음 탭의 타이머 쓰로틀링으로 heartbeat 가 늦을 때 수집 중인 회의가
 * 삭제된다. 비정상 종료로 남은 고아 `running` 기록은 차단하지 않는다.
 */
async function throwIfLineageCapturing(
  segments: Array<Pick<SessionRecord, "id" | "status" | "updatedAt">>,
): Promise<void> {
  const snapshot = await readOwnershipSnapshotForGuard();
  for (const segment of segments) {
    if (segment?.id && isPossiblyCapturingSession(segment, snapshot)) {
      throw new Error(LIVE_CAPTURE_LINEAGE_DELETE_ERROR);
    }
  }
}

async function deleteSessionLineageUnlocked(lineageId: string): Promise<void> {
  const segments = await listSessionLineageSegments(lineageId);
  if (!segments.length) {
    return;
  }

  await throwIfLineageCapturing(segments);
  await Promise.all(segments.map((session) => deleteSession(session.id)));

  for (let round = 0; round < LINEAGE_DELETE_RECHECK_ROUNDS; round += 1) {
    const remaining = await listSessionLineageSegments(lineageId);
    if (!remaining.length) {
      return;
    }
    await throwIfLineageCapturing(remaining);
    await Promise.all(remaining.map((session) => deleteSession(session.id)));
  }

  const leftover = await listSessionLineageSegments(lineageId);
  if (leftover.length) {
    throw new Error(LINEAGE_DELETE_PARTIAL_ERROR);
  }
  bumpSearchEpoch();
}

export async function deleteSessionLineage(lineageId: string): Promise<void> {
  const safeLineageId = typeof lineageId === "string" ? lineageId.trim() : "";
  if (!safeLineageId) {
    return;
  }

  return enqueueSessionWrite(`lineage:${safeLineageId}`, () =>
    deleteSessionLineageUnlocked(safeLineageId),
  );
}

async function hasLiveCaptureActivity(): Promise<boolean> {
  const snapshot = await readOwnershipSnapshotForGuard();
  if (
    resolveLiveCaptureSessionIds(snapshot).length > 0 ||
    (snapshot && Date.now() - snapshot.updatedAt <= CAPTURE_OWNERSHIP_STALE_MS)
  ) {
    return true;
  }

  try {
    const [indexedDbResult, fallbackRecords] = await Promise.all([
      tryIndexedDb(async () => listAllIndexedDbSessions()),
      listFallbackRecords({ limit: Number.MAX_SAFE_INTEGER }),
    ]);
    const persisted = [
      ...(indexedDbResult.ok && indexedDbResult.value
        ? indexedDbResult.value
        : []),
      ...fallbackRecords,
    ];
    if (
      persisted.some(
        (record) => !!record && isPossiblyCapturingSession(record, snapshot),
      )
    ) {
      return true;
    }
  } catch {
    // 저장소 조회 실패는 삭제 차단 사유가 아니다.
  }

  return false;
}

/**
 * IDB에서 고정한 범위 안의 기록만 지운다. 범위가 저장된 기록 전체를 덮으면 고아 chunk 까지
 * 정리하도록 store 를 통째로 비운다. 하나의 readwrite 트랜잭션에서 판정·삭제하므로
 * 판정 이후 끼어든 쓰기를 지우지 않는다.
 */
async function clearIndexedDbSessionsInScope(
  targetIds: ReadonlySet<string>,
): Promise<void> {
  await withSessionStoresTransaction(
    "readwrite",
    async ({ sessionStore, chunkStore }) => {
      const storedIds = (
        (await withRequest(sessionStore.getAllKeys())) as IDBValidKey[]
      ).map(String);
      if (storedIds.every((id) => targetIds.has(id))) {
        // 범위가 저장된 기록 전체를 덮으면 고아 chunk 까지 한 번에 정리한다.
        await Promise.all([
          withRequest(sessionStore.clear()),
          withRequest(chunkStore.clear()),
        ]);
        return;
      }
      // 삭제 도중 새로 생긴 기록은 남기고 고정된 범위만 지운다.
      await Promise.all(
        storedIds
          .filter((id) => targetIds.has(id))
          .map(async (id) => {
            const record = (await withRequest(sessionStore.get(id))) as
              IndexedDbSessionRecord | undefined;
            const chunkCount =
              typeof record?.entryChunkCount === "number" &&
              record.entryChunkCount >= 0
                ? record.entryChunkCount
                : 0;
            await Promise.all([
              withRequest(sessionStore.delete(id)),
              ...Array.from({ length: chunkCount }, (_value, index) =>
                withRequest(
                  chunkStore.delete(buildSessionEntryChunkKey(id, index)),
                ),
              ),
            ]);
          }),
      );
    },
  );
}

export async function deleteAllSessions(): Promise<void> {
  if (await hasLiveCaptureActivity()) {
    throw new Error(LIVE_CAPTURE_DELETE_ALL_ERROR);
  }

  // 삭제 범위를 시작 시점의 id 집합으로 고정한다. 삭제 중 새로 생긴 기록은
  // 보존하고, 목록 조회에 실패한 저장소는 정리 오류로 보고한다.
  const targetIds = new Set<string>();
  const queuedRecords = await listQueuedExitPersistRecords().catch(() => []);
  const indexedDbIdsResult = await tryIndexedDb(listIndexedDbSessionIds);
  if (indexedDbIdsResult.ok && indexedDbIdsResult.value) {
    indexedDbIdsResult.value.forEach((id) => targetIds.add(id));
  } else if (indexedDbIdsResult.error) {
    logStoreError(
      "Failed to list IndexedDB sessions for delete-all",
      indexedDbIdsResult.error,
    );
  }
  let fallbackScopeKnown = false;
  try {
    (await listFallbackSessionIds(true)).forEach((id) => targetIds.add(id));
    fallbackScopeKnown = true;
  } catch (error) {
    logStoreError("Failed to list fallback sessions for delete-all", error);
  }

  const errors: string[] = [];
  let clearedAnyStore = false;
  const indexedDbResult = indexedDbIdsResult.ok
    ? await tryIndexedDb(async () => {
        await clearIndexedDbSessionsInScope(targetIds);
        return true;
      })
    : indexedDbIdsResult;

  if (indexedDbResult.ok && indexedDbResult.value) {
    clearedAnyStore = true;
  } else if (indexedDbResult.error) {
    const message =
      indexedDbResult.error instanceof Error
        ? indexedDbResult.error.message
        : "알 수 없는 오류";
    errors.push(`IndexedDB 정리 실패: ${message}`);
  }

  try {
    if (!fallbackScopeKnown) {
      throw new Error("기록 목록을 읽지 못했습니다.");
    }
    await clearFallbackRecords("전체 세션 삭제", targetIds);
    clearedAnyStore = true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "알 수 없는 오류";
    errors.push(`fallback 저장소 정리 실패: ${message}`);
  }

  // 고정된 범위에 tombstone을 남겨 삭제 이후 autosave 부활을 막는다.
  const recoveryIds = new Set([
    ...targetIds,
    ...queuedRecords.map((queued) => queued.sessionId),
  ]);
  for (const id of recoveryIds) {
    await clearQueuedExitPersistRecord(id);
    await markSessionDeleted(id);
  }

  if (clearedAnyStore) {
    await bumpSessionLibraryRevision();
    bumpSearchEpoch();
  }

  // 사후 검증: 범위 내 잔여와 삭제 중 시작된 수집을 보고한다.
  try {
    const [remainingIndexedDb, remainingFallback] = await Promise.all([
      tryIndexedDb(async () => listAllIndexedDbSessions()),
      listFallbackRecords({ limit: Number.MAX_SAFE_INTEGER }),
    ]);
    const remaining = [
      ...(remainingIndexedDb.ok && remainingIndexedDb.value
        ? remainingIndexedDb.value
        : []),
      ...remainingFallback,
    ];
    const survivors = remaining.filter((record) => targetIds.has(record.id));
    if (survivors.length > 0) {
      errors.push(
        `전체 삭제 후 ${survivors.length}건이 남았습니다. 다시 시도하세요.`,
      );
    }
    const liveNewcomers = remaining.filter(
      (record) => !targetIds.has(record.id) && record.status === "running",
    );
    if (liveNewcomers.length > 0) {
      throw new Error(LIVE_CAPTURE_DELETE_ALL_ERROR);
    }
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === LIVE_CAPTURE_DELETE_ALL_ERROR
    ) {
      throw error;
    }
    logStoreError("Failed to verify delete-all results", error);
  }

  if (errors.length > 0) {
    const partialSuccessLabel = clearedAnyStore
      ? " 다른 저장소 정리는 완료했습니다."
      : "";
    throw new Error(`${errors.join(" / ")}.${partialSuccessLabel}`);
  }
}
