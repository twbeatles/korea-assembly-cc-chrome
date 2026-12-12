import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { SessionRecord } from "../../../core/subtitle-models";
import { resolveSessionLineageId } from "../../../core/subtitle-models";
import {
  buildSessionLineageSummaries,
  closeOrphanedRunningSessions,
  deleteSessionLineage,
  listSessionLineageSegments,
  listSessionLineagesPage,
  searchSessionLineagesPage,
  updateSessionLineageMetadata,
} from "../../../storage/session-store";
import type {
  SessionLineageSearchHit,
  SessionLineageSearchPageResult,
  SessionLineageSummary,
} from "../../../storage/types";
import {
  buildHistoryRefreshMessage,
  buildSelectedDeleteMessage,
  parseHistoryDeepLinkTarget,
} from "../../history-view-state";
import {
  toggleSelectedSessionId,
  selectAllSessionIds,
} from "../../history-view-state";
import {
  matchesMinimumSearchLength,
  normalizeSearchToken,
} from "../../../storage/session-store/search-helpers";
import { SearchSupersededError } from "../../../storage/session-store";
import {
  createSearchRequestCoalescer,
  SEARCH_DEBOUNCE_MS,
} from "../../search-request";
import { isAbortError } from "../helpers";
import { HISTORY_PAGE_SIZE } from "../helpers";
import { confirmDeleteSession, confirmDeleteSessions } from "../helpers";

/**
 * 기록 목록 도메인 (단일 책임: 목록 페이징·선택·라이브러리 액션).
 * 상세 도메인과는 setter/콜백으로만 연결된다.
 */
