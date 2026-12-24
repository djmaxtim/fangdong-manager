(function () {
  'use strict';

  const U = window.FangdongUtils;
  const S = window.FangdongStorage;
  const M = window.FangdongMediaDB;
  const Sync = window.FangdongSync;
  const Poster = window.FangdongPoster;

  const ui = {
    tab: 'rooms',
    roomFilter: 'all',
    searchQuery: '',
    billingMonth: U.currentMonthStr(),
    billingSubTab: 'bills', // 'bills' | 'meter'
    billStatusFilter: 'all',
    statsMonth: U.currentMonthStr(),
    statsMode: 'month', // 'month' | 'year'
    pinInput: '',
    unlocked: false
  };

  let toastTimer = null;

  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  function openModal(html, onBind) {
    const overlay = document.getElementById('modalOverlay');
    const sheet = document.getElementById('modalSheet');
    sheet.innerHTML = html;
    overlay.classList.remove('hidden');
    const closeBtn = sheet.querySelector('[data-close-modal]');
    if (closeBtn) closeBtn.onclick = closeModal;
    if (typeof onBind === 'function') onBind(sheet);
  }

  function closeModal() {
    document.getElementById('modalOverlay').classList.add('hidden');
    document.getElementById('modalSheet').innerHTML = '';
  }

  function openLightbox(dataUrl, actionsHtml, onBind) {
    const lb = document.getElementById('lightbox');
    document.getElementById('lightboxImg').src = dataUrl;
    const act = document.getElementById('lightboxActions');
    act.innerHTML = actionsHtml || '';
    lb.classList.remove('hidden');
    if (typeof onBind === 'function') onBind(act);
  }

  function closeLightbox() {
    document.getElementById('lightbox').classList.add('hidden');
    document.getElementById('lightboxImg').src = '';
  }

  function updateSyncPill() {
    const pill = document.getElementById('syncPill');
    if (!pill) return;
    const info = Sync.getInfo();
    pill.className = 'sync-pill ' + info.status;
    if (info.status === 'online') {
      pill.textContent = `已同步 ${info.activeCode}`;
    } else if (info.status === 'syncing' || info.status === 'connecting') {
      pill.textContent = '同步中...';
    } else if (info.status === 'error') {
      pill.textContent = '同步异常';
    } else {
      pill.textContent = '离线本地';
    }
  }

  /* ==================== 主渲染调度 ==================== */

  function render() {
    const st = S.loadState();
    const titleEl = document.getElementById('headerTitle');
    const actionsEl = document.getElementById('headerActions');
    titleEl.textContent = st.settings.buildingName || '房东管家';
    updateSyncPill();

    document.querySelectorAll('#bottomNav .nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === ui.tab);
    });

    if (ui.tab === 'rooms') {
      actionsEl.innerHTML = '';
      renderRoomsTab(st);
    } else if (ui.tab === 'billing') {
      actionsEl.innerHTML = `<button type="button" class="top-btn" id="btnExportCsvTop">导出表格</button>`;
      document.getElementById('btnExportCsvTop').onclick = () => downloadCsv(ui.billingMonth);
      renderBillingTab(st);
    } else if (ui.tab === 'stats') {
      actionsEl.innerHTML = `<button type="button" class="top-btn" id="btnHistoryLeasesTop">历史租客</button>`;
      document.getElementById('btnHistoryLeasesTop').onclick = () => openHistoryLeasesModal();
      renderStatsTab(st);
    } else {
      actionsEl.innerHTML = '';
      renderSettingsTab(st);
    }
  }

  /* ==================== Tab 1: 房态看板 ==================== */

  function renderRoomsTab(st) {
    const main = document.getElementById('mainContent');
    const rooms = S.getActiveRooms(st);
    const today = U.todayStr();
    const curMonth = U.currentMonthStr();

    let occupiedCount = 0;
    let overdueCount = 0;
    let dueSoonCount = 0;
    let expiringCount = 0;

    const enriched = rooms.map((r) => {
      const lease = S.getActiveLeaseForRoom(r, st);
      const roomBills = st.bills.filter((b) => !b.deleted && b.roomId === r.id);
      const statusInfo = S.deriveRoomStatus(r, lease, roomBills, st.settings, today);
      if (r.status === 'occupied') occupiedCount++;
      if (statusInfo.code === 'overdue') overdueCount++;
      if (statusInfo.code === 'due_soon') dueSoonCount++;
      if (statusInfo.code === 'expiring') expiringCount++;
      return { room: r, lease, statusInfo };
    });

    const monthBills = st.bills.filter((b) => !b.deleted && b.billMonth === curMonth);
    const monthReceived = monthBills.reduce((s, b) => U.roundMoney(s + (b.paidAmount || 0)), 0);
    const monthUnpaid = monthBills.reduce(
      (s, b) => U.roundMoney(s + Math.max(0, (b.totalAmount || 0) - (b.paidAmount || 0))),
      0
    );
    const occupancyRate = rooms.length ? Math.round((occupiedCount / rooms.length) * 100) : 0;

    const q = ui.searchQuery.trim().toLowerCase();
    const filtered = enriched.filter((item) => {
      if (ui.roomFilter !== 'all') {
        if (ui.roomFilter === 'occupied' && item.room.status !== 'occupied') return false;
        else if (ui.roomFilter !== 'occupied' && item.statusInfo.code !== ui.roomFilter) return false;
      }
      if (q) {
        const hay = `${item.room.roomNo} ${item.lease ? item.lease.tenantName : ''} ${item.lease ? item.lease.phone : ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // 按楼层分组
    const floorMap = new Map();
    filtered.forEach((item) => {
      const f = Number(item.room.floor) || 1;
      if (!floorMap.has(f)) floorMap.set(f, []);
      floorMap.get(f).push(item);
    });
    const floors = Array.from(floorMap.keys()).sort((a, b) => a - b);

    const pills = [
      { id: 'all', label: `全部 (${rooms.length})` },
      { id: 'overdue', label: `逾期 (${overdueCount})` },
      { id: 'due_soon', label: `即将收租 (${dueSoonCount})` },
      { id: 'expiring', label: `将到期 (${expiringCount})` },
      { id: 'occupied', label: `已租 (${occupiedCount})` },
      { id: 'vacant', label: `空置 (${rooms.length - occupiedCount})` }
    ];

    let floorsHtml = '';
    if (!rooms.length) {
      floorsHtml = `
        <div class="empty-state">
          <div class="empty-icon">🏢</div>
          <h3>还没有添加房间</h3>
          <p class="muted">支持按楼层一键批量生成房号（如 2~5 楼每层 4 间），3 秒建好整栋房源！</p>
          <div class="btn-row" style="margin-top:14px;">
            <button type="button" class="btn btn-primary" id="emptyBatchBtn">一键批量建房</button>
            <button type="button" class="btn btn-outline" id="emptySingleBtn">手动新增单间</button>
          </div>
        </div>
      `;
    } else if (!filtered.length) {
      floorsHtml = `
        <div class="empty-state">
          <div class="empty-icon">🔍</div>
          <p class="muted">当前筛选条件下暂无房间</p>
        </div>
      `;
    } else {
      floorsHtml = floors
        .map((f) => {
          const list = floorMap.get(f);
          const occ = list.filter((x) => x.room.status === 'occupied').length;
          const cards = list
            .map(({ room, lease, statusInfo }) => {
              const rentVal = lease ? lease.monthlyRent : room.baseRent;
              const tenantText = lease ? lease.tenantName : `${room.layout || '标准间'} · 空置`;
              return `
                <div class="room-card st-${statusInfo.code}" data-room-id="${U.escapeHtml(room.id)}">
                  <div class="room-card-top">
                    <span class="room-no">${U.escapeHtml(room.roomNo)}</span>
                    <span class="badge ${statusInfo.badgeClass}">${U.escapeHtml(statusInfo.label)}</span>
                  </div>
                  <div class="room-tenant">${U.escapeHtml(tenantText)}</div>
                  <div class="room-bottom">
                    <span class="room-rent">¥${U.formatMoney(rentVal)}/月</span>
                    <span>${U.escapeHtml(statusInfo.hintText)}</span>
                  </div>
                </div>
              `;
            })
            .join('');
          return `
            <section class="floor-section">
              <div class="floor-header">
                <span class="floor-title">${f} 楼</span>
                <span class="floor-meta">已租 ${occ} / ${list.length} 间</span>
              </div>
              <div class="room-grid">${cards}</div>
            </section>
          `;
        })
        .join('');
    }

    main.innerHTML = `
      <div class="hero-summary">
        <div class="hero-top">
          <div>
            <div class="muted" style="color:rgba(255,255,255,0.8);">本月已收 (${curMonth})</div>
            <div class="hero-main-val">¥${U.formatMoney(monthReceived)}</div>
          </div>
          <button type="button" class="top-btn" id="heroMeterBtn">⚡ 一键批量出账</button>
        </div>
        <div class="hero-grid">
          <div class="hero-metric">
            <div class="lbl">本月待收</div>
            <div class="val">¥${U.formatMoney(monthUnpaid)}</div>
          </div>
          <div class="hero-metric">
            <div class="lbl">出租率</div>
            <div class="val">${occupancyRate}%</div>
          </div>
          <div class="hero-metric">
            <div class="lbl">待处理提醒</div>
            <div class="val">${overdueCount + dueSoonCount + expiringCount} 间</div>
          </div>
        </div>
      </div>

      <div class="search-bar">
        <input type="search" id="roomSearchInput" class="search-input" placeholder="搜索房号、租客姓名或手机号..." value="${U.escapeHtml(ui.searchQuery)}" />
      </div>

      <div class="filter-pills">
        ${pills
          .map(
            (p) =>
              `<button type="button" class="pill ${ui.roomFilter === p.id ? 'active' : ''}" data-filter="${p.id}">${p.label}</button>`
          )
          .join('')}
      </div>

      <div class="room-action-bar">
        <button type="button" class="btn btn-soft btn-sm" id="btnQuickBatch">🏢 批量建房</button>
        <button type="button" class="btn btn-primary btn-sm" id="btnQuickAddRoom">➕ 添加房间</button>
      </div>

      ${floorsHtml}
    `;

    document.getElementById('btnQuickBatch').onclick = () => openBatchCreateRoomModal();
    document.getElementById('btnQuickAddRoom').onclick = () => openRoomFormModal();
    document.getElementById('heroMeterBtn').onclick = () => {
      ui.tab = 'billing';
      ui.billingSubTab = 'meter';
      render();
    };
    const searchEl = document.getElementById('roomSearchInput');
    searchEl.oninput = (e) => {
      ui.searchQuery = e.target.value;
      renderRoomsTab(S.loadState());
      const nextInput = document.getElementById('roomSearchInput');
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
      }
    };
    main.querySelectorAll('.pill[data-filter]').forEach((btn) => {
      btn.onclick = () => {
        ui.roomFilter = btn.dataset.filter;
        renderRoomsTab(S.loadState());
      };
    });
    main.querySelectorAll('.room-card[data-room-id]').forEach((card) => {
      card.onclick = () => openRoomDetailModal(card.dataset.roomId);
    });
    const emptyBatch = document.getElementById('emptyBatchBtn');
    if (emptyBatch) emptyBatch.onclick = () => openBatchCreateRoomModal();
    const emptySingle = document.getElementById('emptySingleBtn');
    if (emptySingle) emptySingle.onclick = () => openRoomFormModal();
  }

  /* ==================== 房间详情 & 租客管理弹窗 ==================== */

  async function openRoomDetailModal(roomId) {
    const st = S.loadState();
    const room = st.rooms.find((r) => r.id === roomId && !r.deleted);
    if (!room) return;
    const lease = S.getActiveLeaseForRoom(room, st);
    const roomBills = st.bills
      .filter((b) => !b.deleted && b.roomId === room.id && (!lease || b.leaseId === lease.id))
      .sort((a, b) => String(b.billMonth).localeCompare(String(a.billMonth)));
    const statusInfo = S.deriveRoomStatus(room, lease, roomBills, st.settings);
    const mask = st.settings.maskSensitive;

    let frontUrl = '';
    let backUrl = '';
    let contractPhotos = [];
    if (lease) {
      if (lease.idCardFrontImgId) frontUrl = (await M.getImage(lease.idCardFrontImgId)) || '';
      if (lease.idCardBackImgId) backUrl = (await M.getImage(lease.idCardBackImgId)) || '';
      const cIds = Array.isArray(lease.contractImgIds) ? lease.contractImgIds : [];
      const loaded = await Promise.all(cIds.map(async (id) => ({ id, url: (await M.getImage(id)) || '' })));
      contractPhotos = loaded.filter((x) => x.url);
    }

    const tenantSection = lease
      ? `
        <div class="card" style="background:#f8fafc;box-shadow:none;border:1px solid var(--border);">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <strong style="font-size:15px;">👤 租客档案：${U.escapeHtml(lease.tenantName)}</strong>
            <button type="button" class="btn btn-soft btn-sm" id="btnToggleMask">${mask ? '显示明文' : '隐藏脱敏'}</button>
          </div>
          <div class="info-kv">
            <span class="k">联系电话</span>
            <span class="v">
              ${U.escapeHtml(U.maskPhone(lease.phone, mask))}
              ${lease.phone ? `<a href="tel:${U.escapeHtml(lease.phone)}" style="margin-left:8px;color:var(--primary);text-decoration:none;">📞拨打</a>` : ''}
            </span>
          </div>
          <div class="info-kv">
            <span class="k">身份证号</span>
            <span class="v">${U.escapeHtml(U.maskIdCard(lease.idCardNo, mask))}</span>
          </div>
          <div class="info-kv">
            <span class="k">起租 / 到期日</span>
            <span class="v">${U.escapeHtml(lease.startDate)} 至 ${U.escapeHtml(lease.endDate)}</span>
          </div>
          <div class="info-kv">
            <span class="k">月租 / 实收押金</span>
            <span class="v">¥${U.formatMoney(lease.monthlyRent)}/月 · 押金 ¥${U.formatMoney(lease.depositPaid)}</span>
          </div>
          <div class="info-kv">
            <span class="k">水费方式</span>
            <span class="v">${lease.waterMode === 'included' ? '已包含在房租内' : `每月固定 ¥${U.formatMoney(lease.waterFixedFee != null ? lease.waterFixedFee : st.settings.defaultWaterFee || 20)}`}</span>
          </div>
          <div class="info-kv">
            <span class="k">收租日 / 缴费周期</span>
            <span class="v">每月 ${lease.rentDueDay} 号 · 每 ${lease.payCycleMonths} 个月一付</span>
          </div>
          ${lease.emergencyContact ? `<div class="info-kv"><span class="k">紧急联系人</span><span class="v">${U.escapeHtml(lease.emergencyContact)}</span></div>` : ''}
          ${lease.note ? `<div class="info-kv"><span class="k">合同备注</span><span class="v">${U.escapeHtml(lease.note)}</span></div>` : ''}

          <div style="margin-top:10px;">
            <div class="form-label">身份证正反面留档（点击拍照/预览，自动压缩加水印）</div>
            <div class="photo-grid">
              <div class="photo-slot" id="slotIdFront">
                ${frontUrl ? `<img src="${frontUrl}" alt="身份证正面" />` : `<span style="font-size:24px;">🪪</span>`}
                <span class="photo-slot-label">${frontUrl ? '查看 / 更换正面' : '上传身份证正面'}</span>
                <input type="file" accept="image/*" id="inputIdFront" class="hidden" />
              </div>
              <div class="photo-slot" id="slotIdBack">
                ${backUrl ? `<img src="${backUrl}" alt="身份证反面" />` : `<span style="font-size:24px;">🪪</span>`}
                <span class="photo-slot-label">${backUrl ? '查看 / 更换反面' : '上传身份证反面'}</span>
                <input type="file" accept="image/*" id="inputIdBack" class="hidden" />
              </div>
            </div>
          </div>

          <div style="margin-top:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span class="form-label" style="margin-bottom:0;">📄 租房合同照片 (${contractPhotos.length} 页)</span>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn btn-soft btn-sm" id="btnContractCamera">📷 拍照</button>
                <button type="button" class="btn btn-outline btn-sm" id="btnContractGallery">🖼️ 相册多选</button>
              </div>
            </div>
            <input type="file" accept="image/*" capture="environment" id="inputContractCamera" class="hidden" />
            <input type="file" accept="image/*" multiple id="inputContractGallery" class="hidden" />
            <div class="contract-grid">
              ${contractPhotos
                .map(
                  (c, idx) => `
                  <div class="contract-thumb" data-contract-idx="${idx}">
                    <img src="${c.url}" alt="租房合同第${idx + 1}页" />
                    <span class="contract-thumb-idx">第${idx + 1}页</span>
                  </div>
                `
                )
                .join('')}
              <div class="contract-add-tile" id="tileAddContract">
                <span style="font-size:22px;">➕</span>
                <span>添加合同页</span>
              </div>
            </div>
          </div>

          <div class="btn-row" style="margin-top:12px;">
            <button type="button" class="btn btn-primary btn-sm" id="btnRoomCreateBill">🧾 生成账单</button>
            <button type="button" class="btn btn-outline btn-sm" id="btnEditLease">✏️ 编辑租客</button>
            <button type="button" class="btn btn-danger btn-sm" id="btnCheckout">📦 退租清算</button>
          </div>
        </div>

        <div style="margin-top:12px;">
          <div class="form-label">该租约近期账单 (${roomBills.length})</div>
          ${
            roomBills.length
              ? roomBills
                  .slice(0, 6)
                  .map((b) => {
                    const stBadge =
                      b.status === 'paid'
                        ? '<span class="badge badge-normal">已结清</span>'
                        : b.status === 'partial'
                          ? '<span class="badge badge-due">部分已收</span>'
                          : '<span class="badge badge-overdue">待收</span>';
                    return `
                      <div class="info-kv" style="cursor:pointer;" data-open-bill="${b.id}">
                        <span class="k">${b.billMonth} 账单 ${stBadge}</span>
                        <span class="v">¥${U.formatMoney(b.totalAmount)} ›</span>
                      </div>
                    `;
                  })
                  .join('')
              : '<p class="muted">暂无账单记录，点击上方「生成账单」生成本月账单</p>'
          }
        </div>
      `
      : `
        <div class="empty-state" style="padding:20px;box-shadow:none;background:#f8fafc;">
          <p class="muted" style="margin-top:0;">当前房间空置，可随时办理新租客入住</p>
          <button type="button" class="btn btn-primary btn-block" id="btnCheckIn">🔑 办理租客入住</button>
        </div>
      `;

    const html = `
      <div class="modal-header">
        <div style="display:flex;align-items:center;gap:8px;">
          <h3 class="modal-title">${U.escapeHtml(room.roomNo)} 室</h3>
          <span class="badge ${statusInfo.badgeClass}">${U.escapeHtml(statusInfo.label)}</span>
        </div>
        <button type="button" class="modal-close" data-close-modal>✕</button>
      </div>

      ${tenantSection}

      <div class="divider"></div>
      <div class="form-label">房间基础信息</div>
      <div class="info-kv"><span class="k">楼层 / 户型</span><span class="v">${room.floor}楼 · ${U.escapeHtml(room.layout || '标准间')}</span></div>
      <div class="info-kv"><span class="k">标准月租 / 押金</span><span class="v">¥${U.formatMoney(room.baseRent)} / ¥${U.formatMoney(room.baseDeposit)}</span></div>
      <div class="info-kv"><span class="k">默认水费</span><span class="v">${room.waterMode === 'included' ? '已包含在房租内' : `每月固定 ¥${U.formatMoney(room.waterFixedFee != null ? room.waterFixedFee : st.settings.defaultWaterFee || 20)}`}</span></div>

      <div class="btn-row" style="margin-top:14px;">
        <button type="button" class="btn btn-outline btn-sm" id="btnEditRoom">编辑房间参数</button>
        ${room.status === 'vacant' ? '<button type="button" class="btn btn-outline btn-sm" style="color:var(--danger);" id="btnDeleteRoom">删除房间</button>' : ''}
      </div>
    `;

    openModal(html, (sheet) => {
      sheet.querySelector('#btnEditRoom').onclick = () => openRoomFormModal(room);
      const delBtn = sheet.querySelector('#btnDeleteRoom');
      if (delBtn) {
        delBtn.onclick = () => {
          if (confirm(`确认删除空置房间 ${room.roomNo} 室？`)) {
            S.deleteRoom(room.id);
            closeModal();
            render();
            showToast('房间已删除');
          }
        };
      }

      const checkInBtn = sheet.querySelector('#btnCheckIn');
      if (checkInBtn) checkInBtn.onclick = () => openCheckInModal(room);

      if (lease) {
        sheet.querySelector('#btnToggleMask').onclick = () => {
          S.updateSettings({ maskSensitive: !st.settings.maskSensitive });
          openRoomDetailModal(room.id);
        };
        sheet.querySelector('#btnRoomCreateBill').onclick = () => openSingleBillModal(room, lease);
        sheet.querySelector('#btnEditLease').onclick = () => openCheckInModal(room, lease);
        sheet.querySelector('#btnCheckout').onclick = () => openCheckoutModal(room, lease);

        const bindPhotoSlot = (slotId, inputId, fieldKey, existingUrl) => {
          const slot = sheet.querySelector(slotId);
          const input = sheet.querySelector(inputId);
          slot.onclick = () => {
            if (existingUrl) {
              openLightbox(
                existingUrl,
                `<button type="button" class="btn btn-primary btn-sm" id="lbReplaceBtn">更换照片</button>`,
                (act) => {
                  act.querySelector('#lbReplaceBtn').onclick = () => {
                    closeLightbox();
                    input.click();
                  };
                }
              );
            } else {
              input.click();
            }
          };
          input.onchange = async (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            try {
              showToast('正在压缩并添加防盗水印...');
              const dataUrl = await U.compressAndWatermarkImage(file, {
                watermark: st.settings.watermarkText || '仅供租房登记使用'
              });
              const imgId = lease[fieldKey] || U.genId('img');
              await M.saveImage(imgId, dataUrl, { leaseId: lease.id, fieldKey });
              S.updateLease(lease.id, { [fieldKey]: imgId });
              showToast('证件照片已安全保存');
              openRoomDetailModal(room.id);
            } catch (err) {
              showToast(err.message || '图片处理失败');
            }
          };
        };

        bindPhotoSlot('#slotIdFront', '#inputIdFront', 'idCardFrontImgId', frontUrl);
        bindPhotoSlot('#slotIdBack', '#inputIdBack', 'idCardBackImgId', backUrl);

        // 租房合同拍照与多页相册上传
        const handleContractFiles = async (fileList) => {
          const files = Array.from(fileList || []);
          if (!files.length) return;
          try {
            showToast(`正在压缩保存 ${files.length} 页合同照片...`);
            const nextIds = Array.isArray(lease.contractImgIds) ? lease.contractImgIds.slice() : [];
            for (const f of files) {
              const dataUrl = await U.compressAndWatermarkImage(f, {
                maxSide: 1600,
                quality: 0.78,
                watermark: ''
              });
              const imgId = U.genId('cimg');
              await M.saveImage(imgId, dataUrl, { leaseId: lease.id, type: 'contract' });
              nextIds.push(imgId);
            }
            S.updateLease(lease.id, { contractImgIds: nextIds });
            showToast(`已保存 ${files.length} 页租房合同`);
            openRoomDetailModal(room.id);
          } catch (err) {
            showToast(err.message || '合同照片保存失败');
          }
        };

        const inputCam = sheet.querySelector('#inputContractCamera');
        const inputGal = sheet.querySelector('#inputContractGallery');
        sheet.querySelector('#btnContractCamera').onclick = () => inputCam.click();
        sheet.querySelector('#btnContractGallery').onclick = () => inputGal.click();
        sheet.querySelector('#tileAddContract').onclick = () => inputCam.click();
        inputCam.onchange = (e) => handleContractFiles(e.target.files);
        inputGal.onchange = (e) => handleContractFiles(e.target.files);

        sheet.querySelectorAll('.contract-thumb[data-contract-idx]').forEach((thumb) => {
          thumb.onclick = () => {
            const item = contractPhotos[Number(thumb.dataset.contractIdx)];
            if (!item) return;
            openLightbox(
              item.url,
              `<button type="button" class="btn btn-danger btn-sm" id="lbDelContract">🗑️ 删除此页</button>`,
              (act) => {
                act.querySelector('#lbDelContract').onclick = async () => {
                  if (!confirm('确认删除这张合同照片？')) return;
                  await M.deleteImage(item.id);
                  const remain = (lease.contractImgIds || []).filter((id) => id !== item.id);
                  S.updateLease(lease.id, { contractImgIds: remain });
                  closeLightbox();
                  showToast('已删除该页合同照片');
                  openRoomDetailModal(room.id);
                };
              }
            );
          };
        });

        sheet.querySelectorAll('[data-open-bill]').forEach((row) => {
          row.onclick = () => openBillActionModal(row.dataset.openBill);
        });
      }
    });
  }

  /* ==================== 新增/编辑房间 & 批量建房 ==================== */

  function openBatchCreateRoomModal() {
    const html = `
      <div class="modal-header">
        <h3 class="modal-title">🏢 一键批量建房</h3>
        <button type="button" class="modal-close" data-close-modal>✕</button>
      </div>
      <p class="muted" style="margin-top:0;">自动按楼层生成如 201、202、301… 格式的房号（已存在的房号会自动跳过）。</p>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">起始楼层</label>
          <input type="number" id="bStartFloor" class="form-control" value="2" min="1" max="50" />
        </div>
        <div class="form-group">
          <label class="form-label">结束楼层</label>
          <input type="number" id="bEndFloor" class="form-control" value="4" min="1" max="50" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">每层房间数</label>
          <input type="number" id="bRoomsPerFloor" class="form-control" value="4" min="1" max="20" />
        </div>
        <div class="form-group">
          <label class="form-label">默认户型</label>
          <input type="text" id="bLayout" class="form-control" value="朝南" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">标准月租 (元)</label>
          <input type="number" id="bRent" class="form-control" value="600" />
        </div>
        <div class="form-group">
          <label class="form-label">标准押金 (元)</label>
          <input type="number" id="bDeposit" class="form-control" value="600" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">水费收取方式</label>
          <select id="bWaterMode" class="form-control">
            <option value="fixed">每月固定金额</option>
            <option value="included">包含在房租内</option>
          </select>
        </div>
        <div class="form-group" id="bWaterFeeWrap">
          <label class="form-label">固定水费 (元/月)</label>
          <input type="number" id="bWaterFee" class="form-control" value="${S.loadState().settings.defaultWaterFee || 20}" />
        </div>
      </div>
      <button type="button" class="btn btn-primary btn-block" id="btnConfirmBatch">立即生成房间</button>
    `;
    openModal(html, (sheet) => {
      const modeSel = sheet.querySelector('#bWaterMode');
      const feeWrap = sheet.querySelector('#bWaterFeeWrap');
      modeSel.onchange = () => {
        feeWrap.style.opacity = modeSel.value === 'included' ? '0.45' : '1';
      };
      sheet.querySelector('#btnConfirmBatch').onclick = () => {
        const count = S.batchCreateRooms({
          startFloor: sheet.querySelector('#bStartFloor').value,
          endFloor: sheet.querySelector('#bEndFloor').value,
          roomsPerFloor: sheet.querySelector('#bRoomsPerFloor').value,
          layout: sheet.querySelector('#bLayout').value,
          baseRent: sheet.querySelector('#bRent').value,
          baseDeposit: sheet.querySelector('#bDeposit').value,
          waterMode: modeSel.value,
          waterFixedFee: modeSel.value === 'included' ? 0 : sheet.querySelector('#bWaterFee').value
        });
        closeModal();
        render();
        showToast(count > 0 ? `成功新建 ${count} 间房` : '所选房号均已存在');
      };
    });
  }

  function openRoomFormModal(room) {
    const st = S.loadState();
    const isEdit = Boolean(room);
    const curWMode = isEdit ? room.waterMode || st.settings.defaultWaterMode || 'fixed' : st.settings.defaultWaterMode || 'fixed';
    const curWFee = isEdit && room.waterFixedFee != null ? room.waterFixedFee : st.settings.defaultWaterFee || 20;

    const html = `
      <div class="modal-header">
        <h3 class="modal-title">${isEdit ? `编辑 ${room.roomNo} 室` : '新增房间'}</h3>
        <button type="button" class="modal-close" data-close-modal>✕</button>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">所在楼层 *</label>
          <input type="number" id="rFloor" class="form-control" value="${isEdit ? room.floor : 2}" min="1" />
        </div>
        <div class="form-group">
          <label class="form-label">房号 *</label>
          <input type="text" id="rNo" class="form-control" placeholder="如 201" value="${isEdit ? U.escapeHtml(room.roomNo) : ''}" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">标准月租 (元)</label>
          <input type="number" id="rRent" class="form-control" value="${isEdit ? room.baseRent : 600}" />
        </div>
        <div class="form-group">
          <label class="form-label">标准押金 (元)</label>
          <input type="number" id="rDeposit" class="form-control" value="${isEdit ? room.baseDeposit : 600}" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">水费方式</label>
          <select id="rWaterMode" class="form-control">
            <option value="fixed" ${curWMode !== 'included' ? 'selected' : ''}>每月固定金额</option>
            <option value="included" ${curWMode === 'included' ? 'selected' : ''}>包含在房租内</option>
          </select>
        </div>
        <div class="form-group" id="rWaterFeeWrap" style="${curWMode === 'included' ? 'opacity:0.45;' : ''}">
          <label class="form-label">固定水费 (元/月)</label>
          <input type="number" id="rWaterFee" class="form-control" value="${curWFee}" ${curWMode === 'included' ? 'disabled' : ''} />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">户型 / 标签</label>
        <input type="text" id="rLayout" class="form-control" value="${isEdit ? U.escapeHtml(room.layout || '') : '朝南'}" />
      </div>
      <button type="button" class="btn btn-primary btn-block" id="btnSaveRoom">保存房间</button>
    `;

    openModal(html, (sheet) => {
      const wModeEl = sheet.querySelector('#rWaterMode');
      const wFeeEl = sheet.querySelector('#rWaterFee');
      const wWrap = sheet.querySelector('#rWaterFeeWrap');
      wModeEl.onchange = () => {
        const inc = wModeEl.value === 'included';
        wFeeEl.disabled = inc;
        wWrap.style.opacity = inc ? '0.45' : '1';
      };
      sheet.querySelector('#btnSaveRoom').onclick = () => {
        try {
          S.upsertRoom({
            id: isEdit ? room.id : undefined,
            floor: sheet.querySelector('#rFloor').value,
            roomNo: sheet.querySelector('#rNo').value,
            baseRent: sheet.querySelector('#rRent').value,
            baseDeposit: sheet.querySelector('#rDeposit').value,
            waterMode: wModeEl.value,
            waterFixedFee: wModeEl.value === 'included' ? 0 : wFeeEl.value,
            layout: sheet.querySelector('#rLayout').value
          });
          closeModal();
          render();
          showToast(isEdit ? '房间已更新' : '房间已添加');
        } catch (err) {
          showToast(err.message);
        }
      };
    });
  }

  function parseFeesString(str) {
    if (!str || !str.trim()) return [];
    return str
      .split(/[，,;；]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((item) => {
        const parts = item.split(/[:：]/);
        return {
          name: (parts[0] || '').trim(),
          amount: U.roundMoney(parts[1] || 0)
        };
      })
      .filter((f) => f.name && f.amount !== 0);
  }

  /* ==================== 办理入住 / 编辑租客 ==================== */

  async function openCheckInModal(room, existingLease) {
    const st = S.loadState();
    const isEdit = Boolean(existingLease);
    const today = U.todayStr();
    const defaultEnd = U.addMonths(today, 12);

    let draftFront = {
      id: (isEdit && existingLease.idCardFrontImgId) || '',
      url: '',
      isNew: false
    };
    let draftBack = {
      id: (isEdit && existingLease.idCardBackImgId) || '',
      url: '',
      isNew: false
    };
    let draftContracts = [];
    const removedContractIds = [];

    if (isEdit) {
      if (draftFront.id) draftFront.url = (await M.getImage(draftFront.id)) || '';
      if (draftBack.id) draftBack.url = (await M.getImage(draftBack.id)) || '';
      const cIds = Array.isArray(existingLease.contractImgIds) ? existingLease.contractImgIds : [];
      const loaded = await Promise.all(
        cIds.map(async (id) => ({ id, url: (await M.getImage(id)) || '', isNew: false }))
      );
      draftContracts = loaded.filter((x) => x.url);
    }

    const html = `
      <div class="modal-header">
        <h3 class="modal-title">${isEdit ? `编辑租客 (${room.roomNo}室)` : `🔑 ${room.roomNo}室 办理入住`}</h3>
        <button type="button" class="modal-close" data-close-modal>✕</button>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">租客姓名 *</label>
          <input type="text" id="tName" class="form-control" placeholder="真实姓名" value="${isEdit ? U.escapeHtml(existingLease.tenantName) : ''}" />
        </div>
        <div class="form-group">
          <label class="form-label">手机号</label>
          <input type="tel" id="tPhone" class="form-control" placeholder="11位手机号" value="${isEdit ? U.escapeHtml(existingLease.phone) : ''}" />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">身份证号（支持18位自动校验）</label>
        <input type="text" id="tIdCard" class="form-control" maxlength="18" placeholder="440101199501011234" value="${isEdit ? U.escapeHtml(existingLease.idCardNo) : ''}" />
        <div id="idCardWarn" class="warn-text hidden"></div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">起租日期 *</label>
          <input type="date" id="tStart" class="form-control" value="${isEdit ? existingLease.startDate : today}" />
        </div>
        <div class="form-group">
          <label class="form-label">合同到期 / 退租日 *</label>
          <input type="date" id="tEnd" class="form-control" value="${isEdit ? existingLease.endDate : defaultEnd}" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">合同月租 (元)</label>
          <input type="number" id="tRent" class="form-control" value="${isEdit ? existingLease.monthlyRent : room.baseRent}" />
        </div>
        <div class="form-group">
          <label class="form-label">实收押金 (元)</label>
          <input type="number" id="tDeposit" class="form-control" value="${isEdit ? existingLease.depositPaid : room.baseDeposit}" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">缴费周期</label>
          <select id="tCycle" class="form-control">
            <option value="1" ${!isEdit || existingLease.payCycleMonths === 1 ? 'selected' : ''}>月付 (每1个月)</option>
            <option value="3" ${isEdit && existingLease.payCycleMonths === 3 ? 'selected' : ''}>季付 (每3个月)</option>
            <option value="6" ${isEdit && existingLease.payCycleMonths === 6 ? 'selected' : ''}>半年付 (每6个月)</option>
            <option value="12" ${isEdit && existingLease.payCycleMonths === 12 ? 'selected' : ''}>年付 (每12个月)</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">每月收租日（自动跟起租日）</label>
          <input type="number" id="tDueDay" class="form-control" min="1" max="31" value="${isEdit ? existingLease.rentDueDay : Number(today.split('-')[2])}" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">水费方式</label>
          <select id="tWaterMode" class="form-control">
            <option value="fixed" ${(isEdit ? existingLease.waterMode : room.waterMode) !== 'included' ? 'selected' : ''}>每月固定金额</option>
            <option value="included" ${(isEdit ? existingLease.waterMode : room.waterMode) === 'included' ? 'selected' : ''}>包含在房租内</option>
          </select>
        </div>
        <div class="form-group" id="tWaterFeeWrap" style="${(isEdit ? existingLease.waterMode : room.waterMode) === 'included' ? 'opacity:0.45;' : ''}">
          <label class="form-label">固定水费 (元/月)</label>
          <input type="number" id="tWaterFee" class="form-control" value="${isEdit && existingLease.waterFixedFee != null ? existingLease.waterFixedFee : room.waterFixedFee != null ? room.waterFixedFee : st.settings.defaultWaterFee || 20}" ${(isEdit ? existingLease.waterMode : room.waterMode) === 'included' ? 'disabled' : ''} />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">紧急联系人 / 备注</label>
        <input type="text" id="tEmergency" class="form-control" placeholder="如：家属姓名 电话" value="${isEdit ? U.escapeHtml(existingLease.emergencyContact || '') : ''}" />
      </div>
      <div class="form-group">
        <label class="form-label">合同备注（钥匙把数、家具家电清单等）</label>
        <textarea id="tNote" class="form-control" rows="2" placeholder="如：交门禁卡2张、钥匙2把、空调遥控器1个">${isEdit ? U.escapeHtml(existingLease.note || '') : ''}</textarea>
      </div>
      <div class="form-group">
        <label class="form-label">🪪 身份证正反面拍照/上传（自动压缩加防盗水印）</label>
        <div class="photo-grid">
          <div class="photo-slot" id="ciSlotFront">
            ${draftFront.url ? `<img src="${draftFront.url}" alt="身份证正面" />` : `<span style="font-size:24px;">🪪</span>`}
            <span class="photo-slot-label">${draftFront.url ? '已选正面（点击更换）' : '拍照 / 上传正面'}</span>
            <input type="file" accept="image/*" id="ciInputFront" class="hidden" />
          </div>
          <div class="photo-slot" id="ciSlotBack">
            ${draftBack.url ? `<img src="${draftBack.url}" alt="身份证反面" />` : `<span style="font-size:24px;">🪪</span>`}
            <span class="photo-slot-label">${draftBack.url ? '已选反面（点击更换）' : '拍照 / 上传反面'}</span>
            <input type="file" accept="image/*" id="ciInputBack" class="hidden" />
          </div>
        </div>
      </div>
      <div class="form-group">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <label class="form-label" style="margin-bottom:0;" id="ciContractTitle">📄 租房合同照片 (${draftContracts.length} 页)</label>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-soft btn-sm" id="ciBtnContractCam">📷 拍照</button>
            <button type="button" class="btn btn-outline btn-sm" id="ciBtnContractGal">🖼️ 相册多选</button>
          </div>
        </div>
        <input type="file" accept="image/*" capture="environment" id="ciInputContractCam" class="hidden" />
        <input type="file" accept="image/*" multiple id="ciInputContractGal" class="hidden" />
        <div class="contract-grid" id="ciContractGrid"></div>
      </div>
      ${
        !isEdit
          ? `
        <label style="display:flex;align-items:center;gap:8px;margin-bottom:12px;font-size:13px;">
          <input type="checkbox" id="tCreateFirstBill" checked />
          <span>同时生成首期房租账单（默认标记为已收）</span>
        </label>
      `
          : ''
      }
      <button type="button" class="btn btn-primary btn-block" id="btnSubmitLease">${isEdit ? '保存修改' : '确认办理入住'}</button>
    `;

    openModal(html, (sheet) => {
      const idInput = sheet.querySelector('#tIdCard');
      const idWarn = sheet.querySelector('#idCardWarn');
      idInput.onblur = () => {
        const res = U.validateIdCard(idInput.value);
        if (!res.valid) {
          idWarn.textContent = res.message;
          idWarn.classList.remove('hidden');
        } else {
          idWarn.classList.add('hidden');
        }
      };

      const tStartEl = sheet.querySelector('#tStart');
      const tDueDayEl = sheet.querySelector('#tDueDay');
      tStartEl.onchange = () => {
        const parts = String(tStartEl.value || '').split('-');
        if (parts.length === 3 && Number(parts[2])) {
          tDueDayEl.value = Number(parts[2]);
        }
      };

      const tWMode = sheet.querySelector('#tWaterMode');
      const tWFee = sheet.querySelector('#tWaterFee');
      const tWWrap = sheet.querySelector('#tWaterFeeWrap');
      tWMode.onchange = () => {
        const inc = tWMode.value === 'included';
        tWFee.disabled = inc;
        tWWrap.style.opacity = inc ? '0.45' : '1';
      };

      // 绑定身份证正反面选择
      const bindDraftIdPhoto = (slotSel, inputSel, draftObj, labelName) => {
        const slot = sheet.querySelector(slotSel);
        const input = sheet.querySelector(inputSel);
        slot.onclick = () => input.click();
        input.onchange = async (e) => {
          const file = e.target.files && e.target.files[0];
          if (!file) return;
          try {
            showToast(`正在压缩身份证${labelName}并加水印...`);
            const dataUrl = await U.compressAndWatermarkImage(file, {
              watermark: st.settings.watermarkText || '仅供租房登记使用'
            });
            draftObj.id = draftObj.id || U.genId('img');
            draftObj.url = dataUrl;
            draftObj.isNew = true;
            slot.innerHTML = `
              <img src="${dataUrl}" alt="身份证${labelName}" />
              <span class="photo-slot-label">已选${labelName}（点击更换）</span>
            `;
            slot.appendChild(input);
            showToast(`身份证${labelName}已就绪`);
          } catch (err) {
            showToast(err.message || '图片处理失败');
          }
        };
      };
      bindDraftIdPhoto('#ciSlotFront', '#ciInputFront', draftFront, '正面');
      bindDraftIdPhoto('#ciSlotBack', '#ciInputBack', draftBack, '反面');

      // 绑定租房合同拍照与多页相册选择
      const cGrid = sheet.querySelector('#ciContractGrid');
      const cTitle = sheet.querySelector('#ciContractTitle');
      const cInputCam = sheet.querySelector('#ciInputContractCam');
      const cInputGal = sheet.querySelector('#ciInputContractGal');

      const renderDraftContracts = () => {
        cTitle.textContent = `📄 租房合同照片 (${draftContracts.length} 页)`;
        cGrid.innerHTML =
          draftContracts
            .map(
              (c, idx) => `
              <div class="contract-thumb" data-ci-idx="${idx}">
                <img src="${c.url}" alt="租房合同第${idx + 1}页" />
                <span class="contract-thumb-idx">第${idx + 1}页</span>
              </div>
            `
            )
            .join('') +
          `
            <div class="contract-add-tile" id="ciTileAddContract">
              <span style="font-size:22px;">➕</span>
              <span>添加合同页</span>
            </div>
          `;
        cGrid.querySelector('#ciTileAddContract').onclick = () => cInputCam.click();
        cGrid.querySelectorAll('.contract-thumb[data-ci-idx]').forEach((el) => {
          el.onclick = () => {
            const idx = Number(el.dataset.ciIdx);
            const item = draftContracts[idx];
            if (!item) return;
            openLightbox(
              item.url,
              `<button type="button" class="btn btn-danger btn-sm" id="lbDelDraftContract">🗑️ 移除此页</button>`,
              (act) => {
                act.querySelector('#lbDelDraftContract').onclick = () => {
                  if (!item.isNew && item.id) removedContractIds.push(item.id);
                  draftContracts.splice(idx, 1);
                  closeLightbox();
                  renderDraftContracts();
                };
              }
            );
          };
        });
      };
      renderDraftContracts();

      const handleDraftContractFiles = async (fileList) => {
        const files = Array.from(fileList || []);
        if (!files.length) return;
        try {
          showToast(`正在压缩 ${files.length} 页合同照片...`);
          for (const f of files) {
            const dataUrl = await U.compressAndWatermarkImage(f, {
              maxSide: 1600,
              quality: 0.78,
              watermark: ''
            });
            draftContracts.push({ id: U.genId('cimg'), url: dataUrl, isNew: true });
          }
          renderDraftContracts();
          showToast(`已添加 ${files.length} 页合同`);
        } catch (err) {
          showToast(err.message || '合同图片处理失败');
        }
      };

      sheet.querySelector('#ciBtnContractCam').onclick = () => cInputCam.click();
      sheet.querySelector('#ciBtnContractGal').onclick = () => cInputGal.click();
      cInputCam.onchange = (e) => {
        handleDraftContractFiles(e.target.files);
        e.target.value = '';
      };
      cInputGal.onchange = (e) => {
        handleDraftContractFiles(e.target.files);
        e.target.value = '';
      };

      sheet.querySelector('#btnSubmitLease').onclick = async () => {
        try {
          const idVal = idInput.value.trim();
          if (idVal) {
            const check = U.validateIdCard(idVal);
            if (!check.valid && !confirm(`${check.message}，是否仍要保存？`)) {
              return;
            }
          }
          // 先将新拍摄/选择的证件与合同照片持久化到 IndexedDB
          if (draftFront.isNew && draftFront.url) {
            await M.saveImage(draftFront.id, draftFront.url, { type: 'id_front' });
          }
          if (draftBack.isNew && draftBack.url) {
            await M.saveImage(draftBack.id, draftBack.url, { type: 'id_back' });
          }
          for (const c of draftContracts) {
            if (c.isNew && c.url) {
              await M.saveImage(c.id, c.url, { type: 'contract' });
            }
          }
          for (const delId of removedContractIds) {
            await M.deleteImage(delId);
          }

          const payload = {
            tenantName: sheet.querySelector('#tName').value,
            phone: sheet.querySelector('#tPhone').value,
            idCardNo: idVal,
            startDate: sheet.querySelector('#tStart').value,
            endDate: sheet.querySelector('#tEnd').value,
            monthlyRent: U.roundMoney(sheet.querySelector('#tRent').value),
            depositPaid: U.roundMoney(sheet.querySelector('#tDeposit').value),
            payCycleMonths: Number(sheet.querySelector('#tCycle').value),
            rentDueDay: Number(sheet.querySelector('#tDueDay').value),
            waterMode: tWMode.value,
            waterFixedFee: tWMode.value === 'included' ? 0 : U.roundMoney(tWFee.value),
            idCardFrontImgId: draftFront.url ? draftFront.id : '',
            idCardBackImgId: draftBack.url ? draftBack.id : '',
            contractImgIds: draftContracts.map((c) => c.id),
            emergencyContact: sheet.querySelector('#tEmergency').value,
            note: sheet.querySelector('#tNote').value
          };
          if (isEdit) {
            S.updateLease(existingLease.id, payload);
            showToast('租客档案已更新');
          } else {
            payload.createFirstBill = sheet.querySelector('#tCreateFirstBill').checked;
            payload.firstBillPaid = true;
            S.checkInTenant(room.id, payload);
            showToast(`${room.roomNo}室 入住办理成功`);
          }
          closeModal();
          render();
          openRoomDetailModal(room.id);
        } catch (err) {
          showToast(err.message);
        }
      };
    });
  }

  /* ==================== 退租押金清算向导 ==================== */

  function openCheckoutModal(room, lease) {
    const st = S.loadState();
    const unpaidBills = st.bills.filter(
      (b) => !b.deleted && b.leaseId === lease.id && b.status !== 'paid'
    );
    const unpaidTotal = unpaidBills.reduce(
      (s, b) => U.roundMoney(s + (b.totalAmount - (b.paidAmount || 0))),
      0
    );

    const html = `
      <div class="modal-header">
        <h3 class="modal-title">📦 ${U.escapeHtml(room.roomNo)}室 退租押金清算</h3>
        <button type="button" class="modal-close" data-close-modal>✕</button>
      </div>
      <div class="info-kv"><span class="k">租客 / 实收押金</span><span class="v">${U.escapeHtml(lease.tenantName)} · ¥${U.formatMoney(lease.depositPaid)}</span></div>
      <div class="info-kv"><span class="k">历史未结清欠费</span><span class="v" style="color:${unpaidTotal > 0 ? 'var(--danger)' : 'var(--success)'};">¥${U.formatMoney(unpaidTotal)}</span></div>
      <div class="divider"></div>
      <div class="form-group">
        <label class="form-label">退租日期</label>
        <input type="date" id="coDate" class="form-control" value="${U.todayStr()}" />
      </div>
      <div class="form-group">
        <label class="form-label">退房扣款项（格式：保洁费:100，损坏赔付:50）</label>
        <input type="text" id="coDeduct" class="form-control" placeholder="无扣款可留空" />
      </div>
      <div class="form-group">
        <label class="form-label">退租备注</label>
        <input type="text" id="coNote" class="form-control" placeholder="钥匙已收回，房屋验收完好" />
      </div>
      <div id="coPreview" class="card" style="background:#f8fafc;box-shadow:none;border:1px solid var(--border);"></div>
      <button type="button" class="btn btn-danger btn-block" id="btnConfirmCheckout">确认退租并归档租客</button>
    `;

    openModal(html, (sheet) => {
      const calcNow = () => {
        const summary = S.calculateCheckoutSettlement({
          depositPaid: lease.depositPaid,
          unpaidBillsTotal: unpaidTotal,
          deductions: parseFeesString(sheet.querySelector('#coDeduct').value)
        });
        const previewEl = sheet.querySelector('#coPreview');
        const resLine =
          summary.netRefund >= 0
            ? `<div style="font-size:18px;font-weight:800;color:var(--success);">房东应退押金：¥${U.formatMoneyFixed(summary.netRefund)}</div>`
            : `<div style="font-size:18px;font-weight:800;color:var(--danger);">押金不够抵扣，租客需补缴：¥${U.formatMoneyFixed(summary.tenantOwes)}</div>`;
        previewEl.innerHTML = `
          <div class="muted" style="margin-bottom:6px;">总计扣款：¥${U.formatMoney(summary.totalDeduct)}（含历史欠费与退房验收扣项）</div>
          ${resLine}
        `;
        return summary;
      };

      calcNow();
      sheet.querySelector('#coDeduct').oninput = calcNow;

      sheet.querySelector('#btnConfirmCheckout').onclick = () => {
        if (!confirm(`确认办理 ${room.roomNo}室（${lease.tenantName}）退租？办理后房间将变为空置。`)) {
          return;
        }
        const { lease: endedLease, summary } = S.executeCheckout(room.id, {
          checkoutDate: sheet.querySelector('#coDate').value,
          deductions: parseFeesString(sheet.querySelector('#coDeduct').value),
          note: sheet.querySelector('#coNote').value
        });
        closeModal();
        render();
        showToast('退租清算完成，租客已归档');

        // 自动展示退租结算单海报，方便发给租客核对
        const posterUrl = Poster.renderCheckoutPoster(endedLease, summary, S.loadState().settings);
        openLightbox(
          posterUrl,
          `
            <button type="button" class="btn btn-primary btn-sm" id="lbShareCo">分享/保存结算单</button>
            <button type="button" class="btn btn-outline btn-sm" id="lbCopyCo">复制文字版</button>
          `,
          (act) => {
            act.querySelector('#lbShareCo').onclick = () =>
              Poster.shareOrDownloadPoster(
                posterUrl,
                `退租结算_${endedLease.roomNo}_${summary.checkoutDate}.png`,
                `${endedLease.roomNo}室退租结算单`
              );
            act.querySelector('#lbCopyCo').onclick = () => {
              const txt = Poster.buildCheckoutReminderText(
                endedLease,
                summary,
                S.loadState().settings
              );
              U.copyText(txt).then(() => showToast('已复制退租结算文字'));
            };
          }
        );
      };
    });
  }

  /* ==================== Tab 2: 抄表收租 ==================== */

  function renderBillingTab(st) {
    const main = document.getElementById('mainContent');

    const monthHeader = `
      <div class="month-bar">
        <button type="button" class="btn btn-outline btn-sm" id="btnPrevMonth">‹ 上月</button>
        <span class="month-title">${ui.billingMonth} 账单</span>
        <button type="button" class="btn btn-outline btn-sm" id="btnNextMonth">下月 ›</button>
      </div>
      <div class="seg-control">
        <button type="button" class="seg-btn ${ui.billingSubTab === 'bills' ? 'active' : ''}" data-sub="bills">🧾 账单列表</button>
        <button type="button" class="seg-btn ${ui.billingSubTab === 'meter' ? 'active' : ''}" data-sub="meter">⚡ 一键批量出账</button>
      </div>
    `;

    let bodyHtml = '';
    if (ui.billingSubTab === 'bills') {
      const monthBills = st.bills
        .filter((b) => !b.deleted && b.billMonth === ui.billingMonth)
        .sort((a, b) => String(a.roomNo).localeCompare(String(b.roomNo), 'zh-CN', { numeric: true }));

      const unpaidList = monthBills.filter((b) => b.status !== 'paid');
      const paidList = monthBills.filter((b) => b.status === 'paid');
      const shown =
        ui.billStatusFilter === 'unpaid'
          ? unpaidList
          : ui.billStatusFilter === 'paid'
            ? paidList
            : monthBills;

      const pillsHtml = `
        <div class="filter-pills">
          <button type="button" class="pill ${ui.billStatusFilter === 'all' ? 'active' : ''}" data-bf="all">全部 (${monthBills.length})</button>
          <button type="button" class="pill ${ui.billStatusFilter === 'unpaid' ? 'active' : ''}" data-bf="unpaid">待收 (${unpaidList.length})</button>
          <button type="button" class="pill ${ui.billStatusFilter === 'paid' ? 'active' : ''}" data-bf="paid">已结清 (${paidList.length})</button>
        </div>
      `;

      if (!shown.length) {
        bodyHtml =
          pillsHtml +
          `
          <div class="empty-state">
            <div class="empty-icon">🧾</div>
            <p class="muted">${ui.billingMonth} 暂无符合条件的账单</p>
            <button type="button" class="btn btn-primary" id="btnGoMeterFromEmpty">去一键批量出账</button>
          </div>
        `;
      } else {
        bodyHtml =
          pillsHtml +
          shown
            .map((b) => {
              const remain = U.roundMoney(b.totalAmount - (b.paidAmount || 0));
              const isOverdue = b.status !== 'paid' && U.diffDays(U.todayStr(), b.dueDate) < 0;
              const badge =
                b.status === 'paid'
                  ? '<span class="badge badge-normal">已结清</span>'
                  : isOverdue
                    ? '<span class="badge badge-overdue">已逾期</span>'
                    : b.status === 'partial'
                      ? '<span class="badge badge-due">部分已收</span>'
                      : '<span class="badge badge-due">待收</span>';
              const extraTotal = U.roundMoney(
                (b.extraAdjustments || []).reduce((s, f) => s + f.amount, 0)
              );
              return `
                <div class="bill-card">
                  <div class="bill-header">
                    <div>
                      <strong style="font-size:16px;">${U.escapeHtml(b.roomNo)}室 · ${U.escapeHtml(b.tenantName || '租客')}</strong>
                      <div class="muted">应收日：${b.dueDate}</div>
                    </div>
                    <div style="text-align:right;">
                      ${badge}
                      <div class="bill-amount">¥${U.formatMoney(b.totalAmount)}</div>
                    </div>
                  </div>
                  <div class="bill-meta-list">
                    <div>房租：<strong>¥${U.formatMoney(b.rentAmount)}</strong></div>
                    <div>水费：<strong>${b.water && b.water.mode === 'included' ? '含在房租内' : `¥${U.formatMoney(b.water ? b.water.amount : 0)}`}</strong></div>
                    ${extraTotal !== 0 ? `<div style="grid-column:span 2;">临时调整：<strong>${extraTotal > 0 ? '+' : '-'}¥${U.formatMoney(Math.abs(extraTotal))}</strong></div>` : ''}
                  </div>
                  ${
                    b.status === 'partial'
                      ? `<div class="muted" style="margin-bottom:8px;color:var(--warning);">已收 ¥${U.formatMoney(b.paidAmount)}，剩余待收 ¥${U.formatMoney(remain)}</div>`
                      : ''
                  }
                  <div class="btn-row">
                    ${
                      b.status !== 'paid'
                        ? `<button type="button" class="btn btn-success btn-sm" data-pay-bill="${b.id}">💰 收款</button>`
                        : ''
                    }
                    <button type="button" class="btn btn-soft btn-sm" data-copy-bill="${b.id}">💬 微信文字</button>
                    <button type="button" class="btn btn-outline btn-sm" data-poster-bill="${b.id}">🖼️ 账单图</button>
                    <button type="button" class="btn btn-outline btn-sm" data-more-bill="${b.id}">详情</button>
                  </div>
                </div>
              `;
            })
            .join('');
      }
    } else {
      // 一键批量出账模式（无需抄水表）
      const occupiedRooms = S.getActiveRooms(st).filter((r) => r.status === 'occupied');
      const existingBillMap = new Map();
      st.bills
        .filter((b) => !b.deleted && b.billMonth === ui.billingMonth)
        .forEach((b) => existingBillMap.set(b.roomId, b));

      if (!occupiedRooms.length) {
        bodyHtml = `
          <div class="empty-state">
            <div class="empty-icon">⚡</div>
            <p class="muted">当前没有已出租的房间，请先在「房态」页办理租客入住</p>
          </div>
        `;
      } else {
        const rows = occupiedRooms
          .map((room) => {
            const lease = S.getActiveLeaseForRoom(room, st);
            const existed = existingBillMap.get(room.id);
            const rent = existed ? existed.rentAmount : lease ? lease.monthlyRent : room.baseRent;
            const wMode =
              (existed && existed.water && existed.water.mode) ||
              (lease && lease.waterMode) ||
              room.waterMode ||
              st.settings.defaultWaterMode ||
              'fixed';
            const wFee =
              wMode === 'included'
                ? 0
                : existed && existed.water
                  ? existed.water.amount
                  : lease && lease.waterFixedFee != null
                    ? lease.waterFixedFee
                    : room.waterFixedFee != null
                      ? room.waterFixedFee
                      : st.settings.defaultWaterFee || 20;
            const total = U.roundMoney(rent + wFee);

            return `
              <div class="meter-row-card" data-meter-room="${room.id}" data-rent="${rent}">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <label style="display:flex;align-items:center;gap:8px;font-weight:700;">
                    <input type="checkbox" class="m-check" ${existed ? '' : 'checked'} />
                    <span>${U.escapeHtml(room.roomNo)}室 · ${U.escapeHtml(lease ? lease.tenantName : '')}</span>
                  </label>
                  ${existed ? '<span class="badge badge-normal">本月已出账</span>' : '<span class="badge badge-due">待出账</span>'}
                </div>
                <div class="muted" style="margin-top:4px;">房租 ¥${U.formatMoney(rent)}</div>
                <div class="meter-inputs">
                  <div>
                    <label class="form-label">本月水费方式</label>
                    <select class="form-control m-wmode">
                      <option value="fixed" ${wMode !== 'included' ? 'selected' : ''}>固定金额</option>
                      <option value="included" ${wMode === 'included' ? 'selected' : ''}>含在房租内</option>
                    </select>
                  </div>
                  <div>
                    <label class="form-label">固定水费 (元)</label>
                    <input type="number" class="form-control m-wfee" value="${wFee}" ${wMode === 'included' ? 'disabled' : ''} />
                  </div>
                </div>
                <div class="m-preview" style="margin-top:8px;color:var(--primary);font-weight:600;">预计账单总额：¥${U.formatMoney(total)}</div>
              </div>
            `;
          })
          .join('');

        bodyHtml = `
          <p class="muted" style="margin:0 0 10px;">勾选需要出账的房间（未出账的已自动勾选），无需抄表即可一键生成 ${ui.billingMonth} 全楼账单。</p>
          ${rows}
          <button type="button" class="btn btn-primary btn-block" id="btnBatchGenerateBills" style="margin-top:6px;">
            ✅ 一键生成选中房间的 ${ui.billingMonth} 账单
          </button>
        `;
      }
    }

    main.innerHTML = monthHeader + bodyHtml;

    document.getElementById('btnPrevMonth').onclick = () => {
      ui.billingMonth = U.shiftMonth(ui.billingMonth, -1);
      renderBillingTab(S.loadState());
    };
    document.getElementById('btnNextMonth').onclick = () => {
      ui.billingMonth = U.shiftMonth(ui.billingMonth, 1);
      renderBillingTab(S.loadState());
    };
    main.querySelectorAll('.seg-btn[data-sub]').forEach((b) => {
      b.onclick = () => {
        ui.billingSubTab = b.dataset.sub;
        renderBillingTab(S.loadState());
      };
    });
    main.querySelectorAll('.pill[data-bf]').forEach((b) => {
      b.onclick = () => {
        ui.billStatusFilter = b.dataset.bf;
        renderBillingTab(S.loadState());
      };
    });
    const goMeter = document.getElementById('btnGoMeterFromEmpty');
    if (goMeter) {
      goMeter.onclick = () => {
        ui.billingSubTab = 'meter';
        renderBillingTab(S.loadState());
      };
    }

    // 账单操作按钮绑定
    main.querySelectorAll('[data-pay-bill]').forEach((btn) => {
      btn.onclick = () => openPayBillModal(btn.dataset.payBill);
    });
    main.querySelectorAll('[data-copy-bill]').forEach((btn) => {
      btn.onclick = () => {
        const bill = S.loadState().bills.find((x) => x.id === btn.dataset.copyBill);
        if (!bill) return;
        const txt = Poster.buildWechatReminderText(bill, S.loadState().settings);
        U.copyText(txt).then(() => showToast('已复制微信催租文字，可直接粘贴发送'));
      };
    });
    main.querySelectorAll('[data-poster-bill]').forEach((btn) => {
      btn.onclick = () => showBillPoster(btn.dataset.posterBill);
    });
    main.querySelectorAll('[data-more-bill]').forEach((btn) => {
      btn.onclick = () => openBillActionModal(btn.dataset.moreBill);
    });

    // 一键批量出账实时计算与提交
    const meterCards = main.querySelectorAll('.meter-row-card[data-meter-room]');
    meterCards.forEach((card) => {
      const modeEl = card.querySelector('.m-wmode');
      const feeEl = card.querySelector('.m-wfee');
      const prevEl = card.querySelector('.m-preview');
      const updateRow = () => {
        const rent = Number(card.dataset.rent);
        const room = st.rooms.find((r) => r.id === card.dataset.meterRoom);
        const inc = modeEl.value === 'included';
        feeEl.disabled = inc;
        const calc = S.calculateBillBreakdown({
          rentAmount: rent,
          waterMode: modeEl.value,
          waterFee: inc ? 0 : Number(feeEl.value || 0)
        });
        const wDesc = inc ? '水费已含' : `水费 ¥${U.formatMoney(calc.water.amount)}`;
        prevEl.textContent = `${wDesc} → 预计账单总额 ¥${U.formatMoney(calc.totalAmount)}`;
      };
      modeEl.onchange = updateRow;
      feeEl.oninput = updateRow;
      updateRow();
    });

    const batchBtn = document.getElementById('btnBatchGenerateBills');
    if (batchBtn) {
      batchBtn.onclick = () => {
        let count = 0;
        const latestSt = S.loadState();
        meterCards.forEach((card) => {
          if (!card.querySelector('.m-check').checked) return;
          const roomId = card.dataset.meterRoom;
          const room = latestSt.rooms.find((r) => r.id === roomId);
          const lease = S.getActiveLeaseForRoom(room, latestSt);
          const wMode = card.querySelector('.m-wmode').value;
          const wFee = wMode === 'included' ? 0 : Number(card.querySelector('.m-wfee').value || 0);
          const existed = latestSt.bills.find(
            (b) => !b.deleted && b.roomId === roomId && b.billMonth === ui.billingMonth
          );
          S.createOrUpdateBill({
            id: existed ? existed.id : undefined,
            roomId,
            leaseId: lease ? lease.id : '',
            billMonth: ui.billingMonth,
            rentAmount: Number(card.dataset.rent),
            waterMode: wMode,
            waterFee: wFee
          });
          count++;
        });
        if (count > 0) {
          showToast(`成功生成/更新 ${count} 笔 ${ui.billingMonth} 账单`);
          ui.billingSubTab = 'bills';
        } else {
          showToast('请至少勾选一间房');
        }
        renderBillingTab(S.loadState());
      };
    }
  }

  /* ==================== 单间出账 / 收款 / 账单海报 ==================== */

  function openSingleBillModal(room, lease, existingBill) {
    const st = S.loadState();
    const isEdit = Boolean(existingBill);
    const month = isEdit ? existingBill.billMonth : U.currentMonthStr();
    const curWMode =
      (isEdit && existingBill.water && existingBill.water.mode) ||
      (lease && lease.waterMode) ||
      room.waterMode ||
      st.settings.defaultWaterMode ||
      'fixed';
    const curWFee =
      curWMode === 'included'
        ? 0
        : isEdit && existingBill.water
          ? existingBill.water.amount
          : lease && lease.waterFixedFee != null
            ? lease.waterFixedFee
            : room.waterFixedFee != null
              ? room.waterFixedFee
              : st.settings.defaultWaterFee || 20;
    const extraStr = (isEdit ? existingBill.extraAdjustments || [] : [])
      .map((f) => `${f.name}:${f.amount}`)
      .join('，');

    const html = `
      <div class="modal-header">
        <h3 class="modal-title">${isEdit ? '编辑账单' : `${room.roomNo}室 生成账单`}</h3>
        <button type="button" class="modal-close" data-close-modal>✕</button>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">账单月份</label>
          <input type="month" id="sbMonth" class="form-control" value="${month}" />
        </div>
        <div class="form-group">
          <label class="form-label">房租金额 (元)</label>
          <input type="number" id="sbRent" class="form-control" value="${isEdit ? existingBill.rentAmount : lease ? lease.monthlyRent : room.baseRent}" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">水费方式</label>
          <select id="sbWMode" class="form-control">
            <option value="fixed" ${curWMode !== 'included' ? 'selected' : ''}>每月固定金额</option>
            <option value="included" ${curWMode === 'included' ? 'selected' : ''}>包含在房租内</option>
          </select>
        </div>
        <div class="form-group" id="sbWFeeWrap" style="${curWMode === 'included' ? 'opacity:0.45;' : ''}">
          <label class="form-label">水费金额 (元)</label>
          <input type="number" id="sbWFee" class="form-control" value="${curWFee}" ${curWMode === 'included' ? 'disabled' : ''} />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">临时增减项（如 换锁:50 或 优惠:-50）</label>
        <input type="text" id="sbExtra" class="form-control" value="${U.escapeHtml(extraStr)}" />
      </div>
      <div class="form-group">
        <label class="form-label">账单备注</label>
        <input type="text" id="sbNote" class="form-control" value="${isEdit ? U.escapeHtml(existingBill.note || '') : ''}" />
      </div>
      <div id="sbTotalPreview" class="card" style="background:var(--primary-soft);box-shadow:none;text-align:center;font-weight:800;color:var(--primary);font-size:18px;"></div>
      <button type="button" class="btn btn-primary btn-block" id="btnSaveSingleBill">保存并生成账单</button>
    `;

    openModal(html, (sheet) => {
      const wModeEl = sheet.querySelector('#sbWMode');
      const wFeeEl = sheet.querySelector('#sbWFee');
      const wWrap = sheet.querySelector('#sbWFeeWrap');
      const recalc = () => {
        const inc = wModeEl.value === 'included';
        wFeeEl.disabled = inc;
        wWrap.style.opacity = inc ? '0.45' : '1';
        const calc = S.calculateBillBreakdown({
          rentAmount: sheet.querySelector('#sbRent').value,
          waterMode: wModeEl.value,
          waterFee: inc ? 0 : wFeeEl.value,
          extraAdjustments: parseFeesString(sheet.querySelector('#sbExtra').value)
        });
        const pv = sheet.querySelector('#sbTotalPreview');
        pv.innerHTML = `应收合计：¥${U.formatMoneyFixed(calc.totalAmount)}<div class="muted" style="font-weight:400;">${inc ? '水费已包含在房租内' : `固定水费 ¥${U.formatMoney(calc.water.amount)}`}</div>`;
      };
      recalc();
      wModeEl.onchange = recalc;
      ['#sbRent', '#sbWFee', '#sbExtra'].forEach((sel) => {
        sheet.querySelector(sel).oninput = recalc;
      });

      sheet.querySelector('#btnSaveSingleBill').onclick = () => {
        try {
          const bill = S.createOrUpdateBill({
            id: isEdit ? existingBill.id : undefined,
            roomId: room.id,
            leaseId: lease ? lease.id : '',
            billMonth: sheet.querySelector('#sbMonth').value,
            rentAmount: sheet.querySelector('#sbRent').value,
            waterMode: wModeEl.value,
            waterFee: wModeEl.value === 'included' ? 0 : wFeeEl.value,
            extraAdjustments: parseFeesString(sheet.querySelector('#sbExtra').value),
            note: sheet.querySelector('#sbNote').value
          });
          closeModal();
          render();
          showToast(`${room.roomNo}室 账单已保存`);
          openBillActionModal(bill.id);
        } catch (err) {
          showToast(err.message);
        }
      };
    });
  }

  function openPayBillModal(billId) {
    const bill = S.loadState().bills.find((b) => b.id === billId && !b.deleted);
    if (!bill) return;
    const remain = U.roundMoney(bill.totalAmount - (bill.paidAmount || 0));

    const html = `
      <div class="modal-header">
        <h3 class="modal-title">💰 收款核销 (${U.escapeHtml(bill.roomNo)}室)</h3>
        <button type="button" class="modal-close" data-close-modal>✕</button>
      </div>
      <div class="info-kv"><span class="k">账单总额 / 已收</span><span class="v">¥${U.formatMoneyFixed(bill.totalAmount)} / ¥${U.formatMoneyFixed(bill.paidAmount || 0)}</span></div>
      <div class="info-kv"><span class="k">本次待收</span><span class="v" style="color:var(--primary);font-size:16px;">¥${U.formatMoneyFixed(remain)}</span></div>
      <div class="divider"></div>
      <div class="form-group">
        <label class="form-label">本次实收金额 (元，支持部分收款)</label>
        <input type="number" step="0.01" id="payAmt" class="form-control" value="${remain}" />
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">收款方式</label>
          <select id="payMethod" class="form-control">
            <option value="wechat">微信转账</option>
            <option value="alipay">支付宝</option>
            <option value="bank">银行卡</option>
            <option value="cash">现金</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">收款日期</label>
          <input type="date" id="payDate" class="form-control" value="${U.todayStr()}" />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">收款备注</label>
        <input type="text" id="payNote" class="form-control" placeholder="可选" />
      </div>
      <button type="button" class="btn btn-success btn-block" id="btnConfirmPay">确认收款入账</button>
    `;

    openModal(html, (sheet) => {
      sheet.querySelector('#btnConfirmPay').onclick = () => {
        try {
          S.recordBillPayment(
            bill.id,
            sheet.querySelector('#payAmt').value,
            sheet.querySelector('#payMethod').value,
            sheet.querySelector('#payDate').value,
            sheet.querySelector('#payNote').value
          );
          closeModal();
          render();
          showToast('收款已入账');
        } catch (err) {
          showToast(err.message);
        }
      };
    });
  }

  function showBillPoster(billId) {
    const st = S.loadState();
    const bill = st.bills.find((b) => b.id === billId && !b.deleted);
    if (!bill) return;
    const dataUrl = Poster.renderBillPoster(bill, st.settings);
    openLightbox(
      dataUrl,
      `
        <button type="button" class="btn btn-primary btn-sm" id="lbShareBill">📤 分享到微信 / 保存相册</button>
        <button type="button" class="btn btn-outline btn-sm" id="lbCopyBillTxt">💬 复制文字催租</button>
      `,
      (act) => {
        act.querySelector('#lbShareBill').onclick = async () => {
          const r = await Poster.shareOrDownloadPoster(
            dataUrl,
            `账单_${bill.roomNo}室_${bill.billMonth}.png`,
            `${bill.roomNo}室 ${bill.billMonth} 房租账单`
          );
          if (r === 'downloaded') showToast('账单图片已保存');
        };
        act.querySelector('#lbCopyBillTxt').onclick = () => {
          U.copyText(Poster.buildWechatReminderText(bill, st.settings)).then(() =>
            showToast('已复制催租文字')
          );
        };
      }
    );
  }

  function openBillActionModal(billId) {
    const st = S.loadState();
    const bill = st.bills.find((b) => b.id === billId && !b.deleted);
    if (!bill) return;
    const room = st.rooms.find((r) => r.id === bill.roomId);
    const lease = st.leases.find((l) => l.id === bill.leaseId);

    const html = `
      <div class="modal-header">
        <h3 class="modal-title">${U.escapeHtml(bill.roomNo)}室 ${bill.billMonth} 账单</h3>
        <button type="button" class="modal-close" data-close-modal>✕</button>
      </div>
      <div class="info-kv"><span class="k">租客</span><span class="v">${U.escapeHtml(bill.tenantName || '租客')}</span></div>
      <div class="info-kv"><span class="k">房租</span><span class="v">¥${U.formatMoneyFixed(bill.rentAmount)}</span></div>
      <div class="info-kv"><span class="k">水费</span><span class="v">${bill.water && bill.water.mode === 'included' ? '已包含在房租内' : `¥${U.formatMoneyFixed(bill.water ? bill.water.amount : 0)}`}</span></div>
      ${(bill.extraAdjustments || []).map((f) => `<div class="info-kv"><span class="k">${U.escapeHtml(f.name)}</span><span class="v">¥${U.formatMoneyFixed(f.amount)}</span></div>`).join('')}
      <div class="info-kv"><span class="k"><strong>合计 / 已收</strong></span><span class="v" style="color:var(--primary);font-size:16px;">¥${U.formatMoneyFixed(bill.totalAmount)} / ¥${U.formatMoneyFixed(bill.paidAmount || 0)}</span></div>
      ${bill.paidAt ? `<div class="info-kv"><span class="k">最近收款日</span><span class="v">${bill.paidAt}</span></div>` : ''}
      <div class="divider"></div>
      <div class="btn-row" style="margin-bottom:8px;">
        ${bill.status !== 'paid' ? '<button type="button" class="btn btn-success" id="baPay">💰 收款核销</button>' : ''}
        <button type="button" class="btn btn-primary" id="baPoster">🖼️ 生成账单图</button>
      </div>
      <div class="btn-row">
        <button type="button" class="btn btn-soft btn-sm" id="baCopy">💬 复制微信催租</button>
        ${room ? '<button type="button" class="btn btn-outline btn-sm" id="baEdit">✏️ 修改</button>' : ''}
        <button type="button" class="btn btn-outline btn-sm" style="color:var(--danger);" id="baDel">删除</button>
      </div>
    `;

    openModal(html, (sheet) => {
      const payBtn = sheet.querySelector('#baPay');
      if (payBtn) payBtn.onclick = () => openPayBillModal(bill.id);
      sheet.querySelector('#baPoster').onclick = () => showBillPoster(bill.id);
      sheet.querySelector('#baCopy').onclick = () => {
        U.copyText(Poster.buildWechatReminderText(bill, st.settings)).then(() =>
          showToast('已复制催租文字')
        );
      };
      const editBtn = sheet.querySelector('#baEdit');
      if (editBtn && room) editBtn.onclick = () => openSingleBillModal(room, lease, bill);
      sheet.querySelector('#baDel').onclick = () => {
        if (confirm('确认删除该笔账单？')) {
          S.deleteBill(bill.id);
          closeModal();
          render();
          showToast('账单已删除');
        }
      };
    });
  }

  /* ==================== Tab 3: 财务统计与归档 ==================== */

  function renderStatsTab(st) {
    const main = document.getElementById('mainContent');
    const year = ui.statsMonth.slice(0, 4);
    const activeBills = st.bills.filter((b) => !b.deleted);
    const periodBills =
      ui.statsMode === 'month'
        ? activeBills.filter((b) => b.billMonth === ui.statsMonth)
        : activeBills.filter((b) => String(b.billMonth).startsWith(year));

    let totalDue = 0;
    let totalPaid = 0;
    let rentSum = 0;
    let waterSum = 0;

    periodBills.forEach((b) => {
      totalDue = U.roundMoney(totalDue + (b.totalAmount || 0));
      totalPaid = U.roundMoney(totalPaid + (b.paidAmount || 0));
      rentSum = U.roundMoney(rentSum + (b.rentAmount || 0));
      waterSum = U.roundMoney(waterSum + (b.water ? b.water.amount : 0));
    });

    const totalUnpaid = U.roundMoney(Math.max(0, totalDue - totalPaid));
    const heldDeposits = st.leases
      .filter((l) => !l.deleted && l.status === 'active')
      .reduce((s, l) => U.roundMoney(s + (l.depositPaid || 0)), 0);
    const activeRooms = S.getActiveRooms(st);
    const occupiedCount = activeRooms.filter((r) => r.status === 'occupied').length;
    const endedLeasesCount = st.leases.filter((l) => !l.deleted && l.status === 'ended').length;

    main.innerHTML = `
      <div class="seg-control">
        <button type="button" class="seg-btn ${ui.statsMode === 'month' ? 'active' : ''}" data-sm="month">按月统计 (${ui.statsMonth})</button>
        <button type="button" class="seg-btn ${ui.statsMode === 'year' ? 'active' : ''}" data-sm="year">按年统计 (${year}年)</button>
      </div>

      ${
        ui.statsMode === 'month'
          ? `
        <div class="month-bar">
          <button type="button" class="btn btn-outline btn-sm" id="stPrevM">‹ 上月</button>
          <span class="month-title">${ui.statsMonth}</span>
          <button type="button" class="btn btn-outline btn-sm" id="stNextM">下月 ›</button>
        </div>
      `
          : ''
      }

      <div class="stat-grid">
        <div class="stat-card">
          <div class="lbl">实收总额</div>
          <div class="val" style="color:var(--success);">¥${U.formatMoney(totalPaid)}</div>
        </div>
        <div class="stat-card">
          <div class="lbl">待收欠款</div>
          <div class="val" style="color:${totalUnpaid > 0 ? 'var(--danger)' : 'var(--text)'};">¥${U.formatMoney(totalUnpaid)}</div>
        </div>
        <div class="stat-card">
          <div class="lbl">应收房租</div>
          <div class="val">¥${U.formatMoney(rentSum)}</div>
        </div>
        <div class="stat-card">
          <div class="lbl">应收水费</div>
          <div class="val">¥${U.formatMoney(waterSum)}</div>
        </div>
        <div class="stat-card">
          <div class="lbl">在租 / 总房间</div>
          <div class="val">${occupiedCount} / ${activeRooms.length}</div>
        </div>
        <div class="stat-card">
          <div class="lbl">当前在手押金总额</div>
          <div class="val" style="color:var(--primary);">¥${U.formatMoney(heldDeposits)}</div>
        </div>
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <strong>近 6 个月实收趋势</strong>
          <span class="muted">单位：元</span>
        </div>
        <div class="chart-wrap">
          <canvas id="revenueChart" width="660" height="360"></canvas>
        </div>
      </div>

      <div class="card">
        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-sm" id="btnExportStatsCsv">📥 导出 Excel 账单 (CSV)</button>
          <button type="button" class="btn btn-outline btn-sm" id="btnViewEndedLeases">🗂️ 历史退租归档 (${endedLeasesCount})</button>
        </div>
      </div>
    `;

    main.querySelectorAll('[data-sm]').forEach((b) => {
      b.onclick = () => {
        ui.statsMode = b.dataset.sm;
        renderStatsTab(S.loadState());
      };
    });
    const prevBtn = document.getElementById('stPrevM');
    if (prevBtn) {
      prevBtn.onclick = () => {
        ui.statsMonth = U.shiftMonth(ui.statsMonth, -1);
        renderStatsTab(S.loadState());
      };
    }
    const nextBtn = document.getElementById('stNextM');
    if (nextBtn) {
      nextBtn.onclick = () => {
        ui.statsMonth = U.shiftMonth(ui.statsMonth, 1);
        renderStatsTab(S.loadState());
      };
    }
    document.getElementById('btnExportStatsCsv').onclick = () =>
      downloadCsv(ui.statsMode === 'month' ? ui.statsMonth : '');
    document.getElementById('btnViewEndedLeases').onclick = () => openHistoryLeasesModal();

    drawRevenueChart(st);
  }

  function drawRevenueChart(st) {
    const canvas = document.getElementById('revenueChart');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const months = [];
    for (let i = 5; i >= 0; i--) {
      months.push(U.shiftMonth(ui.statsMonth, -i));
    }
    const values = months.map((m) =>
      st.bills
        .filter((b) => !b.deleted && b.billMonth === m)
        .reduce((s, b) => U.roundMoney(s + (b.paidAmount || 0)), 0)
    );
    const maxVal = Math.max(1000, ...values);

    const padL = 24;
    const padR = 24;
    const padT = 36;
    const padB = 50;
    const chartH = H - padT - padB;
    const step = (W - padL - padR) / months.length;
    const barW = Math.min(48, step * 0.48);

    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padL, H - padB);
    ctx.lineTo(W - padR, H - padB);
    ctx.stroke();

    const font = '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    months.forEach((m, idx) => {
      const val = values[idx];
      const h = Math.max(6, Math.round((val / maxVal) * chartH));
      const cx = padL + step * idx + step / 2;
      const x = cx - barW / 2;
      const y = H - padB - h;

      ctx.fillStyle = idx === months.length - 1 ? '#2563EB' : '#93C5FD';
      ctx.fillRect(x, y, barW, h);

      ctx.fillStyle = '#334155';
      ctx.font = `600 20px ${font}`;
      ctx.textAlign = 'center';
      ctx.fillText(val > 0 ? `¥${U.formatMoney(val)}` : '0', cx, y - 10);

      ctx.fillStyle = '#64748B';
      ctx.font = `500 20px ${font}`;
      ctx.fillText(m.slice(5) + '月', cx, H - 16);
    });
  }

  function openHistoryLeasesModal() {
    const st = S.loadState();
    const ended = st.leases
      .filter((l) => !l.deleted && l.status === 'ended')
      .sort((a, b) => String(b.actualCheckoutDate || '').localeCompare(String(a.actualCheckoutDate || '')));

    const listHtml = ended.length
      ? ended
          .map((l) => {
            const co = l.checkoutSummary;
            const res = co
              ? co.netRefund >= 0
                ? `退押金 ¥${U.formatMoney(co.netRefund)}`
                : `租客补缴 ¥${U.formatMoney(co.tenantOwes)}`
              : '已归档';
            return `
              <div class="card" style="background:#f8fafc;box-shadow:none;border:1px solid var(--border);">
                <div style="display:flex;justify-content:space-between;">
                  <strong>${U.escapeHtml(l.roomNo)}室 · ${U.escapeHtml(l.tenantName)}</strong>
                  <span class="badge badge-vacant">${res}</span>
                </div>
                <div class="muted" style="margin-top:4px;">租期：${l.startDate} ~ ${l.actualCheckoutDate || l.endDate}</div>
                <div class="muted">电话：${U.escapeHtml(l.phone || '未填')} · 身份证：${U.escapeHtml(U.maskIdCard(l.idCardNo, st.settings.maskSensitive))}</div>
              </div>
            `;
          })
          .join('')
      : '<p class="muted" style="text-align:center;padding:24px 0;">暂无历史退租归档记录</p>';

    openModal(`
      <div class="modal-header">
        <h3 class="modal-title">🗂️ 历史退租租客归档 (${ended.length})</h3>
        <button type="button" class="modal-close" data-close-modal>✕</button>
      </div>
      ${listHtml}
    `);
  }

  function downloadCsv(month) {
    const csv = S.exportBillsCsv(month);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `房东管家账单_${month || '全部'}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('已导出 CSV 表格（可用 Excel 打开）');
  }

  /* ==================== Tab 4: 设置与多人云同步 ==================== */

  function renderSettingsTab(st) {
    const main = document.getElementById('mainContent');
    const cfg = S.getCloudConfig();
    const syncCode = S.getSyncCode();
    const syncInfo = Sync.getInfo();

    main.innerHTML = `
      <div class="card">
        <h3 style="margin:0 0 12px;font-size:15px;">🏢 楼宇与计费默认配置</h3>
        <div class="form-group">
          <label class="form-label">楼栋名称</label>
          <input type="text" id="setBuilding" class="form-control" value="${U.escapeHtml(st.settings.buildingName)}" />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label">默认水费方式</label>
            <select id="setWaterMode" class="form-control">
              <option value="fixed" ${st.settings.defaultWaterMode !== 'included' ? 'selected' : ''}>每月固定金额</option>
              <option value="included" ${st.settings.defaultWaterMode === 'included' ? 'selected' : ''}>包含在房租内</option>
            </select>
          </div>
          <div class="form-group">
            <label class="form-label">默认固定水费 (元/月)</label>
            <input type="number" id="setWaterFee" class="form-control" value="${st.settings.defaultWaterFee != null ? st.settings.defaultWaterFee : 20}" />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label">提前几天提醒收租</label>
            <input type="number" id="setRemindRent" class="form-control" value="${st.settings.remindRentDays}" />
          </div>
          <div class="form-group">
            <label class="form-label">提前几天提醒到期</label>
            <input type="number" id="setRemindLease" class="form-control" value="${st.settings.remindLeaseDays}" />
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">身份证拍照防盗水印文案</label>
          <input type="text" id="setWatermark" class="form-control" value="${U.escapeHtml(st.settings.watermarkText || '')}" />
        </div>
        <div class="form-group">
          <label class="form-label">账单底部微信收款提示</label>
          <textarea id="setPayNote" class="form-control" rows="2">${U.escapeHtml(st.settings.paymentNote || '')}</textarea>
        </div>
        <button type="button" class="btn btn-primary btn-block" id="btnSaveSettings">保存基础设置</button>
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <h3 style="margin:0;font-size:15px;">☁️ 家庭多人实时云同步</h3>
          <span class="badge ${syncInfo.status === 'online' ? 'badge-normal' : 'badge-vacant'}">${syncInfo.status === 'online' ? '已连接' : '未连接'}</span>
        </div>
        <p class="muted" style="margin-top:0;">通过 6 位共享码，夫妻/家人多台手机可同时查房态、出账与收租。</p>
        <div class="form-group">
          <label class="form-label">楼栋 6 位共享码</label>
          <div style="display:flex;gap:8px;">
            <input type="text" id="setSyncCode" class="form-control" maxlength="10" placeholder="输入或生成6位码" value="${U.escapeHtml(syncCode)}" />
            <button type="button" class="btn btn-outline btn-sm" id="btnGenCode" style="white-space:nowrap;">随机生成</button>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">云同步 HTTP 接口地址（腾讯云开发 / 阿里云）</label>
          <input type="url" id="setCloudUrl" class="form-control" placeholder="https://xxx/fangdongSync" value="${U.escapeHtml(cfg.url || '')}" />
        </div>
        <div class="form-group">
          <label class="form-label">同步口令 Token（可选，与云函数 SYNC_TOKEN 一致）</label>
          <input type="password" id="setCloudToken" class="form-control" placeholder="未设置可留空" value="${U.escapeHtml(cfg.syncToken || '')}" />
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-sm" id="btnConnectCloud">测试并开启同步</button>
          <button type="button" class="btn btn-outline btn-sm" id="btnSyncNow">立即同步</button>
        </div>
        ${syncInfo.lastError ? `<div class="warn-text" style="margin-top:6px;">${U.escapeHtml(syncInfo.lastError)}</div>` : ''}
      </div>

      <div class="card">
        <h3 style="margin:0 0 12px;font-size:15px;">🔐 隐私保护与本地备份</h3>
        <div class="info-kv">
          <span class="k">4 位数字应用锁</span>
          <button type="button" class="btn btn-outline btn-sm" id="btnConfigPin">${st.settings.pinHash ? '修改 / 关闭应用锁' : '开启应用锁'}</button>
        </div>
        <div style="padding-top:10px;">
          <div class="muted" style="margin-bottom:8px;">完整数据备份（含租客证件与合同图）</div>
          <div class="btn-row">
            <button type="button" class="btn btn-soft btn-sm" id="btnExportJson">📤 导出备份</button>
            <button type="button" class="btn btn-outline btn-sm" id="btnImportJson">📥 导入恢复</button>
            <input type="file" accept=".json,application/json" id="inputImportJson" class="hidden" />
          </div>
        </div>
      </div>
    `;

    document.getElementById('btnSaveSettings').onclick = () => {
      S.updateSettings({
        buildingName: document.getElementById('setBuilding').value.trim() || '房东管家',
        defaultWaterMode: document.getElementById('setWaterMode').value,
        defaultWaterFee: U.roundMoney(document.getElementById('setWaterFee').value || 0),
        remindRentDays: Math.max(0, Number(document.getElementById('setRemindRent').value) || 5),
        remindLeaseDays: Math.max(0, Number(document.getElementById('setRemindLease').value) || 30),
        watermarkText: document.getElementById('setWatermark').value.trim(),
        paymentNote: document.getElementById('setPayNote').value.trim()
      });
      render();
      showToast('基础设置已保存');
    };

    document.getElementById('btnGenCode').onclick = () => {
      document.getElementById('setSyncCode').value = S.generateSyncCode();
    };

    document.getElementById('btnConnectCloud').onclick = async () => {
      const code = document.getElementById('setSyncCode').value.trim().toUpperCase();
      const url = document.getElementById('setCloudUrl').value.trim();
      const syncToken = document.getElementById('setCloudToken').value.trim();
      S.saveCloudConfig({ url, syncToken });
      S.setSyncCode(code);
      if (!url || !code) {
        showToast('请同时填写 6 位共享码和云同步接口地址');
        return;
      }
      try {
        showToast('正在连接云端同步服务...');
        await Sync.testConnection();
        await Sync.connect(code);
        showToast('云同步连接成功！');
        renderSettingsTab(S.loadState());
      } catch (err) {
        showToast('连接失败：' + (err.message || '请检查地址'));
        renderSettingsTab(S.loadState());
      }
    };

    document.getElementById('btnSyncNow').onclick = async () => {
      if (!Sync.getInfo().activeCode) {
        showToast('请先点击「测试并开启同步」连接云端');
        return;
      }
      const ok = await Sync.syncNow();
      showToast(ok ? '已与云端完成同步' : '同步失败，请检查网络或配置');
      renderSettingsTab(S.loadState());
    };

    document.getElementById('btnConfigPin').onclick = () => {
      const hasPin = Boolean(st.settings.pinHash);
      openModal(
        `
        <div class="modal-header">
          <h3 class="modal-title">🔐 4 位数字应用锁</h3>
          <button type="button" class="modal-close" data-close-modal>✕</button>
        </div>
        <p class="muted" style="margin-top:0;">${hasPin ? '当前已开启应用锁，可输入新密码修改，或直接关闭。' : '开启后每次打开 App 需输入 4 位数字密码，保护租客证件与收租账单隐私。'}</p>
        <div class="form-group">
          <label class="form-label">输入 4 位数字密码</label>
          <input type="password" inputmode="numeric" maxlength="4" id="pinNewInput" class="form-control" placeholder="例如 1234" />
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-primary" id="btnSavePin">保存密码</button>
          ${hasPin ? '<button type="button" class="btn btn-outline" style="color:var(--danger);" id="btnClearPin">关闭应用锁</button>' : ''}
        </div>
      `,
        (sheet) => {
          sheet.querySelector('#btnSavePin').onclick = () => {
            const p1 = sheet.querySelector('#pinNewInput').value.trim();
            if (!/^\d{4}$/.test(p1)) {
              showToast('密码必须为 4 位纯数字');
              return;
            }
            S.updateSettings({ pinHash: U.hashPin(p1) });
            ui.unlocked = true;
            closeModal();
            showToast('应用锁已保存，下次启动生效');
            renderSettingsTab(S.loadState());
          };
          const clearBtn = sheet.querySelector('#btnClearPin');
          if (clearBtn) {
            clearBtn.onclick = () => {
              S.updateSettings({ pinHash: '' });
              closeModal();
              showToast('已关闭应用锁');
              renderSettingsTab(S.loadState());
            };
          }
        }
      );
    };

    document.getElementById('btnExportJson').onclick = async () => {
      showToast('正在打包完整备份...');
      const data = S.loadState();
      const media = await M.exportAllImages();
      const pkg = {
        app: 'fangdong-manager',
        exportedAt: new Date().toISOString(),
        data,
        media
      };
      const blob = new Blob([JSON.stringify(pkg)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `房东管家完整备份_${U.todayStr()}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('完整备份已导出');
    };

    const importInput = document.getElementById('inputImportJson');
    document.getElementById('btnImportJson').onclick = () => importInput.click();
    importInput.onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const pkg = JSON.parse(reader.result);
          if (!pkg || !pkg.data) throw new Error('备份文件格式不正确');
          const merged = S.mergeStates(S.loadState(), pkg.data);
          S.saveState(merged, 'import');
          if (pkg.media) await M.importImages(pkg.media);
          render();
          showToast('备份数据已成功合并恢复');
        } catch (err) {
          showToast('导入失败：' + (err.message || '文件损坏'));
        }
      };
      reader.readAsText(file);
    };
  }

  /* ==================== 隐私 PIN 锁 ==================== */

  function initPinLock() {
    const st = S.loadState();
    const screen = document.getElementById('pinLockScreen');
    if (!st.settings.pinHash || ui.unlocked) {
      screen.classList.add('hidden');
      return;
    }
    screen.classList.remove('hidden');
    ui.pinInput = '';
    updatePinDots();

    document.getElementById('pinKeypad').onclick = (e) => {
      const btn = e.target.closest('button[data-key]');
      if (!btn) return;
      const key = btn.dataset.key;
      const errEl = document.getElementById('pinError');
      errEl.textContent = '';
      if (key === 'clear') {
        ui.pinInput = '';
      } else if (key === 'del') {
        ui.pinInput = ui.pinInput.slice(0, -1);
      } else if (ui.pinInput.length < 4) {
        ui.pinInput += key;
      }
      updatePinDots();
      if (ui.pinInput.length === 4) {
        if (U.hashPin(ui.pinInput) === S.loadState().settings.pinHash) {
          ui.unlocked = true;
          screen.classList.add('hidden');
        } else {
          errEl.textContent = '密码错误，请重试';
          ui.pinInput = '';
          setTimeout(updatePinDots, 250);
        }
      }
    };
  }

  function updatePinDots() {
    document.querySelectorAll('#pinDots span').forEach((dot, i) => {
      dot.classList.toggle('filled', i < ui.pinInput.length);
    });
  }

  /* ==================== 初始化 ==================== */

  function init() {
    document.querySelectorAll('#bottomNav .nav-item').forEach((btn) => {
      btn.onclick = () => {
        ui.tab = btn.dataset.tab;
        render();
      };
    });

    document.getElementById('syncPill').onclick = () => {
      ui.tab = 'settings';
      render();
    };

    document.getElementById('modalOverlay').onclick = (e) => {
      if (e.target.id === 'modalOverlay') closeModal();
    };

    document.getElementById('lightboxClose').onclick = closeLightbox;
    document.getElementById('lightbox').onclick = (e) => {
      if (e.target.id === 'lightbox') closeLightbox();
    };

    Sync.subscribe((evt) => {
      updateSyncPill();
      if (evt.type === 'pulled') {
        const activeTag = document.activeElement && document.activeElement.tagName;
        const isTypingInMain =
          (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') &&
          document.getElementById('mainContent').contains(document.activeElement);
        if (isTypingInMain) {
          showToast('已同步云端最新数据');
        } else {
          render();
        }
      }
    });

    initPinLock();
    render();

    // 若已配置云同步与共享码则自动静默连接
    const savedCode = S.getSyncCode();
    if (savedCode && Sync.isConfigured()) {
      Sync.connect(savedCode);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
