/* eslint-disable @typescript-eslint/no-unused-vars */
import {
  enqueueSessionWrite,
  resetSessionWriteQueuesForTests,
} from "../session-write-queue";
import {
  applySessionContentPatch,
  applySessionMetadataPatch,
  mergeCaptureSnapshotWithStoredEdits,
  mergeEditableSessionMetadata,
  normalizeEntries,
  normalizeImportedSessionStatus,
  normalizeSessionRecord,
} from "./normalize";
import {
  normalizeSearchToken,
  sessionMatchesSearchFilters,
} from "./search-helpers";

export { SESSION_NOTE_MAX_LENGTH } from "./normalize";
import {
  resolveSessionLineageId,
  resolveSessionSegmentNumber,
} from "../../core/subtitle-models";
import {
  mergeSessionSegments,
  sortSessionSegments,
} from "../../core/session-lineage";
import {
  cloneSessionRecord,
  getSessionCharCount,
  type ExportFormat,
  type SessionRecord,
  type StoredSessionRecord,
} from "../../core/subtitle-models";
import {
  clearQueuedExitPersistRecord,
  clearQueuedExitPersistRecordsUpTo,
  listQueuedExitPersistRecords,
  resetPersistRecoveryStateForTests,
} from "../persist-recovery";
import {
  createExtensionContextInvalidatedError,
  hasExtensionContextInvalidated,
  isExtensionContextInvalidatedError,
  markExtensionContextInvalidated,
  resetExtensionContextInvalidationForTests,
} from "../../shared/extension-context";
import { buildSessionBackupFilename } from "../session-backup";
import { createRandomToken } from "../../shared/random-token";
import {
  SESSION_DB_SCHEMA_VERSION,
  SESSION_DB_NAME,
  SESSION_RECORD_VERSION,
  SESSION_LIBRARY_REVISION_STORAGE_KEY,
  SESSION_STORE_NAME,
} from "../../shared/constants";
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
} from "../types";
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
} from "./entry-chunks";
import { stringifySessionBackupBundleIncrementally } from "./backup-bundle";
import { createSessionExportPayload } from "./export-payload";

import {
  LEGACY_FALLBACK_STORAGE_KEY,
  FALLBACK_INDEX_STORAGE_KEY,
  FALLBACK_METADATA_STORAGE_KEY,
  FALLBACK_RECORD_PREFIX,
  storeRuntime,
  memoryFallbackStore,
} from "./globals";
import type {
  IndexedDbAttempt,
  IndexedDbSessionRecord,
  SourcedSessionRecord,
} from "./globals";
import { logStoreError } from "./utils";
import {
  hydrateIndexedDbSessionRecord,
  toIndexedDbRecord,
  writeChunkedSessionRecord,
} from "./idb/records";
import {
  withRequest,
  withSessionStoresTransaction,
  tryIndexedDb,
} from "./idb/database";
import {
  bestEffortDeleteFallbackRecord,
  loadFallbackRecord,
  saveFallbackRecord,
} from "./fallback/storage";
import { loadSession } from "./load-session";
import {
  EDITABLE_METADATA_FIELDS,
  selectLatestBackendRecord,
  type EditableMetadataField,
  type ReconciliableRecord,
} from "./backend-reconciliation";

export function stopRunningRecord(record: SessionRecord): SessionRecord {
  const stoppedAt = record.updatedAt || new Date().toISOString();
  const entries = normalizeEntries(record.entries);

  return {
    ...record,
    version: SESSION_RECORD_VERSION,
    status: "stopped",
    endedAt: record.endedAt ?? stoppedAt,
    updatedAt: stoppedAt,
    subtitleCount: entries.length,
    charCount: getSessionCharCount(entries),
    entries,
  };
}

export async function preserveStoredSessionMetadata(
  record: SessionRecord,
): Promise<SessionRecord> {
  if (hasExtensionContextInvalidated()) {
    throw createExtensionContextInvalidatedError();
  }

  const existingRecord = await loadSession(record.id);
  return mergeCaptureSnapshotWithStoredEdits(record, existingRecord);
}

/**
 * IDB `readwrite` 트랜잭션 안에서 호출된다. IDB 요청 외의 비동기 I/O
 * (chrome.storage, fetch, 타이머 등)를 await 하면 트랜잭션이 auto-commit 된다.
 * 그런 조회는 `WriteSessionRecordOptions.preflight` 로 미리 수행한다.
 */
