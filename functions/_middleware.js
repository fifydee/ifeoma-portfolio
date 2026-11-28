export async function onRequest(context) {
  const { request, next } = context;
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/companylens/")) return next();
  const route = url.pathname.split("/").pop() || "api";
  const limits = { analyze: 10, feedback: 5, facts: 30, research: 12, search: 30 };
  const limit = limits[route] || 20;
  try {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
    const hash = Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2,"0")).join("").slice(0,24);
    const bucket = Math.floor(Date.now() / 60000);
    const key = new Request("https://companylens-edge-limit.invalid/" + route + "/" + hash + "/" + bucket);
    const cache = caches.default;
    const prior = await cache.match(key);
    const count = prior ? Number(await prior.text()) : 0;
    if (count >= limit) return new Response(JSON.stringify({ error: "You've reached the short-term request limit. Please wait a minute and try again." }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "60", "Cache-Control": "no-store" } });
    await cache.put(key, new Response(String(count + 1), { headers: { "Cache-Control": "public, max-age=60" } }));
  } catch { /* Keep the beta available if the edge cache is temporarily unavailable. */ }
  return next();
}
