import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, RefreshCw, Smartphone, X } from "lucide-react";
import { biliQrGenerate, biliQrPoll, isTauriRuntime } from "../io/tauriApi.ts";
import { useAppStore } from "../store/useAppStore.ts";
import { useWorkbenchStore } from "../store/useWorkbenchStore.ts";

export function QrLoginModal() {
  const open = useAppStore((s) => s.qrModalOpen);
  const setOpen = useAppStore((s) => s.setQrModalOpen);
  const setAuth = useAppStore((s) => s.setAuth);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const [qrImage, setQrImage] = useState<string>("");
  const [status, setStatus] = useState<
    "loading" | "waiting" | "scanned" | "confirmed" | "expired" | "error"
  >("loading");
  const [message, setMessage] = useState("正在获取 B站登录二维码…");
  const pollTimerRef = useRef<number | null>(null);
  const activeKeyRef = useRef<string>("");

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadQrCode = useCallback(async () => {
    stopPolling();
    if (!isTauriRuntime()) {
      setStatus("error");
      setMessage("浏览器预览模式下无法调用 B站扫码接口，请在桌面端使用");
      return;
    }
    setStatus("loading");
    setQrImage("");
    setMessage("正在获取 B站登录二维码…");

    try {
      const res = await biliQrGenerate();
      activeKeyRef.current = res.qrcodeKey;
      setQrImage(res.svgDataUri);
      setStatus("waiting");
      setMessage("请打开哔哩哔哩 App 扫一扫登录");

      pollTimerRef.current = window.setInterval(async () => {
        if (!activeKeyRef.current) return;
        try {
          const poll = await biliQrPoll(activeKeyRef.current);
          if (poll.status === "waiting") {
            setStatus("waiting");
            setMessage(poll.message);
          } else if (poll.status === "scanned") {
            setStatus("scanned");
            setMessage(poll.message);
          } else if (poll.status === "expired") {
            stopPolling();
            setStatus("expired");
            setMessage(poll.message);
          } else if (poll.status === "confirmed") {
            stopPolling();
            setStatus("confirmed");
            setMessage(poll.message);
            if (poll.auth) {
              setAuth(poll.auth);
              showToast(`B站已登录：${poll.auth.uname}`, "success");
            }
            window.setTimeout(() => {
              setOpen(false);
            }, 900);
          } else {
            stopPolling();
            setStatus("error");
            setMessage(poll.message);
          }
        } catch (err) {
          stopPolling();
          setStatus("error");
          setMessage(String(err));
        }
      }, 1500);
    } catch (err) {
      setStatus("error");
      setMessage(String(err));
    }
  }, [setAuth, setOpen, showToast, stopPolling]);

  useEffect(() => {
    if (open) {
      void loadQrCode();
    } else {
      stopPolling();
      activeKeyRef.current = "";
    }
    return () => stopPolling();
  }, [open, loadQrCode, stopPolling]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-[360px] rounded-2xl border p-6"
        style={{
          backgroundColor: "var(--bg-panel-elevated)",
          borderColor: "var(--border-strong)",
          boxShadow: "var(--shadow-lg)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3
              className="text-[15px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              B站扫码登录
            </h3>
            <p className="mt-0.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
              登录后可拉取完整投稿并下载高清录播
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="wb-btn-ghost flex h-7 w-7 items-center justify-center rounded-md"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Always-white QR wrapper so dark mode remains scannable */}
        <div className="relative mx-auto flex h-[240px] w-[240px] items-center justify-center rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
          {qrImage ? (
            <img
              src={qrImage}
              alt="B站登录二维码"
              className="h-full w-full select-none object-contain"
              draggable={false}
            />
          ) : status === "loading" ? (
            <div className="flex flex-col items-center gap-2 text-slate-500">
              <Loader2 className="h-6 w-6 animate-spin" />
              <span className="text-[12px]">生成中…</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void loadQrCode()}
              className="flex flex-col items-center gap-2 rounded-lg px-4 py-3 text-slate-600 transition hover:bg-slate-100"
            >
              <RefreshCw className="h-6 w-6" />
              <span className="text-[12px] font-medium">重新获取二维码</span>
            </button>
          )}

          {status === "expired" && qrImage && (
            <div className="absolute inset-0 flex flex-col items-center justify-center rounded-xl bg-white/90">
              <button
                type="button"
                onClick={() => void loadQrCode()}
                className="wb-btn wb-btn-primary px-3.5 py-1.5"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                刷新二维码
              </button>
            </div>
          )}

          {status === "confirmed" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-white/95 text-emerald-600">
              <CheckCircle2 className="h-10 w-10" />
              <span className="text-[13px] font-semibold">登录成功</span>
            </div>
          )}
        </div>

        <div
          className="mt-4 flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-[12px]"
          style={{
            backgroundColor:
              status === "scanned"
                ? "var(--accent-soft)"
                : status === "confirmed"
                  ? "var(--success-soft)"
                  : status === "error" || status === "expired"
                    ? "var(--danger-soft)"
                    : "var(--bg-panel-subtle)",
            color:
              status === "scanned"
                ? "var(--accent-text-active)"
                : status === "confirmed"
                  ? "var(--success)"
                  : status === "error" || status === "expired"
                    ? "var(--danger)"
                    : "var(--text-secondary)",
          }}
        >
          {status === "scanned" ? (
            <Smartphone className="h-3.5 w-3.5 shrink-0" />
          ) : status === "confirmed" ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          ) : status === "loading" ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          ) : null}
          <span className="text-center">{message}</span>
        </div>

        <div className="mt-3 flex items-center justify-between text-[11px]" style={{ color: "var(--text-muted)" }}>
          <span>Cookie 仅保存在本机应用目录</span>
          <button
            type="button"
            onClick={() => void loadQrCode()}
            className="inline-flex items-center gap-1 hover:underline"
            style={{ color: "var(--accent-text-active)" }}
          >
            <RefreshCw className="h-3 w-3" />
            手动刷新
          </button>
        </div>
      </div>
    </div>
  );
}
