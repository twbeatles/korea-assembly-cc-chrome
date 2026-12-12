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
  addReplayDeadLetterSession,
  clearQueuedExitPersistRecordsUpTo,
  isSessionDeleted,
  listQueuedExitPersistRecords,
  QUEUED_EXIT_PERSIST_DEAD_LETTER_AFTER_FAILURES,
  readPersistReplayDeadLetterSessionIds,
  recoverOrphanedExitPersistRecords,
  recordQueuedReplayFailureForRecord,
  removeReplayDeadLetterSession,
  resetPersistRecoveryStateForTests,
} from "../../persist-recovery";
import { resetSearchEpochForTests } from "../search-epoch";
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
  ReplayQueuedExitPersistOptions,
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
  listIndexedDbSessionsByStatus,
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
  getChromeLocalOwnershipStorage,
  isOrphanedRunningRecord,
  readCaptureOwnership,
} from "../../../content/runtime/capture-ownership";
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

import { loadSession } from "../load-session";
import { saveSession } from "./mutations";

export async function replayQueuedExitPersistRecords(
  options: ReplayQueuedExitPersistOptions = {},
): Promise<PersistReplaySummary> {
  await recoverOrphanedExitPersistRecords().catch(() => {
    // 고아 복구 실패해도 기존 인덱스 기준으로 replay 를 시도한다.
  });
  const deadLetterSessionIds = new Set(
    await readPersistReplayDeadLetterSessionIds().catch(() => [] as string[]),
  );
  const sortedRecords = (await listQueuedExitPersistRecords()).sort(
    (left, right) =>
      left.record.updatedAt.localeCompare(right.record.updatedAt),
  );
  const limit =
    typeof options.limit === "number" &&
    Number.isFinite(options.limit) &&
    options.limit > 0
      ? Math.floor(options.limit)
      : sortedRecords.length;
  const queuedRecords = sortedRecords.slice(0, limit);
  let replayedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const queuedRecord of queuedRecords) {
    // 재시도 중단된 항목은 저장 시도를 반복하지 않고 건너뛴다. 항목 자체는
    // 수동 복구를 위해 큐에 보존한다.
    if (
      !options.includeDeadLetter &&
      deadLetterSessionIds.has(queuedRecord.sessionId)
    ) {
      skippedCount += 1;
      continue;
    }
    try {
      const existingRecord = await loadSession(queuedRecord.sessionId);
      if (
        existingRecord &&
        existingRecord.updatedAt.localeCompare(queuedRecord.record.updatedAt) >=
          0
      ) {
        skippedCount += 1;
        // 읽은 리비전까지만 정리해 도중 적재된 최신 스냅샷을 보존한다.
        await clearQueuedExitPersistRecordsUpTo(
          queuedRecord.sessionId,
          queuedRecord.record.updatedAt,
        );
        continue;
      }

      await saveSession(queuedRecord.record, {
        // 저장본 스탬프(now) 대신 읽은 스냅샷 리비전까지만 정리해
        // 저장 도중 적재된 최신 스냅샷을 보존한다.
        clearQueuedUpToUpdatedAt: queuedRecord.record.updatedAt,
        // 스냅샷의 updatedAt을 그대로 저장해야 후속 스냅샷과
        // DB 기록의 신구 판단이 내용 순서와 일치한다.
        preserveTimestamps: true,
        // load-판단과 save-쓰기 사이에 끼어든 최신 저장이 있으면
        // merge 에서 잘라내지 말고 저장본을 그대로 둔다.
        skipIfStoredNewer: true,
      });
      replayedCount += 1;
      if (deadLetterSessionIds.has(queuedRecord.sessionId)) {
        deadLetterSessionIds.delete(queuedRecord.sessionId);
        await removeReplayDeadLetterSession(queuedRecord.sessionId).catch(
          () => {
            // best-effort: 다음 replay에서 다시 해제한다.
          },
        );
      }
      // 저장 성공 후에도 같은 리비전까지만 정리한다.
      await clearQueuedExitPersistRecordsUpTo(
        queuedRecord.sessionId,
        queuedRecord.record.updatedAt,
      );
    } catch (error) {
      failedCount += 1;
      const attempts = await recordQueuedReplayFailureForRecord(
        queuedRecord,
      ).catch(() => 0);
      if (attempts >= QUEUED_EXIT_PERSIST_DEAD_LETTER_AFTER_FAILURES) {
        deadLetterSessionIds.add(queuedRecord.sessionId);
        await addReplayDeadLetterSession(queuedRecord.sessionId).catch(() => {
          // best-effort: 다음 startup에서 다시 카운트한다.
        });
      }
      logStoreError(
        `Failed to replay queued exit persist record for ${queuedRecord.sessionId}`,
        error,
      );
    }
  }

  return {
    queuedCount: sortedRecords.length,
    replayedCount,
    skippedCount,
    failedCount,
  };
}

