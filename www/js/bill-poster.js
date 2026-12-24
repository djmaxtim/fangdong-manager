(function (global) {
  'use strict';

  const U = global.FangdongUtils;

  function buildWechatReminderText(bill, settings) {
    const building = (settings && settings.buildingName) || '出租屋';
    const remain = U.roundMoney((bill.totalAmount || 0) - (bill.paidAmount || 0));
    const lines = [];
    lines.push(`【${building} · ${bill.roomNo}室 房租水费账单】`);
    lines.push(`租客：${bill.tenantName || '租客'}`);
    lines.push(`账单周期：${bill.periodStart} 至 ${bill.periodEnd}`);
    lines.push(`应收日期：${bill.dueDate}`);
    lines.push(`------------------------------`);
    lines.push(`1. 房租：¥${U.formatMoney(bill.rentAmount)}`);
    if (bill.water && bill.water.mode === 'included') {
      lines.push(`2. 水费：已包含在房租内`);
    } else if (bill.water && bill.water.amount > 0) {
      lines.push(`2. 水费（固定月费）：¥${U.formatMoney(bill.water.amount)}`);
    } else {
      lines.push(`2. 水费：¥0`);
    }
    let idx = 3;
    (bill.extraAdjustments || []).forEach((f) => {
      const sign = f.amount >= 0 ? '' : '-';
      lines.push(`${idx++}. ${f.name}：${sign}¥${U.formatMoney(Math.abs(f.amount))}`);
    });
    lines.push(`------------------------------`);
    lines.push(`账单合计：¥${U.formatMoneyFixed(bill.totalAmount)}`);
    if (bill.paidAmount > 0 && remain > 0) {
      lines.push(`已收金额：¥${U.formatMoneyFixed(bill.paidAmount)}`);
      lines.push(`本次待缴：¥${U.formatMoneyFixed(remain)}`);
    }
    if (bill.note) {
      lines.push(`备注：${bill.note}`);
    }
    if (settings && settings.paymentNote) {
      lines.push(settings.paymentNote);
    }
    return lines.join('\n');
  }

  function buildCheckoutReminderText(lease, summary, settings) {
    const building = (settings && settings.buildingName) || '出租屋';
    const lines = [];
    lines.push(`【${building} · ${lease.roomNo}室 退租押金结算单】`);
    lines.push(`租客：${lease.tenantName}`);
    lines.push(`租期：${lease.startDate} 至 ${summary.checkoutDate}`);
    lines.push(`------------------------------`);
    lines.push(`原实收押金：+¥${U.formatMoneyFixed(summary.depositPaid)}`);
    if (summary.extraRefundTotal > 0) {
      summary.extraRefunds.forEach((r) => {
        lines.push(`补退-${r.name}：+¥${U.formatMoneyFixed(r.amount)}`);
      });
    }
    if (summary.unpaidBillsTotal > 0) {
      lines.push(`抵扣未结清账单：-¥${U.formatMoneyFixed(summary.unpaidBillsTotal)}`);
    }
    (summary.deductions || []).forEach((d) => {
      lines.push(`扣款-${d.name}：-¥${U.formatMoneyFixed(d.amount)}`);
    });
    lines.push(`------------------------------`);
    if (summary.netRefund >= 0) {
      lines.push(`结算结果：房东应退押金 ¥${U.formatMoneyFixed(summary.netRefund)}`);
    } else {
      lines.push(`结算结果：押金不足抵扣，租客需补缴 ¥${U.formatMoneyFixed(summary.tenantOwes)}`);
    }
    if (summary.note) lines.push(`备注：${summary.note}`);
    return lines.join('\n');
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function wrapLines(ctx, text, maxWidth) {
    const words = String(text || '').split('');
    const lines = [];
    let current = '';
    for (let i = 0; i < words.length; i++) {
      const test = current + words[i];
      if (ctx.measureText(test).width > maxWidth && current) {
        lines.push(current);
        current = words[i];
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function renderBillPoster(bill, settings) {
    const W = 750;
    const pad = 40;
    const cardW = W - pad * 2;
    const items = [];
    items.push({
      title: '房屋租金',
      sub: `${bill.periodStart} ~ ${bill.periodEnd}`,
      amount: `¥${U.formatMoneyFixed(bill.rentAmount)}`
    });
    if (bill.water) {
      items.push({
        title: '水费',
        sub: bill.water.mode === 'included' ? '已包含在房租内' : '每月固定水费',
        amount: bill.water.mode === 'included' ? '已含' : `¥${U.formatMoneyFixed(bill.water.amount)}`
      });
    }
    (bill.extraAdjustments || []).forEach((f) => {
      items.push({
        title: f.name,
        sub: '临时调整项',
        amount: `${f.amount >= 0 ? '' : '-'}¥${U.formatMoneyFixed(Math.abs(f.amount))}`
      });
    });

    const rowH = 84;
    const headerH = 210;
    const summaryH = 165;
    const footerH = 115;
    const H = headerH + items.length * rowH + summaryH + footerH + 60;

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // 背景
    ctx.fillStyle = '#EEF2F8';
    ctx.fillRect(0, 0, W, H);

    // 顶部蓝色渐变头
    const grad = ctx.createLinearGradient(0, 0, W, 240);
    grad.addColorStop(0, '#1D4ED8');
    grad.addColorStop(1, '#2563EB');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, 235);

    const fontFamily = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = `500 24px ${fontFamily}`;
    ctx.fillText((settings && settings.buildingName) || '房东管家', pad, 62);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 42px ${fontFamily}`;
    ctx.fillText(`${bill.roomNo}室 房租水费账单`, pad, 120);

    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `500 24px ${fontFamily}`;
    ctx.fillText(`租客：${bill.tenantName || '租客'}    账单月份：${bill.billMonth}`, pad, 166);

    // 主体白色卡片
    const cardY = 195;
    const cardH = H - cardY - 36;
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 8;
    roundRect(ctx, pad, cardY, cardW, cardH, 24);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.restore();

    // 明细行
    let y = cardY + 34;
    const innerPad = 32;
    items.forEach((it, idx) => {
      if (idx > 0) {
        ctx.strokeStyle = '#F1F5F9';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(pad + innerPad, y - 10);
        ctx.lineTo(pad + cardW - innerPad, y - 10);
        ctx.stroke();
      }
      ctx.fillStyle = '#0F172A';
      ctx.font = `600 28px ${fontFamily}`;
      ctx.fillText(it.title, pad + innerPad, y + 26);

      ctx.fillStyle = '#64748B';
      ctx.font = `400 21px ${fontFamily}`;
      ctx.fillText(it.sub, pad + innerPad, y + 58);

      ctx.fillStyle = '#0F172A';
      ctx.font = `700 30px ${fontFamily}`;
      const amtW = ctx.measureText(it.amount).width;
      ctx.fillText(it.amount, pad + cardW - innerPad - amtW, y + 36);

      y += rowH;
    });

    // 汇总高亮区
    y += 12;
    roundRect(ctx, pad + innerPad, y, cardW - innerPad * 2, 130, 18);
    ctx.fillStyle = '#EFF6FF';
    ctx.fill();

    ctx.fillStyle = '#1E40AF';
    ctx.font = `600 24px ${fontFamily}`;
    ctx.fillText(`应收日期：${bill.dueDate}`, pad + innerPad + 24, y + 46);

    const remain = U.roundMoney((bill.totalAmount || 0) - (bill.paidAmount || 0));
    const statusLabel =
      bill.status === 'paid'
        ? '状态：已结清'
        : bill.paidAmount > 0
          ? `已收 ¥${U.formatMoney(bill.paidAmount)}，待收 ¥${U.formatMoney(remain)}`
          : '状态：待支付';
    ctx.fillStyle = bill.status === 'paid' ? '#059669' : '#D97706';
    ctx.font = `500 22px ${fontFamily}`;
    ctx.fillText(statusLabel, pad + innerPad + 24, y + 92);

    const totalText = `¥${U.formatMoneyFixed(bill.totalAmount)}`;
    ctx.fillStyle = '#1D4ED8';
    ctx.font = `800 44px ${fontFamily}`;
    const totalW = ctx.measureText(totalText).width;
    ctx.fillText(totalText, pad + cardW - innerPad - 24 - totalW, y + 84);

    // 底部提示
    y += 164;
    const noteText =
      (bill.note ? `备注：${bill.note}  ` : '') +
      ((settings && settings.paymentNote) || '请核对账单明细并按时转账，谢谢！');
    ctx.fillStyle = '#64748B';
    ctx.font = `400 21px ${fontFamily}`;
    const noteLines = wrapLines(ctx, noteText, cardW - innerPad * 2).slice(0, 3);
    noteLines.forEach((line, i) => {
      ctx.fillText(line, pad + innerPad, y + i * 30);
    });

    return canvas.toDataURL('image/png');
  }

  function renderCheckoutPoster(lease, summary, settings) {
    const W = 750;
    const pad = 40;
    const cardW = W - pad * 2;
    const items = [
      { title: '实收押金', sub: '入住时缴纳', amount: `+¥${U.formatMoneyFixed(summary.depositPaid)}`, color: '#059669' }
    ];
    if (summary.unpaidBillsTotal > 0) {
      items.push({
        title: '抵扣未结清账单',
        sub: '历史欠缴房租水费',
        amount: `-¥${U.formatMoneyFixed(summary.unpaidBillsTotal)}`,
        color: '#DC2626'
      });
    }
    (summary.deductions || []).forEach((d) => {
      items.push({
        title: `扣款：${d.name}`,
        sub: '退房验收扣项',
        amount: `-¥${U.formatMoneyFixed(d.amount)}`,
        color: '#DC2626'
      });
    });
    (summary.extraRefunds || []).forEach((r) => {
      items.push({
        title: `补退：${r.name}`,
        sub: '额外退还项',
        amount: `+¥${U.formatMoneyFixed(r.amount)}`,
        color: '#059669'
      });
    });

    const rowH = 82;
    const H = 220 + items.length * rowH + 220;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const fontFamily = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(0, 0, W, H);

    const grad = ctx.createLinearGradient(0, 0, W, 230);
    grad.addColorStop(0, '#0F766E');
    grad.addColorStop(1, '#0D9488');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, 225);

    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = `500 24px ${fontFamily}`;
    ctx.fillText((settings && settings.buildingName) || '房东管家', pad, 60);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 40px ${fontFamily}`;
    ctx.fillText(`${lease.roomNo}室 退租清算单`, pad, 118);

    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `500 23px ${fontFamily}`;
    ctx.fillText(`租客：${lease.tenantName}    退租日期：${summary.checkoutDate}`, pad, 162);

    const cardY = 190;
    const cardH = H - cardY - 36;
    roundRect(ctx, pad, cardY, cardW, cardH, 24);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();

    let y = cardY + 34;
    const innerPad = 32;
    items.forEach((it, idx) => {
      if (idx > 0) {
        ctx.strokeStyle = '#F1F5F9';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(pad + innerPad, y - 8);
        ctx.lineTo(pad + cardW - innerPad, y - 8);
        ctx.stroke();
      }
      ctx.fillStyle = '#0F172A';
      ctx.font = `600 27px ${fontFamily}`;
      ctx.fillText(it.title, pad + innerPad, y + 26);

      ctx.fillStyle = '#64748B';
      ctx.font = `400 21px ${fontFamily}`;
      ctx.fillText(it.sub, pad + innerPad, y + 56);

      ctx.fillStyle = it.color || '#0F172A';
      ctx.font = `700 29px ${fontFamily}`;
      const w = ctx.measureText(it.amount).width;
      ctx.fillText(it.amount, pad + cardW - innerPad - w, y + 36);
      y += rowH;
    });

    y += 16;
    roundRect(ctx, pad + innerPad, y, cardW - innerPad * 2, 120, 18);
    ctx.fillStyle = summary.netRefund >= 0 ? '#ECFDF5' : '#FEF2F2';
    ctx.fill();

    ctx.fillStyle = summary.netRefund >= 0 ? '#065F46' : '#991B1B';
    ctx.font = `700 28px ${fontFamily}`;
    ctx.fillText(summary.netRefund >= 0 ? '房东应退押金' : '租客需补缴', pad + innerPad + 24, y + 70);

    const resVal = `¥${U.formatMoneyFixed(Math.abs(summary.netRefund))}`;
    ctx.font = `800 44px ${fontFamily}`;
    const resW = ctx.measureText(resVal).width;
    ctx.fillText(resVal, pad + cardW - innerPad - 24 - resW, y + 76);

    return canvas.toDataURL('image/png');
  }

  async function shareOrDownloadPoster(dataUrl, fileName, title) {
    try {
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      const file = new File([blob], fileName, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: title || '房东管家账单',
          files: [file]
        });
        return 'shared';
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
    }
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return 'downloaded';
  }

  global.FangdongPoster = {
    buildWechatReminderText,
    buildCheckoutReminderText,
    renderBillPoster,
    renderCheckoutPoster,
    shareOrDownloadPoster
  };
})(typeof window !== 'undefined' ? window : globalThis);
