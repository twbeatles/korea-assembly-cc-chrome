import type { LivePanelRow } from "../../../core/live-capture";
import {
  applyLiveRowSpeakerPresentation,
  createInPagePanelElements,
  createLiveRowCard,
} from "../dom/builders";
import { UI_TEXT } from "../../../shared/ui-labels";
import {
  formatCaptureMode,
  formatRowTime,
  formatElapsedTime,
} from "../formatters";
import { isScrollNearBottom, scrollToBottom } from "../scroll";
import {
  applyPanelHostCommandDetail,
  applyPanelHostStateMirror,
  isPanelHostCommandEnabled,
} from "../panel-host-command";
import {
  IN_PAGE_PANEL_HOST_ID,
  PANEL_HOST_COMMAND_EVENT,
  type InPagePanelActions,
  type InPagePanelController,
  type InPagePanelState,
} from "../types";

function buildPreviewSignature(previewText: string): string {
  return previewText;
}

function buildLiveRowsSignature(
  rows: LivePanelRow[],
  showSpeakerHighlight: boolean,
): string {
  return `${showSpeakerHighlight ? "1" : "0"}|${rows
    .map(
      (row) =>
        `${row.key}|${row.text}|${row.updatedAt}|${row.speakerChannel}|${row.speakerColor}`,
    )
    .join("||")}`;
}

function getEmptyListText(status: InPagePanelState["status"]): string {
  switch (status) {
    case "running":
      return "자막을 기다리고 있습니다. 발언이 시작되면 여기에 쌓입니다.";
    case "stopped":
      return "수집한 자막이 없습니다. '수집 시작'을 누르면 다시 모읍니다.";
    default:
      return "'수집 시작'을 누르면 자막이 여기에 쌓입니다.";
  }
}

