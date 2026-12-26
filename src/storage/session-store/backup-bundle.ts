import {
  cloneSessionRecordForBackup,
  type SessionRecord,
} from "../../core/subtitle-models";
import {
  assertSessionLibraryTransferSizeWithinLimit,
  SESSION_BACKUP_KIND,
  SESSION_BACKUP_VERSION,
  SESSION_LIBRARY_TRANSFER_AGGREGATE_LIMIT_BYTES,
} from "../session-backup";
import {
  stringifyBackupFragment,
  type BackupFragment,
} from "../backup-fragments";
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
  /** 파트당 최대 UTF-8 바이트. 큰 세션은 전용 조각으로 분할한다. */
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
 * 일반 파트는 독립적인 백업 JSON이다. 단일 파트보다 큰 기록은 전체 조각을
 * 모아야 복원되는 전용 형식으로 저장한다.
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
  const sessionJsons: Array<{ id: string; json: string }> = [];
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
  const maxPartNumber = 999_999;
  const conservativeHeaderBytes = getUtf8ByteLength(
    buildBackupPartHeader(exportedAt, groupId, maxPartNumber, maxPartNumber),
  );
  const buckets: Array<string[] | BackupFragment> = [];
  let bucket: string[] = [];
  let bucketBytes = conservativeHeaderBytes + closerBytes;
  const flushBucket = (): void => {
    if (bucket.length) buckets.push(bucket);
    bucket = [];
    bucketBytes = conservativeHeaderBytes + closerBytes;
  };
  for (const session of sessionJsons) {
    throwIfBackupAborted(signal);
    const sessionBytes = getUtf8ByteLength(session.json);
    if (conservativeHeaderBytes + sessionBytes + closerBytes > maxPartBytes) {
      flushBucket();
      const placeholder = {
        groupId,
        part: maxPartNumber,
        total: maxPartNumber,
      };
      const template = {
        sessionId: session.id,
        part: maxPartNumber,
        total: maxPartNumber,
        content: "",
      };
      const overhead = getUtf8ByteLength(
        stringifyBackupFragment(placeholder, template),
      );
      // A UTF-16 code unit takes at most six bytes as an escaped JSON string.
      const chunkSize = Math.floor((maxPartBytes - overhead) / 6);
      if (chunkSize < 1) throw new Error("백업 파트 용량이 헤더보다 작습니다.");
      const fragmentCount = Math.ceil(session.json.length / chunkSize);
      const fragments: BackupFragment[] = [];
      let fragmentBytes = 0;
      for (let offset = 0; offset < session.json.length; offset += chunkSize) {
        throwIfBackupAborted(signal);
        const fragment = {
          sessionId: session.id,
          part: fragments.length + 1,
          total: fragmentCount,
          content: session.json.slice(offset, offset + chunkSize),
        };
        fragments.push(fragment);
        fragmentBytes += getUtf8ByteLength(
          stringifyBackupFragment(placeholder, fragment),
        );
      }
      if (fragmentBytes > SESSION_LIBRARY_TRANSFER_AGGREGATE_LIMIT_BYTES) {
        throw new Error(
          `기록 ${session.id}의 백업 조각 합계가 가져오기 한도(100 MiB)를 넘습니다.`,
        );
      }
      buckets.push(...fragments);
      continue;
    }
    if (bucketBytes + (bucket.length ? 1 : 0) + sessionBytes > maxPartBytes) {
      flushBucket();
    }
    bucketBytes += (bucket.length ? 1 : 0) + sessionBytes;
    bucket.push(session.json);
  }
  flushBucket();

  const totalParts = buckets.length;
  if (totalParts > maxPartNumber) throw new Error("백업 파트가 너무 많습니다.");
  const parts = buckets.map((bucket, index) => {
    const content = Array.isArray(bucket)
      ? buildBackupPartHeader(exportedAt, groupId, index + 1, totalParts) +
        bucket.join(",") +
        BACKUP_PART_CLOSER
      : stringifyBackupFragment(
          { groupId, part: index + 1, total: totalParts },
          bucket,
        );
    const byteLength = getUtf8ByteLength(content);
    if (byteLength > maxPartBytes)
      throw new Error("백업 파트 용량을 초과했습니다.");
    assertSessionLibraryTransferSizeWithinLimit(byteLength, "전체 JSON 백업");
    return {
      content,
      sessionCount: Array.isArray(bucket)
        ? bucket.length
        : Number(bucket.part === 1),
    };
  });

  return {
    parts,
    sessionCount: sessionJsons.length,
  };
}
