import {
  cloneSessionRecordForBackup,
  type SessionRecord,
} from "../../core/subtitle-models";
import {
  assertSessionLibraryTransferSizeWithinLimit,
  SESSION_BACKUP_KIND,
  SESSION_BACKUP_VERSION,
  SESSION_LIBRARY_TRANSFER_LIMIT_LABEL,
} from "../session-backup";
import { getUtf8ByteLength } from "../../shared/byte-size";

interface SessionBackupPageResult {
  sessions: Array<Pick<SessionRecord, "id">>;
  totalCount: number;
}

interface StringifySessionBackupBundleIncrementallyOptions {
  exportedAt: string;
  pageSize: number;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
  listSessionsPage: (options: {
    page: number;
    pageSize: number;
  }) => Promise<SessionBackupPageResult>;
  loadSessionsByIds: (ids: string[]) => Promise<SessionRecord[]>;
}

function createAbortError(message: string): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }

  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

function throwIfBackupAborted(
  signal?: AbortSignal,
  message = "작업을 취소했습니다.",
): void {
  if (signal?.aborted) {
    throw createAbortError(message);
  }
}

function appendBackupChunk(
  chunks: string[],
  currentByteLength: number,
  chunk: string,
): number {
  const nextByteLength = currentByteLength + getUtf8ByteLength(chunk);
  assertSessionLibraryTransferSizeWithinLimit(nextByteLength, "전체 JSON 백업");
  chunks.push(chunk);
  return nextByteLength;
}

export async function stringifySessionBackupBundleIncrementally(
  options: StringifySessionBackupBundleIncrementallyOptions,
): Promise<{
  content: string;
  sessionCount: number;
}> {
  const {
    exportedAt,
    pageSize,
    signal,
    onProgress,
    listSessionsPage,
    loadSessionsByIds,
  } = options;
  let page = 1;
  let total = 0;
  let sessionCount = 0;
  let currentByteLength = 0;
  const chunks: string[] = [];
  const seenSessionIds = new Set<string>();

  currentByteLength = appendBackupChunk(
    chunks,
    currentByteLength,
    `{"kind":${JSON.stringify(SESSION_BACKUP_KIND)},"version":${JSON.stringify(
      SESSION_BACKUP_VERSION,
    )},"exportedAt":${JSON.stringify(exportedAt)},"sessions":[`,
  );

  while (true) {
    throwIfBackupAborted(signal, "전체 JSON 백업을 취소했습니다.");
    const pageResult = await listSessionsPage({
      page,
      pageSize,
    });
    throwIfBackupAborted(signal, "전체 JSON 백업을 취소했습니다.");

    total = pageResult.totalCount;
    const sessionIdsToLoad = [
      ...new Set(
        pageResult.sessions
          .map((session) => session.id)
          .filter(
            (id): id is string => typeof id === "string" && id.length > 0,
          ),
      ),
    ].filter((id) => !seenSessionIds.has(id));
    sessionIdsToLoad.forEach((id) => {
      seenSessionIds.add(id);
    });
    const pageSessions = sessionIdsToLoad.length
      ? await loadSessionsByIds(sessionIdsToLoad)
      : [];
    const hydratedIds = new Set(pageSessions.map((session) => session.id));
    if (sessionIdsToLoad.some((id) => !hydratedIds.has(id))) {
      throw new Error(
        "백업 중 기록이 삭제되었거나 읽기에 실패했습니다. 백업 파일을 만들지 않았습니다. 다시 시도하세요.",
      );
    }

    pageSessions.forEach((session) => {
      throwIfBackupAborted(signal, "전체 JSON 백업을 취소했습니다.");
      currentByteLength = appendBackupChunk(
        chunks,
        currentByteLength,
        `${sessionCount > 0 ? "," : ""}${JSON.stringify(cloneSessionRecordForBackup(session))}`,
      );
      sessionCount += 1;
      onProgress?.(sessionCount, total);
    });

    if (
      !pageResult.sessions.length ||
      seenSessionIds.size >= total ||
      sessionCount >= total
    ) {
      break;
    }

    page += 1;
  }

  throwIfBackupAborted(signal, "전체 JSON 백업을 취소했습니다.");
  appendBackupChunk(chunks, currentByteLength, "]}");

  return {
    content: chunks.join(""),
    sessionCount,
  };
}

interface StringifySessionBackupBundlePartsOptions {
  exportedAt: string;
  groupId: string;
  pageSize: number;
  /** 파트당 최대 UTF-8 바이트. 세션 경계에서만 나눈다. */
  maxPartBytes: number;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
  listSessionsPage: (options: {
    page: number;
    pageSize: number;
  }) => Promise<SessionBackupPageResult>;
  loadSessionsByIds: (ids: string[]) => Promise<SessionRecord[]>;
}

function buildBackupPartHeader(
  exportedAt: string,
  groupId: string,
  part: number,
  total: number,
): string {
  return `{"kind":${JSON.stringify(SESSION_BACKUP_KIND)},"version":${JSON.stringify(
    SESSION_BACKUP_VERSION,
  )},"exportedAt":${JSON.stringify(exportedAt)},"split":{"groupId":${JSON.stringify(
    groupId,
  )},"part":${part},"total":${total}},"sessions":[`;
}

