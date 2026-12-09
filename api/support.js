// api/support.js — Vercel Serverless Function for Help & Support Tickets
module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const { id, cat = "Suggestion", text = "", img = null, ts = Date.now() } = body;

    if (!String(text).trim()) {
      return res.status(400).json({ error: "Ticket description is required." });
    }

    const ticket = {
      id: id || `t_${Date.now()}`,
      cat: String(cat),
      text: String(text).trim(),
      hasScreenshot: Boolean(img),
      ts: Number(ts) || Date.now()
    };

    console.log("[Dealping Support Ticket]", JSON.stringify(ticket));

    // Optional: forward to a Slack / Discord / Make / Zapier webhook if configured
    if (process.env.SUPPORT_WEBHOOK_URL) {
      await fetch(process.env.SUPPORT_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: `*Dealping ${ticket.cat}* (${new Date(ticket.ts).toISOString()})
${ticket.text}`
        })
      }).catch(() => {});
    }

    return res.status(200).json({ ok: true, id: ticket.id });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to record support ticket" });
  }
};
