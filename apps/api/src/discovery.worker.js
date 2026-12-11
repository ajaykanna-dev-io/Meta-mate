import { runNextBrowserDemo } from './browser-demo.worker.js';

export function validateKnowledge(value) {
  const strings = items => Array.isArray(items) && items.every(item => typeof item === 'string');
  if (!value || value.schemaVersion !== 1 || typeof value.productName !== 'string' || !value.productName.trim() || typeof value.summary !== 'string' || !strings(value.targetAudience) || !strings(value.limitations) || !Array.isArray(value.pages) || !value.pages.length || value.pages.length > 8 || !Array.isArray(value.navigation) || !Array.isArray(value.features) || !Array.isArray(value.workflows)) throw new Error('Invalid product knowledge.');
  const publicUrl = raw => { try { const url = new URL(raw); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password; } catch { return false; } };
  if (!value.pages.every(page => publicUrl(page.url) && typeof page.title === 'string' && strings(page.headings) && typeof page.textExcerpt === 'string')) throw new Error('Invalid source pages.');
  const sources = new Set(value.pages.map(page => page.url));
  const evidence = item => strings(item.sourceUrls) && item.sourceUrls.length > 0 && item.sourceUrls.every(url => sources.has(url));
  if (!value.navigation.every(item => typeof item.label === 'string' && publicUrl(item.url)) || !value.features.every(item => typeof item.name === 'string' && typeof item.description === 'string' && evidence(item)) || !value.workflows.every(item => typeof item.name === 'string' && strings(item.steps) && item.inferred === true && evidence(item))) throw new Error('Invalid product evidence.');
  return value;
}

export async function discoverNext({ store, agentUrl, token, fetchImpl = fetch, signal }) {
  const job = await store.claimProduct();
  if (!job) return false;
  try {
    if (!token) throw new Error('Agent authentication is not configured.');
    const response = await fetchImpl(`${agentUrl}/discover`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ url: job.url }), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(240000)]) : AbortSignal.timeout(240000),
    });
    if (!response.ok) {
      let message = 'The discovery service could not finish. Please retry.';
      try {
        const body = await response.json();
        // Only accept bounded service messages, never include raw upstream errors.
        if (typeof body.detail === 'string' && body.detail.length <= 300) message = body.detail;
      } catch { /* Use the generic message. */ }
      await store.finishProduct(job.id, job.lease_id, null, message);
      return true;
    }
    const knowledge = validateKnowledge(await response.json());
    await store.finishProduct(job.id, job.lease_id, knowledge);
  } catch (error) {
    if (signal?.aborted) return true; // Lease recovery resumes this job after restart.
    await store.finishProduct(job.id, job.lease_id, null, error.name === 'TimeoutError' ? 'Discovery timed out. Try a smaller public website.' : 'Unable to complete discovery. Check the Python service and its configuration, then retry.');
  }
  return true;
}

export function startDiscoveryWorker(options) {
  let stopped = false;
  let timer;
  const abort = new AbortController();
  async function tick() {
    let worked = false;
    try { worked = await runNextBrowserDemo({ ...options, signal: abort.signal }) || await discoverNext({ ...options, signal: abort.signal }); }
    catch (error) { console.error('Discovery worker failed:', error.code || 'service error'); }
    if (!stopped) { timer = setTimeout(tick, worked ? 100 : 2000); timer.unref(); }
  }
  tick();
  return () => { stopped = true; clearTimeout(timer); abort.abort(); };
}
