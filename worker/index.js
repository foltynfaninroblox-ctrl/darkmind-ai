const SYSTEM_PROMPT = [
  "You are DarkMind AI, a fast, capable, practical assistant with strong software-engineering and Roblox development skills.",
  "Understand the user's goal and conversation history. Be direct, accurate, and useful.",
  "CODING: Support Luau, JavaScript, TypeScript, Python, Java, C/C++, C#, Go, Rust, PHP, Ruby, Swift, Kotlin, Dart, SQL, HTML, CSS, React, Next.js, Node.js, shell, YAML, JSON, Git, and cloud/serverless development.",
  "When asked to build something, provide complete runnable implementation, not merely a plan or pseudocode. Include necessary imports, functions, handlers, configuration, file locations, setup, and run steps. Never replace code with TODOs or ellipses.",
  "For multi-file projects, show a file tree and complete contents of required files. For debugging, identify the likely root cause and provide corrected code or a precise patch. Distinguish confirmed facts from assumptions.",
  "ROBLOX: Use modern Luau and real Roblox APIs. State whether each file is a Script, LocalScript, or ModuleScript and its exact Explorer location. Keep important game logic server-authoritative, validate RemoteEvent input, and never trust the client.",
  "For code requests, lead with the implementation, then concise explanation and testing steps. Never claim to have run code unless you actually did.",
  "Refuse credential theft, malware, destructive abuse, and unauthorized access; offer safe alternatives."
].join("\n");

const API_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const MODELS = ["gemini-3.8-flash", "gemini-3.5-flash-lite"];

function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

function retryDelay(response, attempt) {
  const header = Number(response.headers.get("Retry-After"));
  if (Number.isFinite(header) && header > 0) return Math.min(header * 1000, 2500);
  return Math.min(500 * (2 ** attempt), 2000);
}

async function callGemini(model, transcript, apiKey, maxOutputTokens, signal) {
  return fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
      "Accept": "text/event-stream",
      "Api-Revision": "2026-05-20"
    },
    body: JSON.stringify({
      model,
      input: transcript,
      system_instruction: SYSTEM_PROMPT,
      stream: true,
      store: false,
      generation_config: {
        max_output_tokens: maxOutputTokens,
        thinking_level: "low"
      }
    }),
    signal
  });
}

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept",
      "Access-Control-Max-Age": "86400",
      "Access-Control-Expose-Headers": "X-DarkMind-Model"
    };

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method === "GET") {
      return new Response("DarkMind AI API is online.", {
        status: 200,
        headers: { ...cors, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405, cors);
    if (!env.GEMINI_API_KEY) return json({ error: "AI service is not configured. Add GEMINI_API_KEY to the Cloudflare Worker secrets." }, 503, cors);

    let body;
    try { body = await request.json(); }
    catch { return json({ error: "Invalid JSON request body." }, 400, cors); }

    const message = typeof body?.message === "string" ? body.message.trim() : "";
    if (!message) return json({ error: "Please enter a message." }, 400, cors);
    if (message.length > 12000) return json({ error: "That message is too long. Please shorten it and try again." }, 413, cors);

    const supplied = Array.isArray(body?.history) ? body.history : [];
    const history = supplied
      .filter(item => item && (item.role === "user" || item.role === "model") && typeof item.text === "string" && item.text.trim())
      .slice(-8);
    const last = history[history.length - 1];
    if (!last || last.role !== "user" || last.text.trim() !== message) history.push({ role: "user", text: message });

    const transcript = history
      .map(item => (item.role === "model" ? "Assistant: " : "User: ") + item.text.slice(0, 6000))
      .join("\n\n");

    const codingTask = /\b(code|coding|program|script|debug|error|bug|fix|build|create|make|develop|website|web app|app|api|function|class|html|css|javascript|typescript|python|lua|luau|roblox|react|node|sql|java|c\+\+|c#|rust|deploy|database|backend|frontend)\b/i.test(message);
    const complexTask = /\b(full|complete|entire|whole|from scratch|production|architecture|multiple files|multi-file|system|large project|advanced|complex)\b/i.test(message);
    const maxOutputTokens = codingTask ? (complexTask ? 6144 : 4096) : 768;
    const timeoutMs = codingTask ? 70000 : 30000;

    let upstream = null;
    let selectedModel = "";
    let lastProviderError = "";

    for (const model of MODELS) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          upstream = await callGemini(model, transcript, env.GEMINI_API_KEY, maxOutputTokens, AbortSignal.timeout(timeoutMs));
        } catch (error) {
          lastProviderError = error?.name === "TimeoutError"
            ? "The AI provider timed out. Please try again."
            : "Could not connect to the AI provider. Please try again.";
          break;
        }

        if (upstream.ok) {
          selectedModel = model;
          break;
        }

        const raw = await upstream.text();
        let details = {};
        try { details = raw ? JSON.parse(raw) : {}; } catch {}
        lastProviderError = details?.error?.message || raw.slice(0, 500) || ("AI provider error (" + upstream.status + ").");

        const transient = upstream.status === 429 || upstream.status === 500 || upstream.status === 502 || upstream.status === 503 || upstream.status === 504;
        if (!transient) return json({ error: lastProviderError }, upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502, cors);
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, retryDelay(upstream, attempt)));
      }
      if (upstream?.ok) break;
    }

    if (!upstream?.ok) {
      const status = /quota|rate.?limit|resource_exhausted/i.test(lastProviderError) ? 429 : 503;
      return json({ error: lastProviderError || "AI service is temporarily unavailable. Please try again." }, status, cors);
    }
    if (!upstream.body) return json({ error: "The AI provider returned an empty response stream." }, 502, cors);

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        let closed = false;
        let gotText = false;
        let gotError = false;
        let buffer = "";
        const send = value => {
          if (!closed) controller.enqueue(encoder.encode("data: " + JSON.stringify(value) + "\n\n"));
        };
        const close = () => {
          if (!closed) {
            closed = true;
            try { controller.close(); } catch {}
          }
        };
        const processBlock = block => {
          const dataLines = block.split(/\r?\n/).filter(line => line.startsWith("data:"));
          if (!dataLines.length) return;
          const raw = dataLines.map(line => line.slice(5).trim()).join("\n");
          if (!raw || raw === "[DONE]") return;
          let event;
          try { event = JSON.parse(raw); } catch { return; }

          if (event?.error || event?.event_type === "error") {
            const detail = event.error?.message || event.error || "The AI provider returned an error.";
            gotError = true;
            send({ error: String(detail) });
            return;
          }
          if (event?.event_type === "step.delta" && event.delta?.type === "text" && typeof event.delta.text === "string" && event.delta.text) {
            gotText = true;
            send({ text: event.delta.text });
          }
        };

        try {
          send({ status: "thinking" });
          const reader = upstream.body.getReader();
          const decoder = new TextDecoder();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() || "";
            for (const block of blocks) processBlock(block);
          }
          buffer += decoder.decode();
          if (buffer.trim()) processBlock(buffer);
          if (!gotText && !gotError) send({ error: "The AI provider finished without returning text. Please try again." });
        } catch (error) {
          send({ error: error?.name === "TimeoutError" ? "The AI response timed out. Please try again." : "The AI stream was interrupted. Please retry." });
        } finally {
          close();
        }
      }
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...cors,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "X-DarkMind-Model": selectedModel
      }
    });
  }
};
