/**
 * 파괴적 동작용 accessible alertdialog.
 * History·in-page 패널이 같이 쓴다. Vitest 는 window.confirm 스파이 호환.
 */

export interface ConfirmDestructiveOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

function isTestEnvironment(): boolean {
  try {
    return Boolean(
      (
        import.meta as ImportMeta & {
          env?: { MODE?: string; VITEST?: boolean };
        }
      ).env?.VITEST ||
      (import.meta as ImportMeta & { env?: { MODE?: string } }).env?.MODE ===
        "test",
    );
  } catch {
    return false;
  }
}

const DIALOG_STYLE = `
:host {
  all: initial;
}
.assembly-confirm-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483646;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(15, 42, 74, 0.45);
  overscroll-behavior: contain;
}
.assembly-confirm-dialog {
  width: min(420px, 100%);
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 24px 64px rgba(15, 42, 74, 0.28);
  padding: 20px 22px 16px;
  color: #10263c;
  font-family: "Noto Sans KR", "Pretendard", "Malgun Gothic", sans-serif;
  font-size: 14px;
  word-break: keep-all;
  overscroll-behavior: contain;
}
.assembly-confirm-title {
  margin: 0 0 10px;
  font-size: 16px;
}
.assembly-confirm-message {
  margin: 0 0 18px;
  white-space: pre-wrap;
  line-height: 1.5;
  color: #18344f;
  font-size: 14px;
}
.assembly-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.assembly-confirm-actions button {
  border: 0;
  border-radius: 8px;
  padding: 8px 14px;
  font: inherit;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}
.assembly-confirm-actions button:focus-visible {
  outline: 2px solid #2f7fd1;
  outline-offset: 2px;
}
.assembly-confirm-actions .secondary {
  background: #dfe8f4;
  color: #18344f;
}
.assembly-confirm-actions .secondary:hover {
  background: #c6d4e6;
}
.assembly-confirm-actions .primary {
  background: #9b211b;
  color: #fff;
}
.assembly-confirm-actions .primary:hover {
  background: #7e1712;
}
`;

/** 확장 자체 페이지에서만 쓴다. 중계 페이지는 밝은 화면이라 라이트로 둔다. */
const DIALOG_DARK_STYLE = `
@media (prefers-color-scheme: dark) {
  .assembly-confirm-dialog {
    background: #152a42;
    color: #e8eef5;
  }
  .assembly-confirm-message {
    color: #cfdae6;
  }
  .assembly-confirm-actions .secondary {
    background: #24405c;
    color: #e8eef5;
  }
  .assembly-confirm-actions .secondary:hover {
    background: #31536f;
  }
}
`;

function showAccessibleConfirmDialog(
  message: string,
  options: ConfirmDestructiveOptions = {},
): Promise<boolean> {
  const title = options.title ?? "확인";
  const confirmLabel = options.confirmLabel ?? "확인";
  const cancelLabel = options.cancelLabel ?? "취소";

  return new Promise((resolve) => {
    const previousActive = document.activeElement as HTMLElement | null;
    // 중계 페이지의 전역 CSS(h2, p, button 등)가 확인 창에 섞이지 않게 격리한다.
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    const overlay = document.createElement("div");
    overlay.className = "assembly-confirm-overlay";
    overlay.setAttribute("role", "presentation");

    const style = document.createElement("style");
    style.textContent =
      window.location.protocol === "chrome-extension:"
        ? DIALOG_STYLE + DIALOG_DARK_STYLE
        : DIALOG_STYLE;

    const dialog = document.createElement("div");
    dialog.className = "assembly-confirm-dialog";
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "assembly-confirm-title");
    dialog.setAttribute("aria-describedby", "assembly-confirm-message");

    const heading = document.createElement("h2");
    heading.id = "assembly-confirm-title";
    heading.className = "assembly-confirm-title";
    heading.textContent = title;

    const body = document.createElement("p");
    body.id = "assembly-confirm-message";
    body.className = "assembly-confirm-message";
    body.textContent = message;

    const actions = document.createElement("div");
    actions.className = "assembly-confirm-actions";

    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "secondary";
    cancelButton.textContent = cancelLabel;

    const confirmButton = document.createElement("button");
    confirmButton.type = "button";
    confirmButton.className = "primary";
    confirmButton.textContent = confirmLabel;

    const cleanup = (result: boolean): void => {
      document.removeEventListener("keydown", onKeyDown, true);
      host.remove();
      previousActive?.focus?.();
      resolve(result);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      // 확인 창이 떠 있는 동안 페이지 단축키가 반응하지 않게 한다.
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        cleanup(false);
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const focusable = [cancelButton, confirmButton];
      const currentIndex = focusable.indexOf(
        root.activeElement as HTMLButtonElement,
      );
      if (event.shiftKey) {
        const next =
          currentIndex <= 0
            ? focusable[focusable.length - 1]
            : focusable[currentIndex - 1];
        event.preventDefault();
        next?.focus();
        return;
      }
      const next =
        currentIndex >= focusable.length - 1
          ? focusable[0]
          : focusable[currentIndex + 1];
      event.preventDefault();
      next?.focus();
    };

    cancelButton.addEventListener("click", () => cleanup(false));
    confirmButton.addEventListener("click", () => cleanup(true));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) {
        cleanup(false);
      }
    });

    actions.append(cancelButton, confirmButton);
    dialog.append(heading, body, actions);
    overlay.append(dialog);
    root.append(style, overlay);
    document.body.append(host);
    document.addEventListener("keydown", onKeyDown, true);
    // 파괴적 확인이므로 초기 포커스는 안전 동작(취소)에 둔다.
    cancelButton.focus();
  });
}

export async function confirmDestructiveAction(
  message: string,
  options: ConfirmDestructiveOptions = {},
): Promise<boolean> {
  if (typeof window === "undefined") {
    return true;
  }

  if (isTestEnvironment()) {
    if (typeof window.confirm === "function") {
      return window.confirm(message);
    }
    return true;
  }

  if (!document.body) {
    if (typeof window.confirm === "function") {
      return window.confirm(message);
    }
    return true;
  }

  return showAccessibleConfirmDialog(message, options);
}
