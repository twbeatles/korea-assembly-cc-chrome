import {
  extractBackupSplitInfo,
  parseSessionImportPayload,
  type ParsedBackupSplitInfo,
} from "./session-backup";
import type { StoredSessionRecord } from "../core/subtitle-models";

const FRAGMENT_KIND = "assembly-subtitle-session-fragment";

export interface BackupFragment {
  sessionId: string;
  part: number;
  total: number;
  content: string;
}

export function stringifyBackupFragment(
  split: ParsedBackupSplitInfo,
  fragment: BackupFragment,
): string {
  return JSON.stringify({ kind: FRAGMENT_KIND, version: "1", split, fragment });
}

export function parseBackupFragment(value: unknown): {
  split: ParsedBackupSplitInfo;
  fragment: BackupFragment;
} | null {
  if (
    !value ||
    typeof value !== "object" ||
    !("kind" in value) ||
    value.kind !== FRAGMENT_KIND
  ) {
    return null;
  }
  const split = extractBackupSplitInfo(value);
  const envelope = value as {
    version?: unknown;
    fragment?: Partial<BackupFragment>;
  };
  const item = envelope.fragment;
  if (
    envelope.version !== "1" ||
    !split ||
    !item ||
    typeof item.sessionId !== "string" ||
    !item.sessionId ||
    typeof item.part !== "number" ||
    !Number.isSafeInteger(item.part) ||
    item.part < 1 ||
    typeof item.total !== "number" ||
    !Number.isSafeInteger(item.total) ||
    item.total < item.part ||
    typeof item.content !== "string" ||
    !item.content
  ) {
    throw new Error("대용량 기록 백업 파트의 형식이 올바르지 않습니다.");
  }
  return {
    split,
    fragment: {
      sessionId: item.sessionId,
      part: item.part,
      total: item.total,
      content: item.content,
    },
  };
}

export function assembleBackupFragments(
  parts: NonNullable<ReturnType<typeof parseBackupFragment>>[],
): { records: StoredSessionRecord[]; failed: string[] } {
  const groups = new Map<
    string,
    {
      sessionId: string;
      total: number;
      parts: Map<number, string>;
      conflict: boolean;
    }
  >();
  for (const { split, fragment } of parts) {
    const key = JSON.stringify([split.groupId, fragment.sessionId]);
    const group = groups.get(key) ?? {
      sessionId: fragment.sessionId,
      total: fragment.total,
      parts: new Map<number, string>(),
      conflict: false,
    };
    const previous = group.parts.get(fragment.part);
    group.conflict ||=
      group.total !== fragment.total ||
      (previous !== undefined && previous !== fragment.content);
    group.parts.set(fragment.part, fragment.content);
    groups.set(key, group);
  }

  const records: StoredSessionRecord[] = [];
  const failed: string[] = [];
  for (const group of groups.values()) {
    if (group.conflict || group.parts.size !== group.total) {
      failed.push(
        `${group.sessionId} (${group.parts.size}/${group.total} 파트 또는 중복 충돌)`,
      );
      continue;
    }
    try {
      const content = [...group.parts]
        .sort(([a], [b]) => a - b)
        .map(([, text]) => text)
        .join("");
      const parsed = parseSessionImportPayload(JSON.parse(content));
      if (
        parsed.invalidCount ||
        parsed.records.length !== 1 ||
        parsed.records[0].id !== group.sessionId
      ) {
        throw new Error("Unexpected session");
      }
      records.push(parsed.records[0]);
    } catch {
      failed.push(`${group.sessionId} (기록을 조립할 수 없음)`);
    }
  }
  return { records, failed };
}
