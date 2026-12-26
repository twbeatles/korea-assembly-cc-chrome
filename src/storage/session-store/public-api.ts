/**
 * 하위 호환 facade — 기존 import 경로 유지.
 * 구현: ./public-api/
 */
export {
  SearchSupersededError,
  readSearchEpoch,
  bumpSearchEpoch,
  throwIfSearchSuperseded,
  resetSearchEpochForTests,
} from "./public-api/index";
export {
  SESSION_NOTE_MAX_LENGTH,
  saveSession,
  updateRunningSession,
  upsertSessionRecord,
  updateSessionMetadata,
  updateSessionLineageMetadata,
  updateSessionContent,
  highlightSessionEntry,
  loadSession,
  loadSessionsByIds,
  getSessionLibraryOverview,
  buildSessionLibraryBackupExport,
  buildSessionLibraryBackupPartExports,
  buildSessionLineageSummaries,
  listSessions,
  listSessionLineageSegments,
  listSessionsPage,
  listSessionLineagesPage,
  searchSessions,
  searchSessionLineagesPage,
  deleteSession,
  deleteSessionLineage,
  deleteAllSessions,
  importSessionRecords,
  exportSessionData,
  exportSessionLineageData,
  replayQueuedExitPersistRecords,
  closeRunningSessionsOnStartup,
  closeOrphanedRunningSessions,
  resetSessionStoreForTests,
} from "./public-api/index";
