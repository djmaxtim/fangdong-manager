(function (global) {
  'use strict';

  // 默认预填阿里云同步接口地址与口令（房源、租客与共享码保持空白初始化状态）
  global.FANGDONG_CLOUD_DEFAULTS = {
    url: 'https://fangdongsync-djievpbmok.cn-hangzhou.fcapp.run',
    syncToken: 'fangdong2026'
  };
})(typeof window !== 'undefined' ? window : globalThis);
