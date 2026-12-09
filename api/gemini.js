// api/gemini.js — Vercel Serverless Function for Dealping AI Assistant
module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "GEMINI_API_KEY is not configured on the server." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const {
      system = "",
      prompt = "",
      history = [],
      documents = "",
      images = [],
      modelTier = "flash"
    } = body;

    const model = modelTier === "pro" ? "gemini-2.5-pro" : "gemini-2.5-flash";

    const contents = [];
    if (Array.isArray(history)) {
      for (const turn of history) {
        if (!turn || !turn.text) continue;
        contents.push({
          role: turn.role === "model" ? "model" : "user",
          parts: [{ text: String(turn.text) }]
        });
      }
    }

    const userParts = [];
    if (documents && String(documents).trim()) {
      userParts.push({ text: String(documents).trim() });
    }
    if (Array.isArray(images)) {
      for (const img of images) {
        if (img && img.data) {
          userParts.push({
            inlineData: {
              mimeType: img.mimeType || "image/jpeg",
              data: img.data
            }
          });
        }
      }
    }
    userParts.push({ text: String(prompt || "Hello").trim() });
    contents.push({ role: "user", parts: userParts });

    const payload = {
      contents,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 2048
      }
    };

    if (system && String(system).trim()) {
      payload.systemInstruction = {
        parts: [{ text: String(system).trim() }]
      };
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const data = await response.json();
    if (!response.ok) {
      const msg = data?.error?.message || `Gemini API error (${response.status})`;
      return res.status(response.status).json({ error: msg });
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.map(p => p.text || "").join("").trim();

    return res.status(200).json({ text });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Unexpected server error in /api/gemini" });
  }
};
