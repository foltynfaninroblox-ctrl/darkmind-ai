"use strict";

const { Readable } = require("node:stream");

module.exports = async function handler(req, res) {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(204).end();
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed." });
  }

  try {
    const upstream = await fetch("https://darkmind-ai-api.foltynfaninroblox.workers.dev/", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "text/event-stream"
      },
      body: JSON.stringify(req.body || {}),
      signal: AbortSignal.timeout(110000)
    });

    res.statusCode = upstream.status;
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");

    if (!upstream.body) return res.end();
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (error) {
    if (!res.headersSent) {
      res.status(502).json({
        error: error?.name === "TimeoutError"
          ? "The AI server timed out. Please try again."
          : "The AI server could not be reached. Please try again."
      });
    } else {
      res.end();
    }
  }
};

module.exports.config = { maxDuration: 120 };