export type SessionRecordMutator = (
  latest: SessionRecord | undefined,
) => SessionRecord | Promise<SessionRecord>;

async function persistResolvedSessionRecord(
  record: SessionRecord,
  previousRecord: IndexedDbSessionRecord | undefined,
  sessionStore: IDBObjectStore,
  chunkStore: IDBObjectStore,
): Promise<SessionRecord> {
  const chunks = buildSessionEntryChunks(
    record.id,
    record.entries,
    SESSION_ENTRY_CHUNK_SIZE,
  );
  const metadataRecord = toIndexedDbRecord(record);
  await writeChunkedSessionRecord(
    chunkStore,
    metadataRecord,
    chunks,
    previousRecord,
  );
  await withRequest(sessionStore.put(metadataRecord));
  return record;
}

function isSessionMutatorError(error: unknown): boolean {
  return error instanceof Error && error.name === "SessionStoreMutationError";
}

export function throwSessionStoreMutationError(message: string): never {
  const error = new Error(message);
  error.name = "SessionStoreMutationError";
  throw error;
}

async function writeFallbackWithMutator(
  sessionId: string,
  mutate: SessionRecordMutator,
  indexedDbRecord?: SessionRecord,
  options: Pick<
    WriteSessionRecordOptions,
    "captureSnapshot" | "editedMetadata"
  > = {},
  idbReadCompleted = false,
): Promise<SessionRecord> {
  const fallback = await loadFallbackRecord(sessionId);
  const latest = selectLatestBackendRecord(indexedDbRecord, fallback);
  const first: ReconciliableRecord = await mutate(latest);
  const previous = (fallback as ReconciliableRecord | undefined)
    ?.unreconciledFallback;
  if (previous || (options.captureSnapshot && !idbReadCompleted)) {
    first.unreconciledFallback = {
      editedMetadata: [
        ...new Set([
          ...(previous?.editedMetadata ?? []),
          ...(options.captureSnapshot
            ? []
            : (options.editedMetadata ?? EDITABLE_METADATA_FIELDS)),
        ]),
      ],
    };
  }
  await saveFallbackRecord(first);
  const reread = await loadFallbackRecord(sessionId);
  if (!reread || reread.updatedAt === first.updatedAt) {
    return first;
  }
  const second = await mutate(reread);
  await saveFallbackRecord(second);
  return second;
}

async function writeSessionRecordUnlocked(
  sessionId: string,
  mutate: SessionRecordMutator,
  options: {
    allowFallbackOnIndexedDbError?: boolean;
    notifyRevision?: boolean;
    captureSnapshot?: boolean;
    editedMetadata?: EditableMetadataField[];
    preflight?: () => Promise<void>;
    clearQueuedUpToUpdatedAt?: string;
  } = {},
): Promise<SessionRecord> {
  if (hasExtensionContextInvalidated()) {
    throw createExtensionContextInvalidatedError();
  }

  if (!sessionId) {
    throw new Error("세션 id가 올바르지 않습니다.");
  }

  // Non-IDB async reads the mutator needs (e.g. tombstones) must finish before
  // the IDB transaction opens. The mutator itself must stay free of them.
  await options.preflight?.();

  const allowFallbackOnIndexedDbError =
    options.allowFallbackOnIndexedDbError !== false;
  const notifyRevision = options.notifyRevision !== false;
  // Read Chrome storage before opening the IDB transaction: awaiting another
  // storage API inside an IDB transaction can let that transaction auto-close.
  // A failed read must not be treated as an absent copy and then deleted.
  const fallbackRecord = await loadFallbackRecord(sessionId);
  let indexedDbRecord: SessionRecord | undefined;
  let idbReadCompleted = false;
  const indexedDbResult = await tryIndexedDb(async () =>
    withSessionStoresTransaction(
      "readwrite",
      async ({ sessionStore, chunkStore }) => {
        const previousRecord = (await withRequest(
          sessionStore.get(sessionId),
        )) as IndexedDbSessionRecord | undefined;
        indexedDbRecord = previousRecord
          ? await hydrateIndexedDbSessionRecord(previousRecord, chunkStore)
          : undefined;
        idbReadCompleted = true;
        const latest = selectLatestBackendRecord(
          indexedDbRecord,
          fallbackRecord,
        );
        const record = await mutate(latest);
        return persistResolvedSessionRecord(
          record,
          previousRecord,
          sessionStore,
          chunkStore,
        );
      },
    ),
  );

  if (!indexedDbResult.ok && isSessionMutatorError(indexedDbResult.error)) {
    throw indexedDbResult.error;
  }

  if (indexedDbResult.ok && indexedDbResult.value) {
    if (fallbackRecord) {
      await bestEffortDeleteFallbackRecord(
        indexedDbResult.value.id,
        fallbackRecord.updatedAt,
      );
    }
    await clearQueuedExitPersistRecordsUpTo(
      indexedDbResult.value.id,
      options.clearQueuedUpToUpdatedAt ?? indexedDbResult.value.updatedAt,
    );
    if (notifyRevision) {
      await bumpSessionLibraryRevision();
    }
    return cloneSessionRecord(indexedDbResult.value);
  }

  if (
    hasExtensionContextInvalidated() ||
    markExtensionContextInvalidated(indexedDbResult.error)
  ) {
    throw createExtensionContextInvalidatedError();
  }

  if (!allowFallbackOnIndexedDbError && indexedDbResult.error) {
    throw indexedDbResult.error instanceof Error
      ? indexedDbResult.error
      : new Error("IndexedDB session write failed");
  }

  const savedFallbackRecord = await writeFallbackWithMutator(
    sessionId,
    mutate,
    indexedDbRecord,
    options,
    idbReadCompleted,
  );
  await clearQueuedExitPersistRecordsUpTo(
    savedFallbackRecord.id,
    options.clearQueuedUpToUpdatedAt ?? savedFallbackRecord.updatedAt,
  );
  if (notifyRevision) {
    await bumpSessionLibraryRevision();
  }
  return savedFallbackRecord;
}

