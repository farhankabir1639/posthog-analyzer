import 'dotenv/config';
import express from 'express';
import { readdir, readFile } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import Anthropic from '@anthropic-ai/sdk';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUTS_DIR = join(__dirname, 'outputs');
const PORT = 3000;

const app = express();
app.use(express.json());
app.use(express.static(join(__dirname, 'public')));

const featureSuggestionsCache = new Map();

async function getAvailableDates() {
  try {
    const files = await readdir(OUTPUTS_DIR);
    const dates = files
      .filter((f) => f.startsWith('session-insights-') && f.endsWith('.json'))
      .map((f) => f.replace('session-insights-', '').replace('.json', ''))
      .sort((a, b) => b.localeCompare(a));
    return dates;
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function getUserValueSegment(session) {
  const a = session.analysis;
  if (!a || typeof a !== 'object') return 'LOW';
  let engagement = session.signals?.engagement_ratio ?? 0;
  if (engagement <= 1) engagement = engagement * 100;
  const score = a.session_quality_score ?? 0;
  const churn = (a.churn_risk || '').toLowerCase();
  const namedEvents = session.signals?.named_events || [];
  const activationEvents = ['Launch_Campaign', 'Configure_Channels', 'Connect_Store', 'View_Billing', 'Company_Setup'];
  const hasActivationIntent = namedEvents.some((e) => activationEvents.includes(e));

  if (engagement > 60 && score >= 6 && ['low', 'medium'].includes(churn) && hasActivationIntent) return 'HIGH';
  if (engagement >= 30 && engagement <= 60) return 'MID';
  if (score >= 4 && score <= 5) return 'MID';
  if (hasActivationIntent && churn !== 'churned') return 'MID';
  return 'LOW';
}

async function getInsightsForDate(date) {
  const path = join(OUTPUTS_DIR, `session-insights-${date}.json`);
  try {
    const data = await readFile(path, 'utf-8');
    return JSON.parse(data);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// GET /api/available-dates
app.get('/api/available-dates', async (req, res) => {
  try {
    const dates = await getAvailableDates();
    res.json(dates.slice(0, 7));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/insights?date=YYYY-MM-DD
app.get('/api/insights', async (req, res) => {
  try {
    let date = req.query.date;
    if (!date) {
      const dates = await getAvailableDates();
      date = dates[0] || null;
    }
    if (!date) {
      return res.json(null);
    }
    const insights = await getInsightsForDate(date);
    if (insights?.individual_sessions) {
      insights.individual_sessions = insights.individual_sessions.map((s) => ({
        ...s,
        user_value_segment: getUserValueSegment(s),
      }));
    }
    res.json(insights);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/feature-suggestions?date=YYYY-MM-DD
app.get('/api/feature-suggestions', async (req, res) => {
  try {
    const date = req.query.date;
    if (!date) {
      return res.status(400).json({ error: 'date query param required' });
    }

    if (featureSuggestionsCache.has(date)) {
      return res.json(featureSuggestionsCache.get(date));
    }

    const insights = await getInsightsForDate(date);
    if (!insights || !insights.individual_sessions?.length) {
      return res.json([]);
    }

    const analyses = insights.individual_sessions.map((s) => ({
      session_id: s.session_id,
      person: s.person,
      analysis: s.analysis,
    }));

    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const prompt = `You are a product manager analyzing user session data from Markopolo, an AI cart abandonment recovery platform. Based on these session analyses, identify the top 10 specific feature improvements or additions that would most reduce friction and improve user activation. For each suggestion, provide: the feature idea, the specific user behavior that revealed this need, estimated impact (High/Medium/Low), and which user segment it helps most. Return as JSON array with keys: feature_idea, behavior_evidence, impact, segment_helped.

Session analyses:
${JSON.stringify(analyses, null, 2)}`;

    const { content } = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 2048,
      system: 'Return ONLY valid JSON array. No markdown, no code blocks, no extra text.',
      messages: [{ role: 'user', content: prompt }],
    });

    const text = content[0]?.type === 'text' ? content[0].text : '';
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    let suggestions = [];
    if (jsonMatch) {
      try {
        suggestions = JSON.parse(jsonMatch[0]);
      } catch (e) {
        console.warn('Failed to parse feature suggestions:', e.message);
      }
    }

    featureSuggestionsCache.set(date, suggestions);
    res.json(suggestions);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /health
app.get('/health', (req, res) => {
  getAvailableDates().then((dates) => {
    res.json({
      status: 'ok',
      latest_analysis: dates[0] || null,
    });
  }).catch(() => {
    res.json({ status: 'ok', latest_analysis: null });
  });
});

app.listen(PORT, () => {
  console.log('Dashboard running at http://localhost:3000');
});