export function useHistoryLibrary() {
  const selectedIdRef = useRef("");
  const checkedIdsRef = useRef<string[]>([]);
  const refreshMessageRef = useRef<string | undefined>(undefined);
  const preserveMessageOnRefreshRef = useRef(false);
  const [pageLineages, setPageLineages] = useState<SessionLineageSummary[]>([]);
  const [totalSessionCount, setTotalSessionCount] = useState(0);
  const [selectedSession, setSelectedSession] = useState<SessionRecord | null>(
    null,
  );
  const [selectedLineageSummary, setSelectedLineageSummary] =
    useState<SessionLineageSummary | null>(null);
  const [selectedId, setSelectedId] = useState<string>("");
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [sessionPage, setSessionPage] = useState(1);
  const [message, setMessage] = useState("기록을 불러오는 중입니다.");
  const [globalSearchQuery, setGlobalSearchQuery] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [showHighlightedOnly, setShowHighlightedOnly] = useState(false);
  const [showStarredOnly, setShowStarredOnly] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [searchHits, setSearchHits] = useState<
    Record<string, SessionLineageSearchHit>
  >({});
  const [deepLinkTarget] = useState(() =>
    typeof window === "undefined"
      ? null
      : parseHistoryDeepLinkTarget(window.location.search),
  );
  const deepLinkConsumedRef = useRef(false);
  const deepLinkResolvedRef = useRef(false);

  const selectedLineageId =
    selectedLineageSummary?.lineageId ??
    (selectedSession
      ? resolveSessionLineageId(selectedSession.id, selectedSession.lineageId)
      : "");
  const checkedIdSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  const pageCount = Math.max(
    1,
    Math.ceil(totalSessionCount / HISTORY_PAGE_SIZE),
  );
  const currentPageSessionsChecked =
    pageLineages.length > 0 &&
    pageLineages.every((lineage) => checkedIdSet.has(lineage.lineageId));
  const searchModeActive =
    matchesMinimumSearchLength(globalSearchQuery) ||
    Boolean(tagFilter.trim()) ||
    Boolean(categoryFilter.trim()) ||
    showHighlightedOnly;
  const actionButtonsDisabled = busyAction !== null;
  const searchAbortRef = useRef<AbortController | null>(null);
  const searchCoalescerRef = useRef(createSearchRequestCoalescer());
  const searchKeyRef = useRef<string | null>(null);

  const runBusyHistoryAction = (
    actionLabel: string,
    action: () => Promise<void>,
    fallbackMessage: string,
    pendingMessage?: string,
  ): void => {
    if (busyAction) {
      return;
    }

    setBusyAction(actionLabel);
    if (pendingMessage) {
      setMessage(pendingMessage);
    }

    void action()
      .catch((error: unknown) => {
        setMessage(error instanceof Error ? error.message : fallbackMessage);
      })
      .finally(() => {
        setBusyAction((current) => (current === actionLabel ? null : current));
      });
  };

  const requestRefresh = useCallback(
    (
      messageOnSuccess?: string,
      options: {
        preserveMessage?: boolean;
      } = {},
    ): void => {
      refreshMessageRef.current = messageOnSuccess;
      preserveMessageOnRefreshRef.current = options.preserveMessage ?? false;
      setReloadKey((current) => current + 1);
    },
    [],
  );

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    // 탭 크래시·종료 저장 실패로 남은 고아 running 기록을 startup 을 기다리지 않고
    // 닫는다. 성공하면 라이브러리 revision 이 바뀌어 목록이 다시 로드된다.
    void closeOrphanedRunningSessions().catch(() => {
      // best-effort: 가드는 고아 기록을 이미 수집 중으로 보지 않는다.
    });
  }, []);

  useEffect(() => {
    checkedIdsRef.current = checkedIds;
  }, [checkedIds]);

  useEffect(() => {
    setSessionPage(1);
  }, [
    globalSearchQuery,
    tagFilter,
    categoryFilter,
    showHighlightedOnly,
    showStarredOnly,
  ]);

  useEffect(() => {
    let active = true;
    const messageOnSuccess = refreshMessageRef.current;
    const preserveMessage = preserveMessageOnRefreshRef.current;
    refreshMessageRef.current = undefined;
    preserveMessageOnRefreshRef.current = false;

    // 동일 조건의 중복 요청은 진행 중인 스캔을 공유하고,
    // 조건이 바뀌면 이전 스캔을 중단해 목표 요청이 우선한다.
    const requestKey = searchModeActive
      ? `search|${normalizeSearchToken(globalSearchQuery)}|p${sessionPage}|s${showStarredOnly}|h${showHighlightedOnly}|t${normalizeSearchToken(tagFilter)}|c${normalizeSearchToken(categoryFilter)}|r${reloadKey}`
      : `list|p${sessionPage}|s${showStarredOnly}|r${reloadKey}`;
    if (searchKeyRef.current !== requestKey) {
      searchAbortRef.current?.abort();
      searchKeyRef.current = requestKey;
    }
    const controller = new AbortController();
    searchAbortRef.current = controller;

    const timer = setTimeout(() => {
      void searchCoalescerRef.current
        .run(requestKey, async () => {
          if (controller.signal.aborted) {
            return null;
          }
          const pageResult = searchModeActive
            ? await searchSessionLineagesPage({
                page: sessionPage,
                pageSize: HISTORY_PAGE_SIZE,
                starredOnly: showStarredOnly,
                query: globalSearchQuery,
                tag: tagFilter,
                category: categoryFilter,
                highlightedOnly: showHighlightedOnly,
                signal: controller.signal,
              })
            : await listSessionLineagesPage({
                page: sessionPage,
                pageSize: HISTORY_PAGE_SIZE,
                starredOnly: showStarredOnly,
                signal: controller.signal,
              });
          if (!active || controller.signal.aborted) {
            return null;
          }
          return pageResult;
        })
        .then((pageResult) => {
          if (!pageResult || !active || controller.signal.aborted) {
            // 취소된 요청의 결과는 버리고 기존 목록을 유지한다.
            return;
          }

          setPageLineages(pageResult.lineages);
          setTotalSessionCount(pageResult.totalCount);
          if (searchModeActive) {
            const searchPage = pageResult as SessionLineageSearchPageResult;
            setSearchHits(searchPage.hits ?? {});
          } else {
            setSearchHits({});
          }
          if (pageResult.page !== sessionPage) {
            setSessionPage(pageResult.page);
          }

          if (checkedIdsRef.current.length > 0) {
            const visibleLineageIds = new Set(
              pageResult.lineages.map((lineage) => lineage.lineageId),
            );
            setCheckedIds((current) =>
              current.filter((lineageId) => visibleLineageIds.has(lineageId)),
            );
          }

          let nextSelectedId =
            selectedIdRef.current || pageResult.lineages[0]?.lineageId || "";
          let nextSelectedLineage =
            pageResult.lineages.find(
              (lineage) => lineage.lineageId === nextSelectedId,
            ) ?? null;

          if (!nextSelectedLineage && pageResult.lineages.length > 0) {
            nextSelectedLineage = pageResult.lineages[0];
            nextSelectedId = nextSelectedLineage.lineageId;
          }

          if (!nextSelectedLineage) {
            nextSelectedId = "";
          }

          let nextSelectedSession =
            nextSelectedLineage?.representativeSession ?? null;

          // 수집 종료 후 전달된 회의 지정 입력(?lineageId=&sessionId=)을
          // 로컬 저장소에서 다시 확인해 해당 분할까지 선택한다.
          if (deepLinkTarget && !deepLinkConsumedRef.current) {
            deepLinkConsumedRef.current = true;
            const inPageLineage =
              pageResult.lineages.find(
                (lineage) => lineage.lineageId === deepLinkTarget.lineageId,
              ) ?? null;
            if (inPageLineage) {
              nextSelectedId = inPageLineage.lineageId;
              nextSelectedLineage = inPageLineage;
              nextSelectedSession = inPageLineage.representativeSession;
              if (deepLinkTarget.sessionId) {
                const requestedSessionId = deepLinkTarget.sessionId;
                void listSessionLineageSegments(inPageLineage.lineageId)
                  .then((segments) => {
                    if (!active || deepLinkResolvedRef.current) {
                      return;
                    }
                    if (
                      selectedIdRef.current !== "" &&
                      selectedIdRef.current !== inPageLineage.lineageId
                    ) {
                      return;
                    }
                    deepLinkResolvedRef.current = true;
                    const target =
                      segments.find(
                        (session) => session.id === requestedSessionId,
                      ) ?? null;
                    if (target) {
                      setSelectedSession(target);
                      setMessage("종료한 회의 기록을 열었습니다.");
                    } else {
                      setMessage(
                        "요청한 분할을 찾지 못해 대표 기록을 열었습니다.",
                      );
                    }
                  })
                  .catch(() => {
                    // 대표 기록은 유지하고 세그먼트 이동만 생략한다.
                  });
              } else {
                deepLinkResolvedRef.current = true;
              }
            } else {
              const fallbackSelectionId = nextSelectedId;
              void listSessionLineageSegments(deepLinkTarget.lineageId)
                .then((segments) => {
                  if (!active || deepLinkResolvedRef.current) {
                    return;
                  }
                  if (
                    selectedIdRef.current !== "" &&
                    selectedIdRef.current !== fallbackSelectionId
                  ) {
                    return;
                  }
                  if (!segments.length) {
                    deepLinkResolvedRef.current = true;
                    setMessage("요청한 기록을 찾지 못해 목록을 보여줍니다.");
                    return;
                  }
                  const summary =
                    buildSessionLineageSummaries(segments)[0] ?? null;
                  if (!summary) {
                    deepLinkResolvedRef.current = true;
                    setMessage("요청한 기록을 찾지 못해 목록을 보여줍니다.");
                    return;
                  }
                  deepLinkResolvedRef.current = true;
                  setSelectedId(summary.lineageId);
                  setSelectedLineageSummary(summary);
                  const target = deepLinkTarget.sessionId
                    ? (segments.find(
                        (session) => session.id === deepLinkTarget.sessionId,
                      ) ?? null)
                    : null;
                  setSelectedSession(target ?? summary.representativeSession);
                  setMessage("종료한 회의 기록을 열었습니다.");
                })
                .catch(() => {
                  if (active) {
                    setMessage("요청한 기록을 여는 중 문제가 발생했습니다.");
                  }
                });
            }
          }

          setSelectedId(nextSelectedId);
          setSelectedLineageSummary(nextSelectedLineage);
          setSelectedSession(nextSelectedSession);

          if (!preserveMessage) {
            setMessage(
              messageOnSuccess ??
                buildHistoryRefreshMessage(pageResult.totalCount),
            );
          }
        })
        .catch((error: unknown) => {
          if (
            !active ||
            isAbortError(error) ||
            error instanceof SearchSupersededError
          ) {
            // 취소·형상 변경으로 중단된 검색은 조용히 버린다.
            return;
          }
          setMessage(
            error instanceof Error
              ? error.message
              : "기록 목록을 읽지 못했습니다.",
          );
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      active = false;
      clearTimeout(timer);
      if (!deepLinkResolvedRef.current) {
        deepLinkConsumedRef.current = false;
      }
    };
  }, [
    reloadKey,
    sessionPage,
    showStarredOnly,
    searchModeActive,
    globalSearchQuery,
    tagFilter,
    categoryFilter,
    showHighlightedOnly,
    deepLinkTarget,
  ]);

  const handleDelete = async (): Promise<void> => {
    if (!selectedLineageId || !selectedSession) {
      return;
    }
    if (!(await confirmDeleteSession(selectedSession))) {
      setMessage("기록 삭제를 취소했습니다.");
      return;
    }

    try {
      await deleteSessionLineage(selectedLineageId);
      requestRefresh("선택한 기록을 삭제했습니다.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "기록 삭제에 실패했습니다.",
      );
    }
  };

  const deleteLineageIds = async (
    lineageIds: string[],
  ): Promise<{
    deletedCount: number;
    failedCount: number;
  }> => {
    const results = await Promise.allSettled(
      lineageIds.map((lineageId) => deleteSessionLineage(lineageId)),
    );
    return results.reduce(
      (summary, result) => ({
        deletedCount:
          summary.deletedCount + (result.status === "fulfilled" ? 1 : 0),
        failedCount:
          summary.failedCount + (result.status === "rejected" ? 1 : 0),
      }),
      {
        deletedCount: 0,
        failedCount: 0,
      },
    );
  };

  const handleDeleteChecked = async (): Promise<void> => {
    if (!checkedIds.length) {
      return;
    }

    const targetLineages = pageLineages.filter((lineage) =>
      checkedIds.includes(lineage.lineageId),
    );
    if (!targetLineages.length) {
      setCheckedIds([]);
      requestRefresh(undefined, { preserveMessage: true });
      return;
    }

    if (
      !(await confirmDeleteSessions(
        targetLineages.map((lineage) => lineage.representativeSession),
        "선택한 회의",
      ))
    ) {
      setMessage("선택 삭제를 취소했습니다.");
      return;
    }

    try {
      const result = await deleteLineageIds(
        targetLineages.map((lineage) => lineage.lineageId),
      );
      setCheckedIds([]);
      requestRefresh(
        buildSelectedDeleteMessage(
          targetLineages.length,
          result.deletedCount,
          result.failedCount,
        ),
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "선택 삭제에 실패했습니다.",
      );
    }
  };

  const handleToggleChecked = (sessionId: string): void => {
    setCheckedIds((current) => toggleSelectedSessionId(current, sessionId));
  };

  const handleToggleCheckAll = (): void => {
    setCheckedIds((current) =>
      currentPageSessionsChecked
        ? current.filter(
            (id) => !pageLineages.some((lineage) => lineage.lineageId === id),
          )
        : [
            ...new Set([
              ...current,
              ...selectAllSessionIds(
                pageLineages.map((lineage) => ({ id: lineage.lineageId })),
              ),
            ]),
          ],
    );
  };

  const handleToggleFavorite = async (
    lineage: SessionLineageSummary,
  ): Promise<void> => {
    try {
      await updateSessionLineageMetadata(lineage.lineageId, {
        starred: !lineage.starred,
        pinnedAt: lineage.starred ? null : new Date().toISOString(),
      });
      requestRefresh(
        lineage.starred
          ? "즐겨찾기를 해제했습니다."
          : "즐겨찾기에 추가했습니다.",
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "즐겨찾기 저장에 실패했습니다.",
      );
    }
  };

  return {
    pageLineages,
    totalSessionCount,
    selectedSession,
    setSelectedSession,
    selectedLineageSummary,
    selectedLineageId,
    selectedId,
    setSelectedId,
    setSelectedLineageSummary,
    checkedIds,
    setCheckedIds,
    checkedIdSet,
    sessionPage,
    setSessionPage,
    pageCount,
    currentPageSessionsChecked,
    message,
    setMessage,
    globalSearchQuery,
    setGlobalSearchQuery,
    tagFilter,
    setTagFilter,
    categoryFilter,
    setCategoryFilter,
    showHighlightedOnly,
    setShowHighlightedOnly,
    showStarredOnly,
    setShowStarredOnly,
    busyAction,
    actionButtonsDisabled,
    searchModeActive,
    searchHits,
    runBusyHistoryAction,
    requestRefresh,
    handleDelete,
    handleDeleteChecked,
    handleToggleChecked,
    handleToggleCheckAll,
    handleToggleFavorite,
  };
}
