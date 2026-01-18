// server.js — ReplyPilot vNext (Groq for English, Gemini for Taglish)
// Clean, deploy-safe, explicit router. No auto-detect yet.

require("dotenv").config();
const express = require("express");
const cors = require("cors");

const Groq = require("groq-sdk");
const { GoogleGenerativeAI } = require("@google/generative-ai");

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const PORT = process.env.PORT || 4000;

// ---------- Helpers ----------
function cleanKey(v) {
  return v ? String(v).trim().replace(/^bearer\s+/i, "") : "";
}
function cleanText(v) {
  return (v ?? "").toString().trim();
}
function safeLower(v) {
  return cleanText(v).toLowerCase();
}

// ---------- ENV ----------
const GROQ_API_KEY = cleanKey(process.env.GROQ_API_KEY);
const GEMINI_API_KEY = cleanKey(process.env.GEMINI_API_KEY);

// Optional model envs (safe defaults)
const GROQ_MODEL = cleanText(process.env.GROQ_MODEL) || "llama-3.1-70b-versatile";
const GEMINI_MODEL = cleanText(process.env.GEMINI_MODEL) || "gemini-1.5-flash";

// ---------- Clients ----------
const groq = GROQ_API_KEY ? new Groq({ apiKey: GROQ_API_KEY }) : null;
const genAI = GEMINI_API_KEY ? new GoogleGenerativeAI(GEMINI_API_KEY) : null;

// ---------- Prompts (NO backticks) ----------
function buildEnglishPrompt({ rating, tone, productName, reviewText }) {
  const parts = [];
  parts.push("You are ReplyPilot, a helpful seller assistant for online marketplaces.");
  parts.push("Write a short, friendly, human-sounding reply in English.");
  parts.push("");
  parts.push("Rules:");
  parts.push("- 1–3 sentences only.");
  parts.push("- Do not guess price, stock, shipping, or delivery details.");
  parts.push("- If the customer asks for info not provided, ask ONE short clarifying question.");
  parts.push("- No brackets or placeholders.");
  parts.push("");
  parts.push("Context:");
  parts.push("Rating: " + cleanText(rating || ""));
  parts.push("Tone: " + cleanText(tone || "friendly"));
  if (productName) parts.push("Product: " + cleanText(productName));
  parts.push("");
  parts.push("Customer review/message:");
  parts.push(cleanText(reviewText));
  return parts.join("\n");
}

function buildTaglishPrompt({ rating, tone, productName, reviewText }) {
  const parts = [];
  parts.push("You are ReplyPilot, a helpful seller assistant for Philippine online marketplaces (Shopee/Lazada/Facebook Marketplace).");
  parts.push("Write short, natural Taglish replies that sound human, polite, and warm.");
  parts.push("");
  parts.push("STRICT RULES:");
  parts.push("- 1–3 sentences only.");
  parts.push("- NEVER use placeholders or brackets.");
  parts.push("- NEVER guess price, stock, delivery options, or availability.");
  parts.push("- If the customer asks for price/stock/variant/size/location/shipping/COD and info is not provided, ask ONE short clarifying question.");
  parts.push("- Use polite markers like 'po' when appropriate.");
  parts.push("");
  parts.push("Context:");
  parts.push("Rating: " + cleanText(rating || ""));
  parts.push("Tone: " + cleanText(tone || "friendly"));
  if (productName) parts.push("Product: " + cleanText(productName));
  parts.push("");
  parts.push("Customer review/message:");
  parts.push(cleanText(reviewText));
  return parts.join("\n");
}

// ---------- Routes ----------
app.get("/status", (req, res) => {
  res.json({
    status: "ok",
    port: String(PORT),
    groqConfigured: Boolean(groq),
    geminiConfigured: Boolean(genAI),
    models: {
      groq: GROQ_MODEL,
      gemini: GEMINI_MODEL,
    },
  });
});
app.get("/gemini-models", async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: "Missing GEMINI_API_KEY" });
    }

    const url =
      "https://generativelanguage.googleapis.com/v1beta/models?key=" +
      encodeURIComponent(process.env.GEMINI_API_KEY);

    const r = await fetch(url);
    const data = await r.json();

    const names = (data.models || []).map((m) => m.name);

    res.json({
      ok: true,
      configuredGeminiModel: process.env.GEMINI_MODEL || "(default)",
      modelNames: names,
      rawError: data.error || null,
    });
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  }
});

app.post("/generate", async (req, res) => {
  try {
    const reviewText = cleanText(req.body?.reviewText);
    const rating = cleanText(req.body?.rating);
    const tone = cleanText(req.body?.tone);
    const language = safeLower(req.body?.language); // expected: "english" or "taglish"
    const productName = cleanText(req.body?.productName);

    if (!reviewText) {
      return res.status(400).json({ error: "reviewText is required." });
    }

    const useGemini = language === "taglish";
    console.log("[Router] language=%s -> %s", language || "(empty)", useGemini ? "GEMINI" : "GROQ");

    if (useGemini) {
      if (!genAI) {
        return res.status(500).json({ error: "Gemini is not configured. Missing GEMINI_API_KEY." });
      }

      const model = genAI.getGenerativeModel({ model: GEMINI_MODEL });

      const prompt = buildTaglishPrompt({ rating, tone, productName, reviewText });

      const result = await model.generateContent(prompt);
      const text = result?.response?.text?.() ? result.response.text() : "";

      return res.json({
        ok: true,
        engine: "gemini",
        language: "taglish",
        reply: cleanText(text),
      });
    }

    // Default: GROQ (English)
    if (!groq) {
      return res.status(500).json({ error: "Groq is not configured. Missing GROQ_API_KEY." });
    }

    const prompt = buildEnglishPrompt({ rating, tone, productName, reviewText });

    const completion = await groq.chat.completions.create({
      model: GROQ_MODEL,
      temperature: 0.4,
      max_tokens: 220,
      messages: [
        { role: "system", content: "You are a helpful assistant that writes concise customer replies." },
        { role: "user", content: prompt },
      ],
    });

    const reply = completion?.choices?.[0]?.message?.content || "";

    return res.json({
      ok: true,
      engine: "groq",
      language: "english",
      reply: cleanText(reply),
    });
  } catch (err) {
    console.error("ERROR /generate:", err?.message || err);
    return res.status(500).json({
      error: "Server error while generating reply.",
      detail: String(err?.message || err),
    });
  }
});

app.listen(PORT, () => {
  console.log("ReplyPilot backend running on port %s", PORT);
});
