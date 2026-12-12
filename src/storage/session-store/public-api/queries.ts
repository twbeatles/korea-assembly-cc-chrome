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
  searchRequiresEntryHydration,
  sessionMatchesMetadataFilters,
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
import {
  createExtensionContextInvalidatedError,
  hasExtensionContextInvalidated,
  isExtensionContextInvalidatedError,
  markExtensionContextInvalidated,
  resetExtensionContextInvalidationForTests,
} from "../../../shared/extension-context";
import {
  buildSessionBackupFilename,
  buildSessionBackupPartFilename,
  SESSION_LIBRARY_TRANSFER_LIMIT_BYTES,
} from "../../session-backup";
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
  LibraryBackupPartExports,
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
  SessionLineageSearchHit,
  SessionLineageSearchPageResult,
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
import {
  stringifySessionBackupBundleIncrementally,
  stringifySessionBackupBundlePartsIncrementally,
} from "../backup-bundle";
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
import { readSearchEpoch, throwIfSearchSuperseded } from "../search-epoch";
import {
  toIndexedDbRecord,
  writeChunkedSessionRecord,
  hydrateIndexedDbSessionRecord,
  listIndexedDbSessions,
  listIndexedDbSessionPage,
  listIndexedDbLineageSessions,
  listAllIndexedDbSessions,
  listIndexedDbSessionIds,
  listIndexedDbSessionMetadataRecords,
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

import { loadSessionsByIds } from "../load-session";

export { loadSession, loadSessionsByIds } from "../load-session";

export async function getSessionLibraryOverview(
  previewLimit = 3,
): Promise<SessionLibraryOverview> {
  const safePreviewLimit = Math.max(0, previewLimit);
  const fallbackSessionIds = await listFallbackSessionIds();
  if (!fallbackSessionIds.length) {
    const indexedDbResult = await tryIndexedDb(async () =>
      listIndexedDbSessionPage({
        page: 1,
        pageSize: Math.max(1, safePreviewLimit || 1),
      }),
    );
    if (indexedDbResult.ok && indexedDbResult.value) {
      return {
        totalCount: indexedDbResult.value.totalCount,
        previewSessions: indexedDbResult.value.sessions
          .slice(0, safePreviewLimit)
          .map(toSessionLibraryPreview),
      };
    }
  }

  const [indexedDbIdsResult, previewSessions] = await Promise.all([
    tryIndexedDb(async () => listIndexedDbSessionIds()),
    safePreviewLimit > 0
      ? listSessions({ limit: safePreviewLimit })
      : Promise.resolve([]),
  ]);
  const uniqueIds = new Set<string>(fallbackSessionIds);
  if (indexedDbIdsResult.ok && indexedDbIdsResult.value) {
    indexedDbIdsResult.value.forEach((id) => uniqueIds.add(id));
  }

  return {
    totalCount: uniqueIds.size,
    previewSessions: previewSessions
      .slice(0, safePreviewLimit)
      .map(toSessionLibraryPreview),
  };
}

async function collectLibraryBackupSessionIds(): Promise<string[]> {
  // Freeze membership before hydration. Live offset pages can move whenever
  // autosave changes updatedAt, silently skipping an existing record.
  const [idbIds, fallbackIds] = await Promise.all([
    tryIndexedDb(listIndexedDbSessionIds),
    listFallbackSessionIds(true),
  ]);
  if (!idbIds.ok && (idbIds.error || typeof indexedDB !== "undefined")) {
    throw new Error(
      "전체 기록 목록을 읽지 못해 백업을 중단했습니다. 다시 시도하세요.",
      { cause: idbIds.error },
    );
  }
  return [
    ...new Set([...(idbIds.ok ? (idbIds.value ?? []) : []), ...fallbackIds]),
  ];
}

function buildLibraryBackupGroupId(now: Date): string {
  const compact = now.toISOString().replace(/[-:]/g, "").slice(0, 15);
  return `${compact}_${createRandomToken().slice(0, 8)}`;
}

export async function buildSessionLibraryBackupPartExports(
  options: BuildSessionLibraryBackupExportOptions = {},
): Promise<LibraryBackupPartExports> {
  const pageSize = Math.max(1, options.pageSize ?? 200);

  emitLongTaskProgress(options.onProgress, {
    kind: "backup",
    phase: "prepare",
    completed: 0,
    total: 0,
    message: "전체 JSON 백업을 준비하고 있습니다.",
  });

  const now = new Date();
  const backupIds = await collectLibraryBackupSessionIds();
  throwIfAborted(options.signal, "전체 JSON 백업을 취소했습니다.");
  const groupId = buildLibraryBackupGroupId(now);
  const { parts, sessionCount } =
    await stringifySessionBackupBundlePartsIncrementally({
      exportedAt: now.toISOString(),
      groupId,
      pageSize,
      maxPartBytes: SESSION_LIBRARY_TRANSFER_LIMIT_BYTES,
      signal: options.signal,
      listSessionsPage: async ({ page, pageSize: nextPageSize }) => ({
        sessions: backupIds
          .slice((page - 1) * nextPageSize, page * nextPageSize)
          .map((id) => ({ id })),
        totalCount: backupIds.length,
      }),
      loadSessionsByIds,
      onProgress: (completed, total) => {
        emitLongTaskProgress(options.onProgress, {
          kind: "backup",
          phase: "package",
          completed,
          total,
          message: total
            ? `전체 JSON 백업 파일을 생성하고 있습니다. (${completed} / ${total})`
            : "백업 파일을 생성하고 있습니다.",
        });
      },
    });
  throwIfAborted(options.signal, "전체 JSON 백업을 취소했습니다.");

  const totalParts = parts.length;
  return {
    groupId,
    totalParts,
    sessionCount,
    parts: parts.map(({ content, sessionCount: partSessionCount }, index) => {
      const part = index + 1;
      return {
        part,
        total: totalParts,
        sessionCount: partSessionCount,
        payload: {
          filename:
            totalParts <= 1
              ? buildSessionBackupFilename(now)
              : buildSessionBackupPartFilename(now, groupId, part, totalParts),
          format: "json",
          mimeType: "application/json;charset=utf-8",
          content,
        },
      };
    }),
  };
}

export async function buildSessionLibraryBackupExport(
  options: BuildSessionLibraryBackupExportOptions = {},
): Promise<LibraryBackupExport> {
  const pageSize = Math.max(1, options.pageSize ?? 200);

  emitLongTaskProgress(options.onProgress, {
    kind: "backup",
    phase: "prepare",
    completed: 0,
    total: 0,
    message: "전체 JSON 백업을 준비하고 있습니다.",
  });

  emitLongTaskProgress(options.onProgress, {
    kind: "backup",
    phase: "package",
    completed: 0,
    total: 0,
    message: "전체 JSON 백업 파일을 생성하고 있습니다.",
  });

  const now = new Date();
  const backupIds = await collectLibraryBackupSessionIds();
  throwIfAborted(options.signal, "전체 JSON 백업을 취소했습니다.");
  const { content, sessionCount } =
    await stringifySessionBackupBundleIncrementally({
      exportedAt: now.toISOString(),
      pageSize,
      signal: options.signal,
      listSessionsPage: async ({ page, pageSize: nextPageSize }) => ({
        sessions: backupIds
          .slice((page - 1) * nextPageSize, page * nextPageSize)
          .map((id) => ({ id })),
        totalCount: backupIds.length,
      }),
      loadSessionsByIds,
      onProgress: (completed, total) => {
        emitLongTaskProgress(options.onProgress, {
          kind: "backup",
          phase: "package",
          completed,
          total,
          message: total
            ? `전체 JSON 백업 파일을 생성하고 있습니다. (${completed} / ${total})`
            : "백업 파일을 생성하고 있습니다.",
        });
      },
    });
  throwIfAborted(options.signal, "전체 JSON 백업을 취소했습니다.");

  return {
    sessionCount,
    payload: {
      filename: buildSessionBackupFilename(now),
      format: "json",
      mimeType: "application/json;charset=utf-8",
      content,
    },
  };
}

export async function listSessions(
  options: SessionListOptions = {},
): Promise<SessionRecord[]> {
  const [indexedDbResult, fallbackRecords] = await Promise.all([
    tryIndexedDb(async () => listIndexedDbSessions(options)),
    listFallbackMetadataRecords({ limit: Number.MAX_SAFE_INTEGER }),
  ]);

  return sortSessions(
    mergeSessionCollections(
      indexedDbResult.ok && indexedDbResult.value
        ? indexedDbResult.value.map((record) =>
            normalizeSessionRecord(record as StoredSessionRecord, {
              preserveTimestamps: true,
            }),
          )
        : [],
      fallbackRecords.map(toSessionMetadataOnly),
    ),
    options,
  );
}

export async function listSessionLineageSegments(
  lineageId: string,
): Promise<SessionRecord[]> {
  const safeLineageId = typeof lineageId === "string" ? lineageId.trim() : "";
  if (!safeLineageId) {
    return [];
  }

  const [indexedDbResult, fallbackRecords] = await Promise.all([
    tryIndexedDb(async () => listIndexedDbLineageSessions(safeLineageId)),
    listFallbackMetadataRecords({ limit: Number.MAX_SAFE_INTEGER }),
  ]);
  const fallbackLineageIds = fallbackRecords
    .filter(
      (session) =>
        resolveSessionLineageId(session.id, session.lineageId) ===
        safeLineageId,
    )
    .map((session) => session.id);
  const fallbackLineageRecords = await Promise.all(
    fallbackLineageIds.map((sessionId) => loadFallbackRecord(sessionId)),
  );

  return sortSessionSegments(
    mergeSessionCollections(
      indexedDbResult.ok && indexedDbResult.value ? indexedDbResult.value : [],
      fallbackLineageRecords.filter((record): record is SessionRecord =>
        Boolean(record),
      ),
    ),
  );
}

/** 배치 하이드레이션 청크. 취소·형상 변경을 빨리 감지하는 단위다. */
export const SEARCH_HYDRATION_CHUNK_SIZE = 25;

export async function listSessionsPage(
  options: SessionPageOptions,
): Promise<SessionPageResult> {
  const epoch = readSearchEpoch();
  throwIfAborted(options.signal, "기록 목록 조회가 취소됐습니다.");
  const fallbackIds = await listFallbackSessionIds();
  if (!fallbackIds.length) {
    const indexedDbResult = await tryIndexedDb(async () =>
      listIndexedDbSessionPage(options),
    );
    if (indexedDbResult.ok && indexedDbResult.value) {
      return indexedDbResult.value;
    }
  }

  const [indexedDbMetadataResult, fallbackRecords] = await Promise.all([
    tryIndexedDb(async () => listIndexedDbSessionMetadataRecords()),
    listFallbackMetadataRecords({ limit: Number.MAX_SAFE_INTEGER }),
  ]);
  throwIfAborted(options.signal, "기록 목록 조회가 취소됐습니다.");
  throwIfSearchSuperseded(epoch);
  const metadataSessions = sortSessions(
    mergeSessionCollections(
      indexedDbMetadataResult.ok && indexedDbMetadataResult.value
        ? indexedDbMetadataResult.value.map(toSessionMetadataOnly)
        : [],
      fallbackRecords.map(toSessionMetadataOnly),
    ),
    { limit: Number.MAX_SAFE_INTEGER },
  );
  const filteredSessions = options.starredOnly
    ? metadataSessions.filter((session) => session.starred)
    : metadataSessions;
  const pageSize = Math.max(1, options.pageSize);
  const totalCount = filteredSessions.length;
  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));
  const page = Math.min(Math.max(1, options.page), pageCount);
  const start = (page - 1) * pageSize;
  const pageMetadataSessions = filteredSessions.slice(start, start + pageSize);

  return {
    sessions: pageMetadataSessions.map(toSessionMetadataOnly),
    totalCount,
    page,
    pageSize,
  };
}

