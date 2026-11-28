const MAX_COMPANIES = 5;
const ALLOWED_DOMAINS = ["sec.gov","walmart.com","costco.com","amazon.com","corporate.walmart.com","investor.costco.com","ir.aboutamazon.com","reuters.com","apnews.com","ft.com","cnbc.com","wsj.com","justice.gov","ftc.gov","fda.gov","nike.com","investors.nike.com","ralphlauren.com","investor.ralphlauren.com","victoriassecretandco.com","investor.victoriassecretandco.com"];

export async function onRequestPost({ request, env }) {
  const limited = await rateLimit(request, 'analyze', 12, 60);
  if (limited) return limited;
  if (!env.OPENAI_API_KEY) return json({ error: "AI research is not configured. Add OPENAI_API_KEY as a Cloudflare secret in Production, then redeploy." }, 503);
  let body;
  try { const raw = await request.text(); if (raw.length > 40000) return json({ error: "This research request is too large. Reduce the number of selected companies or retry." }, 413); body = JSON.parse(raw); } catch { return json({ error: "Request body must be valid JSON." }, 400); }
  const companies = Array.isArray(body.companies) ? body.companies.slice(0, MAX_COMPANIES) : [];
  if (companies.length < 2) return json({ error: "Select at least two companies." }, 400);
  const evidence = companies.map((company, i) => {
    const record = body.research?.[company.id] || {};
    const filing = record.filing || {};
    const sections = record.sections || {};
    return {
      evidenceId: "F" + (i + 1),
      company: { name: String(company.name || "").slice(0,120), ticker: String(company.ticker || "").slice(0,20) },
      filing: { form: filing.form || null, reportDate: filing.reportDate || null, filedAt: filing.filedAt || null, url: filing.url || null },
      disclosedPassages: Object.fromEntries(["businessModel","competition","strategy","risks","innovation","workforce"].map(key => [key, (Array.isArray(sections[key]) ? sections[key] : []).slice(0,8).map(x => String(x).slice(0,850))])),
      reportedMetrics: body.metrics?.[company.id] || {}
    };
  });
  const question = String(body.question || "").slice(0,1800);
  const isQuestion = body.mode === "question";
  const instructions = "You are CompanyLens, a rigorous public-company research analyst. Use the supplied SEC filing passages as primary evidence, including workforce and employee disclosures when available, then use web search for current context from official company investor-relations pages, regulators and reputable financial journalism. The filings may be incomplete and reflect management's own framing. Distinguish reported facts, analyst interpretation and hypotheses. For employee/workforce questions, use only explicit headcount disclosures in supplied workforce passages or cited official sources. State the exact count, date or fiscal period, workforce definition and direct source URL. Never infer headcount from revenue or store count. If dates or definitions differ, say the comparison is not strictly like-for-like and avoid an unqualified ranking. Every substantive company-specific finding must include exact source URLs in sourceUrls, using supplied filing URLs and URLs actually found through web search. Never invent URLs or citations. If evidence is insufficient, say so. Do not claim market share, market leadership or superiority unless sources establish it. Do not treat a disclosed risk factor as proof the risk has materialised. SWOT strengths and weaknesses must be evidence-backed; opportunities and threats can be analyst interpretations grounded in cited sources. Innovation must distinguish disclosed initiatives from verified outcomes. Compare like-for-like segments and explain non-comparability. No investment advice or price targets. Return one valid JSON object only, with no Markdown fences or prose before or after it. Use this structure: {executiveSummary:string, competitive:[{dimension:string,comparison:string,findings:[{company:string,claim:string,classification:'reported_fact|analyst_interpretation|hypothesis',whyItMatters:string,sourceUrls:string[]}]}], swot:[{company:string,strengths:[{claim:string,classification:string,sourceUrls:string[]}],weaknesses:[...],opportunities:[...],threats:[...]}], innovationRisk:[{company:string,innovation:[{claim:string,classification:string,sourceUrls:string[]}],risks:[{claim:string,classification:string,sourceUrls:string[]}]}], caveats:string[], sources:[{title:string,url:string,sourceType:string}], answer:string,answerSources:[{company:string,title:string,url:string,reportDate:string,workforceDefinition:string}]}. If this is a report request, answer can be an empty string. If this is a question, answer directly and provide answerSources for company-specific factual claims.";
  const input = (isQuestion ? "Answer this user question using the same evidence and search for additional authoritative context.\nPrior analysis: " + JSON.stringify(body.priorAnalysis || null).slice(0,6000) + "\nQuestion: " + question + "\nEvidence: " : "Prepare the complete comparative intelligence analysis. Evidence: ") + JSON.stringify(evidence).slice(0,30000);
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Authorization": "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model: env.COMPANYLENS_MODEL || "gpt-6.2-astra", instructions, input, tools: [{ type: "web_search", filters: { allowed_domains: ALLOWED_DOMAINS }, search_context_size: "high" }], max_output_tokens: 6500 })
    });
    const payload = await response.json();
    if (!response.ok) return json({ error: payload.error?.message || "The AI research provider returned an error." }, 502);
    const outputText = (payload.output || []).flatMap(item => item.type === "message" ? (item.content || []).filter(part => part.type === "output_text").map(part => part.text) : []).join("\n");
    if (!outputText) return json({ error: "The AI research provider returned no analysis text." }, 502);
    let analysis;
    try { const cleaned = outputText.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""); analysis = JSON.parse(cleaned); } catch { return json({ error: "The AI research response was not valid JSON. Please retry; web search completed but the structured answer could not be read." }, 502); }
    const annotationSources = [];
    for (const item of payload.output || []) for (const part of item.content || []) for (const annotation of part.annotations || []) {
      if (annotation.type === "url_citation" && annotation.url) annotationSources.push({ title: annotation.title || annotation.url, url: annotation.url, sourceType: "web" });
    }
    const filingSources = evidence.filter(x => x.filing?.url).map(x => ({ title: x.company.name + ' · ' + (x.filing.form || 'Annual filing') + (x.filing.filedAt ? ' · filed ' + x.filing.filedAt : ''), url: x.filing.url, sourceType: 'company filing', company: x.company.name, reportDate: x.filing.reportDate || '' }));
    const sources = [...(analysis.sources || []), ...annotationSources, ...filingSources];
    const unique = [...new Map(sources.filter(s => s.url && /^https:\/\//.test(s.url)).map(s => [s.url,s])).values()].slice(0,30);
    return json({ analysis, answerSources: Array.isArray(analysis.answerSources) ? analysis.answerSources : [], sources: unique, model: payload.model || env.COMPANYLENS_MODEL || "gpt-6.2-astra", generatedAt: new Date().toISOString(), responseId: payload.id || null });
  } catch { return json({ error: "Unable to reach the AI research service. Please try again shortly." }, 502); }
}
function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}

async function rateLimit(request, name, limit, seconds) {
  try {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
    const hash = Array.from(new Uint8Array(digest)).map(x => x.toString(16).padStart(2,"0")).join("").slice(0,24);
    const bucket = Math.floor(Date.now() / (seconds * 1000));
    const key = new Request("https://companylens-rate-limit.invalid/" + name + "/" + hash + "/" + bucket);
    const cache = caches.default;
    const prior = await cache.match(key);
    const count = prior ? Number(await prior.text()) : 0;
    if (count >= limit) return json({ error: "You've made several requests in a short time. Please wait a minute and try again." }, 429);
    await cache.put(key, new Response(String(count + 1), { headers: { "Cache-Control": "public, max-age=" + seconds } }));
  } catch {}
  return null;
}
