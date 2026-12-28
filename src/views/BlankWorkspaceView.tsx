import type { WorkbenchViewDef } from "../config/workbenchConfig.ts";

type BlankWorkspaceViewProps = {
  view: WorkbenchViewDef;
};

export function BlankWorkspaceView({ view }: BlankWorkspaceViewProps) {
  return (
    <div className="dot-grid-stage flex h-full w-full items-center justify-center p-8">
      <div
        className="w-full max-w-md rounded-2xl border px-7 py-6 text-center"
        style={{
          backgroundColor: "var(--bg-panel)",
          borderColor: "var(--border-subtle)",
          boxShadow: "var(--shadow-sm)",
        }}
      >
        <div
          className="mx-auto mb-3 inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium"
          style={{
            backgroundColor: "var(--accent-soft)",
            borderColor: "var(--accent-border)",
            color: "var(--accent-text-active)",
          }}
        >
          {view.shortcut ? `快捷键 ${view.shortcut}` : view.id}
        </div>
        <h2
          className="text-[16px] font-semibold"
          style={{ color: "var(--text-primary)" }}
        >
          {view.label}
        </h2>
        <p
          className="mt-2 text-[12.5px] leading-relaxed"
          style={{ color: "var(--text-secondary)" }}
        >
          {view.description ??
            "这是一个干净的工作区占位视图，可以直接替换为你自己的业务组件。"}
        </p>
        <div
          className="mt-4 rounded-lg border px-3 py-2 font-mono text-[11px]"
          style={{
            backgroundColor: "var(--bg-panel-subtle)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-muted)",
          }}
        >
          src/config/workbenchConfig.ts · src/App.tsx
        </div>
      </div>
    </div>
  );
}
