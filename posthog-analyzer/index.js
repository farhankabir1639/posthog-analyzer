import 'dotenv/config';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { fetchAllSessionData } from './src/fetchSessions.js';
import { structureSession } from './src/structureSession.js';
import { analyzeSession, synthesizePatterns } from './src/analyzeSession.js';

const ANALYSIS_DELAY_MS = 3000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function validateEnv() {
  const required = ['POSTHOG_API_KEY', 'POSTHOG_PROJECT_ID', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length) {
    console.error('❌ Missing required environment variables:', missing.join(', '));
    console.error('   Copy .env.example to .env and fill in your keys.');
    process.exit(1);
  }
  console.log('🔑 Environment variables validated');
}

async function main() {
  validateEnv();

  console.log('\n📥 Fetching yesterday\'s sessions from PostHog...');
  const { results, dateFrom } = await fetchAllSessionData();

  if (results.length === 0) {
    console.log('⚠️  No sessions found for yesterday. Exiting gracefully.');
    process.exit(0);
  }

  console.log(`\n📊 Structuring ${results.length} session(s)...`);
  const structured = results.map((r) => structureSession(r));
  console.log('   ✅ Structured');

  const BOUNCE_ANALYSIS = {
    behavioral_summary: 'Immediate bounce - no meaningful engagement',
    churn_risk: 'churned',
    session_quality_score: 1,
    journey_stage: 'bounce',
  };

  const toAnalyze = [];
  const autoFiltered = [];
  for (const s of structured) {
    const duration = s.meta?.duration_seconds ?? 0;
    const namedEvents = s.signals?.named_events || [];
    if (duration < 10 || namedEvents.length === 0) {
      autoFiltered.push(s);
    } else {
      toAnalyze.push(s);
    }
  }

  if (autoFiltered.length > 0) {
    console.log(`\n⏭️  Auto-filtered ${autoFiltered.length} bounce session(s) (duration < 10s or no named events)`);
  }

  console.log('\n🤖 Analyzing each session with Gemini...');
  const withAnalysis = autoFiltered.map((s) => ({
    session_id: s.session_id,
    person: s.person,
    meta: s.meta,
    signals: s.signals,
    analysis: BOUNCE_ANALYSIS,
  }));

  for (let i = 0; i < toAnalyze.length; i++) {
    const s = toAnalyze[i];
    const num = i + 1;
    const total = toAnalyze.length;
    process.stdout.write(`   [${num}/${total}] Session ${s.session_id?.slice(0, 8)}... `);
    const analysis = await analyzeSession(s);
    const ok = !analysis.error;
    console.log(ok ? '✅' : '⚠️  (parse failed)');
    withAnalysis.push({
      session_id: s.session_id,
      person: s.person,
      meta: s.meta,
      signals: s.signals,
      analysis: analysis.error ? { error: analysis.error, raw: analysis.raw } : analysis,
    });
    await sleep(ANALYSIS_DELAY_MS);
  }

  console.log('\n📝 Synthesizing cross-session patterns...');
  const synthesis = await synthesizePatterns(withAnalysis, dateFrom);
  console.log(synthesis.error ? '   ⚠️  Synthesis parse failed' : '   ✅ Done');

  const output = {
    generated_at: new Date().toISOString(),
    analysis_date: dateFrom,
    total_sessions: results.length,
    daily_synthesis: synthesis.error ? { error: synthesis.error, raw: synthesis.raw } : synthesis,
    individual_sessions: withAnalysis,
  };

  const outDir = join(process.cwd(), 'outputs');
  await mkdir(outDir, { recursive: true });
  const outPath = join(outDir, `session-insights-${dateFrom}.json`);
  await writeFile(outPath, JSON.stringify(output, null, 2), 'utf-8');

  console.log(`\n💾 Report saved to ${outPath}`);

  if (!synthesis.error) {
    console.log('\n' + '─'.repeat(50));
    console.log('🎯 Executive Summary');
    console.log('─'.repeat(50));
    console.log(synthesis.executive_summary || 'N/A');
    console.log('\n🔧 Priority Product Fix');
    console.log(synthesis.priority_product_fix || 'N/A');
    console.log('\n📧 Users Needing Outreach');
    console.log((synthesis.users_needing_outreach || []).join(', ') || 'None');
  }
  console.log('\n✅ Done!\n');
}

main().catch((err) => {
  console.error('\n❌ Fatal error:', err);
  process.exit(1);
});
