# DEPLOY — first-time Cloudflare setup (mobile)

You only do the dashboard part ONCE. After that: edit code on GitHub → auto-deploys.

## 0. Push this repo to GitHub
Repo `nano-banana-mcp` — files uploaded via GitHub web UI.

## Your own KV namespace
`wrangler.toml` holds the KV namespace id of the original deployment. If this is your own copy:
dash.cloudflare.com → **Storage & Databases** → **KV** → **Create**, then paste the new
namespace's id over the `id` line in `wrangler.toml` before you deploy.

## 1. Create the Worker from GitHub
1. dash.cloudflare.com → **Compute (Workers)** (or "Workers & Pages").
2. **Create** → choose **Import a repository** / **Connect to Git**.
3. Authorise GitHub if asked → pick **nano-banana-mcp**.
4. Build settings:
   - **Deploy command:** `npx wrangler deploy`
   - Build command: leave default / empty (CF runs `npm install`).
5. **Save and Deploy.** First deploy may warn about missing secrets — fine.

## 2. Set the secrets
Worker → **Settings** → **Variables and Secrets** → **Add** (type: *Secret*, "Encrypt"):

| Name | Value |
|---|---|
| `MCP_AUTH_TOKEN` | a random 64-char token (generate and save in KeePassDX) |
| `GEMINI_API_KEY` | your Google AI Studio / Gemini API key |
| `DAILY_IMAGE_LIMIT` | optional: most images per UTC day, e.g. `50` |

Add `DAILY_IMAGE_LIMIT` as a *Secret* too: a later deploy can overwrite a plain-text variable
that was set only in the dashboard, while secrets stay.

## 3. Redeploy so secrets take effect
Worker → **Deployments** → **... → Retry deployment** (or push any commit).

## 4. Get your URL
Worker → **Settings** → find the `*.workers.dev` URL. Your connector URL is:
```
https://nano-banana-mcp.<subdomain>.workers.dev/<MCP_AUTH_TOKEN>/mcp
```

## 5. Add as a Claude.ai custom connector
Claude.ai → Settings → Connectors → Add custom connector → paste the URL above.

## Upgrading to 1.2.0
Image links made by earlier versions contain your token. After the new version is live:
1. Worker → **Settings** → **Variables and Secrets** → set `MCP_AUTH_TOKEN` to a new random value.
2. In Claude.ai, remove the connector and add it again with the new URL.

## Forever after (no dashboard)
- Change behaviour → edit code on GitHub → auto-deploys.
