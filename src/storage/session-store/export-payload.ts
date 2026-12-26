import { exportJson } from "../../core/exporters/json";
import { exportCsv } from "../../core/exporters/csv";
import { exportMarkdown } from "../../core/exporters/markdown";
import { normalizeSessionForExport } from "../../core/exporters/normalize-session";
import { exportSrt } from "../../core/exporters/srt";
import { exportTxt } from "../../core/exporters/txt";
import { exportVtt } from "../../core/exporters/vtt";
import { filterEntriesByTimeRange } from "../../core/export-entry-filter";
import {
  withSessionEntries,
  type ExportFormat,
  type SessionRecord,
} from "../../core/subtitle-models";
import { buildExportFilename } from "../../core/timeline";
import type { ExportPayload, SessionExportOptions } from "../types";

interface CreateSessionExportPayloadOptions {
  session: SessionRecord;
  format: ExportFormat;
  normalizeSessionRecord: (
    record: SessionRecord,
    options?: {
      preserveTimestamps?: boolean;
      forceStatus?: SessionRecord["status"];
    },
  ) => SessionRecord;
  exportOptions?: SessionExportOptions;
}

export function createSessionExportPayload(
  options: CreateSessionExportPayloadOptions,
): ExportPayload {
  const {
    session,
    format,
    normalizeSessionRecord,
    exportOptions = {},
  } = options;
  const {
    entries,
    filenamePattern,
    filenameSuffix,
    timeRange,
    txtExportTimestampsEnabled = false,
    txtExportSpeakerEnabled = false,
    txtExportEntryNotesEnabled = false,
  } = exportOptions;
  const sourceEntries = entries ?? session.entries;
  const rangedEntries = filterEntriesByTimeRange(sourceEntries, timeRange);
  const baseSession =
    entries || timeRange ? withSessionEntries(session, rangedEntries) : session;
  const record = normalizeSessionRecord(baseSession, {
    preserveTimestamps: true,
    forceStatus: baseSession.status,
  });
  // json: 복원용이므로 저장된 자막을 그대로 쓴다(반복 정리·발언자 메타 제거 없음).
  // 그 외 형식: 이월 중복을 정리하고, 옵션 off 시 channel/color 메타를 뺀다
  // (본문 접두·표 칸은 includeSpeaker 로 제어).
  const normalized =
    format === "json"
      ? record
      : normalizeSessionForExport(record, {
          stripSpeakerMetadata: !txtExportSpeakerEnabled,
        });

  const buildFilename = (): string => {
    const filename = buildExportFilename(normalized, format, filenamePattern);
    const suffix = String(filenameSuffix ?? "").trim();
    if (!suffix) {
      return filename;
    }

    const extension = `.${format}`;
    return filename.endsWith(extension)
      ? `${filename.slice(0, -extension.length)}_${suffix}${extension}`
      : `${filename}_${suffix}`;
  };

  switch (format) {
    case "txt":
      return {
        filename: buildFilename(),
        format,
        mimeType: "text/plain;charset=utf-8",
        content: exportTxt(normalized, {
          includeTimestamps: txtExportTimestampsEnabled,
          includeSpeaker: txtExportSpeakerEnabled,
          includeEntryNotes: txtExportEntryNotesEnabled,
        }),
      };
    case "srt":
      return {
        filename: buildFilename(),
        format,
        mimeType: "application/x-subrip;charset=utf-8",
        content: exportSrt(normalized, {
          includeSpeaker: txtExportSpeakerEnabled,
        }),
      };
    case "vtt":
      return {
        filename: buildFilename(),
        format,
        mimeType: "text/vtt;charset=utf-8",
        content: exportVtt(normalized, {
          includeSpeaker: txtExportSpeakerEnabled,
        }),
      };
    case "json":
      return {
        filename: buildFilename(),
        format,
        mimeType: "application/json;charset=utf-8",
        content: exportJson(normalized),
      };
    case "md":
      return {
        filename: buildFilename(),
        format,
        mimeType: "text/markdown;charset=utf-8",
        content: exportMarkdown(normalized, {
          includeSpeaker: txtExportSpeakerEnabled,
        }),
      };
    case "csv":
      return {
        filename: buildFilename(),
        format,
        mimeType: "text/csv;charset=utf-8",
        content: exportCsv(normalized, {
          includeSpeaker: txtExportSpeakerEnabled,
        }),
      };
  }
}
