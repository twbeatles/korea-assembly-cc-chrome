/**
 * History 좌측 세션(lineage) 목록 패널
 */
import type {
  SessionLineageSearchHit,
  SessionLineageSummary,
} from "../../../storage/types";

const SEARCH_HIT_FIELD_LABELS: Record<
  SessionLineageSearchHit["field"],
  string
> = {
  title: "제목",
  committeeName: "위원회",
  note: "메모",
  tag: "태그",
  category: "분류",
  entry: "자막",
};
import { getPersistedStatusLabel } from "../../../shared/ui-labels";
import { formatDate } from "../helpers";
import { HISTORY_PAGE_SIZE } from "../helpers";

export interface SessionListPanelProps {
  pageLineages: SessionLineageSummary[];
  searchHits: Record<string, SessionLineageSearchHit>;
  totalSessionCount: number;
  checkedIds: string[];
  checkedIdSet: Set<string>;
  selectedLineageId: string;
  sessionPage: number;
  pageCount: number;
  currentPageSessionsChecked: boolean;
  showStarredOnly: boolean;
  actionButtonsDisabled: boolean;
  onToggleCheckAll: () => void;
  onToggleChecked: (lineageId: string) => void;
  onSelectSession: (lineageId: string) => void;
  onToggleFavorite: (lineage: SessionLineageSummary) => void | Promise<void>;
  onDeleteChecked: () => void;
  onDeleteAll: () => void;
  onPageChange: (page: number) => void;
  runBusy: (
    actionLabel: string,
    action: () => Promise<void>,
    fallbackMessage: string,
    busyMessage?: string,
  ) => void;
}

export function SessionListPanel(props: SessionListPanelProps) {
  const {
    pageLineages,
    searchHits,
    totalSessionCount,
    checkedIds,
    checkedIdSet,
    selectedLineageId,
    sessionPage,
    pageCount,
    currentPageSessionsChecked,
    showStarredOnly,
    actionButtonsDisabled,
    onToggleCheckAll,
    onToggleChecked,
    onSelectSession,
    onToggleFavorite,
    onDeleteChecked,
    onDeleteAll,
    onPageChange,
    runBusy,
  } = props;

  return (
    <aside className="session-list" aria-label="세션 목록">
      <div className="session-list-toolbar">
        <span>
          기록 {totalSessionCount}개 · 선택 {checkedIds.length}개
        </span>
        <div className="session-list-actions">
          <button
            className="secondary"
            onClick={onToggleCheckAll}
            disabled={actionButtonsDisabled || !pageLineages.length}
          >
            {currentPageSessionsChecked ? "선택 해제" : "모두 선택"}
          </button>
          <button
            className="secondary danger"
            onClick={onDeleteChecked}
            disabled={actionButtonsDisabled || !checkedIds.length}
          >
            선택 삭제
          </button>
          <button
            className="secondary danger"
            onClick={onDeleteAll}
            disabled={actionButtonsDisabled || !totalSessionCount}
          >
            전체 삭제
          </button>
        </div>
      </div>
      {pageLineages.length ? (
        <ul className="session-item-list" role="list">
          {pageLineages.map((lineage) => (
            <li key={lineage.lineageId} className="session-item-row">
              <label className="session-check">
                <input
                  type="checkbox"
                  checked={checkedIdSet.has(lineage.lineageId)}
                  onChange={() => onToggleChecked(lineage.lineageId)}
                  disabled={actionButtonsDisabled}
                  aria-label={`${lineage.committeeName || lineage.title} 선택`}
                />
              </label>
              <button
                type="button"
                className={`favorite-toggle ${lineage.starred ? "active" : ""}`}
                onClick={() =>
                  runBusy(
                    `favorite_${lineage.lineageId}`,
                    async () => {
                      await onToggleFavorite(lineage);
                    },
                    "즐겨찾기 저장에 실패했습니다.",
                    lineage.starred
                      ? "즐겨찾기 해제를 저장하고 있습니다."
                      : "즐겨찾기를 저장하고 있습니다.",
                  )
                }
                disabled={actionButtonsDisabled}
                aria-label={
                  lineage.starred
                    ? `${lineage.committeeName || lineage.title} 즐겨찾기 해제`
                    : `${lineage.committeeName || lineage.title} 즐겨찾기 추가`
                }
                aria-pressed={lineage.starred}
              >
                <svg
                  viewBox="0 0 20 20"
                  width="16"
                  height="16"
                  aria-hidden="true"
                >
                  <path
                    d="m10 2.6 2.3 4.7 5.2.75-3.75 3.65.9 5.15L10 14.4l-4.65 2.45.9-5.15L2.5 8.05l5.2-.75z"
                    fill={lineage.starred ? "currentColor" : "none"}
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                className={`session-item ${selectedLineageId === lineage.lineageId ? "active" : ""}`}
                onClick={() => onSelectSession(lineage.lineageId)}
                disabled={actionButtonsDisabled}
                aria-current={
                  selectedLineageId === lineage.lineageId ? "true" : undefined
                }
              >
                <div className="session-item-heading">
                  <strong>{lineage.committeeName || lineage.title}</strong>
                  {lineage.segmentCount > 1 ? (
                    <span className="segment-badge">
                      세그먼트 {lineage.segmentCount}개
                    </span>
                  ) : null}
                </div>
                {searchHits[lineage.lineageId] ? (
                  <small className="search-hit">
                    {searchHits[lineage.lineageId]?.entryId
                      ? `일치 자막${
                          (searchHits[lineage.lineageId]?.segmentNumber ?? 1) >
                          1
                            ? ` · 분할 ${searchHits[lineage.lineageId]?.segmentNumber}`
                            : ""
                        }: ${searchHits[lineage.lineageId]?.snippet}`
                      : `일치 항목(${
                          SEARCH_HIT_FIELD_LABELS[
                            searchHits[lineage.lineageId]?.field ?? "title"
                          ]
                        }): ${searchHits[lineage.lineageId]?.snippet}`}
                  </small>
                ) : null}
                <span>{formatDate(lineage.startedAt)}</span>
                <small>
                  {lineage.subtitleCount.toLocaleString("ko-KR")}문장 ·{" "}
                  {getPersistedStatusLabel(lineage.status)}
                  {lineage.note.trim() ? " · 메모" : ""}
                </small>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty-card">
          {showStarredOnly
            ? "즐겨찾기한 기록이 없습니다."
            : "아직 저장해 둔 기록이 없습니다."}
        </div>
      )}
      {totalSessionCount > HISTORY_PAGE_SIZE ? (
        <nav className="session-pagination" aria-label="세션 목록 페이지">
          <button
            className="secondary"
            onClick={() => onPageChange(Math.max(1, sessionPage - 1))}
            disabled={actionButtonsDisabled || sessionPage <= 1}
          >
            이전
          </button>
          <span>
            {sessionPage} / {pageCount}
          </span>
          <button
            className="secondary"
            onClick={() => onPageChange(Math.min(pageCount, sessionPage + 1))}
            disabled={actionButtonsDisabled || sessionPage >= pageCount}
          >
            다음
          </button>
        </nav>
      ) : null}
    </aside>
  );
}
