/**
 * Thin HTTP client for the PoH miner node API (default port 3456).
 */

const DEFAULT_URL = process.env.MINER_URL || 'http://localhost:3456';

async function call(path, method = 'GET', body = null, baseUrl = DEFAULT_URL) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15000),
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(`${baseUrl}${path}`, opts);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text, status: res.status };
  }
}

export async function getStatus(baseUrl) {
  return call('/status', 'GET', null, baseUrl);
}

export async function getBalance(address, baseUrl) {
  return call(`/api/wallet/balance?address=${encodeURIComponent(address)}`, 'GET', null, baseUrl);
}

export async function getTransactions(address, baseUrl) {
  return call(`/api/wallet/transactions?address=${encodeURIComponent(address)}`, 'GET', null, baseUrl);
}

export async function sendPOH({ from, to, amount }, baseUrl) {
  return call('/api/wallet/send', 'POST', { from, to, amount }, baseUrl);
}

export async function submitVerifyJob(address, baseUrl) {
  return call('/job', 'POST', { type: 'verdict', payload: { address } }, baseUrl);
}

export async function pollJobStatus(jobId, baseUrl) {
  return call(`/job/${jobId}/status`, 'GET', null, baseUrl);
}

export async function getJobResult(jobId, baseUrl) {
  return call(`/job/${jobId}/result`, 'GET', null, baseUrl);
}

export async function getBrainState(baseUrl) {
  return call('/api/brain/state', 'GET', null, baseUrl);
}

export async function getBrainWeights(baseUrl) {
  return call('/api/brain/weights', 'GET', null, baseUrl);
}

export async function submitBrainFeedback({ address, aiVerdict, correction, comment, signals }, baseUrl) {
  return call('/api/brain/feedback', 'POST', { address, aiVerdict, correction, comment, signals }, baseUrl);
}

export async function voteOnSignal({ method, voteType, vote, stakeWeight, feedback }, baseUrl) {
  return call('/api/brain/vote', 'POST', { method, voteType, vote, stakeWeight, feedback }, baseUrl);
}

export async function submitBrainSyncEvent(event, baseUrl) {
  return call('/api/brain/sync/event', 'POST', event, baseUrl);
}

export async function ollamaChat({ model, messages, stream = false }, baseUrl) {
  return call('/api/chat', 'POST', { model, messages, stream }, baseUrl);
}

export async function ollamaGenerate({ model, prompt, stream = false }, baseUrl) {
  return call('/api/generate', 'POST', { model, prompt, stream }, baseUrl);
}

export async function listModels(baseUrl) {
  return call('/api/models', 'GET', null, baseUrl);
}

/**
 * Poll until a job is done or times out.
 * Returns the final result object.
 */
export async function waitForJobResult(jobId, baseUrl, { timeoutMs = 60000, pollIntervalMs = 2000 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const status = await pollJobStatus(jobId, baseUrl);
    if (status.status === 'done') {
      return getJobResult(jobId, baseUrl);
    }
    if (status.status === 'error') {
      throw new Error(status.error || 'Job failed');
    }
    await new Promise(r => setTimeout(r, pollIntervalMs));
  }
  throw new Error(`Job ${jobId} timed out after ${timeoutMs}ms`);
}