export function createInPagePanel(
  actions: InPagePanelActions,
): InPagePanelController {
  const existingHost = document.getElementById(IN_PAGE_PANEL_HOST_ID);
  existingHost?.remove();

  // 사용자가 직접 위로 올렸을 때만 따라가기를 멈춘다. 창 크기나 안내 줄 때문에
  // 목록 높이가 바뀐 경우까지 '바닥에서 벗어남'으로 보면 따라가기가 조용히 풀린다.
  let followingLatest = true;
  let latestState: InPagePanelState | null = null;
  let lastFocused: HTMLElement | null = null;
  let syncLiveRowJumpButton: (hasRows?: boolean) => void = () => undefined;
  const {
    host,
    wrapper,
    collapsedTab,
    collapseButton,
    meetingName,
    statusBadge,
    modeBadge,
    liveRowCount,
    liveRowList,
    liveRowEmpty,
    liveRowJumpButton,
    previewSection,
    previewBox,
    previewToggle,
    previewScroll,
    statSubtitlesValue,
    statCharsValue,
    statElapsedValue,
    statSaved,
    statSavedValue,
    startCaptureButton,
    stopCaptureButton,
    saveButton,
    copyRecentButton,
    txtExportButton,
    clearButton,
    highlightLatestButton,
    rolloverButton,
    openLastStoppedHistoryButton,
    exportButtons,
    speakerHighlightToggle,
    exportSpeakerToggle,
    narrowToggle,
    notice,
  } = createInPagePanelElements(actions, (container) => {
    followingLatest = true;
    scrollToBottom(container);
    syncLiveRowJumpButton();
  });

  (document.body || document.documentElement).appendChild(host);
  host.dataset.assemblyPanel = "1";

  const emptyPreviewText = "자막이 잡히면 이곳에 실시간으로 표시됩니다.";
  const liveRowNodes = new Map<string, HTMLElement>();
  let renderedNotice = "";
  let renderedShowNotice: boolean | null = null;
  let renderedCollapsed = false;
  let renderedPreviewCollapsed: boolean | null = null;
  let renderedPreviewSignature = "";
  let renderedLiveRowsSignature = "";

  const clickPanelButtonByLabel = (label: string): boolean => {
    const buttons = Array.from(wrapper.querySelectorAll("button"));
    const button = buttons.find((candidate) => {
      const style = window.getComputedStyle(candidate);
      return (
        Boolean(candidate.textContent?.includes(label)) &&
        !candidate.disabled &&
        !candidate.hidden &&
        style.display !== "none" &&
        style.visibility !== "hidden"
      );
    });
    if (!button) {
      return false;
    }
    button.click();
    return true;
  };

  const handleHostCommand = (event: Event): void => {
    if (!isPanelHostCommandEnabled(host)) {
      return;
    }
    applyPanelHostCommandDetail(
      (event as CustomEvent).detail,
      actions,
      clickPanelButtonByLabel,
    );
  };
  host.addEventListener(PANEL_HOST_COMMAND_EVENT, handleHostCommand);

  syncLiveRowJumpButton = (hasRows = liveRowNodes.size > 0): void => {
    const shouldShow = hasRows && !isScrollNearBottom(liveRowList);
    liveRowJumpButton.hidden = !shouldShow;
    liveRowJumpButton.setAttribute("aria-hidden", String(!shouldShow));
  };

  liveRowList.addEventListener("scroll", () => {
    if (!renderedCollapsed) {
      followingLatest = isScrollNearBottom(liveRowList);
    }
    syncLiveRowJumpButton();
  });

  const resizeObserver =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          if (
            followingLatest &&
            latestState?.autoScroll &&
            !latestState.collapsed
          ) {
            scrollToBottom(liveRowList);
          }
          syncLiveRowJumpButton();
        });
  resizeObserver?.observe(liveRowList);

  // 패널에서 누른 키가 중계 페이지의 플레이어 단축키로 전달되지 않게 한다.
  (["keydown", "keyup", "keypress"] as const).forEach((type) => {
    wrapper.addEventListener(type, (event) => event.stopPropagation());
  });

  // closed shadow 밖에서는 host 까지만 보이므로, 확인 창이 host 로 포커스를
  // 돌려주면 마지막으로 쓰던 패널 버튼으로 이어 준다.
  wrapper.addEventListener("focusin", (event) => {
    if (event.target instanceof HTMLElement) {
      lastFocused = event.target;
    }
  });
  host.focus = (options?: FocusOptions) => lastFocused?.focus(options);

  const renderElapsed = (state: InPagePanelState): void => {
    const nextElapsed = formatElapsedTime(
      state.startedAt,
      state.status,
      state.endedAt,
    );
    if (statElapsedValue.textContent !== nextElapsed) {
      statElapsedValue.textContent = nextElapsed;
    }
  };
  const elapsedTimer = window.setInterval(() => {
    if (
      latestState?.status === "running" &&
      !latestState.collapsed &&
      document.visibilityState !== "hidden"
    ) {
      renderElapsed(latestState);
    }
  }, 1000);

  return {
    update(nextState) {
      latestState = nextState;

      host.style.display = nextState.visible ? "block" : "none";

      if (renderedCollapsed !== nextState.collapsed) {
        const panelHadFocus = Boolean(
          (wrapper.getRootNode() as ShadowRoot).activeElement,
        );
        wrapper.classList.toggle("collapsed", nextState.collapsed);
        renderedCollapsed = nextState.collapsed;
        if (panelHadFocus) {
          (nextState.collapsed ? collapsedTab : collapseButton).focus();
        }
        if (!nextState.collapsed && nextState.autoScroll && followingLatest) {
          scrollToBottom(liveRowList);
        }
      }

      if (renderedPreviewCollapsed !== nextState.previewCollapsed) {
        previewSection.classList.toggle(
          "collapsed",
          nextState.previewCollapsed,
        );
        previewBox.setAttribute(
          "aria-hidden",
          String(nextState.previewCollapsed),
        );
        previewToggle.textContent = nextState.previewCollapsed
          ? "실시간 내용 펼치기"
          : "실시간 내용 접기";
        previewToggle.setAttribute(
          "aria-expanded",
          String(!nextState.previewCollapsed),
        );
        renderedPreviewCollapsed = nextState.previewCollapsed;
      }

      statusBadge.textContent = nextState.statusLabel;
      statusBadge.className = `status-badge ${nextState.status}`;
      collapsedTab.dataset.status = nextState.status;
      collapsedTab.setAttribute(
        "aria-label",
        `${UI_TEXT.expand}, ${nextState.statusLabel}`,
      );

      const showMeetingName = nextState.committeeName !== UI_TEXT.appName;
      meetingName.hidden = !showMeetingName;
      meetingName.textContent = showMeetingName ? nextState.committeeName : "";
      meetingName.title = meetingName.textContent;
      modeBadge.textContent = formatCaptureMode(nextState.captureMode);
      // structured 는 섹션 제목과 같은 문구라 숨기고, 다른 수집 방식일 때만 드러낸다.
      modeBadge.hidden = nextState.captureMode === "structured";
      // 전체 줄 수는 아래 요약 줄에 있으므로, 일부만 보일 때만 따로 알린다.
      const showsPartialRows =
        nextState.liveRows.length > 0 &&
        nextState.liveRows.length < nextState.subtitleCount;
      liveRowCount.hidden = !showsPartialRows;
      liveRowCount.textContent = `최근 ${nextState.liveRows.length}줄 표시`;
      copyRecentButton.textContent = `최근 ${nextState.recentCopyLineCount}줄 복사`;

      if (speakerHighlightToggle.checked !== nextState.showSpeakerHighlight) {
        speakerHighlightToggle.checked = nextState.showSpeakerHighlight;
      }
      if (exportSpeakerToggle.checked !== nextState.exportSpeakerEnabled) {
        exportSpeakerToggle.checked = nextState.exportSpeakerEnabled;
      }
      if (narrowToggle.checked !== nextState.narrow) {
        narrowToggle.checked = nextState.narrow;
      }
      wrapper.classList.toggle("narrow", nextState.narrow);

      statSubtitlesValue.textContent = `${nextState.subtitleCount.toLocaleString("ko-KR")}줄`;
      statCharsValue.textContent = `${nextState.charCount.toLocaleString("ko-KR")}자`;
      renderElapsed(nextState);
      statSaved.hidden = !nextState.lastPersistedAt;
      statSavedValue.textContent = formatRowTime(nextState.lastPersistedAt);
      liveRowEmpty.textContent = getEmptyListText(nextState.status);

      const nextPreviewText =
        nextState.livePreviewText.trim() ||
        nextState.previewText.trim() ||
        emptyPreviewText;
      const nextPreviewSignature = buildPreviewSignature(nextPreviewText);
      const previewChanged = renderedPreviewSignature !== nextPreviewSignature;
      if (previewChanged) {
        previewScroll.textContent = nextPreviewText;
        renderedPreviewSignature = nextPreviewSignature;
      }
      applyPanelHostStateMirror(host, {
        status: nextState.status,
        statusLabel: nextState.statusLabel,
        notice: nextState.notice || "",
        subtitleCount: nextState.subtitleCount,
        captureMode: nextState.captureMode,
        collapsed: nextState.collapsed,
        previewText: nextPreviewText,
        liveText: nextState.liveRows.at(-1)?.text || "",
      });

      const nextLiveRowsSignature = buildLiveRowsSignature(
        nextState.liveRows,
        nextState.showSpeakerHighlight,
      );
      const liveRowsChanged =
        renderedLiveRowsSignature !== nextLiveRowsSignature;
      if (liveRowsChanged) {
        if (!nextState.liveRows.length) {
          liveRowNodes.forEach((node) => node.remove());
          liveRowNodes.clear();
          liveRowList.replaceChildren(liveRowEmpty);
        } else {
          if (liveRowEmpty.parentElement === liveRowList) {
            liveRowEmpty.remove();
          }

          const nextKeys = new Set(nextState.liveRows.map((row) => row.key));
          [...liveRowNodes].forEach(([key, node]) => {
            if (!nextKeys.has(key)) {
              node.remove();
              liveRowNodes.delete(key);
            }
          });

          nextState.liveRows.forEach((row, index) => {
            let node = liveRowNodes.get(row.key);
            if (!node) {
              node = createLiveRowCard(row, nextState.showSpeakerHighlight);
              liveRowNodes.set(row.key, node);
            }

            const timeNode = node.querySelector("time");
            const textNode = node.querySelector("p");
            const nextTime = formatRowTime(row.updatedAt);
            if (timeNode && timeNode.textContent !== nextTime) {
              timeNode.textContent = nextTime;
            }
            if (textNode && textNode.textContent !== row.text) {
              textNode.textContent = row.text;
            }
            applyLiveRowSpeakerPresentation(
              node,
              row,
              nextState.showSpeakerHighlight,
            );

            // 이미 제자리에 있는 행은 다시 붙이지 않는다. 다시 붙이면 드래그한
            // 글자 선택이 풀리고 role="log" 가 같은 자막을 또 읽을 수 있다.
            const current = liveRowList.children.item(index);
            if (current !== node) {
              liveRowList.insertBefore(node, current);
            }
          });
        }
        renderedLiveRowsSignature = nextLiveRowsSignature;
      }

      const nextNotice = nextState.notice;
      if (renderedNotice !== nextNotice) {
        notice.textContent = nextNotice;
        notice.dataset.message = nextNotice;
        notice.title = nextNotice;
        renderedNotice = nextNotice;
      }

      const nextShowNotice = nextState.showNotice;
      if (renderedShowNotice !== nextShowNotice) {
        notice.hidden = !nextShowNotice;
        notice.setAttribute("aria-hidden", String(!nextShowNotice));
        renderedShowNotice = nextShowNotice;
      }

      clearButton.disabled = !nextState.canClearSession;
      openLastStoppedHistoryButton.disabled =
        !nextState.canOpenLastStoppedHistory;
      openLastStoppedHistoryButton.hidden =
        !nextState.canOpenLastStoppedHistory;
      startCaptureButton.hidden = nextState.status === "running";
      startCaptureButton.disabled = nextState.status === "running";
      stopCaptureButton.hidden = nextState.status !== "running";
      stopCaptureButton.disabled = nextState.status !== "running";
      saveButton.disabled = !nextState.hasPersistableContent;
      highlightLatestButton.disabled = !nextState.canHighlightLatestEntry;
      rolloverButton.disabled =
        nextState.status !== "running" || !nextState.hasPersistableContent;
      copyRecentButton.disabled = !nextState.hasPersistableContent;
      txtExportButton.disabled = !nextState.hasPersistableContent;
      exportButtons.forEach((button) => {
        button.disabled = !nextState.hasPersistableContent;
      });

      if (!nextState.collapsed && nextState.autoScroll) {
        if (previewChanged && !nextState.previewCollapsed) {
          previewScroll.scrollTop = previewScroll.scrollHeight;
        }
        if (liveRowsChanged && followingLatest) {
          scrollToBottom(liveRowList);
        }
      }

      syncLiveRowJumpButton(nextState.liveRows.length > 0);
    },
    destroy() {
      window.clearInterval(elapsedTimer);
      resizeObserver?.disconnect();
      host.removeEventListener(PANEL_HOST_COMMAND_EVENT, handleHostCommand);
      host.remove();
    },
  };
}
