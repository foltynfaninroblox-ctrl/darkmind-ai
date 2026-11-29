"use strict";

module.exports = async function handler(req, res) {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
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
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("Connection", "keep-alive");

    if (!upstream.body) return res.end();

    // Forward the Web ReadableStream directly. Avoid Readable.fromWeb(), which
    // can fail on older or mismatched Node runtimes and turn chat requests into 500s.
    const reader = upstream.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.length) {
          if (!res.write(Buffer.from(value))) {
            await new Promise(resolve => res.once("drain", resolve));
          }
        }
      }
      res.end();
    } finally {
      reader.releaseLock();
    }
  } catch (error) {
    if (!res.headersSent) {
      const timedOut = error && (error.name === "TimeoutError" || error.name === "AbortError");
      return res.status(timedOut ? 504 : 502).json({
        error: timedOut
          ? "The AI server timed out. Please try again."
          : "The AI server could not be reached. Please try again."
      });
    }
    res.end();
  }
};

module.exports.config = { maxDuration: 120 };
