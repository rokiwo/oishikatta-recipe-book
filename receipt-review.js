(function () {
  'use strict';

  const SETTINGS_KEY = 'oishikattaFridge.settings.v1';
  const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbyY3xqAnhJdvk9gd8Tf1ZU36cp_764ChF9tW7ZGlg8jK5a6y8-9Ssi4EcfB5UfA_dfBCQ/exec';
  const DEFAULT_PASSCODE = 'fridge2026';
  const FRIDGE_CATEGORIES = ['肉', '魚', '卵', '乳製品', '野菜', '加工品', '主食', '乾物', '調味料'];

  function getSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          apiUrl: String(p.apiUrl || DEFAULT_API_URL).trim(),
          passcode: String(p.passcode || DEFAULT_PASSCODE).trim()
        };
      }
    } catch (ignore) {}
    return { apiUrl: DEFAULT_API_URL, passcode: DEFAULT_PASSCODE };
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function injectStyles() {
    if (document.getElementById('rr-shared-styles')) return;
    const st = document.createElement('style');
    st.id = 'rr-shared-styles';
    st.textContent = `
      #rr-banner, #rr-modal, #rr-modal * { box-sizing: border-box; }
      #rr-banner {
        display: none;
        margin: 8px 12px 4px;
        padding: 10px 12px;
        border-radius: 14px;
        background: linear-gradient(135deg, #ECFDF5 0%, #D1FAE5 100%);
        border: 2px solid #34D399;
        color: #065F46;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        cursor: pointer;
      }
      #rr-banner-text { font-size: 12px; font-weight: 800; word-break: break-word; }
      #rr-banner-btn {
        background: #059669; color: #fff; border: none; border-radius: 999px;
        padding: 6px 12px; font-size: 11px; font-weight: 800; cursor: pointer; flex-shrink: 0;
      }
      #rr-modal {
        display: none;
        position: fixed;
        inset: 0;
        z-index: 95;
        background: rgba(15, 23, 42, 0.65);
        backdrop-filter: blur(4px);
        padding: 10px;
        overflow-y: auto;
        overflow-x: hidden;
        align-items: flex-start;
        justify-content: center;
      }
      .rr-sheet {
        background: #F8FAFC;
        border-radius: 18px;
        width: 100%;
        max-width: 560px;
        padding: 14px;
        margin: 8px auto 24px;
        color: #0F172A;
        overflow-x: hidden;
      }
      .rr-head {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding-bottom: 10px; border-bottom: 1px solid #E2E8F0;
      }
      .rr-head h3 { margin: 0; font-size: 15px; font-weight: 900; }
      .rr-sub { font-size: 11px; color: #64748B; font-weight: 600; margin-top: 2px; }
      .rr-close {
        width: 34px; height: 34px; border-radius: 999px; border: none;
        background: #E2E8F0; color: #475569; font-size: 16px; font-weight: 900; cursor: pointer; flex-shrink: 0;
      }
      .rr-card {
        background: #fff; border: 1px solid #E2E8F0; border-radius: 14px;
        padding: 12px; margin-top: 10px; max-width: 100%; overflow: hidden;
      }
      .rr-item-row {
        background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 10px;
        padding: 8px; margin-top: 6px; display: flex; flex-direction: column; gap: 6px;
      }
      .rr-row-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .rr-input, .rr-select {
        width: 100%; min-width: 0; max-width: 100%; padding: 7px 9px;
        border-radius: 8px; border: 1.5px solid #CBD5E1; font-size: 13px; font-weight: 700;
        background: #fff; color: #0F172A;
      }
      .rr-btn {
        border: none; border-radius: 10px; padding: 9px 12px;
        font-size: 12px; font-weight: 800; cursor: pointer; max-width: 100%;
      }
      .rr-btn:disabled { opacity: 0.5; cursor: not-allowed; }
      .rr-btn-success { background: #059669; color: #fff; }
      .rr-btn-soft { background: #E2E8F0; color: #334155; }
      .rr-btn-danger { background: #FEE2E2; color: #B91C1C; }
      .rr-todo-item {
        display: flex; align-items: center; gap: 8px; padding: 8px 10px;
        border-radius: 9px; background: #F8FAFC; border: 1px solid #E2E8F0; margin-top: 6px;
      }
      .rr-actions { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
    `;
    document.head.appendChild(st);
  }

  let batches = [];
  let openTasks = [];
  let isBusy = false;
  let discardConfirmBatchId = '';
  let discardConfirmTimer = null;
  let bannerEl = null;
  let modalEl = null;

  async function fetchFridgeReviews() {
    const s = getSettings();
    if (!s.apiUrl || !s.passcode) return;
    try {
      const sep = s.apiUrl.includes('?') ? '&' : '?';
      const res = await fetch(
        s.apiUrl + sep + 'action=fridgeReviewBatches&passcode=' + encodeURIComponent(s.passcode),
        { method: 'GET' }
      );
      const data = await res.json();
      if (!data || data.status !== 'ok') return;
      batches = Array.isArray(data.batches) ? data.batches : [];
      openTasks = Array.isArray(data.openTasks) ? data.openTasks : [];
      updateBanner();
      if (modalEl && modalEl.style.display === 'flex') renderModal();
    } catch (ignore) {}
  }

  function updateBanner() {
    if (!bannerEl) return;
    if (batches.length > 0) {
      bannerEl.style.display = 'flex';
      const totalItems = batches.reduce((acc, b) => acc + (b.fridgeItems ? b.fridgeItems.length : 0), 0);
      bannerEl.querySelector('#rr-banner-text').textContent =
        '🧾 レシート確認待ち（夫婦共有）：' + batches.length + '件（食材 ' + totalItems + '品）';
    } else {
      bannerEl.style.display = 'none';
    }
  }

  async function handleCommit(bIdx) {
    const b = batches[bIdx];
    if (!b || isBusy) return;
    isBusy = true;
    renderModal();
    try {
      const s = getSettings();
      const res = await fetch(s.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'commitFridgeReview',
          passcode: s.passcode,
          batchId: b.batchId,
          fridgeItems: b.fridgeItems || [],
          matchedTasks: b.matchedTasks || []
        })
      });
      const data = await res.json();
      if (!data || data.status !== 'ok') {
        throw new Error((data && data.message) || '反映に失敗しました');
      }
      batches.splice(bIdx, 1);
      updateBanner();
      isBusy = false;
      if (batches.length === 0) {
        modalEl.style.display = 'none';
      } else {
        renderModal();
      }
      // レシピ帳本体の同期ボタンがあれば最新在庫・ToDoを再取得
      const syncBtn = document.getElementById('syncBtn') || document.getElementById('refreshBtn');
      if (syncBtn) syncBtn.click();
    } catch (err) {
      alert('在庫反映エラー: ' + err.message);
      isBusy = false;
      renderModal();
    }
  }

  async function handleDiscard(bIdx) {
    const b = batches[bIdx];
    if (!b || isBusy) return;
    if (discardConfirmBatchId !== b.batchId) {
      discardConfirmBatchId = b.batchId;
      clearTimeout(discardConfirmTimer);
      discardConfirmTimer = setTimeout(() => {
        discardConfirmBatchId = '';
        renderModal();
      }, 4000);
      renderModal();
      return;
    }
    discardConfirmBatchId = '';
    clearTimeout(discardConfirmTimer);
    isBusy = true;
    renderModal();
    try {
      const s = getSettings();
      await fetch(s.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'discardFridgeReview',
          passcode: s.passcode,
          batchId: b.batchId
        })
      });
      batches.splice(bIdx, 1);
      updateBanner();
      isBusy = false;
      if (batches.length === 0) modalEl.style.display = 'none';
      else renderModal();
    } catch (err) {
      alert('破棄エラー: ' + err.message);
      isBusy = false;
      renderModal();
    }
  }

  function renderModal() {
    if (!modalEl) return;
    const sheet = document.createElement('div');
    sheet.className = 'rr-sheet';
    sheet.innerHTML =
      '<div class="rr-head">' +
        '<div>' +
          '<h3>🧾 レシート確認待ち（在庫＆ToDo・夫婦共有）</h3>' +
          '<div class="rr-sub">食品・調味料と買い物ToDoだけ表示（家計簿金額は非表示）</div>' +
        '</div>' +
        '<button id="rr-close-btn" class="rr-close" type="button">✕</button>' +
      '</div>' +
      '<div id="rr-batches-wrap"></div>';

    modalEl.innerHTML = '';
    modalEl.appendChild(sheet);
    sheet.querySelector('#rr-close-btn').onclick = () => { modalEl.style.display = 'none'; };

    const wrap = sheet.querySelector('#rr-batches-wrap');
    if (batches.length === 0) {
      const emp = document.createElement('div');
      emp.className = 'rr-card';
      emp.style.cssText = 'text-align:center;color:#64748B;font-size:12px;font-weight:700;padding:18px;';
      emp.textContent = '確認待ちのレシートはありません';
      wrap.appendChild(emp);
      return;
    }

    batches.forEach((b, bIdx) => {
      const card = document.createElement('div');
      card.className = 'rr-card';
      const titleLine = (b.date ? b.date + ' ' : '') + ((b.stores && b.stores.length) ? b.stores.join('・') : 'レシート') + (b.uploadedBy ? '（' + b.uploadedBy + '登録）' : '');
      card.innerHTML =
        '<div style="font-size:13px;font-weight:900;margin-bottom:8px;word-break:break-word;">' + escapeHtml(titleLine) + '</div>' +
        '<div style="font-size:12px;font-weight:800;color:#065F46;">🥬 冷蔵庫在庫に追加する食材・調味料</div>' +
        '<div class="rr-fridge-list"></div>' +
        '<button type="button" class="rr-btn rr-btn-soft" data-add="fridge" style="width:100%;margin-top:8px;">＋ 食材を手動追加</button>' +
        '<div style="font-size:12px;font-weight:800;color:#1E40AF;margin-top:12px;">🛒 完了にする買い物ToDo</div>' +
        '<div class="rr-todo-list"></div>' +
        '<div class="rr-actions">' +
          '<button type="button" data-action="commit-batch" class="rr-btn rr-btn-success" style="flex:2;" ' + (isBusy ? 'disabled' : '') + '>✅ 在庫＆ToDoに反映する</button>' +
          '<button type="button" data-action="discard-batch" class="rr-btn rr-btn-danger" style="flex:1;' + (discardConfirmBatchId === b.batchId ? 'background:#DC2626;color:#fff;' : '') + '" ' + (isBusy ? 'disabled' : '') + '>' + (discardConfirmBatchId === b.batchId ? '⚠️ 本当に破棄？' : '🗑️ 破棄') + '</button>' +
        '</div>';

      const fWrap = card.querySelector('.rr-fridge-list');
      const items = Array.isArray(b.fridgeItems) ? b.fridgeItems : [];
      if (items.length === 0) {
        fWrap.innerHTML = '<div style="font-size:11px;color:#64748B;margin-top:4px;">抽出された食材なし</div>';
      } else {
        items.forEach((fi, fIdx) => {
          const row = document.createElement('div');
          row.className = 'rr-item-row';
          const catOpts = FRIDGE_CATEGORIES.map((c) =>
            '<option value="' + c + '"' + (fi.category === c ? ' selected' : '') + '>' + c + '</option>'
          ).join('');
          row.innerHTML =
            '<div class="rr-row-line">' +
              '<input type="checkbox" ' + (fi.enabled !== false ? 'checked' : '') + ' style="width:18px;height:18px;flex-shrink:0;" />' +
              '<input class="rr-input" type="text" value="' + escapeHtml(fi.name || '') + '" placeholder="食材名" style="flex:1;" />' +
              '<button type="button" class="rr-btn rr-btn-danger" style="padding:6px 9px;flex-shrink:0;">✕</button>' +
            '</div>' +
            '<div class="rr-row-line">' +
              '<select class="rr-select" style="flex:1;">' + catOpts + '</select>' +
              '<input class="rr-input" type="text" value="' + escapeHtml(fi.quantity || '1') + '" placeholder="数量" style="width:88px;flex:0 0 88px;" />' +
            '</div>';
          row.querySelector('input[type="checkbox"]').onchange = (e) => { fi.enabled = e.target.checked; };
          row.querySelectorAll('input[type="text"]')[0].oninput = (e) => { fi.name = e.target.value; };
          row.querySelector('select').onchange = (e) => { fi.category = e.target.value; };
          row.querySelectorAll('input[type="text"]')[1].oninput = (e) => { fi.quantity = e.target.value; };
          row.querySelector('.rr-btn-danger').onclick = () => { items.splice(fIdx, 1); renderModal(); };
          fWrap.appendChild(row);
        });
      }

      card.querySelector('[data-add="fridge"]').onclick = () => {
        b.fridgeItems.push({ existingId: '', name: '', category: '野菜', quantity: '1', receiptText: '', enabled: true });
        renderModal();
      };

      const tWrap = card.querySelector('.rr-todo-list');
      if (!Array.isArray(b.matchedTasks)) b.matchedTasks = [];
      const matched = b.matchedTasks;
      const matchedIds = new Set(matched.map((m) => m.taskId));
      if (matched.length === 0) {
        tWrap.innerHTML = '<div style="font-size:11px;color:#64748B;margin-top:4px;">自動一致した未完了ToDoはありません</div>';
      } else {
        matched.forEach((mt) => {
          const lb = document.createElement('label');
          lb.className = 'rr-todo-item';
          lb.innerHTML =
            '<input type="checkbox" ' + (mt.checked !== false ? 'checked' : '') + ' style="width:18px;height:18px;flex-shrink:0;" />' +
            '<div style="font-size:12px;font-weight:800;word-break:break-word;">' + escapeHtml(mt.title) +
              (mt.matchedReceiptItem ? '<div style="font-size:10px;color:#059669;">一致: ' + escapeHtml(mt.matchedReceiptItem) + '</div>' : '') +
            '</div>';
          lb.querySelector('input').onchange = (e) => { mt.checked = e.target.checked; };
          tWrap.appendChild(lb);
        });
      }

      const otherOpen = openTasks.filter((t) => !matchedIds.has(t.id));
      if (otherOpen.length > 0) {
        const det = document.createElement('details');
        det.style.cssText = 'margin-top:8px;font-size:11px;color:#475569;';
        det.innerHTML = '<summary style="cursor:pointer;font-weight:800;color:#2563EB;">＋ その他の未完了買い物タスクも選ぶ (' + otherOpen.length + '件)</summary>';
        otherOpen.forEach((ot) => {
          const lb = document.createElement('label');
          lb.className = 'rr-todo-item';
          lb.innerHTML =
            '<input type="checkbox" style="width:18px;height:18px;flex-shrink:0;" />' +
            '<div style="font-size:12px;font-weight:700;word-break:break-word;">' + escapeHtml(ot.title) + '</div>';
          lb.querySelector('input').onchange = (e) => {
            if (e.target.checked) {
              b.matchedTasks.push({ taskId: ot.id, title: ot.title, matchedReceiptItem: '手動選択', checked: true });
              renderModal();
            }
          };
          det.appendChild(lb);
        });
        tWrap.appendChild(det);
      }

      card.querySelector('[data-action="commit-batch"]').onclick = () => handleCommit(bIdx);
      card.querySelector('[data-action="discard-batch"]').onclick = () => handleDiscard(bIdx);
      wrap.appendChild(card);
    });
  }

  function init() {
    injectStyles();
    bannerEl = document.createElement('div');
    bannerEl.id = 'rr-banner';
    bannerEl.innerHTML = '<span id="rr-banner-text"></span><button id="rr-banner-btn" type="button">確認する →</button>';
    bannerEl.onclick = () => {
      modalEl.style.display = 'flex';
      renderModal();
    };

    const mainEl = document.querySelector('main') || document.body;
    mainEl.insertBefore(bannerEl, mainEl.firstChild);

    modalEl = document.createElement('div');
    modalEl.id = 'rr-modal';
    document.body.appendChild(modalEl);

    fetchFridgeReviews();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') fetchFridgeReviews();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
