import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const U = require('../www/js/utils.js');
const S = require('../www/js/storage.js');

test('账单计费：固定水费与含在房租内两种模式', () => {
  const fixedCalc = S.calculateBillBreakdown({
    rentAmount: 1500,
    waterMode: 'fixed',
    waterFee: 30,
    extraAdjustments: [{ name: '优惠', amount: -20 }]
  });
  assert.equal(fixedCalc.water.mode, 'fixed');
  assert.equal(fixedCalc.water.amount, 30);
  assert.equal(fixedCalc.totalAmount, 1510);

  const includedCalc = S.calculateBillBreakdown({
    rentAmount: 1500,
    waterMode: 'included',
    waterFee: 30
  });
  assert.equal(includedCalc.water.mode, 'included');
  assert.equal(includedCalc.water.amount, 0);
  assert.equal(includedCalc.totalAmount, 1500);
});

test('房态与提醒状态派生：空置、逾期、即将收租、合同将到期、正常', () => {
  const settings = { remindRentDays: 5, remindLeaseDays: 30 };

  // 1. 空置
  const vacant = S.deriveRoomStatus({ status: 'vacant' }, null, [], settings, '2026-12-24');
  assert.equal(vacant.code, 'vacant');

  const occRoom = { id: 'rm1', status: 'occupied', currentLeaseId: 'ls1' };
  const baseLease = {
    id: 'ls1',
    status: 'active',
    rentDueDay: 10,
    endDate: '2027-06-30'
  };

  // 2. 欠租逾期
  const overdue = S.deriveRoomStatus(
    occRoom,
    baseLease,
    [{ id: 'b1', leaseId: 'ls1', status: 'unpaid', totalAmount: 1600, paidAmount: 0, dueDate: '2026-12-10' }],
    settings,
    '2026-12-24'
  );
  assert.equal(overdue.code, 'overdue');
  assert.equal(overdue.unpaidTotal, 1600);

  // 3. 即将收租（提前 5 天内）
  const dueSoon = S.deriveRoomStatus(occRoom, baseLease, [], settings, '2026-12-06');
  assert.equal(dueSoon.code, 'due_soon');

  // 4. 合同将到期（30 天内）
  const expiring = S.deriveRoomStatus(
    occRoom,
    { ...baseLease, rentDueDay: 25, endDate: '2027-01-10' },
    [],
    settings,
    '2026-12-15'
  );
  assert.equal(expiring.code, 'expiring');

  // 5. 正常在租
  const normal = S.deriveRoomStatus(occRoom, baseLease, [], settings, '2026-12-15');
  assert.equal(normal.code, 'normal');

  // 6. 当日恰好是收租日，但本月账单已结清 -> 应显示正常在租，不再重复催租
  const paidOnDueDay = S.deriveRoomStatus(
    occRoom,
    { ...baseLease, rentDueDay: 24, payCycleMonths: 1 },
    [{ id: 'b2', leaseId: 'ls1', billMonth: '2026-12', status: 'paid', totalAmount: 2030, paidAmount: 2030, dueDate: '2026-12-24' }],
    settings,
    '2026-12-24'
  );
  assert.equal(paidOnDueDay.code, 'normal');
});

test('退租清算核算：应退押金与押金不足需补缴场景', () => {
  // 正常退押金
  const refundCase = S.calculateCheckoutSettlement({
    depositPaid: 2000,
    unpaidBillsTotal: 0,
    deductions: [{ name: '保洁费', amount: 100 }]
  });
  // 2000 - 100 = 1900
  assert.equal(refundCase.totalDeduct, 100);
  assert.equal(refundCase.netRefund, 1900);
  assert.equal(refundCase.tenantOwes, 0);

  // 押金不足抵扣，租客需补缴
  const oweCase = S.calculateCheckoutSettlement({
    depositPaid: 1000,
    unpaidBillsTotal: 1500,
    deductions: [{ name: '墙面修补', amount: 200 }]
  });
  // 1000 - (1500 + 200) = -700
  assert.equal(oweCase.netRefund, -700);
  assert.equal(oweCase.tenantOwes, 700);
});

