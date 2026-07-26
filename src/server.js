import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  dashboardHome,
  DEFAULT_PORT,
  DEFAULT_STALE_MINUTES,
} from "./config.js";
import { loadDashboardState } from "./model.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const STATIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
]);

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(body));
}

export function createDashboardServer({
  home = dashboardHome(),
  staleMinutes = DEFAULT_STALE_MINUTES,
  publicDir = PUBLIC_DIR,
} = {}) {
  return http.createServer(async (request, response) => {
    try {
      if (request.method !== "GET") {
        sendJson(response, 405, { error: "method_not_allowed" });
        return;
      }

      const url = new URL(request.url, "http://127.0.0.1");
      if (url.pathname === "/api/health") {
        sendJson(response, 200, {
          status: "ok",
          service: "vibe-status",
          pid: process.pid,
        });
        return;
      }
      if (url.pathname === "/api/state") {
        const state = await loadDashboardState({ home, staleMinutes });
        sendJson(response, 200, state);
        return;
      }

      const staticFile = STATIC_FILES.get(url.pathname);
      if (!staticFile) {
        sendJson(response, 404, { error: "not_found" });
        return;
      }
      const [fileName, contentType] = staticFile;
      const body = await fs.readFile(path.join(publicDir, fileName));
      response.writeHead(200, {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
      });
      response.end(body);
    } catch (error) {
      sendJson(response, 500, { error: "internal_error", message: error.message });
    }
  });
}

export async function startDashboardServer({
  home = dashboardHome(),
  port = DEFAULT_PORT,
  host = "127.0.0.1",
  staleMinutes = DEFAULT_STALE_MINUTES,
} = {}) {
  const server = createDashboardServer({ home, staleMinutes });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  return server;
}
