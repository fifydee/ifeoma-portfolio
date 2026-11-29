const FORMS = ["10-K", "20-F", "40-F"];
const MODEL = "gpt-6.2-sol";

export async function onRequestGet({ request, env }) {
  const userAgent = env.SEC_USER_AGENT;
  if (!userAgent || !/\S+@\S+\.\S+/.test(userAgent)) return json({ error: "SEC connector is not configured. Set SEC_USER_AGENT to an application name and monitored contact email." }, 503);
  const cikRaw = (new URL(request.url).searchParams.get("cik") || "").trim();
  if (!/^\d{1,10}$/.test(cikRaw)) return json({ error: "Provide a valid SEC CIK." }, 400);
  const cik = cikRaw.padStart(10, "0");
  try {
    const sr = await fetch("https://data.sec.gov/submissions/CIK" + cik + ".json", { headers: { "User-Agent": userAgent, "Accept": "application/json" } });
    if (!sr.ok) return json({ error: "SEC issuer submissions are unavailable." }, 502);
    const submissions = await sr.json(), recent = submissions.filings?.recent || {};
    const index = (recent.form || []).findIndex(form => FORMS.includes(form));
    if (index < 0) return json({ error: "No recent annual SEC filing was found for this issuer." }, 404);
    const form = recent.form[index], filedAt = recent.filingDate[index], reportDate = recent.reportDate[index];
    const accession = recent.accessionNumber[index], document = recent.primaryDocument[index];
    const filingUrl = "https://www.sec.gov/Archives/edgar/data/" + Number(cik) + "/" + accession.replace(/-/g, "") + "/" + document;
    const fr = await fetch(filingUrl, { headers: { "User-Agent": userAgent, "Accept": "text/html" } });
    if (!fr.ok) return json({ error: "The latest annual filing document could not be retrieved." }, 502);
    const html = await fr.text(), plain = clean(html);
    const sentences = plain.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.length > 45 && s.length < 1200);
    const groups = {
      businessModel: pick(sentences, /membership|warehouse|omni.?channel|e.?commerce|business model|operating segment|net sales|merchandise|subscription/i, 8),
      competition: pick(sentences, /compet(e|ition|itive)|market share|pricing|price leadership|customer experience|market position|retail landscape/i, 8),
      strategy: pick(sentences, /strategy|strategic|investment in|automation|digital|artificial intelligence|\bAI\b|technology|innovation|growth initiative/i, 10),
      risks: pick(sentences, /risk|may adversely|could adversely|uncertaint|supply chain|cyber|regulat|litigation|labor|wage|inflation|consumer demand/i, 12),
      innovation: pick(sentences, /research and development|\bR&D\b|artificial intelligence|\bAI\b|technology|automation|patent|digital platform|machine learning/i, 10),
      workforce: pick(sentences, /employees?|employed|workforce|headcount|personnel|staffing|independent contractors|temporary personnel/i, 20)
    };
    const tableRows = extractWorkforceRows(html);
    let workforceResearch = extractHeadcount(groups.workforce, tableRows, reportDate, filingUrl, form);
    if (!workforceResearch.headcount && env.OPENAI_API_KEY) workforceResearch = await searchWorkforce(env, submissions.name || "issuer with CIK " + cik, reportDate, filingUrl, form, groups.workforce);
    else if (!workforceResearch.headcount) workforceResearch.searchNotes = env.OPENAI_API_KEY ? "External search did not return a verified headcount." : "External workforce search was not run because OPENAI_API_KEY is not configured.";
    return json({ issuer: { cik, name: submissions.name || null }, filing: { form, filedAt, reportDate, url: filingUrl }, sections: groups, workforceRows: tableRows, workforceResearch, methodology: "Rule-assisted extraction of the latest annual SEC filing, including broad workforce-context matching and structured table scanning. Where the filing did not yield a verified count, CompanyLens attempted a web search for official issuer disclosures and reputable reporting.", limitations: ["Employee-count disclosure practices differ by issuer and jurisdiction; a current verified figure cannot be guaranteed for every company.", "Some filings use complex tables, inline XBRL or unusual headings; extraction can miss context.", "Headcount definitions and dates vary; contractors, franchise workers and temporary staff are not assumed to be employees."] });
  } catch (error) { return json({ error: "Unable to retrieve and process the annual SEC filing: " + String(error?.message || error) }, 502); }
}