const BACKUP_PART_CLOSER = "]}";

/**
 * 전체 라이브러리를 파트 묶음으로 직렬화한다. 각 파트는 단독으로 열리는
 * v1 백업 JSON이며 세션 경계에서만 나뉜다. 단일 세션이 한도를 넘으면
 * 조립을 중단하고 해당 기록을 알린다.
 */
export async function stringifySessionBackupBundlePartsIncrementally(
  options: StringifySessionBackupBundlePartsOptions,
): Promise<{
  parts: Array<{ content: string; sessionCount: number }>;
  sessionCount: number;
}> {
  const {
    exportedAt,
    groupId,
    pageSize,
    maxPartBytes,
    signal,
    onProgress,
    listSessionsPage,
    loadSessionsByIds,
  } = options;

  // 1차 수집: 세션 JSON 문자열과 바이트를 모두 모은다.
  const sessionJsons: Array<{ id: string; title: string; json: string }> = [];
  const seenSessionIds = new Set<string>();
  let total = 0;
  let page = 1;
  while (true) {
    throwIfBackupAborted(signal, "전체 JSON 백업을 취소했습니다.");
    const pageResult = await listSessionsPage({ page, pageSize });
    throwIfBackupAborted(signal, "전체 JSON 백업을 취소했습니다.");

    total = pageResult.totalCount;
    const sessionIdsToLoad = [
      ...new Set(
        pageResult.sessions
          .map((session) => session.id)
          .filter(
            (id): id is string => typeof id === "string" && id.length > 0,
          ),
      ),
    ].filter((id) => !seenSessionIds.has(id));
    sessionIdsToLoad.forEach((id) => {
      seenSessionIds.add(id);
    });
    const pageSessions = sessionIdsToLoad.length
      ? await loadSessionsByIds(sessionIdsToLoad)
      : [];
    const hydratedIds = new Set(pageSessions.map((session) => session.id));
    if (sessionIdsToLoad.some((id) => !hydratedIds.has(id))) {
      throw new Error(
        "백업 중 기록이 삭제되었거나 읽기에 실패했습니다. 백업 파일을 만들지 않았습니다. 다시 시도하세요.",
      );
    }

    for (const session of pageSessions) {
      throwIfBackupAborted(signal, "전체 JSON 백업을 취소했습니다.");
      sessionJsons.push({
        id: session.id,
        title: session.title,
        json: JSON.stringify(cloneSessionRecordForBackup(session)),
      });
      onProgress?.(sessionJsons.length, total);
    }

    if (
      !pageResult.sessions.length ||
      seenSessionIds.size >= total ||
      sessionJsons.length >= total
    ) {
      break;
    }
    page += 1;
  }

  if (!sessionJsons.length) {
    return { parts: [], sessionCount: 0 };
  }

  const closerBytes = getUtf8ByteLength(BACKUP_PART_CLOSER);
  // total 자릿수는 세션 수 이하이므로, 자릿수 상한으로 보수적으로 묶는다.
  const totalUpperBoundDigits = String(sessionJsons.length).length;

  // 2차 묶음: 상한 자릿수 기준 헤더로 보수 묶음한 뒤 실제 total 로 방출한다.
  const conservativeHeaderBytes = (part: number): number =>
    getUtf8ByteLength(
      buildBackupPartHeader(
        exportedAt,
        groupId,
        part,
        Number("9".repeat(totalUpperBoundDigits)),
      ),
    );
  const buckets: string[][] = [[]];
  let bucketBytes = conservativeHeaderBytes(1) + closerBytes;
  for (const session of sessionJsons) {
    const sessionBytes = getUtf8ByteLength(session.json);
    const separatorBytes =
      (buckets[buckets.length - 1]?.length ?? 0) > 0 ? 1 : 0;
    if (
      conservativeHeaderBytes(1) + sessionBytes + closerBytes >
      maxPartBytes
    ) {
      throw new Error(
        `단일 기록(${session.title || session.id}, ${session.id})이 ${
          SESSION_LIBRARY_TRANSFER_LIMIT_LABEL
        } 한도를 초과해 분할 백업에 포함하지 않았습니다. ` +
          "해당 기록을 시간 범위나 일부 자막으로 나눈 뒤 다시 시도하세요.",
      );
    }
    if (
      bucketBytes + separatorBytes + sessionBytes > maxPartBytes &&
      (buckets[buckets.length - 1]?.length ?? 0) > 0
    ) {
      buckets.push([]);
      bucketBytes = conservativeHeaderBytes(buckets.length) + closerBytes;
    }
    buckets[buckets.length - 1]?.push(session.json);
    bucketBytes += separatorBytes + sessionBytes;
  }

  const totalParts = buckets.length;
  const parts = buckets.map((bucket, index) => {
    const content =
      buildBackupPartHeader(exportedAt, groupId, index + 1, totalParts) +
      bucket.join(",") +
      BACKUP_PART_CLOSER;
    // 실제 total 자릿수는 상한 이하이므로 보수 묶음은 한도를 넘지 않는다.
    assertSessionLibraryTransferSizeWithinLimit(
      getUtf8ByteLength(content),
      "전체 JSON 백업",
    );
    return { content, sessionCount: bucket.length };
  });

  return {
    parts,
    sessionCount: sessionJsons.length,
  };
}
