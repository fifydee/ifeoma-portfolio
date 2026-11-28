const CATEGORIES = new Set(["general","positive","accuracy","usability","feature","bug"]);
export async function onRequestPost({ request, env }) {
  if (!env.COMPANYLENS_DB) return json({ error: "The feedback inbox is not connected yet. Please try again later." }, 503);
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 6000) return json({ error: "Feedback is too long. Please keep it under 3,000 characters." }, 413);
    body = JSON.parse(raw);
  } catch { return json({ error: "Please submit a valid feedback form." }, 400); }
  if (String(body.website || "").trim()) return json({ ok: true });
  const category = String(body.category || "general");
  const message = String(body.message || "").trim();
  const email = String(body.email || "").trim();
  const rating = body.rating === null || body.rating === "" || body.rating === undefined ? null : Number(body.rating);
  if (!CATEGORIES.has(category)) return json({ error: "Choose a valid feedback category." }, 400);
  if (message.length < 8 || message.length > 3000) return json({ error: "Please enter feedback between 8 and 3,000 characters." }, 400);
  if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return json({ error: "Enter a valid email address or leave it blank." }, 400);
  if (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5)) return json({ error: "Choose a rating from 1 to 5." }, 400);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode((env.FEEDBACK_HASH_SALT || "companylens-beta") + ":" + ip));
  const ipHash = Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2,"0")).join("");
  try {
    const count = await env.COMPANYLENS_DB.prepare("SELECT COUNT(*) AS total FROM feedback WHERE ip_hash = ? AND created_at >= datetime('now', '-1 hour')").bind(ipHash).first();
    if (Number(count?.total || 0) >= 5) return json({ error: "Thank you for testing CompanyLens. The feedback limit is five submissions per hour from one connection." }, 429);
    await env.COMPANYLENS_DB.prepare("INSERT INTO feedback (category, rating, message, email, ip_hash) VALUES (?, ?, ?, ?, ?)").bind(category, rating, message, email || null, ipHash).run();
    return json({ ok: true });
  } catch {
    return json({ error: "We could not save your feedback right now. Please try again later." }, 503);
  }
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
