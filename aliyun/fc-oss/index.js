/**
 * 房东管家 - 阿里云函数计算 FC 3.0（Node.js 20）+ 阿里云 OSS 同步后端
 *
 * 环境变量（在 FC 控制台 -> 配置 -> 环境变量 中设置）：
 * - OSS_REGION: 例如 oss-cn-hangzhou（与函数同地域走内网，免流量费）
 * - OSS_BUCKET: 你的 OSS Bucket 名称，例如 fangdong-data
 * - OSS_ACCESS_KEY_ID: 阿里云 RAM 子账号 AccessKey ID（仅授予该 Bucket 读写权限）
 * - OSS_ACCESS_KEY_SECRET: 对应的 AccessKey Secret
 * - SYNC_TOKEN: （可选）自定义接口口令，建议设置以保护数据安全
 */
const OSS = require('ali-oss');

const SYNC_TOKEN = process.env.SYNC_TOKEN || '';

let ossClient = null;
function getOssClient() {
  if (ossClient) return ossClient;
  const region = process.env.OSS_REGION || 'oss-cn-hangzhou';
  ossClient = new OSS({
    region,
    bucket: process.env.OSS_BUCKET,
    accessKeyId: process.env.OSS_ACCESS_KEY_ID,
    accessKeySecret: process.env.OSS_ACCESS_KEY_SECRET,
    internal: true,
    secure: true
  });
  return ossClient;
}

function jsonResp(statusCode, bodyObj) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,X-Sync-Token,Authorization'
    },
    body: JSON.stringify(bodyObj)
  };
}

function parseBody(event) {
  let evt = event;
  if (Buffer.isBuffer(evt)) {
    try {
      evt = JSON.parse(evt.toString('utf8'));
    } catch (e) {
      return { method: 'POST', headers: {}, body: {} };
    }
  } else if (typeof evt === 'string') {
    try {
      evt = JSON.parse(evt);
    } catch (e) {
      return { method: 'POST', headers: {}, body: {} };
    }
  }

  const method =
    (evt && evt.requestContext && evt.requestContext.http && evt.requestContext.http.method) ||
    (evt && evt.httpMethod) ||
    'POST';
  const headers = (evt && evt.headers) || {};
  let body = {};

  if (evt && typeof evt.body === 'string') {
    try {
      const raw = evt.isBase64Encoded
        ? Buffer.from(evt.body, 'base64').toString('utf8')
        : evt.body;
      body = JSON.parse(raw || '{}');
    } catch (e) {
      body = {};
    }
  } else if (evt && evt.body && typeof evt.body === 'object') {
    body = evt.body;
  } else if (evt && evt.action) {
    body = evt;
  }

  return { method, headers, body };
}

function mergeListLWW(baseList, incomingList) {
  const map = new Map();
  (baseList || []).forEach((item) => {
    if (item && item.id) map.set(item.id, item);
  });
  (incomingList || []).forEach((item) => {
    if (!item || !item.id) return;
    const prev = map.get(item.id);
    if (!prev) {
      map.set(item.id, item);
    } else {
      const prevTs = Number(prev.updatedAt || 0);
      const nextTs = Number(item.updatedAt || 0);
      if (nextTs > prevTs || (nextTs === prevTs && item.deleted && !prev.deleted)) {
        map.set(item.id, item);
      }
    }
  });
  return Array.from(map.values());
}

function deduplicateRoomsByNo(rooms) {
  const byNo = new Map();
  const out = [];
  (rooms || []).forEach((r) => {
    if (!r || !r.id) return;
    if (r.deleted) {
      out.push(r);
      return;
    }
    const key = String(r.roomNo || '').trim();
    const prev = byNo.get(key);
    if (!prev) {
      byNo.set(key, r);
      out.push(r);
    } else {
      const keepNew =
        (r.status === 'occupied' && prev.status !== 'occupied') ||
        (r.status === prev.status && Number(r.updatedAt || 0) > Number(prev.updatedAt || 0));
      if (keepNew) {
        prev.deleted = true;
        prev.updatedAt = Math.max(Number(prev.updatedAt || 0), Number(r.updatedAt || 0));
        byNo.set(key, r);
        out.push(r);
      } else {
        r.deleted = true;
        r.updatedAt = Math.max(Number(prev.updatedAt || 0), Number(r.updatedAt || 0));
        out.push(r);
      }
    }
  });
  return out;
}

