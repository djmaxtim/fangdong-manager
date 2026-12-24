(function (global) {
  'use strict';

  function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  function todayStr(dateObj) {
    const d = dateObj ? new Date(dateObj) : new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function currentMonthStr(dateObj) {
    const d = dateObj ? new Date(dateObj) : new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  }

  function parseDate(str) {
    if (!str || typeof str !== 'string') return null;
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(str.trim());
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const da = Number(m[3]);
    const d = new Date(y, mo, da);
    if (d.getFullYear() !== y || d.getMonth() !== mo || d.getDate() !== da) return null;
    return d;
  }

  function diffDays(fromStr, toStr) {
    const a = parseDate(fromStr);
    const b = parseDate(toStr);
    if (!a || !b) return null;
    const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((utcB - utcA) / 86400000);
  }

  function addMonths(dateStr, months) {
    const d = parseDate(dateStr);
    if (!d) return '';
    const day = d.getDate();
    const target = new Date(d.getFullYear(), d.getMonth() + Number(months || 0), 1);
    const maxDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(day, maxDay));
    return todayStr(target);
  }

  function addDays(dateStr, days) {
    const d = parseDate(dateStr);
    if (!d) return '';
    d.setDate(d.getDate() + Number(days || 0));
    return todayStr(d);
  }

  function getMonthRange(ym) {
    const m = /^(\d{4})-(\d{2})$/.exec(ym || '');
    if (!m) return { start: todayStr(), end: todayStr() };
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const lastDay = new Date(y, mo, 0).getDate();
    return {
      start: `${y}-${pad2(mo)}-01`,
      end: `${y}-${pad2(mo)}-${pad2(lastDay)}`
    };
  }

  function shiftMonth(ym, delta) {
    const m = /^(\d{4})-(\d{2})$/.exec(ym || '');
    if (!m) return currentMonthStr();
    const d = new Date(Number(m[1]), Number(m[2]) - 1 + delta, 1);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  }

  function getDueDateInMonth(year, monthIndex, dueDay) {
    const day = Math.max(1, Math.min(31, Number(dueDay) || 1));
    const maxDay = new Date(year, monthIndex + 1, 0).getDate();
    return new Date(year, monthIndex, Math.min(day, maxDay));
  }

  function getNextDueDate(dueDay, refDateStr) {
    const ref = parseDate(refDateStr || todayStr()) || new Date();
    const refDay = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
    let candidate = getDueDateInMonth(ref.getFullYear(), ref.getMonth(), dueDay);
    if (candidate < refDay) {
      candidate = getDueDateInMonth(ref.getFullYear(), ref.getMonth() + 1, dueDay);
    }
    return todayStr(candidate);
  }

  function roundMoney(num) {
    const n = Number(num);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function formatMoney(num, withSymbol) {
    const val = roundMoney(num);
    const str = Number.isInteger(val) ? val.toFixed(0) : val.toFixed(2).replace(/0$/, '');
    return withSymbol ? `¥${str}` : str;
  }

  function formatMoneyFixed(num, withSymbol) {
    const val = roundMoney(num).toFixed(2);
    return withSymbol ? `¥${val}` : val;
  }

  function genId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix || 'id'}_${Date.now().toString(36)}_${rand}`;
  }

  function validateIdCard(idCard) {
    if (!idCard) return { valid: true, message: '' };
    const s = String(idCard).trim().toUpperCase();
    if (!/^\d{17}[\dX]$/.test(s)) {
      return { valid: false, message: '身份证号应为 18 位（最后一位可为 X）' };
    }
    const birth = `${s.slice(6, 10)}-${s.slice(10, 12)}-${s.slice(12, 14)}`;
    if (!parseDate(birth)) {
      return { valid: false, message: '身份证出生日期部分无效' };
    }
    const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
    const codes = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];
    let sum = 0;
    for (let i = 0; i < 17; i++) {
      sum += Number(s[i]) * weights[i];
    }
    if (codes[sum % 11] !== s[17]) {
      return { valid: false, message: '身份证校验位不正确，请核对' };
    }
    return { valid: true, message: '' };
  }

  function maskIdCard(idCard, enableMask) {
    if (!idCard) return '未填写';
    const s = String(idCard).trim();
    if (!enableMask || s.length < 10) return s;
    return `${s.slice(0, 6)}********${s.slice(-4)}`;
  }

  function maskPhone(phone, enableMask) {
    if (!phone) return '未填写';
    const s = String(phone).trim();
    if (!enableMask || s.length < 7) return s;
    return `${s.slice(0, 3)}****${s.slice(-4)}`;
  }

  function hashPin(pin) {
    if (!pin) return '';
    let h = 5381;
    const str = 'fd_pin_' + String(pin);
    for (let i = 0; i < str.length; i++) {
      h = ((h << 5) + h) ^ str.charCodeAt(i);
    }
    return (h >>> 0).toString(16);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function compressAndWatermarkImage(file, options) {
    const opts = Object.assign(
      {
        maxSide: 1200,
        quality: 0.72,
        watermark: ''
      },
      options || {}
    );
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('图片解码失败'));
        img.onload = () => {
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (w > opts.maxSide || h > opts.maxSide) {
            if (w >= h) {
              h = Math.round((h * opts.maxSide) / w);
              w = opts.maxSide;
            } else {
              w = Math.round((w * opts.maxSide) / h);
              h = opts.maxSide;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);

          if (opts.watermark && opts.watermark.trim()) {
            const wmText = `${opts.watermark.trim()} · ${todayStr()}`;
            ctx.save();
            const fontSize = Math.max(16, Math.round(Math.min(w, h) * 0.042));
            ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
            ctx.fillStyle = 'rgba(255, 255, 255, 0.38)';
            ctx.strokeStyle = 'rgba(15, 23, 42, 0.25)';
            ctx.lineWidth = 2;
            ctx.translate(w / 2, h / 2);
            ctx.rotate((-24 * Math.PI) / 180);
            const stepX = Math.max(240, fontSize * 15);
            const stepY = Math.max(120, fontSize * 6);
            for (let y = -h; y <= h; y += stepY) {
              for (let x = -w; x <= w; x += stepX) {
                ctx.strokeText(wmText, x, y);
                ctx.fillText(wmText, x, y);
              }
            }
            ctx.restore();
          }

          const dataUrl = canvas.toDataURL('image/jpeg', opts.quality);
          resolve(dataUrl);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    }
    return fallbackCopy(text);
  }

  function fallbackCopy(text) {
    return new Promise((resolve, reject) => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) resolve();
        else reject(new Error('复制失败'));
      } catch (err) {
        reject(err);
      }
    });
  }

  const api = {
    pad2,
    todayStr,
    currentMonthStr,
    parseDate,
    diffDays,
    addMonths,
    addDays,
    getMonthRange,
    shiftMonth,
    getNextDueDate,
    roundMoney,
    formatMoney,
    formatMoneyFixed,
    genId,
    validateIdCard,
    maskIdCard,
    maskPhone,
    hashPin,
    escapeHtml,
    compressAndWatermarkImage,
    copyText
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.FangdongUtils = api;
})(typeof window !== 'undefined' ? window : globalThis);