function extractHeadcount(passages, rows, reportDate, filingUrl, form) {
  const candidates = [];
  const patterns = [/(?:approximately|about|more than|over|nearly)?\s*([\d,]+(?:\.\d+)?)\s*(million|billion|thousand)?\s+(?:full[- ]time\s+|part[- ]time\s+)?employees\b/ig, /(?:employed|employs|workforce of|total workforce of)\s+(?:approximately\s+|about\s+|over\s+|more than\s+)?([\d,]+(?:\.\d+)?)\s*(million|billion|thousand)?\s+(?:people|individuals|workers|employees)?/ig];
  for (const sentence of passages) for (const pattern of patterns) {
    pattern.lastIndex = 0; let match;
    while ((match = pattern.exec(sentence))) { const n = numberValue(match[1], match[2]); if (n >= 10 && n <= 100000000) candidates.push({ headcount: Math.round(n), excerpt: sentence.slice(0, 700), asOf: reportDate || null, definition: "Employees as described in the annual filing; exact scope should be confirmed in the excerpt.", sourceType: "SEC annual filing", sources: [{ title: form + " annual filing", url: filingUrl }] }); }
  }
  for (const row of rows) {
    if (/employees|workforce|personnel|staff/i.test(row.label)) for (const value of row.values) { const m = value.match(/[\d,]+(?:\.\d+)?/); if (m) { const n = numberValue(m[0], /million/i.test(value) ? "million" : /thousand/i.test(value) ? "thousand" : ""); if (n >= 10 && n <= 100000000) candidates.push({ headcount: Math.round(n), excerpt: row.label + ": " + value, asOf: reportDate || null, definition: row.label, sourceType: "SEC annual filing table", sources: [{ title: form + " annual filing", url: filingUrl }] }); } }
  }
  candidates.sort((a,b) => b.excerpt.length - a.excerpt.length);
  return candidates.length ? { status: "reported", ...candidates[0], confidence: "medium", breakdown: rows.slice(0, 12), searchNotes: "Headcount candidate extracted from filing text/table. Confirm the surrounding disclosure and definition before using it in a ranking." } : { status: "not_found", headcount: null, asOf: null, definition: null, sourceType: null, confidence: "none", breakdown: rows.slice(0, 12), sources: [], passages: passages.slice(0, 8) };
}
function numberValue(value, scale) { const n = Number(String(value).replace(/,/g, "")); return n * (scale === "million" ? 1e6 : scale === "billion" ? 1e9 : scale === "thousand" ? 1e3 : 1); }
async function searchWorkforce(env, company, reportDate, filingUrl, form, passages) {
  const prompt = "Research the latest defensible employee headcount for " + company + ". Search the latest annual report/10-K/20-F and official company investor-relations pages, newsroom and corporate website first. If needed use reputable business journalism such as Reuters, AP, Financial Times, Bloomberg, CNBC, Forbes or Business Insider. Return ONLY JSON: {status: reported|not_found, headcount: integer|null, asOf: string|null, definition: string|null, scope: string|null, breakdown: [{label:string,value:string}], excerpt: string|null, sourceType:string|null, confidence: high|medium|low|none, searchNotes:string}. Only return a number if a source explicitly states it; do not calculate or infer. Distinguish employees from contractors, franchisees and temporary workers. Prefer the latest dated figure. If sources conflict, choose the latest official disclosure and explain the conflict. Company: " + company + ". Filing period: " + (reportDate || "not supplied") + ". Annual filing URL: " + filingUrl + ". Relevant filing excerpts: " + JSON.stringify(passages.slice(0, 12));
  try {
    const response = await fetch("https://api.openai.com/v1/responses", { method: "POST", headers: { "Authorization": "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ model: env.COMPANYLENS_MODEL || MODEL, instructions: "You are a careful public-company workforce researcher. Use web search. Cite only URLs actually opened or returned by search. Never invent headcount values, dates or source URLs. If evidence is inadequate, return not_found.", input: prompt, tools: [{ type: "web_search", search_context_size: "high" }], max_output_tokens: 1800 }) });
    const payload = await response.json(); if (!response.ok) return { status: "search_error", headcount: null, confidence: "none", sources: [], searchNotes: payload.error?.message || "External search failed." };
    const output = (payload.output || []).flatMap(item => item.type === "message" ? (item.content || []).filter(part => part.type === "output_text").map(part => part.text) : []).join("\n");
    const cleaned = output.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""); let result;
    try { result = JSON.parse(cleaned); } catch { return { status: "search_unparsed", headcount: null, confidence: "none", sources: [], searchNotes: "Search completed but the structured workforce result could not be parsed." }; }
    const sources = []; for (const item of payload.output || []) for (const part of item.content || []) for (const a of part.annotations || []) if (a.type === "url_citation" && a.url) sources.push({ title: a.title || a.url, url: a.url });
    const valid = sources.filter(s => /^https:\/\//i.test(s.url));
    const count = Number(result.headcount);
    if (result.status !== "reported" || !Number.isFinite(count) || count < 10 || count > 100000000 || !valid.length) return { status: "not_found", headcount: null, asOf: null, definition: null, sourceType: null, confidence: "none", sources: valid, searchNotes: result.searchNotes || "No explicitly stated headcount with a verifiable source URL was found." };
    return { status: "reported", headcount: Math.round(count), asOf: result.asOf || null, definition: result.definition || null, scope: result.scope || null, breakdown: Array.isArray(result.breakdown) ? result.breakdown.slice(0, 12) : [], excerpt: result.excerpt || null, sourceType: result.sourceType || "External disclosure", confidence: result.confidence === "high" ? "high" : "medium", sources: valid.slice(0, 8), searchNotes: result.searchNotes || "Headcount located through external source search." };
  } catch { return { status: "search_error", headcount: null, confidence: "none", sources: [], searchNotes: "Unable to complete external workforce search." }; }
}
function extractWorkforceRows(html) {
  const rows = [], seen = new Set();
  for (const match of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...match[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell => clean(cell[1])).filter(Boolean);
    if (cells.length < 2) continue;
    const label = cells[0].replace(/\s+/g, " ").trim();
    if (!/(employee|workforce|personnel|staff|full[- ]time|part[- ]time|contractor|geograph|country|region)/i.test(label)) continue;
    const values = cells.slice(1).filter(value => /\d/.test(value)).slice(0, 8); if (!values.length) continue;
    const key = (label + "|" + values.join("|")).toLowerCase(); if (!seen.has(key)) { seen.add(key); rows.push({ label, values }); }
    if (rows.length >= 30) break;
  }
  return rows;
}
function clean(value) { return String(value || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, ". ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, "\"").replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#(\d+);/g, (_,n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_,n) => String.fromCodePoint(parseInt(n,16))).replace(/\s+/g, " ").trim(); }
function pick(sentences, pattern, limit) { const seen = new Set(), out = []; for (const sentence of sentences) if (pattern.test(sentence)) { const key = sentence.toLowerCase().slice(0,120); if (!seen.has(key)) { seen.add(key); out.push(sentence); } if (out.length >= limit) break; } return out; }
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } }); }