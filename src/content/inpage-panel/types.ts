import type { CaptureMode, LivePanelRow } from "../../core/live-capture";
import type { CaptureStatus, ExportFormat } from "../../core/subtitle-models";

export const IN_PAGE_PANEL_HOST_ID = "assembly-subtitle-panel-host";

/** 페이지 컨텍스트 e2e/스모크가 closed shadow 를 우회해 명령을 보낼 때 사용 */
export const PANEL_HOST_COMMAND_EVENT = "assembly-subtitle-panel-command";

export type PanelHostCommandDetail =
  | { type: "click-button"; label: string }
  | { type: "start" }
  | { type: "stop" }
  | { type: "save" }
  | { type: "clear" };

export interface InPagePanelState {
  visible: boolean;
  collapsed: boolean;
  previewCollapsed: boolean;
  autoScroll: boolean;
  status: CaptureStatus;
  statusLabel: string;
  committeeName: string;
  startedAt: string | null;
  endedAt: string | null;
  lastPersistedAt: string | null;
  previewText: string;
  livePreviewText: string;
  liveRows: LivePanelRow[];
  captureMode: CaptureMode;
  subtitleCount: number;
  charCount: number;
  recentCopyLineCount: number;
  /** 수집된 자막 카드에 발언자 색·뱃지 표시 */
  showSpeakerHighlight: boolean;
  /** 내보내기·복사에 발언자 접두 포함 */
  exportSpeakerEnabled: boolean;
  /** 영상을 덜 가리도록 좁은 폭으로 표시 */
  narrow: boolean;
  notice: string;
  hasPersistableContent: boolean;
  canClearSession: boolean;
  /** 정상 종료 저장된 회의로 바로 이동할 수 있으면 true. */
  canOpenLastStoppedHistory: boolean;
  showNotice: boolean;
  canHighlightLatestEntry: boolean;
}

export interface InPagePanelActions {
  onStartCapture: () => void;
  onStopCapture: () => void;
  onClearSession: () => void;
  onSaveSession: () => void;
  onSaveAndStartNewSession?: () => void;
  onHighlightLatestEntry?: () => void;
  onExport: (format: ExportFormat) => void;
  onCopyRecent: () => void;
  onOpenHistory: () => void;
  onOpenLastStoppedHistory: () => void;
  onOpenOptions: () => void;
  onOpenDiagnostics: () => void;
  onExpand: () => void;
  onCollapse: () => void;
  onTogglePreviewCollapsed: () => void;
  /** 패널 발언자 색 표시 on/off (설정 저장) */
  onSetSpeakerHighlight: (enabled: boolean) => void;
  /** 내보내기·복사 발언자 포함 on/off (설정 저장) */
  onSetExportSpeaker: (enabled: boolean) => void;
  /** 패널 좁은 폭 on/off (설정 저장) */
  onSetNarrow: (enabled: boolean) => void;
}

export interface InPagePanelController {
  update: (state: InPagePanelState) => void;
  destroy: () => void;
}
