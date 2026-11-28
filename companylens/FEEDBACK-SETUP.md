# CompanyLens beta feedback storage

The feedback form posts to `/api/companylens/feedback`. Feedback is stored in Cloudflare D1; the browser never receives database credentials.

## One-time Cloudflare setup

1. In Cloudflare, open **Workers & Pages → D1 SQL Database → Create database**.
2. Name it `companylens-feedback`.
3. Open its **Console** and run the SQL in `companylens/feedback-schema.sql`.
4. Open the Cloudflare Pages project serving CompanyLens → **Settings → Functions → D1 database bindings** (or the current **Bindings** panel).
5. Add a binding with variable name `COMPANYLENS_DB` and select `companylens-feedback`.
6. Optionally add a secret `FEEDBACK_HASH_SALT` with a long random value. This is used only to hash the visitor IP for abuse prevention; raw IP addresses are not stored.
7. Save and trigger a new deployment.

The form accepts a category, optional rating, feedback text and optional reply email. Submissions are limited to five per hashed connection per hour. Keep the database private; do not expose a D1 API token in the page.

## Review feedback

Use the D1 Console:
```sql
SELECT id, category, rating, message, email, created_at
FROM feedback
ORDER BY created_at DESC
LIMIT 100;
```

Do not publish visitor email addresses or feedback without permission.
