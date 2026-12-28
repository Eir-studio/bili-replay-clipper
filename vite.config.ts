import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function hotVersionStampPlugin(): Plugin {
  return {
    name: "workbench-hot-version-stamp",
    apply: "build",
    closeBundle() {
      const distDir = path.resolve(process.cwd(), "dist");
      if (!fs.existsSync(distDir)) return;
      const builtAt = new Date().toISOString();
      const buildId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const payload = JSON.stringify(
        {
          buildId,
          builtAt,
          version: "1.0.0",
        },
        null,
        2,
      );
      const target = path.join(distDir, ".hot-version.json");
      const tmp = path.join(distDir, `.hot-version.${process.pid}.tmp`);
      fs.writeFileSync(tmp, payload, "utf-8");
      fs.renameSync(tmp, target);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), hotVersionStampPlugin()],
  clearScreen: false,
  server: {
    port: 1433,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
