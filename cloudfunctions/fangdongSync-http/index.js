const http = require('http');
const tcb = require('@cloudbase/node-sdk');

const PORT = Number(process.env.PORT) || 9000;
const ENV_ID = process.env.TCB_ENV || process.env.SCF_NAMESPACE || '';
const COLLECTION = 'fangdong_buildings';
const SYNC_TOKEN = process.env.SYNC_TOKEN || '';

function getDb(req) {
  const opts = ENV_ID ? { env: ENV_ID } : {};
  const customId = process.env.TCB_SECRET_ID || process.env.SECRET_ID || '';
  const customKey = process.env.TCB_SECRET_KEY || process.env.SECRET_KEY || '';
  if (customId && customKey) {
    opts.secretId = customId;
    opts.secretKey = customKey;
  } else if (process.env.TENCENTCLOUD_SECRETID && process.env.TENCENTCLOUD_SECRETKEY) {
    opts.secretId = process.env.TENCENTCLOUD_SECRETID;
    opts.secretKey = process.env.TENCENTCLOUD_SECRETKEY;
    if (process.env.TENCENTCLOUD_SESSIONTOKEN) {
      opts.sessionToken = process.env.TENCENTCLOUD_SESSIONTOKEN;
    }
  } else if (req && req.headers && req.headers['x-cloudbase-credentials']) {
    try {
      const cred = JSON.parse(
        Buffer.from(req.headers['x-cloudbase-credentials'], 'base64').toString('utf8')
      );
      if (cred.tmpSecretId && cred.tmpSecretKey) {
        opts.secretId = cred.tmpSecretId;
        opts.secretKey = cred.tmpSecretKey;
        opts.sessionToken = cred.sessionToken;
      }
    } catch (e) {}
  }
  return tcb.init(opts).database();
}

function sendJson(res, statusCode, bodyObj) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-Sync-Token,Authorization'
  });
  res.end(JSON.stringify(bodyObj));
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    return sendJson(res, 200, { ok: true });
  }

  let raw = '';
  req.on('data', (chunk) => {
    raw += chunk;
    if (raw.length > 10 * 1024 * 1024) req.destroy();
  });

  req.on('end', async () => {
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch (e) {
      return sendJson(res, 400, { ok: false, message: 'JSON 格式错误' });
    }

    const token = req.headers['x-sync-token'] || body.token || '';
    if (SYNC_TOKEN && token !== SYNC_TOKEN) {
      return sendJson(res, 403, { ok: false, message: '同步口令不正确' });
    }

    const action = body.action || 'ping';
    const code = String(body.code || '').trim().toUpperCase();

    try {
      if (action === 'ping') {
        return sendJson(res, 200, {
          ok: true,
          provider: 'tencent_cloudbase_http',
          collection: COLLECTION,
          ts: Date.now()
        });
      }

      if (!code || code.length < 4) {
        return sendJson(res, 400, { ok: false, message: '共享码无效' });
      }

      const db = getDb(req);
      const col = db.collection(COLLECTION);

      if (action === 'meta') {
        const snap = await col.where({ code }).field({ revision: true, updatedAt: true }).get();
        const doc = snap.data && snap.data[0];
        if (!doc) return sendJson(res, 200, { ok: true, exists: false, revision: 0 });
        return sendJson(res, 200, {
          ok: true,
          exists: true,
          revision: Number(doc.revision || 0),
          updatedAt: Number(doc.updatedAt || 0)
        });
      }

      if (action === 'pull') {
        const snap = await col.where({ code }).get();
        const doc = snap.data && snap.data[0];
        if (!doc) return sendJson(res, 200, { ok: true, exists: false, revision: 0 });
        return sendJson(res, 200, {
          ok: true,
          exists: true,
          revision: Number(doc.revision || 0),
          updatedAt: Number(doc.updatedAt || 0),
          data: doc.data || null,
          media: doc.media || {}
        });
      }

      if (action === 'push') {
        const snap = await col.where({ code }).get();
        const doc = snap.data && snap.data[0];
        const nextRev = doc ? Number(doc.revision || 0) + 1 : 1;
        const now = Date.now();
        const mergedMedia = Object.assign({}, (doc && doc.media) || {}, body.media || {});

        if (doc && doc._id) {
          await col.doc(doc._id).update({
            data: body.data,
            media: mergedMedia,
            revision: nextRev,
            updatedAt: now,
            lastOperator: body.operator || '房东'
          });
        } else {
          await col.add({
            code,
            data: body.data,
            media: mergedMedia,
            revision: nextRev,
            updatedAt: now,
            lastOperator: body.operator || '房东'
          });
        }
        return sendJson(res, 200, { ok: true, revision: nextRev, updatedAt: now });
      }

      return sendJson(res, 400, { ok: false, message: `未知 action: ${action}` });
    } catch (err) {
      return sendJson(res, 500, { ok: false, message: err.message || '服务端异常' });
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`fangdongSync-http listening on port ${PORT}`);
});
