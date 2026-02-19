import axios from 'axios';

const DELAY_MS = 200;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Get yesterday's date range in YYYY-MM-DD format
 */
function getYesterdayRange() {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const dateStr = yesterday.toISOString().split('T')[0];
  return { dateFrom: dateStr, dateTo: dateStr };
}

/**
 * Fetch session recordings for a date range
 */
async function fetchSessionRecordings(host, projectId, apiKey, dateFrom, dateTo) {
  const baseUrl = `${host.replace(/\/$/, '')}/api/projects/${projectId}/session_recordings`;
  const params = new URLSearchParams({
    limit: 100,
    offset: 0,
    ...(dateFrom && { date_from: dateFrom }),
    ...(dateTo && { date_to: dateTo }),
  });

  const allResults = [];
  let hasMore = true;

  while (hasMore) {
    const { data } = await axios.get(`${baseUrl}/?${params}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    const results = data.results || [];
    allResults.push(...results);

    if (!data.next || results.length === 0) {
      hasMore = false;
    } else {
      params.set('offset', String(parseInt(params.get('offset'), 10) + results.length));
      await sleep(DELAY_MS);
    }
  }

  return allResults;
}

/**
 * Fetch events for a session (by distinct_id and time range; filter by $session_id client-side)
 */
async function fetchSessionEvents(host, projectId, apiKey, session) {
  const sessionId = session.id;
  const distinctId = session.distinct_id;
  const startTime = session.start_time;
  const endTime = session.end_time || (startTime ? new Date(new Date(startTime).getTime() + 86400000).toISOString() : new Date().toISOString());

  const baseUrl = `${host.replace(/\/$/, '')}/api/projects/${projectId}/events`;
  const params = new URLSearchParams({
    limit: 500,
    offset: 0,
    distinct_id: distinctId,
    after: startTime,
    before: endTime,
  });

  const allEvents = [];
  let hasMore = true;

  while (hasMore) {
    try {
      const { data } = await axios.get(`${baseUrl}/?${params}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });

      const results = data.results || [];
      const sessionEvents = results.filter(
        (e) => !e.properties?.$session_id || e.properties.$session_id === sessionId
      );
      allEvents.push(...sessionEvents);

      if (!data.next || results.length === 0) {
        hasMore = false;
      } else {
        params.set('offset', String(parseInt(params.get('offset'), 10) + results.length));
        await sleep(DELAY_MS);
      }
    } catch (err) {
      console.warn(`\n   ⚠️  Failed to fetch events for session ${sessionId}:`, err.message);
      hasMore = false;
    }
  }

  return allEvents;
}

/**
 * Fetch person properties by distinct_id
 */
async function fetchPersonByDistinctId(host, projectId, apiKey, distinctId) {
  const baseUrl = `${host.replace(/\/$/, '')}/api/projects/${projectId}/persons`;
  const params = new URLSearchParams({ distinct_id: distinctId, limit: 1 });

  try {
    const { data } = await axios.get(`${baseUrl}/?${params}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    const results = data.results || [];
    return results[0] || null;
  } catch (err) {
    console.warn(`\n   ⚠️  Failed to fetch person for distinct_id ${distinctId}:`, err.message);
    return null;
  }
}

/**
 * Fetch all session data for yesterday: sessions, events, and person props
 */
export async function fetchAllSessionData() {
  const host = process.env.POSTHOG_HOST || 'https://app.posthog.com';
  const projectId = process.env.POSTHOG_PROJECT_ID;
  const apiKey = process.env.POSTHOG_API_KEY;

  const { dateFrom, dateTo } = getYesterdayRange();
  console.log(`   📅 Date range: ${dateFrom}`);

  const recordings = await fetchSessionRecordings(host, projectId, apiKey, dateFrom, dateTo);
  console.log(`   📹 Fetched ${recordings.length} recording(s)`);

  // Filter recordings to yesterday (API may not support date params, so filter client-side)
  const startOfDay = new Date(`${dateFrom}T00:00:00.000Z`).getTime();
  const endOfDay = new Date(`${dateTo}T23:59:59.999Z`).getTime();
  const filteredRecordings = recordings.filter((r) => {
    const start = new Date(r.start_time || 0).getTime();
    return start >= startOfDay && start <= endOfDay;
  });
  if (filteredRecordings.length < recordings.length) {
    console.log(`   🔍 Filtered to ${filteredRecordings.length} session(s) from yesterday`);
  }

  const results = [];

  for (let i = 0; i < filteredRecordings.length; i++) {
    const session = filteredRecordings[i];
    const num = i + 1;
    const total = filteredRecordings.length;
    process.stdout.write(`   [${num}/${total}] Fetching events + person... `);
    const sessionId = session.id;
    const distinctId = session.distinct_id;

    await sleep(DELAY_MS);
    const events = await fetchSessionEvents(host, projectId, apiKey, session);

    await sleep(DELAY_MS);
    let personProps = null;
    if (distinctId) {
      const person = await fetchPersonByDistinctId(host, projectId, apiKey, distinctId);
      personProps = person ? person.properties || {} : {};
    } else {
      personProps = session.person?.properties || {};
    }

    results.push({
      session,
      events,
      personProps: personProps || {},
    });
    console.log(`✅ (${events.length} events)`);
  }

  return { results, dateFrom, dateTo };
}
