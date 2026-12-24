/**
 * 房东管家 - 阿里云函数计算 FC 3.0（Node.js 20）+ 阿里云 OSS 省费优化同步后端
 *
 * 省费设计：
 * 1. 元数据分离：fangdong-buildings/{code}/meta.json（~60字节），心跳检查极快且几乎零开销
 * 2. 数据与图片分离：data.json 仅存结构化房源/账单（~10KB），每张图片独立存 media/{id}.txt
 * 3. 增量拉取图片：客户端传 knownMediaIds，服务端只返回缺失的新照片，绝不重复下载大文件
 * 4. 同地域内网直连 OSS（internal: true），免 OSS 流量费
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

async function getJsonOrNull(key) {
  const client = getOssClient();
  try {
    const res = await client.get(key);
    return JSON.parse(res.content.toString('utf8'));
  } catch (err) {
    if (err && (err.code === 'NoSuchKey' || err.status === 404)) return null;
    throw err;
  }
}

async function putJson(key, obj) {
  const client = getOssClient();
  await client.put(key, Buffer.from(JSON.stringify(obj), 'utf8'), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function metaKey(code) {
  return `fangdong-buildings/${code}/meta.json`;
}

function dataKey(code) {
  return `fangdong-buildings/${code}/data.json`;
}

function mediaKey(code, imgId) {
  const safeId = String(imgId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return `fangdong-buildings/${code}/media/${safeId}.txt`;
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
        provider: 'aliyun_fc_oss_v2',
        ts: Date.now(),
        message: '阿里云房东管家省费同步服务已就绪'
      });
    }

    const code = String(body.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,10}$/.test(code)) {
      return jsonResp(400, { ok: false, message: '楼栋共享码格式无效（需 4-10 位字母数字）' });
    }

    if (action === 'meta') {
      const meta = await getJsonOrNull(metaKey(code));
      if (!meta) {
        // 兼容旧版单文件结构
        const legacy = await getJsonOrNull(`fangdong-buildings/${code}.json`);
        if (!legacy) return jsonResp(200, { ok: true, exists: false, revision: 0, updatedAt: 0 });
        return jsonResp(200, {
          ok: true,
          exists: true,
          revision: Number(legacy.revision) || 1,
          updatedAt: Number(legacy.updatedAt) || 0
        });
      }
      return jsonResp(200, {
        ok: true,
        exists: true,
        revision: Number(meta.revision) || 1,
        updatedAt: Number(meta.updatedAt) || 0
      });
    }

    if (action === 'pull') {
      let meta = await getJsonOrNull(metaKey(code));
      let docData = await getJsonOrNull(dataKey(code));
      let mediaIds = (meta && Array.isArray(meta.mediaIds) && meta.mediaIds) || [];

      if (!docData) {
        const legacy = await getJsonOrNull(`fangdong-buildings/${code}.json`);
        if (!legacy) {
          return jsonResp(200, { ok: true, exists: false, revision: 0, data: null, media: {} });
        }
        return jsonResp(200, {
          ok: true,
          exists: true,
          revision: Number(legacy.revision) || 1,
          updatedAt: Number(legacy.updatedAt) || 0,
          data: legacy.data || null,
          media: legacy.media || {}
        });
      }

      // 增量拉取图片：仅读取客户端缺失的照片（单次最多 4MB）
      const known = new Set(Array.isArray(body.knownMediaIds) ? body.knownMediaIds : []);
      const missingIds = mediaIds.filter((id) => !known.has(id));
      const media = {};
      let bytes = 0;
      const client = getOssClient();
      for (const id of missingIds) {
        try {
          const res = await client.get(mediaKey(code, id));
          const val = res.content.toString('utf8');
          if (bytes + val.length > 4 * 1024 * 1024) break;
          media[id] = val;
          bytes += val.length;
        } catch (e) {}
      }

      return jsonResp(200, {
        ok: true,
        exists: true,
        revision: Number((meta && meta.revision) || 1),
        updatedAt: Number((meta && meta.updatedAt) || 0),
        data: docData,
        media
      });
    }

    if (action === 'push') {
      const existingMeta = await getJsonOrNull(metaKey(code));
      const existingData = await getJsonOrNull(dataKey(code));
      const now = Date.now();
      const nextRev = existingMeta ? (Number(existingMeta.revision) || 1) + 1 : 1;
      const mergedData = mergeBuildingData(existingData, body.data || {});

      const mediaIdSet = new Set(
        (existingMeta && Array.isArray(existingMeta.mediaIds) && existingMeta.mediaIds) || []
      );
      const client = getOssClient();
      const incomingMedia = body.media && typeof body.media === 'object' ? body.media : {};
      for (const [id, dataUrl] of Object.entries(incomingMedia)) {
        if (id && typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
          await client.put(mediaKey(code, id), Buffer.from(dataUrl, 'utf8'), {
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
          mediaIdSet.add(id);
        }
      }

      await putJson(dataKey(code), mergedData);
      await putJson(metaKey(code), {
        code,
        revision: nextRev,
        updatedAt: now,
        lastOperator: String(body.operator || '房东'),
        mediaIds: Array.from(mediaIdSet)
      });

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
