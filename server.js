"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const {
  loadEnvFile,
  getPublicConfig,
  forwardChatRequest,
} = require("./lib/gemini");

// Load local .env into process.env (never overwrites real host env vars)
loadEnvFile(path.join(__dirname, ".env"));

const PORT = Number(process.env.PORT) || 3000;
const INDEX_PATH = path.join(__dirname, "index.html");
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB safety cap

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];

    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        const err = new Error("Request body too large.");
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const err = new Error("Invalid JSON body.");
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = requestUrl.pathname;

  // Serve only explicit safe routes — NEVER expose .env, server.js, lib/, or .git
  if (pathname === "/api/config") {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      sendJson(res, 405, { error: { message: "Method not allowed." } });
      return;
    }
    sendJson(res, 200, getPublicConfig());
    return;
  }

  if (pathname === "/api/chat") {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      sendJson(res, 405, { error: { message: "Method not allowed." } });
      return;
    }
    try {
      const body = await readJsonBody(req);
      const result = await forwardChatRequest(body);
      sendJson(res, result.status, result.data);
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500;
      sendJson(res, status, {
        error: { message: (err && err.message) || "Internal server error." },
      });
    }
    return;
  }

  if (pathname === "/" || pathname === "/index.html") {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }
    fs.readFile(INDEX_PATH, (err, html) => {
      if (err) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Could not load index.html");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      });
      res.end(req.method === "HEAD" ? undefined : html);
    });
    return;
  }

  // Block all other file paths (.env, .git, server.js, etc.)
  sendJson(res, 404, { error: { message: "Not found." } });
});

server.listen(PORT, "127.0.0.1", () => {
  const cfg = getPublicConfig();
  console.log(`NOVA AI running at http://localhost:${PORT}`);
  console.log(`Model: ${cfg.model} | API key configured: ${cfg.configured ? "yes" : "no"}`);
});
