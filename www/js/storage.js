(function (global) {
  'use strict';

  const U =
    typeof module !== 'undefined' && module.exports && !global.FangdongUtils
      ? require('./utils.js')
      : global.FangdongUtils;

  const STORAGE_KEY = 'fangdong_manager_v1';
  const CLOUD_KEY = 'fangdong_cloud_cfg_v1';
  const SYNC_CODE_KEY = 'fangdong_sync_code_v1';

  const DEFAULT_SETTINGS = {
    buildingName: '我的出租屋',
    defaultWaterMode: 'fixed', // 'fixed' | 'included'
    defaultWaterFee: 20,
    remindRentDays: 5,
    remindLeaseDays: 30,
    paymentNote: '请微信或支付宝转账，转账时请备注房号，谢谢配合！',
    watermarkText: '仅供租房登记使用',
    maskSensitive: true,
    pinHash: '',
    operatorName: '房东',
    updatedAt: 0
  };

  function createEmptyState() {
    return {
      schemaVersion: 1,
      settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
      rooms: [],
      leases: [],
      bills: []
    };
  }

  function hasLocalStorage() {
    try {
      return typeof localStorage !== 'undefined';
    } catch (e) {
      return false;
    }
  }

  let memState = createEmptyState();
  const listeners = new Set();

  function notifyChange(reason) {
    listeners.forEach((fn) => {
      try {
        fn(reason || 'update');
      } catch (e) {}
    });
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function normalizeState(raw) {
    const base = createEmptyState();
    if (!raw || typeof raw !== 'object') return base;
    base.settings = Object.assign({}, DEFAULT_SETTINGS, raw.settings || {});
    base.rooms = Array.isArray(raw.rooms) ? raw.rooms : [];
    base.leases = Array.isArray(raw.leases) ? raw.leases : [];
    base.bills = Array.isArray(raw.bills) ? raw.bills : [];
    return base;
  }

  function loadState() {
    if (!hasLocalStorage()) return memState;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createEmptyState();
      memState = normalizeState(JSON.parse(raw));
      return memState;
    } catch (e) {
      return createEmptyState();
    }
  }

  function saveState(nextState, reason) {
    memState = normalizeState(nextState);
    if (hasLocalStorage()) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(memState));
      } catch (e) {
        console.error('保存本地数据失败:', e);
      }
    }
    notifyChange(reason || 'save');
    return memState;
  }

  /* ==================== 核心计算引擎（纯函数，便于单测） ==================== */

  function calculateBillBreakdown(input) {
    const rentAmount = U.roundMoney(input.rentAmount || 0);
    const waterMode = input.waterMode === 'included' ? 'included' : 'fixed';
    const waterAmount = waterMode === 'included' ? 0 : U.roundMoney(input.waterFee || 0);

    const extraAdjustments = (input.extraAdjustments || [])
      .filter((f) => f && f.name && Number(f.amount))
      .map((f) => ({ name: String(f.name).trim(), amount: U.roundMoney(f.amount) }));
    const extraSum = extraAdjustments.reduce((acc, f) => U.roundMoney(acc + f.amount), 0);

    const totalAmount = U.roundMoney(rentAmount + waterAmount + extraSum);

    return {
      rentAmount,
      water: {
        mode: waterMode,
        amount: waterAmount
      },
      extraAdjustments,
      extraSum,
      totalAmount
    };
  }

  function calculateCheckoutSettlement(input) {
    const depositPaid = U.roundMoney(input.depositPaid || 0);
    const unpaidBillsTotal = U.roundMoney(input.unpaidBillsTotal || 0);

    const deductions = (input.deductions || [])
      .filter((d) => d && d.name && Number(d.amount))
      .map((d) => ({ name: String(d.name).trim(), amount: U.roundMoney(d.amount) }));
    const deductionTotal = deductions.reduce((acc, d) => U.roundMoney(acc + d.amount), 0);

    const refunds = (input.extraRefunds || [])
      .filter((r) => r && r.name && Number(r.amount))
      .map((r) => ({ name: String(r.name).trim(), amount: U.roundMoney(r.amount) }));
    const extraRefundTotal = refunds.reduce((acc, r) => U.roundMoney(acc + r.amount), 0);

    const totalDeduct = U.roundMoney(unpaidBillsTotal + deductionTotal);
    const netRefund = U.roundMoney(depositPaid + extraRefundTotal - totalDeduct);

    return {
      depositPaid,
      unpaidBillsTotal,
      deductions,
      deductionTotal,
      extraRefunds: refunds,
      extraRefundTotal,
      totalDeduct,
      netRefund, // >= 0 房东应退租客；< 0 租客需补缴 Math.abs(netRefund)
      tenantOwes: netRefund < 0 ? U.roundMoney(Math.abs(netRefund)) : 0
    };
  }

  function deriveRoomStatus(room, lease, roomBills, settings, today) {
    const refToday = today || U.todayStr();
    const remindRentDays = Number((settings && settings.remindRentDays) || 5);
    const remindLeaseDays = Number((settings && settings.remindLeaseDays) || 30);

    if (!room || room.status !== 'occupied' || !lease || lease.status !== 'active') {
      return {
        code: 'vacant',
        label: '空置',
        badgeClass: 'badge-vacant',
        unpaidTotal: 0,
        overdueCount: 0,
        daysToRentDue: null,
        daysToLeaseEnd: null,
        hintText: '点击办理入住'
      };
    }

    const activeBills = (roomBills || []).filter((b) => !b.deleted && b.leaseId === lease.id);
    let unpaidTotal = 0;
    let overdueCount = 0;
    let earliestDueDays = null;

    activeBills.forEach((b) => {
      if (b.status !== 'paid') {
        const remain = U.roundMoney((b.totalAmount || 0) - (b.paidAmount || 0));
        if (remain > 0) {
          unpaidTotal = U.roundMoney(unpaidTotal + remain);
          const d = U.diffDays(refToday, b.dueDate);
          if (d !== null && d < 0) {
            overdueCount++;
          }
          if (d !== null && (earliestDueDays === null || d < earliestDueDays)) {
            earliestDueDays = d;
          }
        }
      }
    });

    const daysToLeaseEnd = lease.endDate ? U.diffDays(refToday, lease.endDate) : null;
    const paidMonths = new Set(
      activeBills.filter((b) => b.status === 'paid' && b.billMonth).map((b) => b.billMonth)
    );
    let nextDueDate = U.getNextDueDate(lease.rentDueDay || 1, refToday);
    if (paidMonths.has(nextDueDate.slice(0, 7))) {
      nextDueDate = U.addMonths(nextDueDate, lease.payCycleMonths || 1);
    }
    const daysToNextRent = U.diffDays(refToday, nextDueDate);
    const effectiveRentDays = earliestDueDays !== null ? earliestDueDays : daysToNextRent;

    if (overdueCount > 0) {
      return {
        code: 'overdue',
        label: '欠租逾期',
        badgeClass: 'badge-overdue',
        unpaidTotal,
        overdueCount,
        daysToRentDue: earliestDueDays,
        daysToLeaseEnd,
        hintText: `欠缴 ¥${U.formatMoney(unpaidTotal)}`
      };
    }

    if (unpaidTotal > 0 || (effectiveRentDays !== null && effectiveRentDays <= remindRentDays)) {
      const hint =
        unpaidTotal > 0
          ? `待收 ¥${U.formatMoney(unpaidTotal)}`
          : effectiveRentDays === 0
            ? '今日收租'
            : `${effectiveRentDays}天后收租`;
      return {
        code: 'due_soon',
        label: '即将收租',
        badgeClass: 'badge-due',
        unpaidTotal,
        overdueCount: 0,
        daysToRentDue: effectiveRentDays,
        daysToLeaseEnd,
        hintText: hint
      };
    }

    if (daysToLeaseEnd !== null && daysToLeaseEnd <= remindLeaseDays) {
      const hint =
        daysToLeaseEnd < 0
          ? `合同已超期${Math.abs(daysToLeaseEnd)}天`
          : daysToLeaseEnd === 0
            ? '合同今日到期'
            : `${daysToLeaseEnd}天后到期`;
      return {
        code: 'expiring',
        label: '合同将到期',
        badgeClass: 'badge-expiring',
        unpaidTotal: 0,
        overdueCount: 0,
        daysToRentDue: effectiveRentDays,
        daysToLeaseEnd,
        hintText: hint
      };
    }

    return {
      code: 'normal',
      label: '在租',
      badgeClass: 'badge-normal',
      unpaidTotal: 0,
      overdueCount: 0,
      daysToRentDue: effectiveRentDays,
      daysToLeaseEnd,
      hintText: `${lease.rentDueDay || 1}号收租`
    };
  }

  /* ==================== 多人协同 LWW 合并 + 墓碑删除 ==================== */

  function mergeCollectionLWW(localList, remoteList) {
    const map = new Map();
    (localList || []).forEach((item) => {
      if (item && item.id) map.set(item.id, item);
    });
    (remoteList || []).forEach((item) => {
      if (!item || !item.id) return;
      const existing = map.get(item.id);
      if (!existing) {
        map.set(item.id, item);
      } else {
        const localTs = Number(existing.updatedAt || 0);
        const remoteTs = Number(item.updatedAt || 0);
        if (remoteTs > localTs) {
          map.set(item.id, item);
        } else if (remoteTs === localTs && item.deleted && !existing.deleted) {
          map.set(item.id, item);
        }
      }
    });
    return Array.from(map.values());
  }

  function deduplicateRoomsByNo(rooms) {
    const byNo = new Map();
    const result = [];
    (rooms || []).forEach((r) => {
      if (!r || !r.id) return;
      if (r.deleted) {
        result.push(r);
        return;
      }
      const key = String(r.roomNo || '').trim();
      const prev = byNo.get(key);
      if (!prev) {
        byNo.set(key, r);
        result.push(r);
      } else {
        // 避免新设备在加入共享码前自建同名测试房导致重复：优先保留「在租」房间，否则保留最新修改
        const keepNew =
          (r.status === 'occupied' && prev.status !== 'occupied') ||
          (r.status === prev.status && Number(r.updatedAt || 0) > Number(prev.updatedAt || 0));
        if (keepNew) {
          prev.deleted = true;
          prev.updatedAt = Math.max(Number(prev.updatedAt || 0), Number(r.updatedAt || 0));
          byNo.set(key, r);
          result.push(r);
        } else {
          r.deleted = true;
          r.updatedAt = Math.max(Number(prev.updatedAt || 0), Number(r.updatedAt || 0));
          result.push(r);
        }
      }
    });
    return result;
  }

  function mergeStates(localRaw, remoteRaw) {
    const local = normalizeState(localRaw);
    const remote = normalizeState(remoteRaw);
    const localSetTs = Number(local.settings.updatedAt || 0);
    const remoteSetTs = Number(remote.settings.updatedAt || 0);
    const mergedSettings =
      remoteSetTs >= localSetTs
        ? Object.assign({}, local.settings, remote.settings)
        : Object.assign({}, remote.settings, local.settings);

    // 保护本机隐私锁与操作人名不被远端强行覆盖
    mergedSettings.pinHash = local.settings.pinHash || '';
    mergedSettings.operatorName = local.settings.operatorName || mergedSettings.operatorName;

    return {
      schemaVersion: 1,
      settings: mergedSettings,
      rooms: deduplicateRoomsByNo(mergeCollectionLWW(local.rooms, remote.rooms)),
      leases: mergeCollectionLWW(local.leases, remote.leases),
      bills: mergeCollectionLWW(local.bills, remote.bills)
    };
  }

  /* ==================== 业务 CRUD 封装 ==================== */

  function getActiveRooms(state) {
    const st = state || loadState();
    return st.rooms
      .filter((r) => !r.deleted)
      .sort((a, b) => {
        if (Number(a.floor) !== Number(b.floor)) return Number(a.floor) - Number(b.floor);
        return String(a.roomNo).localeCompare(String(b.roomNo), 'zh-CN', { numeric: true });
      });
  }

  function getActiveLeaseForRoom(room, state) {
    if (!room || !room.currentLeaseId) return null;
    const st = state || loadState();
    return (
      st.leases.find((l) => !l.deleted && l.id === room.currentLeaseId && l.status === 'active') ||
      null
    );
  }

  function updateSettings(patch) {
    const st = loadState();
    st.settings = Object.assign({}, st.settings, patch, { updatedAt: Date.now() });
    return saveState(st, 'settings');
  }

  function upsertRoom(roomData) {
    const st = loadState();
    const now = Date.now();
    const floorNum = Number(roomData.floor) || 1;
    const roomNoStr = String(roomData.roomNo || '').trim();
    if (!roomNoStr) throw new Error('房号不能为空');

    if (roomData.id) {
      const idx = st.rooms.findIndex((r) => r.id === roomData.id);
      if (idx >= 0) {
        st.rooms[idx] = Object.assign({}, st.rooms[idx], roomData, {
          floor: floorNum,
          roomNo: roomNoStr,
          updatedAt: now
        });
        return saveState(st, 'room_update');
      }
    }

    const dup = st.rooms.find((r) => !r.deleted && r.roomNo === roomNoStr);
    if (dup) throw new Error(`房号 ${roomNoStr} 已存在`);

    const newRoom = {
      id: U.genId('rm'),
      floor: floorNum,
      roomNo: roomNoStr,
      layout: roomData.layout || '朝南',
      baseRent: U.roundMoney(roomData.baseRent || 600),
      baseDeposit: U.roundMoney(
        roomData.baseDeposit != null ? roomData.baseDeposit : roomData.baseRent || 600
      ),
      waterMode: roomData.waterMode || st.settings.defaultWaterMode || 'fixed',
      waterFixedFee: U.roundMoney(
        roomData.waterFixedFee != null ? roomData.waterFixedFee : st.settings.defaultWaterFee || 20
      ),
      status: 'vacant',
      currentLeaseId: '',
      note: roomData.note || '',
      updatedAt: now,
      deleted: false
    };
    st.rooms.push(newRoom);
    saveState(st, 'room_add');
    return newRoom;
  }

  function batchCreateRooms(cfg) {
    const st = loadState();
    const startFloor = Math.max(1, Number(cfg.startFloor) || 1);
    const endFloor = Math.max(startFloor, Number(cfg.endFloor) || startFloor);
    const roomsPerFloor = Math.max(1, Math.min(30, Number(cfg.roomsPerFloor) || 4));
    const baseRent = U.roundMoney(cfg.baseRent || 600);
    const baseDeposit = U.roundMoney(cfg.baseDeposit != null ? cfg.baseDeposit : baseRent);
    const layout = cfg.layout || '朝南';
    const existingNos = new Set(st.rooms.filter((r) => !r.deleted).map((r) => r.roomNo));
    const now = Date.now();
    let created = 0;

    for (let f = startFloor; f <= endFloor; f++) {
      for (let idx = 1; idx <= roomsPerFloor; idx++) {
        const roomNo = `${f}${U.pad2(idx)}`;
        if (existingNos.has(roomNo)) continue;
        st.rooms.push({
          id: U.genId('rm'),
          floor: f,
          roomNo,
          layout,
          baseRent,
          baseDeposit,
          waterMode: cfg.waterMode || st.settings.defaultWaterMode || 'fixed',
          waterFixedFee: U.roundMoney(
            cfg.waterFixedFee != null ? cfg.waterFixedFee : st.settings.defaultWaterFee || 20
          ),
          status: 'vacant',
          currentLeaseId: '',
          note: '',
          updatedAt: now,
          deleted: false
        });
        existingNos.add(roomNo);
        created++;
      }
    }
    if (created > 0) saveState(st, 'room_batch');
    return created;
  }

  function deleteRoom(roomId) {
    const st = loadState();
    const room = st.rooms.find((r) => r.id === roomId && !r.deleted);
    if (!room) return;
    if (room.status === 'occupied') {
      throw new Error('该房间当前有租客在租，请先办理退租清算');
    }
    room.deleted = true;
    room.updatedAt = Date.now();
    saveState(st, 'room_delete');
  }

  function checkInTenant(roomId, leaseInput) {
    const st = loadState();
    const room = st.rooms.find((r) => r.id === roomId && !r.deleted);
    if (!room) throw new Error('房间不存在');
    if (room.status === 'occupied') throw new Error('该房间已出租');

    const now = Date.now();
    const leaseId = U.genId('ls');
    const startDate = leaseInput.startDate || U.todayStr();
    const endDate = leaseInput.endDate || U.addMonths(startDate, 12);
    const startDay = Number((startDate.split('-')[2] || '1'));
    const rentDueDay = Math.max(
      1,
      Math.min(31, Number(leaseInput.rentDueDay) || startDay)
    );
    const waterMode = leaseInput.waterMode || room.waterMode || st.settings.defaultWaterMode || 'fixed';
    const waterFixedFee =
      waterMode === 'included'
        ? 0
        : U.roundMoney(
            leaseInput.waterFixedFee != null
              ? leaseInput.waterFixedFee
              : room.waterFixedFee != null
                ? room.waterFixedFee
                : st.settings.defaultWaterFee || 20
          );

    const lease = {
      id: leaseId,
      roomId: room.id,
      roomNo: room.roomNo,
      status: 'active',
      tenantName: String(leaseInput.tenantName || '').trim(),
      phone: String(leaseInput.phone || '').trim(),
      idCardNo: String(leaseInput.idCardNo || '').trim().toUpperCase(),
      emergencyContact: String(leaseInput.emergencyContact || '').trim(),
      occupantsCount: Math.max(1, Number(leaseInput.occupantsCount) || 1),
      startDate,
      endDate,
      actualCheckoutDate: '',
      payCycleMonths: Number(leaseInput.payCycleMonths) || 1,
      rentDueDay,
      monthlyRent: U.roundMoney(leaseInput.monthlyRent || room.baseRent),
      depositPaid: U.roundMoney(
        leaseInput.depositPaid != null ? leaseInput.depositPaid : room.baseDeposit
      ),
      depositStatus: 'held',
      waterMode,
      waterFixedFee,
      idCardFrontImgId: leaseInput.idCardFrontImgId || '',
      idCardBackImgId: leaseInput.idCardBackImgId || '',
      contractImgIds: Array.isArray(leaseInput.contractImgIds) ? leaseInput.contractImgIds : [],
      checkoutSummary: null,
      note: String(leaseInput.note || '').trim(),
      updatedAt: now,
      deleted: false
    };

    if (!lease.tenantName) throw new Error('请输入租客姓名');

    st.leases.push(lease);
    room.status = 'occupied';
    room.currentLeaseId = leaseId;
    room.waterMode = waterMode;
    room.waterFixedFee = waterFixedFee;
    room.updatedAt = now;

    // 可选：入住时自动生成首期房租账单
    if (leaseInput.createFirstBill) {
      const cycleMonths = lease.payCycleMonths || 1;
      const rentTotal = U.roundMoney(lease.monthlyRent * cycleMonths);
      const waterTotal = waterMode === 'included' ? 0 : U.roundMoney(waterFixedFee * cycleMonths);
      const periodEnd = U.addDays(U.addMonths(startDate, cycleMonths), -1);
      const billMonth = startDate.slice(0, 7);
      const totalAmount = U.roundMoney(rentTotal + waterTotal);
      const isPaid = !!leaseInput.firstBillPaid;

      st.bills.push({
        id: U.genId('bl'),
        roomId: room.id,
        roomNo: room.roomNo,
        leaseId: lease.id,
        tenantName: lease.tenantName,
        billMonth,
        periodStart: startDate,
        periodEnd,
        dueDate: startDate,
        rentAmount: rentTotal,
        water: {
          mode: waterMode,
          amount: waterTotal
        },
        extraAdjustments: [],
        totalAmount,
        paidAmount: isPaid ? totalAmount : 0,
        status: isPaid ? 'paid' : 'unpaid',
        payMethod: isPaid ? 'wechat' : '',
        paidAt: isPaid ? U.todayStr() : '',
        note: `入住首期房租（${cycleMonths}个月）`,
        updatedAt: now,
        deleted: false
      });
    }

    saveState(st, 'checkin');
    return lease;
  }

  function updateLease(leaseId, patch) {
    const st = loadState();
    const lease = st.leases.find((l) => l.id === leaseId && !l.deleted);
    if (!lease) throw new Error('租约不存在');
    const cleanPatch = Object.assign({}, patch);
    if (cleanPatch.monthlyRent != null) cleanPatch.monthlyRent = U.roundMoney(cleanPatch.monthlyRent);
    if (cleanPatch.depositPaid != null) cleanPatch.depositPaid = U.roundMoney(cleanPatch.depositPaid);
    if (cleanPatch.waterFixedFee != null) {
      cleanPatch.waterFixedFee = U.roundMoney(cleanPatch.waterFixedFee);
    }
    if (cleanPatch.payCycleMonths != null) {
      cleanPatch.payCycleMonths = Math.max(1, Number(cleanPatch.payCycleMonths) || 1);
    }
    if (cleanPatch.rentDueDay != null) {
      cleanPatch.rentDueDay = Math.max(1, Math.min(31, Number(cleanPatch.rentDueDay) || 1));
    }
    Object.assign(lease, cleanPatch, { updatedAt: Date.now() });
    saveState(st, 'lease_update');
    return lease;
  }

  function createOrUpdateBill(billInput) {
    const st = loadState();
    const now = Date.now();
    const room = st.rooms.find((r) => r.id === billInput.roomId && !r.deleted);
    if (!room) throw new Error('房间不存在');
    const lease =
      st.leases.find((l) => l.id === (billInput.leaseId || room.currentLeaseId) && !l.deleted) ||
      null;

    const waterMode =
      billInput.waterMode ||
      (lease && lease.waterMode) ||
      room.waterMode ||
      st.settings.defaultWaterMode ||
      'fixed';
    const waterFee =
      waterMode === 'included'
        ? 0
        : billInput.waterFee != null
          ? Number(billInput.waterFee)
          : lease && lease.waterFixedFee != null
            ? lease.waterFixedFee
            : room.waterFixedFee != null
              ? room.waterFixedFee
              : st.settings.defaultWaterFee || 20;

    const calc = calculateBillBreakdown({
      rentAmount: billInput.rentAmount,
      waterMode,
      waterFee,
      extraAdjustments: billInput.extraAdjustments
    });

    const billMonth = billInput.billMonth || U.currentMonthStr();
    const range = U.getMonthRange(billMonth);
    const dueDay = (lease && lease.rentDueDay) || 1;
    const maxMonthDay = Number(range.end.split('-')[2] || 28);
    const defaultDue = `${billMonth}-${U.pad2(Math.min(maxMonthDay, dueDay))}`;

    let bill;
    if (billInput.id) {
      bill = st.bills.find((b) => b.id === billInput.id && !b.deleted);
    }

    if (bill) {
      bill.billMonth = billMonth;
      bill.periodStart = billInput.periodStart || bill.periodStart || range.start;
      bill.periodEnd = billInput.periodEnd || bill.periodEnd || range.end;
      bill.dueDate = billInput.dueDate || bill.dueDate || defaultDue;
      bill.rentAmount = calc.rentAmount;
      bill.water = calc.water;
      bill.extraAdjustments = calc.extraAdjustments;
      bill.totalAmount = calc.totalAmount;
      bill.note = billInput.note != null ? billInput.note : bill.note;
      if (bill.paidAmount >= bill.totalAmount && bill.totalAmount > 0) {
        bill.status = 'paid';
      } else if (bill.paidAmount > 0) {
        bill.status = 'partial';
      } else {
        bill.status = 'unpaid';
      }
      bill.updatedAt = now;
    } else {
      bill = {
        id: U.genId('bl'),
        roomId: room.id,
        roomNo: room.roomNo,
        leaseId: lease ? lease.id : '',
        tenantName: lease ? lease.tenantName : billInput.tenantName || '',
        billMonth,
        periodStart: billInput.periodStart || range.start,
        periodEnd: billInput.periodEnd || range.end,
        dueDate: billInput.dueDate || defaultDue,
        rentAmount: calc.rentAmount,
        water: calc.water,
        extraAdjustments: calc.extraAdjustments,
        totalAmount: calc.totalAmount,
        paidAmount: 0,
        status: 'unpaid',
        payMethod: '',
        paidAt: '',
        note: billInput.note || '',
        updatedAt: now,
        deleted: false
      };
      st.bills.push(bill);
    }

    room.updatedAt = now;

    saveState(st, 'bill_save');
    return bill;
  }

  function recordBillPayment(billId, payAmount, payMethod, paidAt, note) {
    const st = loadState();
    const bill = st.bills.find((b) => b.id === billId && !b.deleted);
    if (!bill) throw new Error('账单不存在');

    const addAmt = U.roundMoney(payAmount);
    if (addAmt <= 0) throw new Error('收款金额必须大于 0');

    bill.paidAmount = U.roundMoney((bill.paidAmount || 0) + addAmt);
    if (bill.paidAmount >= bill.totalAmount) {
      bill.paidAmount = bill.totalAmount;
      bill.status = 'paid';
    } else {
      bill.status = 'partial';
    }
    bill.payMethod = payMethod || bill.payMethod || 'wechat';
    bill.paidAt = paidAt || U.todayStr();
    if (note) {
      bill.note = bill.note ? `${bill.note}；${note}` : note;
    }
    bill.updatedAt = Date.now();
    saveState(st, 'bill_pay');
    return bill;
  }

  function deleteBill(billId) {
    const st = loadState();
    const bill = st.bills.find((b) => b.id === billId && !b.deleted);
    if (!bill) return;
    bill.deleted = true;
    bill.updatedAt = Date.now();
    saveState(st, 'bill_delete');
  }

  function executeCheckout(roomId, checkoutInput) {
    const st = loadState();
    const now = Date.now();
    const room = st.rooms.find((r) => r.id === roomId && !r.deleted);
    if (!room) throw new Error('房间不存在');
    const lease = st.leases.find((l) => l.id === room.currentLeaseId && !l.deleted);
    if (!lease) throw new Error('未找到当前在租租约');

    const unpaidBills = st.bills.filter(
      (b) => !b.deleted && b.leaseId === lease.id && b.status !== 'paid'
    );
    const unpaidBillsTotal = unpaidBills.reduce(
      (acc, b) => U.roundMoney(acc + (b.totalAmount - (b.paidAmount || 0))),
      0
    );

    const summary = calculateCheckoutSettlement({
      depositPaid: lease.depositPaid,
      unpaidBillsTotal,
      deductions: checkoutInput.deductions || [],
      extraRefunds: checkoutInput.extraRefunds || []
    });

    const checkoutDate = checkoutInput.checkoutDate || U.todayStr();
    // 结清原欠费账单标记（已从押金扣除或补缴）
    unpaidBills.forEach((b) => {
      b.paidAmount = b.totalAmount;
      b.status = 'paid';
      b.payMethod = 'deposit_offset';
      b.paidAt = checkoutDate;
      b.note = (b.note ? b.note + '；' : '') + '退租清算押金抵扣';
      b.updatedAt = now;
    });

    lease.status = 'ended';
    lease.actualCheckoutDate = checkoutDate;
    lease.depositStatus = 'refunded';
    lease.checkoutSummary = Object.assign({}, summary, {
      checkoutDate,
      note: checkoutInput.note || '',
      settledAt: now
    });
    lease.updatedAt = now;

    room.status = 'vacant';
    room.currentLeaseId = '';
    room.updatedAt = now;

    saveState(st, 'checkout');
    return { lease, summary };
  }

  /* ==================== CSV / JSON 导出与云配置 ==================== */

  function exportBillsCsv(billMonth) {
    const st = loadState();
    const list = st.bills
      .filter((b) => !b.deleted && (!billMonth || b.billMonth === billMonth))
      .sort((a, b) => String(a.roomNo).localeCompare(String(b.roomNo), 'zh-CN', { numeric: true }));

    const headers = [
      '账单月份',
      '房号',
      '租客',
      '房租(元)',
      '水费方式',
      '水费(元)',
      '其他调整(元)',
      '应收总额(元)',
      '实收金额(元)',
      '状态',
      '收款方式',
      '收款日期',
      '备注'
    ];

    const statusMap = { paid: '已结清', partial: '部分已收', unpaid: '待收' };
    const methodMap = {
      wechat: '微信',
      alipay: '支付宝',
      cash: '现金',
      bank: '银行卡',
      deposit_offset: '押金抵扣',
      '': ''
    };

    const rows = list.map((b) => {
      const other = U.roundMoney(
        (b.extraAdjustments || []).reduce((s, f) => s + Number(f.amount || 0), 0)
      );
      return [
        b.billMonth,
        b.roomNo,
        b.tenantName,
        b.rentAmount,
        b.water && b.water.mode === 'included' ? '含在房租内' : '固定月费',
        b.water ? b.water.amount : 0,
        other,
        b.totalAmount,
        b.paidAmount || 0,
        statusMap[b.status] || b.status,
        methodMap[b.payMethod || ''] || b.payMethod || '',
        b.paidAt || '',
        (b.note || '').replace(/[\r\n,]/g, ' ')
      ]
        .map((v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`)
        .join(',');
    });

    return '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
  }

  function getCloudConfig() {
    const defaults = global.FANGDONG_CLOUD_DEFAULTS || { url: '', syncToken: '' };
    if (!hasLocalStorage()) {
      return {
        url: String(defaults.url || '').trim(),
        syncToken: String(defaults.syncToken || '').trim()
      };
    }
    try {
      const raw = localStorage.getItem(CLOUD_KEY);
      if (!raw) {
        return {
          url: String(defaults.url || '').trim(),
          syncToken: String(defaults.syncToken || '').trim()
        };
      }
      const saved = JSON.parse(raw) || {};
      return {
        url: String(saved.url || '').trim() || String(defaults.url || '').trim(),
        syncToken: String(saved.syncToken || '').trim() || String(defaults.syncToken || '').trim()
      };
    } catch (e) {
      return {
        url: String(defaults.url || '').trim(),
        syncToken: String(defaults.syncToken || '').trim()
      };
    }
  }

  function saveCloudConfig(cfg) {
    if (!hasLocalStorage()) return;
    localStorage.setItem(
      CLOUD_KEY,
      JSON.stringify({
        url: String(cfg.url || '').trim(),
        syncToken: String(cfg.syncToken || '').trim()
      })
    );
  }

  function getSyncCode() {
    if (!hasLocalStorage()) return '';
    return (localStorage.getItem(SYNC_CODE_KEY) || '').trim().toUpperCase();
  }

  function setSyncCode(code) {
    if (!hasLocalStorage()) return;
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) localStorage.removeItem(SYNC_CODE_KEY);
    else localStorage.setItem(SYNC_CODE_KEY, clean);
  }

  function generateSyncCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 6; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  const api = {
    DEFAULT_SETTINGS,
    createEmptyState,
    loadState,
    saveState,
    subscribe,
    calculateBillBreakdown,
    calculateCheckoutSettlement,
    deriveRoomStatus,
    mergeCollectionLWW,
    mergeStates,
    getActiveRooms,
    getActiveLeaseForRoom,
    updateSettings,
    upsertRoom,
    batchCreateRooms,
    deleteRoom,
    checkInTenant,
    updateLease,
    createOrUpdateBill,
    recordBillPayment,
    deleteBill,
    executeCheckout,
    exportBillsCsv,
    getCloudConfig,
    saveCloudConfig,
    getSyncCode,
    setSyncCode,
    generateSyncCode
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.FangdongStorage = api;
})(typeof window !== 'undefined' ? window : globalThis);
