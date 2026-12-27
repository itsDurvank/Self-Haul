# Self-Haul

Self-Haul is a private self-reflection ritual. Questions and answers are saved as you write and appear in Sessions, including unfinished rituals and questions removed from the current reflection. Burn It All resets the ritual on screen. Use Delete session in Sessions to remove its saved entries and associated AI memory.

AI Insight and chat help you notice thoughts, feelings, and loops. When you bring up a practical decision, the guide asks what comes up for you around it. An unrelated question gets a brief invitation back to reflection.

## Run locally

1. Use Node.js 22 and run `npm ci`.
2. Create a Supabase project. Run [supabase_schema.sql](supabase_schema.sql) in its SQL editor. The script can also be rerun on an existing Self-Haul database to install the current save, delete, and AI functions.
3. Copy `.env.example` to `.env` and supply the Supabase URL, public anon key, and server-side Gemini key.
4. Add `http://localhost:3000/auth/callback` to your Supabase Auth redirect URLs. Add the deployed callback URL in production, and configure the Google provider if using Google sign-in.
5. Run `npm run dev` and open http://localhost:3000.

Supabase stores the journal. Gemini processes saved questions, answers, and the relevant journal context used by AI Insight. Keep the Gemini key and any Supabase service-role key on the server.

## Checks

- `npm run lint`
- `npm run typecheck`
- `npm test` runs the isolated PostgreSQL history and service worker checks.
- `npm run build`

## Upgrade existing AI memory

After applying the schema, historical embeddings without model metadata remain in the database. Until they're regenerated, the app can still use older entries from the same life area when semantic search returns no matches. New journal entries and answers are indexed normally.

To backfill older entries, set `SUPABASE_SERVICE_ROLE_KEY` in the server environment and run `node --env-file-if-exists=.env scripts/reembed_all.mjs` with the intended database and Gemini credentials. The command sends eligible saved entry text to Gemini for embedding and can use paid quota. It can be rerun to retry failed entries.
