const fs = require('node:fs/promises');

// REST only: no Gateway connection, heartbeat, privileged intent or extra SDK.
function createDiscordClient({ token, fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  async function request(method, channelId, message, { file, nonce, signal } = {}, messageId) {
      let body;
      const payload = { ...message, allowed_mentions: { parse: [] },
        ...(method === 'POST' ? { nonce, enforce_nonce: true } : {}) };
      const headers = { Authorization: `Bot ${token}`,
        'User-Agent': 'DiscordBot (https://www.npmjs.com/package/node-haxball, 1.0.0) HaxBallRoomRelay' };
      if (file) {
        // Read one saved replay, away from physics callbacks. Never retain the
        // native recording buffer in the delivery queue.
        const info = await fs.stat(file.path).catch(error => {
          throw Object.assign(new Error('discord_replay_unavailable'), { permanent: error.code === 'ENOENT' });
        });
        if (info.size > 25 * 1024 * 1024) {
          throw Object.assign(new Error('discord_file_too_large'), { permanent: true });
        }
        body = new FormData();
        body.set('payload_json', JSON.stringify(payload));
        body.set('files[0]', new Blob([await fs.readFile(file.path)], { type: 'application/octet-stream' }), file.name);
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(payload);
      }
      let response;
      try {
        response = await fetchImpl(`https://discord.com/api/v10/channels/${channelId}/messages${messageId ? `/${messageId}` : ''}`, {
          method, headers, body,
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
        });
      } catch {
        // Fetch errors may contain URLs/headers. Do not expose raw exceptions.
        throw Object.assign(new Error('discord_network_unavailable'), { retryMs: 5000 });
      }
      const data = await response.json().catch(() => ({})) ?? {};
      const seconds = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) * 1000 : 0;
      const resetMs = response.headers.get('x-ratelimit-remaining') === '0'
        ? seconds(response.headers.get('x-ratelimit-reset-after')) : 0;
      if (!response.ok) {
        throw Object.assign(new Error(`discord_http_${response.status}`), {
          status: response.status,
          discordCode: Number(data.code) || null,
          permanent: [400, 413].includes(response.status),
          retryMs: response.status === 429
            ? Math.max(1000, seconds(data.retry_after), seconds(response.headers.get('retry-after')), resetMs)
            : [401, 403, 404].includes(response.status) ? 300000 : 5000,
          global: data.global === true || response.headers.get('x-ratelimit-global') === 'true',
        });
      }
      return { id: data.id, delayMs: resetMs };
  }
  return {
    send: (channelId, message, options) => request('POST', channelId, message, options),
    edit: (channelId, messageId, message, options) => request('PATCH', channelId, message, options, messageId),
  };
}

module.exports = { createDiscordClient };
