# Production checklist (Vercel + Supabase)

Use this after deploying `apps/web` to Vercel.

## 1. Vercel environment variables

In the Vercel project → **Settings → Environment Variables** (Production + Preview):

| Variable                        | Required             | Notes                                                    |
| ------------------------------- | -------------------- | -------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | Yes                  | Supabase project URL                                     |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes                  | Anon/public key                                          |
| `SUPABASE_SERVICE_ROLE_KEY`     | Yes                  | Server routes only — never expose to client              |
| `GEMINI_API_KEY`                | Strongly recommended | Without it, home still ranks but narratives use fallback |
| `GEMINI_MODEL`                  | Optional             | Default `gemini-2.0-flash`                               |
| `GEMINI_VISION_MODEL`           | Optional             | Photo import only. Default `gemini-3.5-flash`. Does not replace `GEMINI_MODEL`. |
| `HF_TOKEN`                      | Recommended          | Semantic catalog search (MiniLM via Hugging Face). Alias: `HUGGINGFACE_API_KEY` |
| `ADMIN_EMAILS`                  | For admin UI         | Comma-separated Google emails allowed at `/admin/submissions` |
| `MCP_GATEWAY_URL`               | Optional             | Only if proxying to a remote Python MCP gateway          |

Redeploy after changing env vars.

## 2. Supabase SQL migrations

In **Supabase → SQL → New query**, run in order if not already applied:

1. `supabase/migrations/001_init.sql` (base schema + pgvector)
2. `supabase/migrations/002_auth_and_ranker_weights.sql` (Google auth link + ranker sync)
3. `supabase/migrations/003_collection_affinity.sql` (collection liking 0–100)
4. `supabase/migrations/004_match_fragrances.sql` (pgvector `match_fragrances` RPC for vibe search)
5. `supabase/migrations/005_provisional_catalog.sql` (Custom provisional rows + publish-in-place)
6. `supabase/migrations/006_wear_events.sql` (daily wear log — multiple wears/day, history + insights)
7. `supabase/migrations/007_submission_source_url.sql` (optional reference link on submissions)
8. `supabase/migrations/008_photo_import_quota.sql` (photo import hourly cap, service role only)

Affinity still works locally without `003`; server persistence needs the column.  
Semantic catalog search needs `004` **and** rows with `embedding` (from `scripts/seed.py`).  
Custom-until-published submissions need `005`.  
Wear history / today strip / insights need `006`.  
Submission reference links need `007` (approve writes the link to `fragrances.url`).  
Photo import quota needs `008`. `GEMINI_VISION_MODEL` is only the label reader; recommendation copy stays on `GEMINI_MODEL`.

## 3. Auth redirect URLs

**Supabase → Authentication → URL Configuration**

- **Site URL:** `https://YOUR_DOMAIN`
- **Redirect URLs:**
  - `https://YOUR_DOMAIN/auth/callback`
  - `http://localhost:3000/auth/callback` (dev)

Enable **Google** under Authentication → Providers.

## 4. Smoke test

1. `GET https://YOUR_DOMAIN/api/health` → `{ "ok": true, ... }`
2. Open `/` — recommendation or onboarding loads
3. Search catalog → try a vibe query like `vanilla gourmand` (needs `HF_TOKEN` + migration `004`) → add fragrance → affinity modal → collection
4. `/profile` → Continue with Google (optional)
5. Change activity on home → options refresh without a full black screen
6. Wear this / pick from collection → today strip updates; `/profile?section=history` shows log
7. (Admins) `/admin/submissions` → approve publishes Custom scent in place

## 5. PWA checks

After deploy (HTTPS required for install):

1. Chrome → DevTools → **Application** → Manifest shows Rotation + icons
2. Application → Service Workers → `/serwist/sw.js` is activated
3. Lighthouse → Progressive Web App checklist passes installability
4. Optional: install from the in-app banner or browser install menu

Offline: navigate while offline should show `/~offline`. Collection cache (IndexedDB) still feeds the ranker when online APIs fail.

## 6. Ops notes

- `/api/mcp` is rate-limited to **10 requests / minute / IP**
- Catalog search is **hybrid**: keyword ILIKE + MiniLM/pgvector when `HF_TOKEN` is set
- User submissions create **Custom** provisional catalog rows in their collection; approve publishes the same id
- Ranker weights sync in the background after login (hybrid local + Supabase)
- Ranker uses weather + activity features; strong likes also seed taste profile chips
- Dev telemetry: open `/?debug=ranker` (or set `localStorage.scent_ranker_debug=1`)
- Arc browser: if the window goes black on maximize, turn off hardware acceleration in `arc://settings/system` (known Arc GPU issue)
- PWA uses `@serwist/turbopack` — SW URL is `/serwist/sw.js`