export async function listSessionLineagesPage(
  options: SessionPageOptions,
): Promise<SessionLineagePageResult> {
  const epoch = readSearchEpoch();
  throwIfAborted(options.signal, "기록 목록 조회가 취소됐습니다.");
  // 목록 표시는 대표 세션 메타데이터만 쓰므로 엔트리를 읽지 않는다.
  const [indexedDbResult, fallbackRecords] = await Promise.all([
    tryIndexedDb(async () => listIndexedDbSessionMetadataRecords()),
    listFallbackMetadataRecords({ limit: Number.MAX_SAFE_INTEGER }),
  ]);
  throwIfAborted(options.signal, "기록 목록 조회가 취소됐습니다.");
  throwIfSearchSuperseded(epoch);
  const allSessions = mergeSessionCollections(
    indexedDbResult.ok && indexedDbResult.value
      ? indexedDbResult.value.map(toSessionMetadataOnly)
      : [],
    fallbackRecords.map(toSessionMetadataOnly),
  );
  const summaries = buildSessionLineageSummaries(allSessions);
  const filteredSummaries = options.starredOnly
    ? summaries.filter((summary) => summary.starred)
    : summaries;
  const pageSize = Math.max(1, options.pageSize);
  const totalCount = filteredSummaries.length;
  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));
  const page = Math.min(Math.max(1, options.page), pageCount);
  const start = (page - 1) * pageSize;

  return {
    lineages: filteredSummaries
      .slice(start, start + pageSize)
      .map(cloneLineageSummary),
    totalCount,
    page,
    pageSize,
  };
}

