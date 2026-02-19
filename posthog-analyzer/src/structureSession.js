/**
 * Filter out PostHog auto-properties (anything starting with $)
 */
function filterNoisyProps(obj) {
  if (!obj || typeof obj !== 'object') return {};
  return Object.fromEntries(
    Object.entries(obj).filter(([k]) => !k.startsWith('$'))
  );
}

/**
 * Known custom named events (non-auto events)
 */
const NAMED_EVENTS = [
  'User_Signed_Up',
  'View_Billing',
  'Homepage_View',
  'Company_Setup',
  'Connect_Store',
  'Configure_Channels',
  'Launch_Campaign',
];

/**
 * Transform raw PostHog data into a clean readable format
 */
export function structureSession({ session, events, personProps }) {
  const sessionId = session.id;
  const distinctId = session.distinct_id;

  const meta = {
    duration_seconds: session.recording_duration ?? 0,
    click_count: session.click_count ?? 0,
    rage_clicks: session.rage_clicks ?? session.console_error_count ?? 0,
    active_seconds: session.active_seconds ?? 0,
    inactive_seconds: session.inactive_seconds ?? 0,
    start_time: session.start_time,
    end_time: session.end_time,
    start_url: session.start_url,
  };

  // Extract person info
  const props = personProps || session.person?.properties || {};
  const cleanProps = filterNoisyProps(props);

  const person = {
    distinct_id: distinctId,
    email: cleanProps.email ?? props.email ?? null,
    plan: cleanProps.plan ?? props.plan ?? null,
    shop_domain: cleanProps.shop_domain ?? props.shop_domain ?? cleanProps.shopify_domain ?? null,
    country: cleanProps.country ?? props.country ?? null,
    is_shopify: cleanProps.is_shopify ?? props.is_shopify ?? null,
    ...cleanProps,
  };

  // Build event sequence with t (seconds since start)
  const startTime = session.start_time ? new Date(session.start_time).getTime() : 0;
  const eventSequence = [];

  for (const ev of events) {
    const ts = ev.timestamp ? new Date(ev.timestamp).getTime() : 0;
    const t = startTime ? Math.round((ts - startTime) / 1000) : 0;
    const props = ev.properties || {};
    const cleanProps = filterNoisyProps(props);

    eventSequence.push({
      t,
      event: ev.event,
      page_path: props.$current_url ?? props.$pathname ?? props.path ?? null,
      props: cleanProps,
    });
  }

  eventSequence.sort((a, b) => a.t - b.t);

  // Build signals (compact set for Claude + dashboard)
  const totalSeconds = meta.duration_seconds || 1;
  const engagementRatio = totalSeconds > 0 ? (meta.active_seconds ?? 0) / totalSeconds : 0;
  const rageClickCount = meta.rage_clicks ?? meta.rage_click_count ?? 0;
  const namedEvents = eventSequence
    .map((e) => e.event)
    .filter((name) => NAMED_EVENTS.includes(name) || !name.startsWith('$'));
  const pagesVisited = [...new Set(eventSequence.map((e) => e.page_path).filter(Boolean))];
  const isNonShopify = person.is_shopify === false || person.is_shopify === 'false';

  const signals = {
    rage_click_count: rageClickCount,
    engagement_ratio: Math.round(engagementRatio * 100) / 100,
    named_events: [...new Set(namedEvents)],
    pages_visited: pagesVisited,
    is_non_shopify: isNonShopify,
  };

  const journeySummary = buildJourneySummary(eventSequence, meta, signals);

  return {
    session_id: sessionId,
    distinct_id: distinctId,
    meta,
    person,
    event_sequence: eventSequence,
    signals,
    journey_summary: journeySummary,
  };
}

/**
 * Build a compact text summary of the session journey for Claude
 */
function buildJourneySummary(eventSequence, meta, signals) {
  const lines = [];
  lines.push(`Duration: ${meta.duration_seconds ?? 0}s | Active: ${meta.active_seconds ?? 0}s | Clicks: ${meta.click_count ?? 0}`);
  lines.push(`Rage clicks: ${signals.rage_click_count} | Engagement ratio: ${signals.engagement_ratio}`);
  lines.push(`Named events: ${signals.named_events.join(', ') || 'none'}`);
  lines.push(`Pages visited: ${signals.pages_visited.join(' → ') || 'none'}`);
  lines.push('');
  lines.push('Timeline:');
  const keyEvents = eventSequence.filter(
    (e) => NAMED_EVENTS.includes(e.event) || e.event.startsWith('$') === false
  );
  keyEvents.slice(0, 30).forEach((e) => {
    const page = e.page_path ? ` [${e.page_path}]` : '';
    lines.push(`  ${e.t}s: ${e.event}${page}`);
  });
  if (keyEvents.length > 30) {
    lines.push(`  ... and ${keyEvents.length - 30} more events`);
  }
  return lines.join('\n');
}
