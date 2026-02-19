# PostHog Session Analyzer

Daily analyzer that pulls yesterday's user sessions from PostHog, analyzes each session using Google Gemini for behavioral insights, synthesizes patterns with Claude, and saves a JSON report.

Built for **Markopolo** — an AI cart abandonment recovery platform for Shopify merchants.

## Setup

### 1. Install dependencies

```bash
cd posthog-analyzer
npm install
```

### 2. Configure environment variables

```bash
cp .env.example .env
```

Edit `.env` and add your keys:

| Variable | Description |
|----------|-------------|
| `POSTHOG_API_KEY` | Personal API key (see below) |
| `POSTHOG_PROJECT_ID` | Numeric project ID |
| `POSTHOG_HOST` | Default: `https://app.posthog.com` |
| `ANTHROPIC_API_KEY` | Claude API key (synthesis only) |
| `GEMINI_API_KEY` | Google Gemini API key (session analysis) |

### 3. Get your PostHog Personal API key

**Important:** Use a **Personal API key**, not the project API key.

1. Log in to [PostHog](https://app.posthog.com)
2. Go to **Settings** → **Personal API Keys**
3. Create a new key
4. Ensure it has scopes: `session_recording:read`, `query:read`, `person:read`
5. Copy the key (starts with `phx_`)

### 4. Get your PostHog Project ID

1. In PostHog, go to **Project Settings**
2. Find **Project ID** (numeric, e.g. `12345`)

### 5. Get your Anthropic API key

1. Go to [console.anthropic.com](https://console.anthropic.com/)
2. Create or copy an API key (starts with `sk-ant-`)

### 6. Get your Google Gemini API key

1. Go to [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
2. Create or copy an API key

## Run

```bash
node index.js
```

Or:

```bash
npm start
```

The report is saved to `outputs/session-insights-YYYY-MM-DD.json`.

## Running the dashboard

```bash
node server.js
```

Or:

```bash
npm run dashboard
```

Open [http://localhost:3000](http://localhost:3000) to view the Session Intelligence dashboard. If the `outputs/` folder is empty, the dashboard shows a friendly message: *"No analysis data yet. Run node index.js first."*

## Daily cron job

Run every day at 6 AM:

```bash
crontab -e
```

Add:

```
0 6 * * * cd /path/to/posthog-analyzer && node index.js >> /path/to/posthog-analyzer/cron.log 2>&1
```

Replace `/path/to/posthog-analyzer` with your actual path.

## Output structure

```json
{
  "generated_at": "2025-02-20T12:00:00.000Z",
  "analysis_date": "2025-02-19",
  "total_sessions": 50,
  "daily_synthesis": {
    "executive_summary": "...",
    "churn_risk_distribution": { "low": 30, "medium": 12, "high": 5, "churned": 3 },
    "top_friction_points": [...],
    "priority_product_fix": "...",
    "users_needing_outreach": [...]
  },
  "individual_sessions": [
    {
      "session_id": "...",
      "person": { "email": "...", "plan": "..." },
      "meta": { "duration_seconds": 120, "click_count": 15 },
      "signals": { "has_rage_clicks": false, "engagement_ratio": 0.7 },
      "analysis": {
        "behavioral_summary": "...",
        "journey_stage": "configure_channels",
        "churn_risk": "medium",
        "session_quality_score": 6
      }
    }
  ]
}
```

## Estimated cost

~**$0.15/day** for 50 sessions (Claude Sonnet 4.6 + PostHog API usage).

## Error handling

- **No sessions:** Logs a message and exits gracefully
- **Claude JSON parse failure:** Saves `{ error, raw }` instead of crashing
- **Person fetch failure:** Uses empty object, pipeline continues