test('身份证号校验位与隐私脱敏', () => {
  // 标准合法 18 位测试号（GB 11643-1999 校验通过）
  assert.equal(U.validateIdCard('11010519491231002X').valid, true);
  // 校验位错误
  assert.equal(U.validateIdCard('110105194912310021').valid, false);
  // 脱敏输出
  assert.equal(U.maskIdCard('11010519491231002X', true), '110105********002X');
  assert.equal(U.maskIdCard('11010519491231002X', false), '11010519491231002X');
});

test('多人协同 LWW 合并与墓碑删除不复活', () => {
  const local = {
    settings: { buildingName: 'A栋', pinHash: 'local_pin', updatedAt: 100 },
    rooms: [
      { id: 'r1', roomNo: '201', baseRent: 1500, updatedAt: 200, deleted: false },
      { id: 'r2', roomNo: '202', baseRent: 1600, updatedAt: 300, deleted: true }
    ],
    leases: [],
    bills: []
  };
  const remote = {
    settings: { buildingName: '阳光公寓', pinHash: 'remote_pin', updatedAt: 500 },
    rooms: [
      { id: 'r1', roomNo: '201', baseRent: 1800, updatedAt: 400, deleted: false },
      { id: 'r2', roomNo: '202', baseRent: 1600, updatedAt: 100, deleted: false },
      { id: 'r3', roomNo: '203', baseRent: 1700, updatedAt: 250, deleted: false }
    ],
    leases: [],
    bills: []
  };

  const merged = S.mergeStates(local, remote);
  assert.equal(merged.settings.buildingName, '阳光公寓');
  // 本机 PIN 隐私锁不被远端覆盖
  assert.equal(merged.settings.pinHash, 'local_pin');

  const r1 = merged.rooms.find((r) => r.id === 'r1');
  const r2 = merged.rooms.find((r) => r.id === 'r2');
  const r3 = merged.rooms.find((r) => r.id === 'r3');
  assert.equal(r1.baseRent, 1800);
  assert.equal(r2.deleted, true); // 较新的本地墓碑删除不会复活
  assert.equal(r3.roomNo, '203');
});

test('新设备加入共享码：空白本机不覆盖远端 & 同名房号自动去重不异常增加', () => {
  // 场景1：新安装空白手机加入已有云端数据的家庭组
  const freshLocal = S.createEmptyState();
  const cloudData = {
    settings: { buildingName: '阳光楼', defaultWaterFee: 40, updatedAt: 1000 },
    rooms: [{ id: 'rm_a', roomNo: '201', status: 'occupied', updatedAt: 1000, deleted: false }],
    leases: [{ id: 'ls_a', roomId: 'rm_a', tenantName: '张三', status: 'active', updatedAt: 1000, deleted: false }],
    bills: []
  };
  const joined = S.mergeStates(freshLocal, cloudData);
  assert.equal(joined.settings.buildingName, '阳光楼');
  assert.equal(joined.settings.defaultWaterFee, 40);
  assert.equal(joined.rooms.filter((r) => !r.deleted).length, 1);

  // 场景2：新手机加入前自建了一个空置测试房 201，与云端已出租的 201 房号冲突 -> 自动去重保留在租房
  const localWithDup = {
    settings: { buildingName: '我的出租屋', updatedAt: 0 },
    rooms: [{ id: 'rm_local_test', roomNo: '201', status: 'vacant', updatedAt: 9999, deleted: false }],
    leases: [],
    bills: []
  };
  const deduped = S.mergeStates(localWithDup, cloudData);
  const active201 = deduped.rooms.filter((r) => !r.deleted && r.roomNo === '201');
  assert.equal(active201.length, 1);
  assert.equal(active201[0].id, 'rm_a');
  assert.equal(active201[0].status, 'occupied');
});
