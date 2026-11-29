const ALLOWED_CATEGORIES = new Set(["general", "positive", "accuracy", "usability", "feature", "bug"]);
const MAX_MESSAGE_LENGTH = 3000;

export async function onRequestPost({ request, env }) {
  if (!env.COMPANYLENS_DB) {
    return json({ error: "Feedback storage is not configured. Please try again later." }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Please submit valid feedback." }, 400);
  }

  // A quiet honeypot helps reject basic automated form submissions.
  if (String(body.website || "").trim()) {
    return json({ ok: true, message: "Thank you. Your feedback has been received." });
  }

  const category = String(body.category || "general").trim().toLowerCase();
  const message = String(body.message || "").trim();
  const email = body.email == null ? null : String(body.email).trim();

  if (!ALLOWED_CATEGORIES.has(category)) {
    return json({ error: "Choose a valid feedback category." }, 400);
  }
  if (message.length < 8 || message.length > MAX_MESSAGE_LENGTH) {
    return json({ error: "Feedback must be between 8 and 3,000 characters." }, 400);
  }
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return json({ error: "Enter a valid email address or leave the field blank." }, 400);
  }

  const ratingValue = body.rating === null || body.rating === "" || body.rating === undefined
    ? null
    : Number(body.rating);
  if (ratingValue !== null && (!Number.isInteger(ratingValue) || ratingValue < 1 || ratingValue > 5)) {
    return json({ error: "Rating must be a whole number from 1 to 5." }, 400);
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const userAgent = (request.headers.get("User-Agent") || "").slice(0, 300);
  const salt = env.FEEDBACK_HASH_SALT || "companylens-feedback-v1";
  const digestInput = new TextEncoder().encode(salt + ":" + ip + ":" + userAgent);
  const digest = await crypto.subtle.digest("SHA-256", digestInput);
  const ipHash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");

  try {
    const recent = await env.COMPANYLENS_DB.prepare(
      "SELECT COUNT(*) AS total FROM feedback WHERE ip_hash = ? AND created_at >= datetime('now', '-1 hour')"
    ).bind(ipHash).first();

    if (Number(recent?.total || 0) >= 5) {
      return json({ error: "You've reached the feedback limit for now. Please try again later." }, 429);
    }

    await env.COMPANYLENS_DB.prepare(
      "INSERT INTO feedback (category, rating, message, email, ip_hash) VALUES (?, ?, ?, ?, ?)"
    ).bind(category, ratingValue, message, email || null, ipHash).run();

    return json({ ok: true, message: "Thank you. Your feedback has been received." });
  } catch {
    return json({ error: "We couldn't save your feedback just now. Please try again later." }, 500);
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
