(function (global) {
  'use strict';

  const S = global.FangdongStorage;
  const M = global.FangdongMediaDB;

  const POLL_INTERVAL_MS = 30000; // 前台 30 秒轻量心跳（切回前台与编辑时即时同步，大幅节省阿里云 FC/OSS 额度）
  const PUSH_DEBOUNCE_MS = 1500;  // 连续操作 1.5 秒防抖合并为 1 次推送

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
    listeners: new Set(),
    lifecycleBound: false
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

  async function getLocalMediaIds() {
    if (!M) return [];
    const all = await M.exportAllImages();
    return Object.keys(all || {});
  }

  async function pullAndMerge(code) {
    // 告知服务端本机已有哪些图片 ID，避免重复下载老照片，大幅节省 OSS 流量
    const knownMediaIds = await getLocalMediaIds();
    knownMediaIds.forEach((id) => state.syncedMediaIds.add(id));

    const res = await callHttp({ action: 'pull', code, knownMediaIds });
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
      const data = S.loadState();
      let media = undefined;
      const sentIds = [];
      if (includeMedia && M) {
        const allImgs = await M.exportAllImages();
        const batch = {};
        let batchBytes = 0;
        // 仅增量上传尚未同步的新图片，单次严格控制在 4MB 以内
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
      // 服务端执行 LWW 合并并直接返回最新 revision，省去推送前的额外 meta 请求（节省 50% 写入调用）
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
    }, PUSH_DEBOUNCE_MS);
  }

  async function checkUpdates() {
    if (!state.activeCode || !isConfigured() || state.isChecking || state.isPushing) return;
    // App 在后台或息屏时不发任何请求（0 费用）
    if (typeof document !== 'undefined' && document.hidden) return;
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

  function bindLifecycleListeners() {
    if (state.lifecycleBound) return;
    state.lifecycleBound = true;

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && state.activeCode && isConfigured()) {
          checkUpdates();
        }
      });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        if (state.activeCode && isConfigured()) {
          checkUpdates();
        }
      });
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
    bindLifecycleListeners();
    setStatus('connecting', '');
    try {
      const wasLocalEmpty = isLocalEmpty(S.loadState());
      const pullRes = await pullAndMerge(clean);
      if (!pullRes.merged || !wasLocalEmpty) {
        await pushLocal(clean, true);
      }
      state.pollTimer = setInterval(checkUpdates, POLL_INTERVAL_MS);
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
    syncNow: () => (state.activeCode ? pushLocal(state.activeCode, true) : Promise.resolve(false))
  };
})(typeof window !== 'undefined' ? window : globalThis);
