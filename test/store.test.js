import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { encrypt, decrypt, redisStore, chooseStore } from '../store.js';

test('encryption round-trips and detects tampering or the wrong secret', () => {
  const box = encrypt('{"tokens":"secret"}', 's1');
  assert.ok(!box.includes('secret'));
  assert.equal(decrypt(box, 's1'), '{"tokens":"secret"}');
  assert.throws(() => decrypt(box, 's2'));
  const raw = Buffer.from(box, 'base64'); raw[raw.length - 1] ^= 1;
  assert.throws(() => decrypt(raw.toString('base64'), 's1'));
});

test('Upstash storage needs a secret, and is chosen only when configured', () => {
  assert.throws(() => redisStore('https://x', 't', ''), /DATA_SECRET/);
  assert.equal(chooseStore({}, '/tmp/x.json').name, 'file');
  assert.equal(chooseStore({ UPSTASH_REDIS_REST_URL: 'https://x', UPSTASH_REDIS_REST_TOKEN: 't', DATA_SECRET: 's' }, '/tmp/x.json').name, 'upstash');
});

test('reads and writes through Upstash\'s REST API, encrypted', async () => {
  const kv = new Map();
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok') { res.statusCode = 401; return res.end('{"error":"Unauthorized"}'); }
    const [, op, key] = req.url.split('/');
    if (op === 'set') { kv.set(key, body); return res.end('{"result":"OK"}'); }
    res.end(JSON.stringify({ result: kv.get(key) ?? null }));
  });
  await new Promise(r => server.listen(0, r));
  const url = `http://localhost:${server.address().port}`;
  try {
    const s = redisStore(url, 'tok', 'secret');
    assert.equal(await s.read(), null); // empty database
    await s.write({ users: [{ phone: '9876543210' }] });
    assert.ok(![...kv.values()][0].includes('9876543210')); // stored encrypted
    assert.deepEqual(await s.read(), { users: [{ phone: '9876543210' }] });
    await assert.rejects(redisStore(url, 'wrong', 'secret').read(), /Upstash 401/);
    await assert.rejects(redisStore(url, 'tok', 'changed').read(), /DATA_SECRET/);
  } finally { server.close(); }
});