export async function searchSessions(
  options: SessionSearchOptions,
): Promise<SessionSearchPageResult> {
  const pageSize = Math.max(1, options.pageSize);
  const requestedPage = Math.max(1, options.page);
  const epoch = readSearchEpoch();
  throwIfAborted(options.signal, "검색이 취소됐습니다.");
  const token = normalizeSearchToken(options.query);
  const [indexedDbResult, fallbackRecords] = await Promise.all([
    tryIndexedDb(async () => listIndexedDbSessionMetadataRecords()),
    listFallbackRecords({ limit: Number.MAX_SAFE_INTEGER }),
  ]);
  throwIfAborted(options.signal, "검색이 취소됐습니다.");
  throwIfSearchSuperseded(epoch);
  const metadataSessions =
    indexedDbResult.ok && indexedDbResult.value
      ? indexedDbResult.value.filter((session) =>
          sessionMatchesMetadataFilters(session, options),
        )
      : [];
  // 배치 하이드레이션은 청크마다 중단·형상 변경을 확인한다.
  let indexedDbSessions: SessionRecord[];
  if (searchRequiresEntryHydration(options, token)) {
    const idsToHydrate = metadataSessions.map((session) => session.id);
    indexedDbSessions = [];
    for (
      let start = 0;
      start < idsToHydrate.length;
      start += SEARCH_HYDRATION_CHUNK_SIZE
    ) {
      throwIfAborted(options.signal, "검색이 취소됐습니다.");
      throwIfSearchSuperseded(epoch);
      const chunk = await loadSessionsByIds(
        idsToHydrate.slice(start, start + SEARCH_HYDRATION_CHUNK_SIZE),
        { signal: options.signal },
      );
      indexedDbSessions.push(...chunk);
    }
  } else {
    indexedDbSessions = metadataSessions;
  }
  throwIfAborted(options.signal, "검색이 취소됐습니다.");
  throwIfSearchSuperseded(epoch);
  const allSessions = sortSessions(
    mergeSessionCollections(
      indexedDbSessions.map((record) =>
        normalizeSessionRecord(record as StoredSessionRecord, {
          preserveTimestamps: true,
        }),
      ),
      fallbackRecords.map((record) =>
        normalizeSessionRecord(record as StoredSessionRecord, {
          preserveTimestamps: true,
        }),
      ),
    ),
    { limit: Number.MAX_SAFE_INTEGER },
  );
  const results: SessionSearchResult[] = [];
  for (const [index, session] of allSessions.entries()) {
    if (index % SEARCH_HYDRATION_CHUNK_SIZE === 0) {
      throwIfAborted(options.signal, "검색이 취소됐습니다.");
      throwIfSearchSuperseded(epoch);
    }
    const result = sessionMatchesSearchFilters(session, options, token);
    if (result) {
      results.push(result);
    }
  }
  const totalCount = results.length;
  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));
  const page = Math.min(requestedPage, pageCount);
  const start = (page - 1) * pageSize;

  return {
    results: results.slice(start, start + pageSize),
    totalCount,
    page,
    pageSize,
  };
}