function mergeBuildingData(existingData, incomingData) {
  if (!existingData || typeof existingData !== 'object') return incomingData || {};
  if (!incomingData || typeof incomingData !== 'object') return existingData;
  const exSet = existingData.settings || {};
  const inSet = incomingData.settings || {};
  const mergedSettings =
    Number(inSet.updatedAt || 0) >= Number(exSet.updatedAt || 0)
      ? Object.assign({}, exSet, inSet)
      : Object.assign({}, inSet, exSet);
  return {
    schemaVersion: 1,
    settings: mergedSettings,
    rooms: deduplicateRoomsByNo(mergeListLWW(existingData.rooms, incomingData.rooms)),
    leases: mergeListLWW(existingData.leases, incomingData.leases),
    bills: mergeListLWW(existingData.bills, incomingData.bills)
  };
}

async function readBuildingDoc(code) {
  const client = getOssClient();
  const key = `fangdong-buildings/${code}.json`;
  try {
    const res = await client.get(key);
    return JSON.parse(res.content.toString('utf8'));
  } catch (err) {
    if (err && (err.code === 'NoSuchKey' || err.status === 404)) {
      return null;
    }
    throw err;
  }
}

async function writeBuildingDoc(code, doc) {
  const client = getOssClient();
  const key = `fangdong-buildings/${code}.json`;
  await client.put(key, Buffer.from(JSON.stringify(doc), 'utf8'), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

exports.handler = async (event) => {
  const { method, headers, body } = parseBody(event);
  if (method === 'OPTIONS') {
    return jsonResp(200, { ok: true });
  }

  const token = headers['x-sync-token'] || headers['X-Sync-Token'] || body.token || '';
  if (SYNC_TOKEN && token !== SYNC_TOKEN) {
    return jsonResp(403, { ok: false, message: '同步口令不正确' });
  }

  const action = body.action || 'ping';

  try {
    if (action === 'ping') {
      if (!process.env.OSS_BUCKET || !process.env.OSS_ACCESS_KEY_ID) {
        return jsonResp(500, { ok: false, message: '尚未配置 OSS 环境变量' });
      }
      return jsonResp(200, {
        ok: true,
        provider: 'aliyun_fc_oss',
        ts: Date.now(),
        message: '阿里云房东管家同步服务已就绪'
      });
    }

    const code = String(body.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,10}$/.test(code)) {
      return jsonResp(400, { ok: false, message: '楼栋共享码格式无效（需 4-10 位字母数字）' });
    }

    if (action === 'meta') {
      const doc = await readBuildingDoc(code);
      if (!doc) {
        return jsonResp(200, { ok: true, exists: false, revision: 0, updatedAt: 0 });
      }
      return jsonResp(200, {
        ok: true,
        exists: true,
        revision: Number(doc.revision) || 1,
        updatedAt: Number(doc.updatedAt) || 0
      });
    }

    if (action === 'pull') {
      const doc = await readBuildingDoc(code);
      if (!doc) {
        return jsonResp(200, { ok: true, exists: false, revision: 0, data: null, media: {} });
      }
      return jsonResp(200, {
        ok: true,
        exists: true,
        revision: Number(doc.revision) || 1,
        updatedAt: Number(doc.updatedAt) || 0,
        data: doc.data || null,
        media: doc.media || {}
      });
    }

    if (action === 'push') {
      const existing = await readBuildingDoc(code);
      const now = Date.now();
      const nextRev = existing ? (Number(existing.revision) || 1) + 1 : 1;
      const mergedData = mergeBuildingData(existing && existing.data, body.data || {});
      const mergedMedia = Object.assign({}, (existing && existing.media) || {}, body.media || {});
      const nextDoc = {
        code,
        revision: nextRev,
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now,
        lastOperator: String(body.operator || '房东'),
        data: mergedData,
        media: mergedMedia
      };
      await writeBuildingDoc(code, nextDoc);
      return jsonResp(200, { ok: true, exists: true, revision: nextRev, updatedAt: now });
    }

    return jsonResp(400, { ok: false, message: `未知操作: ${action}` });
  } catch (err) {
    return jsonResp(500, {
      ok: false,
      message: (err && err.message) || '阿里云同步服务执行异常'
    });
  }
};