export interface WriteSessionRecordOptions {
  captureSnapshot?: boolean;
  editedMetadata?: EditableMetadataField[];
  allowFallbackOnIndexedDbError?: boolean;
  notifyRevision?: boolean;
  /**
   * 세션 잠금 안에서, IDB 트랜잭션을 열기 전에 실행된다. mutator 가 필요로 하는
   * Chrome storage 등 IDB 외 비동기 조회는 여기서 끝내야 한다. mutator 안에서
   * await 하면 IDB 트랜잭션이 auto-commit 되어 쓰기가 폴백으로 우회된다.
   */
  preflight?: () => Promise<void>;
  /**
   * false 이면 호출측이 이미 enqueueSessionWrite 로 직렬화한 것으로 보고
   * 내부 큐를 생략한다. (중첩 큐 deadlock 방지)
   */
  enqueue?: boolean;
  /**
   * 저장 후 종료 큐를 정리할 때 저장본 updatedAt 대신 사용할 기준 리비전.
   * replay 처럼 읽은 스냅샷만 정리하고 도중 적재된 최신본을 보존할 때 지정한다.
   * 미지정 시 저장본 updatedAt 까지 정리하는 기존 동작을 유지한다.
   */
  clearQueuedUpToUpdatedAt?: string;
}

/**
 * 세션 영속화 단일 진입점. 기본으로 동일 id 쓰기를 enqueueSessionWrite 로 직렬화한다.
 * load-modify-write 는 같은 큐 안에서 enqueue:false 로 호출한다.
 */
export async function writeSessionRecord(
  record: SessionRecord,
  options: WriteSessionRecordOptions = {},
): Promise<SessionRecord> {
  return writeMutatedSessionRecord(record.id, () => record, options);
}

export async function writeMutatedSessionRecord(
  sessionId: string,
  mutate: SessionRecordMutator,
  options: WriteSessionRecordOptions = {},
): Promise<SessionRecord> {
  if (hasExtensionContextInvalidated()) {
    throw createExtensionContextInvalidatedError();
  }

  const { enqueue = true, ...writeOptions } = options;
  if (!enqueue) {
    return writeSessionRecordUnlocked(sessionId, mutate, writeOptions);
  }

  return enqueueSessionWrite(sessionId, () =>
    writeSessionRecordUnlocked(sessionId, mutate, writeOptions),
  );
}

export async function bumpSessionLibraryRevision(): Promise<void> {
  if (
    hasExtensionContextInvalidated() ||
    typeof chrome === "undefined" ||
    !chrome.storage?.local
  ) {
    return;
  }

  try {
    await chrome.storage.local.set({
      [SESSION_LIBRARY_REVISION_STORAGE_KEY]: `${Date.now()}:${createRandomToken()}`,
    });
  } catch (error) {
    logStoreError("Failed to bump session library revision", error);
  }
}