export async function closeRunningSessionsOnStartup(): Promise<StartupCleanupSummary> {
  const [indexedDbRecords, fallbackRecords] = await Promise.all([
    tryIndexedDb(async () => listIndexedDbSessionsByStatus("running")),
    listFallbackRecords({ limit: Number.MAX_SAFE_INTEGER }),
  ]);

  const indexedDbRunning =
    indexedDbRecords.ok && indexedDbRecords.value
      ? indexedDbRecords.value.filter((record) => record.status === "running")
      : [];
  const fallbackRunning = fallbackRecords.filter(
    (record) => record.status === "running",
  );
  const statusById = new Map<
    string,
    {
      indexedDbRequired: boolean;
      fallbackRequired: boolean;
      indexedDbClosed: boolean;
      fallbackClosed: boolean;
    }
  >();

  indexedDbRunning.forEach((record) => {
    statusById.set(record.id, {
      indexedDbRequired: true,
      fallbackRequired: statusById.get(record.id)?.fallbackRequired ?? false,
      indexedDbClosed: false,
      fallbackClosed: statusById.get(record.id)?.fallbackClosed ?? false,
    });
  });
  fallbackRunning.forEach((record) => {
    const current = statusById.get(record.id);
    statusById.set(record.id, {
      indexedDbRequired: current?.indexedDbRequired ?? false,
      fallbackRequired: true,
      indexedDbClosed: current?.indexedDbClosed ?? false,
      fallbackClosed: false,
    });
  });

  if (indexedDbRunning.length) {
    const indexedDbWriteResult = await tryIndexedDb(async () =>
      withSessionStoresTransaction(
        "readwrite",
        async ({ sessionStore, chunkStore }) => {
          await Promise.all(
            indexedDbRunning.map(async (record) => {
              const stoppedRecord = stopRunningRecord(record);
              const chunks = buildSessionEntryChunks(
                stoppedRecord.id,
                stoppedRecord.entries,
                SESSION_ENTRY_CHUNK_SIZE,
              );
              const previousRecord = (await withRequest(
                sessionStore.get(stoppedRecord.id),
              )) as IndexedDbSessionRecord | undefined;
              const metadataRecord = toIndexedDbRecord(stoppedRecord);
              await writeChunkedSessionRecord(
                chunkStore,
                metadataRecord,
                chunks,
                previousRecord,
              );
              await withRequest(sessionStore.put(metadataRecord));
            }),
          );
        },
      ),
    );
    if (indexedDbWriteResult.ok) {
      indexedDbRunning.forEach((record) => {
        const current = statusById.get(record.id);
        if (current) {
          current.indexedDbClosed = true;
        }
      });
    }
  }

  const fallbackResults = await Promise.allSettled(
    fallbackRunning.map(async (record) => {
      await saveFallbackRecord(stopRunningRecord(record));
      return record.id;
    }),
  );
  fallbackResults.forEach((result, index) => {
    if (result.status !== "fulfilled") {
      logStoreError(
        `Failed to close fallback running session ${fallbackRunning[index]?.id}`,
        result.reason,
      );
      return;
    }
    const current = statusById.get(result.value);
    if (current) {
      current.fallbackClosed = true;
    }
  });

  const detectedCount = statusById.size;
  const closedCount = [...statusById.values()].filter((status) => {
    const indexedDbDone = status.indexedDbRequired
      ? status.indexedDbClosed
      : true;
    const fallbackDone = status.fallbackRequired ? status.fallbackClosed : true;
    return indexedDbDone && fallbackDone;
  }).length;
  if (closedCount > 0) {
    await bumpSessionLibraryRevision();
  }
  return {
    detectedCount,
    closedCount,
    failedCount: detectedCount - closedCount,
  };
}

