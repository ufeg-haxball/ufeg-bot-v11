// Bound both HTTP response headers and body decoding. The explicit race also
// protects against adapters which do not implement AbortSignal cancellation.
async function fetchJson(fetchImpl, url, options = {}, { timeoutMs = 10000, errorFactory } = {}) {
  const controller = new AbortController();
  let timer;
  const timeoutError = () => errorFactory ? errorFactory('request_timeout')
    : Object.assign(new Error('request_timeout'), { code: 'request_timeout' });
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(timeoutError());
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetchImpl(url, { ...options, signal: controller.signal });
        const payload = typeof response.json === 'function' ? await response.json().catch(() => null) : null;
        return { response, payload };
      })(),
      deadline,
    ]);
  } finally { clearTimeout(timer); }
}

module.exports = { fetchJson };
