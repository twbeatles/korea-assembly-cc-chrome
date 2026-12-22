/** 반응형(좁은 화면) — PANEL_STYLE 분할 파트. */
export const responsiveStyle = `  @media (max-width: 768px) {
    .host {
      top: 8px;
      right: 8px;
    }

    .panel,
    .narrow .panel {
      width: calc(100vw - 16px);
      height: calc(100vh - 16px);
    }

    .collapsed-tab {
      margin-right: -8px;
    }
  }

  /* 낮은 창(배율 확대·분할 화면)에서는 자막 목록에 높이를 먼저 준다. */
  @media (max-height: 640px) {
    .panel {
      gap: 6px;
      padding: 10px 12px 8px;
    }

    .panel-scroll {
      gap: 6px;
    }

    .hero-card {
      min-height: 180px;
      gap: 4px;
    }

    .live-row-shell {
      min-height: 96px;
    }

    .header {
      padding-bottom: 6px;
    }

    .meeting-name {
      display: none;
    }

    .footer-actions {
      padding-top: 2px;
    }
  }

  @media (forced-colors: active) {
    button,
    .status-badge,
    .notice {
      border: 1px solid;
    }
  }

  @media print {
    .host {
      display: none;
    }
  }`;
