const MAX_COMPANIES = 5;

export async function onRequestPost({ request, env }) {
  if (!env.OPENAI_API_KEY) return json({ error: "AI research is not configured. Add OPENAI_API_KEY as a Cloudflare secret in Production, then redeploy." }, 503);
  let body;
  try { body = await request.json(); } catch { return json({ error: "Request body must be valid JSON." }, 400); }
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
      workforceRows: Array.isArray(record.workforceRows) ? record.workforceRows.slice(0,30) : [],
      workforceResearch: record.workforceResearch || null,
      reportedMetrics: body.metrics?.[company.id] || {}
    };
  });
  const question = String(body.question || "").slice(0,1800);
  const isQuestion = body.mode === "question";
  const instructions = "You are CompanyLens, a rigorous public-company research analyst. Use the supplied SEC filing passages as primary evidence, including workforce and employee disclosures when available, then use web search for current context from official company investor-relations pages, regulators and reputable financial journalism. The filings may be incomplete and reflect management's own framing. Distinguish reported facts, analyst interpretation and hypotheses. Every substantive company-specific finding must include exact source URLs in sourceUrls, using supplied filing URLs and URLs actually found through web search. Never invent URLs or citations. If evidence is insufficient, say so. Do not claim market share, market leadership or superiority unless sources establish it. Do not treat a disclosed risk factor as proof the risk has materialised. SWOT strengths and weaknesses must be evidence-backed; opportunities and threats can be analyst interpretations grounded in cited sources. Innovation must distinguish disclosed initiatives from verified outcomes. Compare like-for-like segments and explain non-comparability. For workforce comparisons, use workforceResearch first when it contains a verified headcount and cited URLs; preserve the as-of date, source type, scope, definition and geographic breakdown. Compare counts only when dates and definitions are reasonably aligned. Do not combine employees with contractors, franchisees or temporary personnel unless the source explicitly does so. If no verified count is available, state that the filing and external search did not establish one; never invent a figure or imply every issuer discloses one. For user questions, answer only the measures requested and do not silently substitute related measures: operating cash flow is not free cash flow; if you also discuss free cash flow, label it separately and show the calculation basis. Do not claim a company leads on every requested measure unless each measure independently supports that conclusion. Revenue growth rates, margins and cash-flow amounts must use clearly stated reporting periods; do not rank across materially different periods or definitions without a caveat. Calculate margins only from revenue and profit values for the same issuer and period. If a requested growth rate or metric cannot be established from supplied facts or cited filing passages, say it is unavailable rather than infer it. No investment advice or price targets. For competitive position, organise the report into 4 to 6 useful, company-relevant dimensions such as business model and customer proposition, scale and operating economics, channel/distribution advantage, workforce and execution, and digital/technology positioning. Do not force a dimension if the evidence is absent. For every dimension, provide a short comparison (maximum 45 words) and no more than 2 concise findings per company; each claim should be scannable (preferably under 35 words), explain its relevance in one short sentence, and cite its own supporting URLs. Avoid repeating the same fact across dimensions. Do not produce long filing excerpts or generic company descriptions. For business risks, include only specific risks that the issuer identifies as material or that are supported by credible, company-specific evidence; exclude SEC filing instructions, Interactive Data File requirements, Regulation S-T, check-mark compliance notices, generic risk checklists and boilerplate legal language. Do not present questions an analyst might investigate as findings. If no meaningful company-specific risk evidence is available, say so briefly and do not fill the space with generic content. Return one valid JSON object only, with no Markdown fences or prose before or after it. Use this structure: {executiveSummary:string, competitive:[{dimension:string,comparison:string,findings:[{company:string,claim:string,classification:'reported_fact|analyst_interpretation|hypothesis',whyItMatters:string,sourceUrls:string[]}]}], swot:[{company:string,strengths:[{claim:string,classification:string,sourceUrls:string[]}],weaknesses:[...],opportunities:[...],threats:[...]}], innovationRisk:[{company:string,innovation:[{claim:string,classification:string,sourceUrls:string[]}],risks:[{claim:string,classification:string,sourceUrls:string[]}]}], caveats:string[], sources:[{title:string,url:string,sourceType:string}], answer:string}. If this is a report request, answer can be an empty string. If this is a question, answer the question directly in answer.";
  const needsWebSearch = !isQuestion || /\b(news|announced|announcement|recent development|regulatory update|this week|today|yesterday|market reaction|share price|stock price|current event|what happened recently)\b/i.test(question);
  const input = (isQuestion ? "Answer this user question using the supplied comparison evidence. Search the web only when the question asks for new external developments.\\nPrior analysis: " + JSON.stringify(body.priorAnalysis || null).slice(0,4500) + "\\nQuestion: " + question + "\\nEvidence: " : "Prepare the complete comparative intelligence analysis. Evidence: ") + JSON.stringify(evidence).slice(0,isQuestion ? 20000 : 30000);
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Authorization": "Bearer " + env.OPENAI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model: env.COMPANYLENS_MODEL || "gpt-6.2-astra", instructions, input, ...(needsWebSearch ? { tools: [{ type: "web_search", search_context_size: isQuestion ? "medium" : "high" }] } : {}), max_output_tokens: isQuestion ? 2800 : 6500 })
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
    const sources = [...(analysis.sources || []), ...annotationSources];
    const unique = [...new Map(sources.filter(s => s.url && /^https:\/\//.test(s.url)).map(s => [s.url,s])).values()].slice(0,30);
    return json({ analysis, sources: unique, model: payload.model || env.COMPANYLENS_MODEL || "gpt-6.2-astra", generatedAt: new Date().toISOString(), responseId: payload.id || null });
  } catch { return json({ error: "Unable to reach the AI research service. Please try again shortly." }, 502); }
}
function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}
