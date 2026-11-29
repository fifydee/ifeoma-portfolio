# CompanyLens

**CompanyLens** is a free, AI-assisted company comparison workspace built as a portfolio project by Ifeoma Degge. It demonstrates how research, public company disclosures and AI can be brought together in a practical digital tool.

It is currently an **early-access beta**, not a paid product or a finished global data service.

## What it helps people do

Select two to five public companies, review available reported financial information, explore company profiles and filing disclosures, compare competitive themes, review a source-led SWOT and innovation/risk analysis, and ask follow-up questions of an AI research analyst.

The aim is to make company comparisons easier to follow and verify. CompanyLens does not replace professional research or investment advice.

## Current beta coverage

- Live company search, structured XBRL financial facts and annual filing retrieval currently support selected US SEC registrants.
- A ticker-directory match is a candidate record; it does not independently prove a company's current exchange listing.
- International exchange coverage, including African and Nigerian exchanges, is not yet implemented.
- Workforce research now scans annual filing text and employee-related table rows, then attempts a Responses API web search when the filing does not yield a headcount. It prioritizes dated official issuer disclosures and requires a cited URL for externally sourced counts. A verified figure is not guaranteed for every issuer; missing evidence is reported honestly rather than fabricated.
- Missing or non-comparable values should remain unavailable rather than being estimated.

## Technical overview

- Frontend: HTML, CSS and JavaScript.
- Hosting and server functions: Cloudflare Pages.
- Financial and filing data: SEC EDGAR company submissions and XBRL company facts.
- AI analysis: OpenAI Responses API with web search.
- Feedback: Cloudflare D1 database (requires the binding setup below).

## Cloudflare environment variables

- `SEC_USER_AGENT` — application name and monitored contact email, for example `CompanyLens/1.0 contact:your-monitored-email@example.com`.
- `OPENAI_API_KEY` — OpenAI API secret stored in Cloudflare, never in browser code.
- `COMPANYLENS_MODEL` — optional override if the default API model is changed.
- `FEEDBACK_HASH_SALT` — optional random secret used to hash visitor IP addresses for feedback abuse prevention.

## Feedback inbox setup

The feedback form is implemented, but submissions are only stored after the D1 database binding is configured. Follow [FEEDBACK-SETUP.md](./FEEDBACK-SETUP.md) and run [feedback-schema.sql](./feedback-schema.sql), then bind the database as `COMPANYLENS_DB`.

## Public beta safeguards

A Cloudflare Pages middleware applies short-term per-IP request limits to the CompanyLens API routes. The AI endpoint also limits request size, company count and output tokens. These controls reduce casual abuse; they are not a guarantee against all automated traffic. Set a low monthly API spending budget in the OpenAI platform and review usage while the beta is public.

## Test checklist before wider promotion

1. Compare two or three supported US issuers.
2. Check each reported value against its linked filing and reporting period.
3. Compare issuers with different workforce disclosure styles; verify each count, as-of date, definition, scope and source URL. Check that employees are not mixed with contractors or franchise workers.
4. Confirm that the workforce web-search fallback works with `OPENAI_API_KEY` configured and that the UI clearly reports when no verified figure is found.
5. Check that unsupported claims are marked as unavailable or uncertain.
6. Submit a feedback form after the D1 binding is configured.
7. Review OpenAI API usage and Cloudflare logs.

## Product positioning

CompanyLens is free to explore and exists to demonstrate product thinking, research workflow design, data integration, AI-assisted analysis and user-focused iteration. It is a portfolio demonstration, not a commercial subscription service.

## Important limitations

SEC XBRL facts are company-filed disclosures and may omit custom tags, non-GAAP measures or details that require reading the full filing. Annual reports describe company management's view of its business and risks; extracted passages are not independent verification. AI-generated analysis can be incomplete or wrong. Always inspect the cited source before relying on a claim.


## Cloudflare Pages deployment notes

This repository is a monorepo-style portfolio repository. For a Pages project connected to this repository, configure the project root directory as `companylens`, leave the build command blank (the frontend is static HTML), and use `.` as the build output directory so that the `functions/` directory is included. Set `SEC_USER_AGENT` and `OPENAI_API_KEY` as Pages Functions production secrets. A push to the configured production branch triggers deployment only if Git integration and automatic production deployments are enabled. Verify the deployment commit and status in Cloudflare Pages before sharing the live URL.
