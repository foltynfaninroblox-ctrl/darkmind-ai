"use strict";

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  if (typeof body.message !== "string" || !body.message.trim()) {
    return res.status(400).json({ error: "Please enter a message." });
  }
  if (body.message.length > 12000) {
    return res.status(413).json({ error: "Message is too long." });
  }

  try {
    const upstream = await fetch("https://darkmind-ai-api.foltynfaninroblox.workers.dev/", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "text/event-stream" },
      body: JSON.stringify({
        message: body.message,
        history: Array.isArray(body.history) ? body.history.slice(-10) : []
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(95000)
    });

    if (!upstream.ok) {
      const raw = await upstream.text().catch(() => "");
      let detail = raw;
      try {
        const parsed = raw ? JSON.parse(raw) : {};
        detail = parsed.error?.message || parsed.error || parsed.message || raw;
      } catch {}
      return res.status(upstream.status >= 500 ? 502 : upstream.status)
        .json({ error: String(detail || "The AI service is unavailable.").slice(0, 1000) });
    }

    if (!upstream.body) return res.status(502).json({ error: "The AI service returned no response stream." });

    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");

    const reader = upstream.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value?.length && !res.write(Buffer.from(value))) {
          await new Promise((resolve, reject) => {
            res.once("drain", resolve);
            res.once("error", reject);
          });
        }
      }
      return res.end();
    } finally {
      reader.releaseLock();
    }
  } catch (error) {
    console.error("DARKCORE chat proxy error:", error?.message || error);
    if (res.headersSent) return res.end();
    return res.status(error?.name === "TimeoutError" ? 504 : 502).json({
      error: error?.name === "TimeoutError"
        ? "The AI response timed out. Please try again."
        : "Could not reach the AI brain. Please try again."
    });
  }
};

module.exports.config = { maxDuration: 120 };
