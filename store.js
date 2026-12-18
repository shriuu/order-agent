// Where the app's data lives: a JSON file on your laptop, or Upstash Redis (free tier) when hosted
// somewhere without a disk, such as Render's free plan. The Redis copy is encrypted with DATA_SECRET,
// because it holds people's Swiggy logins.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function fileStore(file) {
  return {
    name: 'file',
    async read() { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } },
    async write(data) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2));
      fs.renameSync(file + '.tmp', file); // write-then-rename so a crash never leaves half a file
    },
  };
}

// AES-256-GCM: tampering is detected, not just hidden.
export function encrypt(text, secret) {
  const key = crypto.createHash('sha256').update(secret).digest();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function decrypt(b64, secret) {
  const key = crypto.createHash('sha256').update(secret).digest();
  const raw = Buffer.from(b64, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

// Upstash's REST API: GET /get/<key>, POST /set/<key> with the value as the body.
export function redisStore(url, token, secret, key = 'order-agent:db') {
  if (!secret) throw new Error('Set DATA_SECRET to store data in Upstash (it encrypts Swiggy logins).');
  const call = async (p, init = {}) => {
    const res = await fetch(url.replace(/\/$/, '') + p, { ...init, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok || out.error) throw new Error(`Upstash ${res.status}: ${out.error || res.statusText}`);
    return out.result;
  };
  return {
    name: 'upstash',
    async read() {
      const v = await call(`/get/${key}`);
      if (!v) return null;
      // Never fall back to empty data here: the next save would wipe what is stored.
      try { return JSON.parse(decrypt(v, secret)); }
      catch { throw new Error('Stored data could not be decrypted. Was DATA_SECRET changed? Refusing to start so nothing is overwritten.'); }
    },
    async write(data) { await call(`/set/${key}`, { method: 'POST', body: encrypt(JSON.stringify(data), secret) }); },
  };
}

export function chooseStore(env, defaultFile) {
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    return redisStore(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN, env.DATA_SECRET);
  }
  return fileStore(env.DB_FILE || defaultFile);
}
