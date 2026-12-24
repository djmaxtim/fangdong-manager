(function (global) {
  'use strict';

  // 默认留空（初始化状态），由用户在 App「设置 -> 家庭多人实时云同步」中自行填写
  global.FANGDONG_CLOUD_DEFAULTS = {
    url: '',
    syncToken: ''
  };
})(typeof window !== 'undefined' ? window : globalThis);
