(function (global) {
  'use strict';

  const S = global.FangdongStorage;
  const M = global.FangdongMediaDB;

  const state = {
    status: 'offline', // 'offline' | 'connecting' | 'online' | 'syncing' | 'error'
    pollTimer: null,
    pushTimer: null,
    isPushing: false,
    isChecking: false,
    pendingPush: false,
    pendingIncludeMedia: false,
    syncedMediaIds: new Set(),
    activeCode: '',
    lastRevision: 0,
    lastSyncTime: '',
    lastError: '',
    listeners: new Set()
  };

  function isConfigured() {
    const cfg = S.getCloudConfig();
    return Boolean(cfg && cfg.url && /^https?:\/\//i.test(cfg.url));
  }

  function formatNow() {
    const d = new Date();
    const p = (n) => (n < 10 ? '0' + n : '' + n);
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function emit(evt) {
    state.listeners.forEach((fn) => {
      try {
        fn(evt);
      } catch (e) {}
    });
  }

  function setStatus(next, errMsg) {
    state.status = next;
    if (errMsg !== undefined) state.lastError = errMsg;
    emit({
      type: 'status',
      status: next,
      lastSyncTime: state.lastSyncTime,
      lastError: state.lastError
    });
  }

  function subscribe(fn) {
    state.listeners.add(fn);
    return () => state.listeners.delete(fn);
  }

  function getInfo() {
    return {
      status: state.status,
      activeCode: state.activeCode,
      lastRevision: state.lastRevision,
      lastSyncTime: state.lastSyncTime,
      lastError: state.lastError,
      configured: isConfigured()
    };
  }

  async function callHttp(bodyObj) {
    const cfg = S.getCloudConfig();
    const payload = Object.assign({}, bodyObj, cfg.syncToken ? { token: cfg.syncToken } : {});
    const resp = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(payload)
    });
    const text = await resp.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error(`同步服务返回非 JSON (HTTP ${resp.status})`);
    }
    if (!resp.ok || (data && data.ok === false)) {
      throw new Error((data && data.message) || `请求失败 (HTTP ${resp.status})`);
    }
    return data;
  }

  async function testConnection() {
    if (!isConfigured()) {
      throw new Error('请先填写云同步服务地址');
    }
    return callHttp({ action: 'ping' });
  }

  async function pullAndMerge(code) {
    const res = await callHttp({ action: 'pull', code });
    if (res && res.exists && res.data) {
      const local = S.loadState();
      const merged = S.mergeStates(local, res.data);
      S.saveState(merged, 'remote_sync');
      if (res.media && typeof res.media === 'object' && M) {
        await M.importImages(res.media);
        Object.keys(res.media).forEach((id) => state.syncedMediaIds.add(id));
      }
      state.lastRevision = Number(res.revision || 0);
      state.lastSyncTime = formatNow();
      emit({ type: 'pulled', revision: state.lastRevision });
      return { merged: true, revision: state.lastRevision };
    }
    return { merged: false, revision: 0 };
  }

  function isLocalEmpty(st) {
    if (!st) return true;
    const hasRooms = (st.rooms || []).some((r) => !r.deleted);
    const hasLeases = (st.leases || []).some((l) => !l.deleted);
    const hasBills = (st.bills || []).some((b) => !b.deleted);
    return !hasRooms && !hasLeases && !hasBills && !Number((st.settings && st.settings.updatedAt) || 0);
  }

  async function pushLocal(code, includeMedia) {
    if (!code || !isConfigured()) return false;
    if (state.isPushing) {
      state.pendingPush = true;
      if (includeMedia) state.pendingIncludeMedia = true;
      return false;
    }
    state.isPushing = true;
    setStatus('syncing', '');
    try {
      // 推送前先检查远端是否有更新版本，若有则先拉取合并，避免覆盖他人刚做的修改
      const meta = await callHttp({ action: 'meta', code });
      if (meta && meta.exists && Number(meta.revision || 0) > state.lastRevision) {
        await pullAndMerge(code);
      }

      const data = S.loadState();
      let media = undefined;
      const sentIds = [];
      if (includeMedia && M) {
        const allImgs = await M.exportAllImages();
        const batch = {};
        let batchBytes = 0;
        // 增量打包未同步的图片，单次请求严格控制在 4MB 以内（兼容阿里云 FC 6MB 限制）
        for (const [id, dataUrl] of Object.entries(allImgs)) {
          if (state.syncedMediaIds.has(id)) continue;
          const size = dataUrl.length + id.length + 16;
          if (batchBytes + size > 4 * 1024 * 1024) break;
          batch[id] = dataUrl;
          batchBytes += size;
          sentIds.push(id);
        }
        if (sentIds.length > 0) {
          media = batch;
        }
      }
      const res = await callHttp({
        action: 'push',
        code,
        data,
        media,
        operator: (data.settings && data.settings.operatorName) || '房东'
      });
      sentIds.forEach((id) => state.syncedMediaIds.add(id));
      if (res && res.revision) {
        state.lastRevision = Number(res.revision);
      }
      state.lastSyncTime = formatNow();
      setStatus('online', '');
      return true;
    } catch (err) {
      setStatus('error', err.message || '推送同步失败');
      return false;
    } finally {
      state.isPushing = false;
      if (state.pendingPush) {
        const nextMedia = state.pendingIncludeMedia;
        state.pendingPush = false;
        state.pendingIncludeMedia = false;
        schedulePush(nextMedia);
      }
    }
  }

  function schedulePush(includeMedia) {
    if (!state.activeCode || !isConfigured()) return;
    if (state.pushTimer) clearTimeout(state.pushTimer);
    state.pushTimer = setTimeout(() => {
      pushLocal(state.activeCode, includeMedia);
    }, 800);
  }

  async function checkUpdates() {
    if (!state.activeCode || !isConfigured() || state.isChecking || state.isPushing) return;
    state.isChecking = true;
    try {
      const res = await callHttp({ action: 'meta', code: state.activeCode });
      if (res && res.exists && Number(res.revision || 0) > state.lastRevision) {
        await pullAndMerge(state.activeCode);
      }
      if (state.status !== 'online') setStatus('online', '');
    } catch (err) {
      setStatus('error', err.message || '检查更新失败');
    } finally {
      state.isChecking = false;
    }
  }

  async function connect(code) {
    stop();
    const clean = String(code || S.getSyncCode() || '').trim().toUpperCase();
    if (!clean || !isConfigured()) {
      setStatus('offline', '');
      return false;
    }
    state.activeCode = clean;
    S.setSyncCode(clean);
    setStatus('connecting', '');
    try {
      const wasLocalEmpty = isLocalEmpty(S.loadState());
      const pullRes = await pullAndMerge(clean);
      // 只有当云端尚无数据，或本机已有非空数据时才推送；新设备纯空白加入只拉取不反推
      if (!pullRes.merged || !wasLocalEmpty) {
        await pushLocal(clean, true);
      }
      state.pollTimer = setInterval(checkUpdates, 4500);
      setStatus('online', '');
      return pullRes;
    } catch (err) {
      setStatus('error', err.message || '连接同步服务失败');
      return false;
    }
  }

  function stop() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    if (state.pushTimer) {
      clearTimeout(state.pushTimer);
      state.pushTimer = null;
    }
    state.activeCode = '';
    state.lastRevision = 0;
    state.syncedMediaIds.clear();
    setStatus('offline', '');
  }

  // 监听本地业务数据变更自动防抖同步
  if (S && S.subscribe) {
    S.subscribe((reason) => {
      if (reason === 'remote_sync') return;
      if (state.activeCode && isConfigured()) {
        schedulePush(reason === 'checkin' || reason === 'lease_update');
      }
    });
  }

  global.FangdongSync = {
    isConfigured,
    subscribe,
    getInfo,
    testConnection,
    connect,
    stop,
    syncNow: () => (state.activeCode ? pushLocal(state.activeCode, true) : Promise.resolve())
  };
})(typeof window !== 'undefined' ? window : globalThis);
