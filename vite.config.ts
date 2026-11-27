import { execSync } from "node:child_process";
import fs from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function readAppMetadata(): { version: string; gitSha: string } {
  const pkg = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
    version?: string;
  };
  let gitSha = "local";
  try {
    gitSha = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    gitSha = "local";
  }
  return { version: pkg.version ?? "1.3.0", gitSha };
}

const meta = readAppMetadata();

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(meta.version),
    __GIT_SHA__: JSON.stringify(meta.gitSha),
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
