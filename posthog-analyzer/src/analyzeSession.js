import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenerativeAI } from '@google/generative-ai';

const JSON_SYSTEM_PROMPT = 'You are a JSON API. Always respond with valid JSON only, no markdown, no backticks, no extra text.';

const SYSTEM_CONTEXT = `${JSON_SYSTEM_PROMPT}

You are analyzing user sessions for Markopolo, an AI cart abandonment recovery platform for Shopify merchants.

**Onboarding flow:** signup → company setup → connect store → configure channels → launch campaign

**Known pain points:**
- Channel config abandonment
- Billing page friction
- Non-Shopify users hitting walls`;

const ANALYSIS_PROMPT = `Analyze this session and return a JSON object with exactly these keys:

{
  "behavioral_summary": "2-3 sentence summary of what the user did",
  "journey_stage": "where they are in onboarding (e.g. signup, company_setup, connect_store, configure_channels, launch_campaign, post_launch)",
  "drop_off_point": "where they stopped or null if completed",
  "friction_signals": ["array of observed friction points"],
  "intent_signals": ["array of observed intent signals"],
  "churn_risk": "low" | "medium" | "high" | "churned",
  "churn_risk_reasoning": "1-2 sentence explanation",
  "anomalies": ["any unusual behaviors"],
  "hidden_patterns": ["non-obvious insights"],
  "recommended_action": "specific action to take",
  "session_quality_score": 1-10
}`;

const SYNTHESIS_PROMPT = `Analyze these session analyses together and find cross-session patterns. Return a JSON object with exactly these keys:

{
  "executive_summary": "2-4 sentence summary of the day's sessions",
  "churn_risk_distribution": { "low": number, "medium": number, "high": number, "churned": number },
  "top_friction_points": ["top 5 friction points across sessions"],
  "most_common_drop_off_points": ["most common drop-off points"],
  "hidden_patterns_discovered": ["cross-session patterns discovered"],
  "segments_struggling": ["user segments having issues"],
  "whats_working": ["what's going well"],
  "priority_product_fix": "single highest-priority fix",
  "users_needing_outreach": ["distinct_ids or emails of users needing outreach"]
}

Return ONLY valid JSON. No markdown, no code blocks, no extra text.`;

const RATE_LIMIT_RETRY_DELAY_MS = 60000;
const MAX_RETRIES = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitError(err) {
  return (
    err?.status === 429 ||
    err?.statusCode === 429 ||
    err?.name === 'RateLimitError' ||
    err?.message?.includes('429') ||
    err?.message?.includes('RESOURCE_EXHAUSTED')
  );
}

function parseJsonResponse(text) {
  if (!text || typeof text !== 'string') return null;
  let cleaned = text.trim();
  // Strip markdown code blocks (```json ... ``` or ``` ... ```)
  cleaned = cleaned.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '');
  cleaned = cleaned.trim();
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      return JSON.parse(jsonMatch[0]);
    } catch (e) {
      return null;
    }
  }
  return null;
}

/**
 * Analyze a single structured session with Gemini
 */
export async function analyzeSession(structuredSession) {
  const genai = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const model = genai.getGenerativeModel({
    model: 'gemini-2.0-flash',
    systemInstruction: SYSTEM_CONTEXT,
    generationConfig: { maxOutputTokens: 1024 },
  });

  const payload = {
    session_id: structuredSession.session_id,
    person: structuredSession.person,
    journey_summary: structuredSession.journey_summary,
    signals: structuredSession.signals,
  };
  const sessionJson = JSON.stringify(payload, null, 2);
  const prompt = `${ANALYSIS_PROMPT}\n\nSession data:\n${sessionJson}`;

  let lastErr;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const result = await model.generateContent(prompt);
      const response = result.response;
      const text = response?.text?.() ?? '';

      const parsed = parseJsonResponse(text);

      if (parsed) {
        return parsed;
      }

      return { error: 'Failed to parse Gemini response as JSON', raw: text };
    } catch (err) {
      lastErr = err;
      if (isRateLimitError(err) && attempt < MAX_RETRIES) {
        console.log('Rate limited, waiting 60s before retry...');
        await sleep(RATE_LIMIT_RETRY_DELAY_MS);
      } else {
        throw err;
      }
    }
  }
  throw lastErr;
}

/**
 * Synthesize patterns across all session analyses
 */
export async function synthesizePatterns(allAnalyses, date) {
  const client = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
  });

  const analysesJson = JSON.stringify(
    allAnalyses.map((a) => ({
      session_id: a.session_id,
      person: a.person,
      analysis: a.analysis,
    })),
    null,
    2
  );

  let lastErr;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const { content } = await client.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 4000,
        system: SYSTEM_CONTEXT,
        messages: [
          {
            role: 'user',
            content: `${SYNTHESIS_PROMPT}\n\nDate: ${date}\n\nTotal sessions: ${allAnalyses.length}\n\nAnalyses:\n${analysesJson}`,
          },
        ],
      });

      const text = content[0]?.type === 'text' ? content[0].text : '';
      const parsed = parseJsonResponse(text);

      if (parsed) {
        return parsed;
      }

      return { error: 'Failed to parse Claude synthesis as JSON', raw: text };
    } catch (err) {
      lastErr = err;
      if (isRateLimitError(err) && attempt < MAX_RETRIES) {
        console.log('Rate limited, waiting 60s before retry...');
        await sleep(RATE_LIMIT_RETRY_DELAY_MS);
      } else {
        throw err;
      }
    }
  }
  throw lastErr;
}