/**
 * lineage별 대표 일치 정보를 만든다. 본문·자막 메모 일치를 우선하고,
 * 없으면 제목·태그 등 메타데이터 일치를 사용한다. 편집·내보내기 범위가
 * 전체 lineage인 것과 달리, 이동 대상은 일치한 세그먼트·자막으로 좁힌다.
 */
function buildSessionLineageSearchHits(
  results: SessionSearchResult[],
): Record<string, SessionLineageSearchHit> {
  const byLineage = new Map<string, SessionSearchResult[]>();
  for (const result of results) {
    const lineageId = resolveSessionLineageId(
      result.session.id,
      result.session.lineageId,
    );
    const group = byLineage.get(lineageId) ?? [];
    group.push(result);
    byLineage.set(lineageId, group);
  }

  const hits: Record<string, SessionLineageSearchHit> = {};
  for (const [lineageId, group] of byLineage) {
    const best =
      group.find(
        (result) =>
          result.firstHit?.field === "entry" && result.firstHit.entryId,
      ) ??
      group.find((result) => result.firstHit) ??
      null;
    if (!best?.firstHit) {
      continue;
    }
    hits[lineageId] = {
      sessionId: best.session.id,
      entryId: best.firstHit.entryId,
      field: best.firstHit.field,
      // 서로게이트 쌍이 잘리지 않도록 코드 포인트 단위로 자른다.
      snippet: Array.from(best.firstHit.text).slice(0, 80).join(""),
      segmentNumber: best.session.segmentNumber,
    };
  }
  return hits;
}

export async function searchSessionLineagesPage(
  options: SessionSearchOptions,
): Promise<SessionLineageSearchPageResult> {
  const pageSize = Math.max(1, options.pageSize);
  const requestedPage = Math.max(1, options.page);
  throwIfAborted(options.signal, "검색이 취소됐습니다.");
  const sessionSearch = await searchSessions({
    ...options,
    page: 1,
    pageSize: Number.MAX_SAFE_INTEGER,
  });
  throwIfAborted(options.signal, "검색이 취소됐습니다.");
  const summaries = buildSessionLineageSummaries(
    sessionSearch.results.map((result) => result.session),
  );
  const hits = buildSessionLineageSearchHits(sessionSearch.results);
  const totalCount = summaries.length;
  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));
  const page = Math.min(requestedPage, pageCount);
  const start = (page - 1) * pageSize;

  return {
    lineages: summaries.slice(start, start + pageSize).map(cloneLineageSummary),
    totalCount,
    page,
    pageSize,
    hits,
  };
}