const ORPHAN_CLOSE_SKIPPED = "orphaned-running-close-skipped";

/**
 * 비정상 종료(렌더러 크래시, 종료 저장 실패 등)로 남은 고아 `running` 기록을
 * startup 을 기다리지 않고 `stopped` 로 닫는다. 수집 탭의 heartbeat 가 guard 폭
 * 안에 있거나 최근에 갱신된 기록은 건드리지 않는다. 판정은 세션 쓰기 잠금 안에서
 * 최신 기록으로 다시 확인하므로, 동시에 도착한 autosave 와 경합하지 않는다.
 */
export async function closeOrphanedRunningSessions(
  now = Date.now(),
): Promise<StartupCleanupSummary> {
  const snapshot = await readCaptureOwnership(getChromeLocalOwnershipStorage());
  const [indexedDbRecords, fallbackRecords] = await Promise.all([
    tryIndexedDb(async () => listIndexedDbSessionsByStatus("running")),
    listFallbackRecords({ limit: Number.MAX_SAFE_INTEGER }).catch(
      () => [] as SessionRecord[],
    ),
  ]);
  const candidates = new Set<string>();
  [
    ...(indexedDbRecords.ok && indexedDbRecords.value
      ? indexedDbRecords.value
      : []),
    ...fallbackRecords,
  ].forEach((record) => {
    if (record?.id && isOrphanedRunningRecord(record, snapshot, now)) {
      candidates.add(record.id);
    }
  });

  let closedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  for (const sessionId of candidates) {
    try {
      let latestOwnership = snapshot;
      await writeMutatedSessionRecord(
        sessionId,
        (latest) => {
          if (
            !latest ||
            !isOrphanedRunningRecord(latest, latestOwnership, now)
          ) {
            throwSessionStoreMutationError(ORPHAN_CLOSE_SKIPPED);
          }
          return stopRunningRecord(latest);
        },
        {
          notifyRevision: false,
          preflight: async () => {
            latestOwnership = await readCaptureOwnership(
              getChromeLocalOwnershipStorage(),
            );
          },
        },
      );
      closedCount += 1;
    } catch (error) {
      if (error instanceof Error && error.message === ORPHAN_CLOSE_SKIPPED) {
        skippedCount += 1;
        continue;
      }
      failedCount += 1;
      logStoreError(
        `Failed to close orphaned running session ${sessionId}`,
        error,
      );
    }
  }

  if (closedCount > 0) {
    await bumpSessionLibraryRevision();
  }
  return {
    detectedCount: candidates.size - skippedCount,
    closedCount,
    failedCount,
  };
}

export async function resetSessionStoreForTests(): Promise<void> {
  memoryFallbackStore.clear();
  resetSessionWriteQueuesForTests();
  resetSearchEpochForTests();
  resetExtensionContextInvalidationForTests();
  await clearChromeFallbackRecordsForTests();
  await resetPersistRecoveryStateForTests();
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.remove(SESSION_LIBRARY_REVISION_STORAGE_KEY);
  }
  storeRuntime.indexedDbAvailable = true;
  storeRuntime.indexedDbDisabledUntil = 0;
  storeRuntime.lastIndexedDbOpenError = null;

  if (storeRuntime.dbPromise) {
    try {
      const db = await storeRuntime.dbPromise;
      db.close();
    } catch {
      // Ignore cached open failures while resetting test state.
    }
    storeRuntime.dbPromise = null;
  }

  if (typeof indexedDB === "undefined") {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(SESSION_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error ?? new Error("Failed to reset session database"));
    request.onblocked = () => resolve();
  });
}
