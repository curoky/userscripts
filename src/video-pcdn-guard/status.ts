import type { GuardStatus } from "./guard.ts";

export function createStatusMenu(
  page: Window,
  label: string,
  status: GuardStatus | undefined,
  {
    inactiveMessage = "已停用",
    observe,
    rtc,
  }: {
    inactiveMessage?: string;
    observe?: (() => string) | undefined;
    rtc?: (() => string) | undefined;
  } = {},
): () => void {
  const { document } = page;
  let current: HTMLDialogElement | undefined;

  return () => {
    if (current?.open && current.isConnected) {
      current.focus();
      return;
    }

    const host = document.createElement("div");
    host.setAttribute("data-video-pcdn-guard-status", "");
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      dialog {
        box-sizing: border-box;
        width: min(32rem, calc(100vw - 2rem));
        max-height: calc(100dvh - 2rem);
        padding: 1.25rem;
        border: 1px solid GrayText;
        border-radius: .75rem;
        color-scheme: light dark;
        background: Canvas;
        color: CanvasText;
        font: 1rem/1.55 system-ui, sans-serif;
      }
      dialog::backdrop { background: rgb(0 0 0 / 45%); }
      h2 { margin: 0 0 .75rem; font-size: 1.2rem; }
      p { margin: .4rem 0; }
      pre { margin: .5rem 0; font: .875rem/1.55 ui-monospace, monospace;
        white-space: pre-wrap; overflow-wrap: anywhere; }
      small { display: block; margin: .75rem 0; }
      form { text-align: end; }
      button { font: inherit; padding: .25rem .85rem; }
    `;
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-labelledby", "title");
    const title = document.createElement("h2");
    title.id = "title";
    title.textContent = `Video PCDN Guard · ${label}`;
    const protection = document.createElement("p");
    protection.textContent = `平台保护：${status ? "已开启" : inactiveMessage}`;
    const mechanisms = document.createElement("p");
    mechanisms.textContent = `已安装的拦截规则：${status?.mechanisms.join("、") || "无"}`;
    const count = document.createElement("p");
    const details = document.createElement("pre");
    const observation = document.createElement("p");
    const observationNote = document.createElement("small");
    observationNote.textContent = observe
      ? "来自浏览器的 HTTP 资源记录，仅供排查；未观察到不代表没有 PCDN。仅列前 5 个疑似域名。"
      : "";
    observationNote.hidden = !observe;
    const upload = document.createElement("p");
    const uploadNote = document.createElement("small");
    uploadNote.hidden = !rtc;
    uploadNote.textContent =
      "只统计采样到的 WebRTC DataChannel 发送字节，不包含 HTTP 或音视频轨道，也不能确认发送的是视频分片。";
    const scope = document.createElement("small");
    scope.textContent =
      "仅统计当前标签页的主文档，不含嵌入框架或 Worker；刷新后重新计数，站内无刷新跳转会保留累计值。";
    const form = document.createElement("form");
    form.method = "dialog";
    const close = document.createElement("button");
    close.textContent = "关闭";
    close.autofocus = true;
    form.append(close);
    dialog.append(
      title,
      protection,
      mechanisms,
      count,
      details,
      observation,
      observationNote,
      upload,
      uploadNote,
      scope,
      form,
    );
    shadow.append(style, dialog);
    document.documentElement.append(host);

    let lastTotal: number | undefined;
    function render() {
      const summary = `PCDN 监测：${observe?.() ?? "本站暂无监测项"}`;
      if (observation.textContent !== summary)
        observation.textContent = summary;
      const uploadSummary = `WebRTC 上传诊断：${rtc?.() ?? "已关闭"}`;
      if (upload.textContent !== uploadSummary)
        upload.textContent = uploadSummary;
      const total = status?.total ?? 0;
      if (total === lastTotal) return;
      lastTotal = total;
      count.textContent =
        total === 0 && status
          ? "累计拦截：0 次，尚未命中规则"
          : `累计拦截：${total} 次`;
      const lines = Array.from(
        status?.hits ?? [],
        ([key, times]) => `${key} × ${times}`,
      );
      if (status?.other) lines.push(`其他命中 × ${status.other}`);
      details.textContent = lines.join("\n");
      details.hidden = lines.length === 0;
    }

    render();
    dialog.showModal();
    current = dialog;
    const timer = page.setInterval(() => {
      if (dialog.open && dialog.isConnected) render();
      else page.clearInterval(timer);
    }, 500);
    dialog.addEventListener(
      "close",
      () => {
        page.clearInterval(timer);
        host.remove();
        if (current === dialog) current = undefined;
      },
      { once: true },
    );
  };
}
