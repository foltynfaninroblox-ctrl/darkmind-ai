"use strict";

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
    return res.status(204).end();
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed." });
  }

  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const hasMessage = typeof body.message === "string" && body.message.trim();
    const hasAttachments = Array.isArray(body.attachments) && body.attachments.length > 0;
    if (!hasMessage && !hasAttachments) {
      return res.status(400).json({ error: "Please enter a message or attach a file." });
    }

    const upstream = await fetch("https://darkmind-ai-api.foltynfaninroblox.workers.dev/", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "text/event-stream"
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(105000),
      cache: "no-store"
    });

    // Preserve useful provider errors as JSON instead of returning a generic 500.
    if (!upstream.ok) {
      const raw = await upstream.text().catch(() => "");
      let detail = raw;
      try {
        const parsed = raw ? JSON.parse(raw) : {};
        detail = parsed.error?.message || parsed.error || parsed.message || raw;
      } catch {}
      const status = upstream.status >= 500 ? 502 : upstream.status;
      console.error("DarkMind upstream error", {
        status: upstream.status,
        detail: String(detail).slice(0, 1000)
      });
      return res.status(status).json({
        error: String(detail || "The AI service is temporarily unavailable.").slice(0, 1000),
        upstreamStatus: upstream.status
      });
    }

    if (!upstream.body) {
      console.error("DarkMind upstream returned no response body.");
      return res.status(502).json({ error: "The AI service returned an empty response stream." });
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("Access-Control-Allow-Origin", "*");

    const reader = upstream.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.length) {
          if (!res.write(Buffer.from(value))) {
            await new Promise((resolve, reject) => {
              res.once("drain", resolve);
              res.once("error", reject);
            });
          }
        }
      }
      return res.end();
    } finally {
      reader.releaseLock();
    }
  } catch (error) {
    const timedOut = error && (error.name === "TimeoutError" || error.name === "AbortError");
    console.error("DarkMind API route failed:", error && (error.stack || error.message || error));
    if (res.headersSent) return res.end();
    return res.status(timedOut ? 504 : 502).json({
      error: timedOut
        ? "The AI server timed out. Please try again."
        : "The AI server could not be reached. Please try again."
    });
  }
};

module.exports.config = { api: { bodyParser: { sizeLimit: "8mb" } }, maxDuration: 120 };
