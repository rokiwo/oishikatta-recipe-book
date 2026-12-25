/**
 * レシート一括読み込み・一時保存・3アプリ連携確定サービス
 * ファイル: ReceiptBatchService.gs
 * 役割:
 *   1. 複数枚レシート画像＋未完了Google ToDo＋食材マスタを1回のGemini APIコールで一括解析
 *   2. 解析結果を「レシート確認待ち」シートへ一時保存（重複チェック・要確認フラグ付与）
 *   3. 確認後の「一括確定」（①家計簿連携明細追記 → ②冷蔵庫在庫更新 → ③Google ToDo一括完了）
 *      ※各ステップの成否を保持し、部分失敗時は成功済みステップをスキップして失敗分のみ再実行可能
 */

const RECEIPT_KAKEIBO_CATEGORIES = [
  '食費',
  '日用品・家族',
  '衣服・美容',
  '医療・保険',
  '趣味・娯楽・交際',
  '自動車',
  'その他・雑費'
];

const RECEIPT_DEFAULT_SUBCATEGORY = {
  '食費': 'スーパー・食料品',
  '日用品・家族': 'ドラッグストア・日用品',
  '衣服・美容': '衣類・ファッション',
  '医療・保険': '病院・薬',
  '趣味・娯楽・交際': '趣味・雑貨',
  '自動車': 'ガソリン・駐車場',
  'その他・雑費': 'その他'
};

function normalizeReceiptOwner_(rawOwner) {
  const s = String(rawOwner || '').trim().toLowerCase();
  if (s === 'yuto' || s === 'partnera' || s === 'ゆうと') return 'yuto';
  if (s === 'saya' || s === 'partnerb' || s === 'さや') return 'saya';
  return '';
}

function ensureReceiptQueueSheet_(ss) {
  const spreadsheet = ss || getOrCreateSpreadsheet_();
  let sheet = spreadsheet.getSheetByName(SHEET_NAMES.RECEIPT_QUEUE);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(SHEET_NAMES.RECEIPT_QUEUE);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['バッチID', '作成日時', '更新日時', 'ステータス', '解析データJSON', '処理状態JSON', '所有者']);
    sheet.getRange(1, 1, 1, 7).setFontWeight('bold').setBackground('#DBEAFE');
    sheet.setFrozenRows(1);
  } else if (sheet.getLastColumn() < 7) {
    sheet.getRange(1, 7).setValue('所有者').setFontWeight('bold').setBackground('#DBEAFE');
  }
  return sheet;
}

function ensureKakeiboLedgerSheet_(ss) {
  const spreadsheet = ss || getOrCreateSpreadsheet_();
  let sheet = spreadsheet.getSheetByName(SHEET_NAMES.KAKEIBO_LEDGER);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(SHEET_NAMES.KAKEIBO_LEDGER);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow([
      '明細ID',
      'バッチID',
      '購入日',
      '店舗名',
      'レシート合計',
      'カテゴリ',
      '中カテゴリ',
      '金額',
      '引き落とし先ID',
      'メモ',
      'KakeiFlow取込済',
      '作成日時',
      '所有者'
    ]);
    sheet.getRange(1, 1, 1, 13).setFontWeight('bold').setBackground('#FEF3C7');
    sheet.setFrozenRows(1);
  } else if (sheet.getLastColumn() < 13) {
    sheet.getRange(1, 13).setValue('所有者').setFontWeight('bold').setBackground('#FEF3C7');
  }
  return sheet;
}

function inferReceiptFromAccountId_(storeName, paymentHint) {
  const store = String(storeName || '').toLowerCase();
  const pay = String(paymentHint || '').toLowerCase();
  if (/paypay|ペイペイ/.test(pay)) return 'acc-emoney-paypay';
  if (/ハローズ|halows/.test(pay) || (/ハローズ|halows/.test(store) && !/現金|クレジット|visa|master|jcb|paypay/.test(pay))) {
    return 'acc-emoney-halows';
  }
  if (/トライアル|trial/.test(pay) || (/トライアル|trial/.test(store) && !/現金|クレジット|visa|master|jcb|paypay/.test(pay))) {
    return 'acc-emoney-trial';
  }
  if (/クレジット|カード|visa|master|jcb|amex|id|quicpay|タッチ/.test(pay)) return 'acc-card-main';
  if (/現金|お預り|おつり|お釣り/.test(pay)) return 'acc-cash-wallet';
  return 'acc-cash-wallet';
}

function buildDuplicateKey_(dateStr, storeName, totalAmount) {
  const d = String(dateStr || '').trim().slice(0, 10);
  const s = String(storeName || '').toLowerCase().replace(/[\s\u3000・\-ー_]/g, '');
  const t = Math.round(Number(totalAmount || 0));
  if (!d || !s || t <= 0) return '';
  return d + '|' + s + '|' + t;
}

function getExistingKakeiboDuplicateKeys_(ss, owner) {
  const sheet = ensureKakeiboLedgerSheet_(ss);
  const lastRow = sheet.getLastRow();
  const set = {};
  if (lastRow < 2) return set;
  const normOwner = normalizeReceiptOwner_(owner);
  const cols = Math.max(13, sheet.getLastColumn());
  const vals = sheet.getRange(2, 1, lastRow - 1, cols).getValues();
  for (let i = 0; i < vals.length; i++) {
    const rowOwner = normalizeReceiptOwner_(vals[i][12]);
    if (normOwner && rowOwner && rowOwner !== normOwner) continue;
    const key = buildDuplicateKey_(vals[i][2], vals[i][3], vals[i][4]);
    if (key) set[key] = true;
  }
  return set;
}

/**
 * 複数枚のレシート画像を1回のGemini APIコールで一括解析し、「レシート確認待ち」シートへ一時保存する
 */
function analyzeReceiptsBatch_(rawImages, rawOwner) {
  const owner = normalizeReceiptOwner_(rawOwner);
  if (!owner) {
    throw new Error('利用者（ゆうと / さや）を設定画面で選択してください。');
  }
  const images = Array.isArray(rawImages) ? rawImages.filter(function (img) { return img && img.base64; }).slice(0, 5) : [];
  if (images.length === 0) {
    throw new Error('解析するレシート画像がありません。');
  }

  const ss = getOrCreateSpreadsheet_();
  ensureMasterAndInventoryInitialized_(ss);
  const masters = getMasterItems_();
  const taskData = listTasks_(false, masters);
  const openTasks = (taskData && Array.isArray(taskData.items)) ? taskData.items : [];

  const masterListText = masters.length > 0
    ? masters.map(function (m) {
      return m.id + ':' + m.name + (m.aliases && m.aliases.length ? '(' + m.aliases.join('/') + ')' : '');
    }).join(', ')
    : '（まだ空）';

  const openTaskText = openTasks.length > 0
    ? openTasks.map(function (t) { return t.id + ':' + stripTaskActionSuffix_(t.title); }).join(', ')
    : '（未完了タスクなし）';

  const todayJst = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');

  const promptText = [
    'あなたは日本の家庭向けの「家計簿・冷蔵庫在庫・買い物ToDo一括解析AI」です。',
    '添付された ' + images.length + ' 枚のレシート画像をすべて解析し、レシートごとに1要素のJSON配列(receipts)で出力してください。',
    '',
    '【基本ルール】',
    '1. date: 購入日を YYYY-MM-DD 形式で抽出（年が省略・不明なら今日 ' + todayJst + ' の年を補完、読み取れなければ ' + todayJst + ' にして needsReview=true）。',
    '2. storeName: 店舗名（例: ハローズ、トライアル、イオン、コスモス、ユニクロ等）。読み取れない場合は「不明な店舗」にして needsReview=true。',
    '3. paymentMethodHint: レシートに記載の支払方法（例: 現金、PayPay、クレジットカード、ハローズカード、トライアルカード等。不明なら空文字）。',
    '4. receiptTotal: レシートの税込支払合計金額（整数・円）。',
    '',
    '【家計簿カテゴリ別小計 (kakeiboEntries) の厳守ルール】',
    '・カテゴリは必ず ' + JSON.stringify(RECEIPT_KAKEIBO_CATEGORIES) + ' のみを使用すること。',
    '  - 食費: 食材・調味料・飲料・お酒・お菓子・パン・総菜・外食・コンビニ軽食',
    '  - 日用品・家族: 洗剤・ティッシュ・ラップ・ゴミ袋・シャンプー・歯ブラシ・キッチン用品・レジ袋等',
    '  - 衣服・美容: 衣類・下着・靴・化粧品・スキンケア・美容院',
    '  - 医療・保険: 市販薬・絆創膏・病院・処方薬',
    '  - 趣味・娯楽・交際: 書籍・雑貨・おもちゃ・レジャー・プレゼント',
    '  - 自動車: ガソリン・洗車・駐車料金・カー用品',
    '  - その他・雑費: 上記に当てはまらないもの',
    '・同じカテゴリの品目は合算して、カテゴリごとに1行の税込小計(amount)を算出すること。',
    '・外税レシートの場合は、食品・飲料（酒類除く）を軽減税率8%、酒類・日用品・衣類・レジ袋等を標準税率10%で税込換算し、カテゴリ小計の合計が receiptTotal と一致するよう端数調整すること。',
    '・値引き・割引行は該当カテゴリ（または最大金額カテゴリ）から差し引くこと。',
    '・文字が不鮮明、またはカテゴリ小計の合算と receiptTotal が一致しない場合は needsReview=true にして reviewReason に簡潔な理由を書くこと。',
    '',
    '【冷蔵庫在庫用データ (fridgeItems) の厳守ルール】',
    '・冷蔵庫やキッチンで在庫管理する【食材・調味料のみ】を抽出する。',
    '・日用品、衣類、レジ袋、総菜、弁当、お菓子、スイーツ、アイス、飲料、お酒、値引き行は絶対に除外する。',
    '・既存食材マスタに一致する食材があれば existingId にIDを入れ、なければ "" にする（肉の部位違いは別食材として扱う）。',
    '・name は量や特売表記を除いた綺麗な標準名（例: 豚こま肉、牛乳、玉ねぎ）。',
    '・quantity は購入数量の目安（例: "1パック", "2本", "1袋"、不明なら "1"）。',
    '・category は必ず ' + JSON.stringify(VALID_MASTER_CATEGORIES) + ' の9種類から正確に1つ選ぶこと（迷った時に「肉」へ入れないこと！）：',
    '  - 肉: 豚肉・牛肉・鶏肉・ひき肉・手羽・ロース・バラ・もも・むね・ささみ等（生肉のみ）',
    '  - 魚: 鮭・さば・あじ・ぶり・刺身・切り身・しらす・えび・いか・たこ・あさり・ツナ缶等',
    '  - 卵: たまご・うずらの卵',
    '  - 乳製品: 牛乳・チーズ・ヨーグルト・バター・マーガリン・生クリーム・豆乳',
    '  - 野菜: 野菜・きのこ・果物（玉ねぎ・にんじん・キャベツ・もやし・ねぎ・しめじ・えのき・トマト等）',
    '  - 加工品: 豆腐・厚揚げ・油揚げ・納豆・こんにゃく・ちくわ・かまぼこ・かにかま・ウインナー・ソーセージ・ハム・ベーコン・キムチ・漬物',
    '  - 主食: 米・パン・うどん・そば・パスタ・中華麺・焼きそば・そうめん・餅',
    '  - 乾物: 海苔・わかめ・ひじき・昆布・かつお節・ごま・小麦粉・片栗粉・パン粉・春雨',
    '  - 調味料: 醤油・みそ・塩・砂糖・酢・みりん・酒・油・マヨネーズ・ケチャップ・ソース・だし・めんつゆ・ポン酢・コンソメ・鶏ガラ・チューブ薬味・カレールー・ドレッシング・たれ等',
    '',
    '【Google ToDo 完了候補 (matchedTasks) の厳守ルール】',
    '・下記の【未完了ToDo一覧】とレシートの購入品目を照合し、表記ゆれを吸収して一致したタスクIDを列挙すること（例: ToDo「牛乳」⇔レシート「おいしい牛乳1000ml」）。',
    '・購入品目と関係ないタスクは絶対に含めないこと。',
    '',
    '【既存食材マスタ】: ' + masterListText,
    '【未完了ToDo一覧 (taskId:タイトル)】: ' + openTaskText
  ].join('\n');

  const schema = {
    type: 'OBJECT',
    properties: {
      receipts: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            imageIndex: { type: 'INTEGER' },
            date: { type: 'STRING' },
            storeName: { type: 'STRING' },
            paymentMethodHint: { type: 'STRING' },
            receiptTotal: { type: 'INTEGER' },
            needsReview: { type: 'BOOLEAN' },
            reviewReason: { type: 'STRING' },
            kakeiboEntries: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  category: { type: 'STRING', enum: RECEIPT_KAKEIBO_CATEGORIES },
                  subCategory: { type: 'STRING' },
                  amount: { type: 'INTEGER' },
                  itemsSummary: { type: 'STRING' },
                  needsReview: { type: 'BOOLEAN' }
                },
                required: ['category', 'subCategory', 'amount', 'itemsSummary', 'needsReview']
              }
            },
            fridgeItems: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  existingId: { type: 'STRING' },
                  name: { type: 'STRING' },
                  category: { type: 'STRING', enum: VALID_MASTER_CATEGORIES },
                  quantity: { type: 'STRING' },
                  receiptText: { type: 'STRING' }
                },
                required: ['existingId', 'name', 'category', 'quantity', 'receiptText']
              }
            },
            matchedTasks: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  taskId: { type: 'STRING' },
                  matchedReceiptItem: { type: 'STRING' }
                },
                required: ['taskId', 'matchedReceiptItem']
              }
            }
          },
          required: [
            'imageIndex',
            'date',
            'storeName',
            'paymentMethodHint',
            'receiptTotal',
            'needsReview',
            'reviewReason',
            'kakeiboEntries',
            'fridgeItems',
            'matchedTasks'
          ]
        }
      }
    },
    required: ['receipts']
  };

  const parts = [{ text: promptText }];
  images.forEach(function (img) {
    const cleanBase64 = String(img.base64 || '').replace(/^data:[^;]+;base64,/, '').trim();
    if (!cleanBase64) return;
    parts.push({
      inline_data: {
        mime_type: img.mimeType || 'image/jpeg',
        data: cleanBase64
      }
    });
  });

  const cfg = getConfig_();
  const parsed = callGeminiJson_(parts, schema, 0.1, 'LOW', cfg.receiptGeminiModel);
  const rawReceipts = (parsed && Array.isArray(parsed.receipts)) ? parsed.receipts : [];

  const dupKeys = getExistingKakeiboDuplicateKeys_(ss, owner);
  const taskById = {};
  openTasks.forEach(function (t) { taskById[t.id] = t; });
  const masterById = {};
  masters.forEach(function (m) { masterById[m.id] = m; });

  const normalizedReceipts = rawReceipts.map(function (r, idx) {
    const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(r.date || '').trim())
      ? String(r.date).trim()
      : todayJst;
    const storeName = String(r.storeName || '').trim() || '不明な店舗';
    const paymentMethodHint = String(r.paymentMethodHint || '').trim();
    const receiptTotal = Math.max(0, Math.round(Number(r.receiptTotal || 0)));
    const fromAccountId = inferReceiptFromAccountId_(storeName, paymentMethodHint);

    const kakeiboEntries = (Array.isArray(r.kakeiboEntries) ? r.kakeiboEntries : [])
      .filter(function (ke) { return ke && Math.round(Number(ke.amount || 0)) !== 0; })
      .map(function (ke) {
        const cat = RECEIPT_KAKEIBO_CATEGORIES.indexOf(ke.category) !== -1 ? ke.category : 'その他・雑費';
        const sub = String(ke.subCategory || '').trim() || RECEIPT_DEFAULT_SUBCATEGORY[cat] || '';
        return {
          category: cat,
          subCategory: sub,
          amount: Math.round(Number(ke.amount || 0)),
          itemsSummary: String(ke.itemsSummary || '').trim(),
          enabled: true,
          needsReview: Boolean(ke.needsReview)
        };
      });

    const sumEntries = kakeiboEntries.reduce(function (acc, ke) { return acc + Number(ke.amount || 0); }, 0);
    const hasTotalMismatch = receiptTotal > 0 && Math.abs(sumEntries - receiptTotal) > 0;
    const needsReview = Boolean(r.needsReview) || hasTotalMismatch || kakeiboEntries.some(function (e) { return e.needsReview; });
    const reviewReason = String(r.reviewReason || '').trim() ||
      (hasTotalMismatch ? ('明細小計(¥' + sumEntries + ')とレシート合計(¥' + receiptTotal + ')に差額(¥' + (sumEntries - receiptTotal) + ')があります') : '');

    const fridgeItems = (Array.isArray(r.fridgeItems) ? r.fridgeItems : [])
      .filter(function (fi) { return fi && String(fi.name || '').trim(); })
      .map(function (fi) {
        const matchedMaster = (fi.existingId && masterById[fi.existingId]) ? masterById[fi.existingId] : null;
        const resolvedName = matchedMaster ? matchedMaster.name : String(fi.name || '').trim();
        const rawCat = matchedMaster ? matchedMaster.category : fi.category;
        return {
          existingId: matchedMaster ? matchedMaster.id : '',
          name: resolvedName,
          category: normalizeMasterCategory_(rawCat, resolvedName),
          quantity: String(fi.quantity || '1').trim() || '1',
          receiptText: String(fi.receiptText || '').trim(),
          isNew: !matchedMaster,
          enabled: true
        };
      });

    const dupKey = buildDuplicateKey_(dateStr, storeName, receiptTotal);
    return {
      receiptId: 'rcpt_' + idx + '_' + Date.now().toString(36),
      date: dateStr,
      storeName: storeName,
      paymentMethodHint: paymentMethodHint,
      fromAccountId: fromAccountId,
      receiptTotal: receiptTotal,
      needsReview: needsReview,
      reviewReason: reviewReason,
      isDuplicate: Boolean(dupKey && dupKeys[dupKey]),
      kakeiboEntries: kakeiboEntries,
      fridgeItems: fridgeItems
    };
  });

  // 全レシート分のToDo完了候補を統合（重複タスクID除去）
  const matchedTaskMap = {};
  rawReceipts.forEach(function (r) {
    (Array.isArray(r.matchedTasks) ? r.matchedTasks : []).forEach(function (mt) {
      const tid = String((mt && mt.taskId) || '').trim();
      if (!tid || !taskById[tid] || matchedTaskMap[tid]) return;
      matchedTaskMap[tid] = {
        taskId: tid,
        title: stripTaskActionSuffix_(taskById[tid].title),
        matchedReceiptItem: String(mt.matchedReceiptItem || '').trim(),
        checked: true
      };
    });
  });

  const totalKakeiboEntries = normalizedReceipts.reduce(function (acc, r) {
    return acc + (Array.isArray(r.kakeiboEntries) ? r.kakeiboEntries.length : 0);
  }, 0);
  const totalFridgeItems = normalizedReceipts.reduce(function (acc, r) {
    return acc + (Array.isArray(r.fridgeItems) ? r.fridgeItems.length : 0);
  }, 0);
  const matchedTaskList = Object.keys(matchedTaskMap).map(function (k) { return matchedTaskMap[k]; });

  const batchId = 'RB_' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd_HHmmss') + '_' + Math.random().toString(36).slice(2, 6);
  const now = nowIso_();
  const batchData = {
    imageCount: images.length,
    modelUsed: cfg.receiptGeminiModel,
    receipts: normalizedReceipts,
    matchedTasks: matchedTaskList
  };
  // 対象が0件のステップは初期状態で done にし、日用品レシート等が永久に partial 残留するのを防ぐ
  const stepState = {
    kakeibo: { status: totalKakeiboEntries > 0 ? 'pending' : 'done', count: 0, error: '' },
    fridge: { status: totalFridgeItems > 0 ? 'pending' : 'done', count: 0, error: '' },
    tasks: { status: matchedTaskList.length > 0 ? 'pending' : 'done', count: 0, error: '' }
  };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) {
    throw new Error('別の保存処理が実行中です。数秒後にもう一度お試しください。');
  }
  try {
    const queueSheet = ensureReceiptQueueSheet_(ss);
    queueSheet.appendRow([
      batchId,
      now,
      now,
      'pending',
      JSON.stringify(batchData),
      JSON.stringify(stepState),
      owner
    ]);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }

  return {
    batchId: batchId,
    owner: owner,
    createdAt: now,
    updatedAt: now,
    status: 'pending',
    data: batchData,
    stepState: stepState
  };
}

/**
 * 確認待ち（pending / partial）のレシートバッチ一覧＋最新の未完了Google ToDo一覧を返す
 * ※owner が一致する本人のデータのみ返却（お互いの確認待ちは見えない）
 */
function listReceiptBatches_(rawOwner) {
  const owner = normalizeReceiptOwner_(rawOwner);
  const ss = getOrCreateSpreadsheet_();
  const queueSheet = ensureReceiptQueueSheet_(ss);
  const lastRow = queueSheet.getLastRow();
  const batches = [];
  const dupKeys = owner ? getExistingKakeiboDuplicateKeys_(ss, owner) : {};

  if (owner && lastRow >= 2) {
    const cols = Math.max(7, queueSheet.getLastColumn());
    const vals = queueSheet.getRange(2, 1, lastRow - 1, cols).getValues();
    for (let i = vals.length - 1; i >= 0; i--) {
      const status = String(vals[i][3] || '').trim();
      if (status !== 'pending' && status !== 'partial') continue;
      const rowOwner = normalizeReceiptOwner_(vals[i][6]);
      if (rowOwner !== owner) continue;
      let dataObj = {};
      let stepObj = {
        kakeibo: { status: 'pending', count: 0, error: '' },
        fridge: { status: 'pending', count: 0, error: '' },
        tasks: { status: 'pending', count: 0, error: '' }
      };
      try { dataObj = JSON.parse(String(vals[i][4] || '{}')); } catch (ignore) {}
      try { stepObj = JSON.parse(String(vals[i][5] || '{}')); } catch (ignore) {}

      // 最新の家計簿履歴と再照合して重複フラグを最新化
      if (Array.isArray(dataObj.receipts)) {
        dataObj.receipts.forEach(function (rcpt) {
          const dk = buildDuplicateKey_(rcpt.date, rcpt.storeName, rcpt.receiptTotal);
          rcpt.isDuplicate = Boolean(dk && dupKeys[dk]);
        });
      }

      batches.push({
        batchId: String(vals[i][0] || '').trim(),
        owner: rowOwner,
        createdAt: formatCellDateIso_(vals[i][1]),
        updatedAt: formatCellDateIso_(vals[i][2]),
        status: status,
        data: dataObj,
        stepState: stepObj
      });
    }
  }

  const masters = getMasterItems_();
  const taskData = listTasks_(false, masters);
  const openTasks = (taskData && Array.isArray(taskData.items))
    ? taskData.items.map(function (t) {
      return {
        id: t.id,
        title: stripTaskActionSuffix_(t.title),
        rawTitle: t.title
      };
    })
    : [];

  return {
    batches: batches,
    openTasks: openTasks,
    masterCount: masters.length
  };
}

/**
 * 確認待ちバッチの編集内容を保存する
 */
function updateReceiptBatch_(batchId, newData, rawOwner) {
  const id = String(batchId || '').trim();
  const owner = normalizeReceiptOwner_(rawOwner);
  if (!id) throw new Error('batchId が必要です。');
  if (!owner) throw new Error('利用者（ゆうと / さや）を設定してください。');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) throw new Error('別の更新処理が実行中です。');
  try {
    const ss = getOrCreateSpreadsheet_();
    const sheet = ensureReceiptQueueSheet_(ss);
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) throw new Error('確認待ちデータが見つかりません。');
    const cols = Math.max(7, sheet.getLastColumn());
    const vals = sheet.getRange(2, 1, lastRow - 1, cols).getValues();
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0] || '').trim() !== id) continue;
      const rowOwner = normalizeReceiptOwner_(vals[i][6]);
      if (rowOwner && rowOwner !== owner) throw new Error('別の利用者のデータは編集できません。');
      const now = nowIso_();
      sheet.getRange(i + 2, 3).setValue(now);
      sheet.getRange(i + 2, 5).setValue(JSON.stringify(newData || {}));
      SpreadsheetApp.flush();
      return {
        batchId: id,
        owner: owner,
        updatedAt: now,
        status: String(vals[i][3] || 'pending'),
        data: newData || {},
        stepState: JSON.parse(String(vals[i][5] || '{}'))
      };
    }
    throw new Error('指定されたバッチが見つかりません: ' + id);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 確認待ちバッチを破棄（論理削除 status='deleted'）する
 */
function deleteReceiptBatch_(batchId, rawOwner) {
  const id = String(batchId || '').trim();
  const owner = normalizeReceiptOwner_(rawOwner);
  if (!id) throw new Error('batchId が必要です。');
  if (!owner) throw new Error('利用者（ゆうと / さや）を設定してください。');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) throw new Error('別の更新処理が実行中です。');
  try {
    const ss = getOrCreateSpreadsheet_();
    const sheet = ensureReceiptQueueSheet_(ss);
    const lastRow = sheet.getLastRow();
    if (lastRow >= 2) {
      const cols = Math.max(7, sheet.getLastColumn());
      const vals = sheet.getRange(2, 1, lastRow - 1, cols).getValues();
      for (let i = 0; i < vals.length; i++) {
        if (String(vals[i][0] || '').trim() !== id) continue;
        const rowOwner = normalizeReceiptOwner_(vals[i][6]);
        if (rowOwner && rowOwner !== owner) throw new Error('別の利用者のデータは削除できません。');
        sheet.getRange(i + 2, 3, 1, 2).setValues([[nowIso_(), 'deleted']]);
        SpreadsheetApp.flush();
        return { deleted: true, batchId: id };
      }
    }
    return { deleted: false, batchId: id };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 一括確定処理：
 *   1. 家計簿連携明細シートへ追記（本人の owner タグ付き・完全分離）
 *   2. 冷蔵庫在庫（マスタ自動追加＋あり更新）へ反映（夫婦共有）
 *   3. チェックが入ったGoogle ToDoタスクを一括完了（夫婦共有）
 */
function commitReceiptBatch_(batchId, editedData, rawOwner) {
  const id = String(batchId || '').trim();
  const owner = normalizeReceiptOwner_(rawOwner);
  if (!id) throw new Error('batchId が必要です。');
  if (!owner) throw new Error('利用者（ゆうと / さや）を設定してください。');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    throw new Error('別の確定処理が実行中です。数秒後にもう一度お試しください。');
  }

  try {
    const ss = getOrCreateSpreadsheet_();
    const queueSheet = ensureReceiptQueueSheet_(ss);
    const lastRow = queueSheet.getLastRow();
    if (lastRow < 2) throw new Error('確認待ちデータが見つかりません。');

    const cols = Math.max(7, queueSheet.getLastColumn());
    const vals = queueSheet.getRange(2, 1, lastRow - 1, cols).getValues();
    let rowIdx = -1;
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0] || '').trim() === id) {
        rowIdx = i;
        break;
      }
    }
    if (rowIdx === -1) throw new Error('指定された確認待ちバッチが見つかりません: ' + id);
    const rowOwner = normalizeReceiptOwner_(vals[rowIdx][6]) || owner;
    if (rowOwner !== owner) throw new Error('別の利用者のデータは確定できません。');

    const currentStatus = String(vals[rowIdx][3] || '').trim();
    if (currentStatus === 'done') {
      return {
        batchId: id,
        status: 'done',
        alreadyDone: true,
        stepState: JSON.parse(String(vals[rowIdx][5] || '{}'))
      };
    }

    const dataObj = editedData || JSON.parse(String(vals[rowIdx][4] || '{}'));
    let stepState = {
      kakeibo: { status: 'pending', count: 0, error: '' },
      fridge: { status: 'pending', count: 0, error: '' },
      tasks: { status: 'pending', count: 0, error: '' }
    };
    try {
      const savedStep = JSON.parse(String(vals[rowIdx][5] || '{}'));
      if (savedStep && savedStep.kakeibo) stepState.kakeibo = savedStep.kakeibo;
      if (savedStep && savedStep.fridge) stepState.fridge = savedStep.fridge;
      if (savedStep && savedStep.tasks) stepState.tasks = savedStep.tasks;
    } catch (ignore) {}

    const receipts = Array.isArray(dataObj.receipts) ? dataObj.receipts : [];
    const matchedTasks = Array.isArray(dataObj.matchedTasks) ? dataObj.matchedTasks : [];
    const now = nowIso_();

    // --- Step 1: 家計簿連携明細シートへ追記 ---
    if (stepState.kakeibo.status !== 'done') {
      try {
        const ledgerSheet = ensureKakeiboLedgerSheet_(ss);
        const rowsToAppend = [];
        receipts.forEach(function (rcpt, rIdx) {
          const dateStr = String(rcpt.date || '').trim() || Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
          const storeName = String(rcpt.storeName || '').trim() || '不明な店舗';
          const receiptTotal = Math.round(Number(rcpt.receiptTotal || 0));
          const fromAcc = String(rcpt.fromAccountId || 'acc-cash-wallet').trim() || 'acc-cash-wallet';
          const entries = Array.isArray(rcpt.kakeiboEntries) ? rcpt.kakeiboEntries : [];
          entries.forEach(function (ent, eIdx) {
            if (ent.enabled === false) return;
            const amt = Math.round(Number(ent.amount || 0));
            if (amt === 0) return;
            const cat = String(ent.category || 'その他・雑費').trim();
            const sub = String(ent.subCategory || RECEIPT_DEFAULT_SUBCATEGORY[cat] || '').trim();
            const memo = String(ent.itemsSummary || '').trim()
              ? (storeName + '（' + String(ent.itemsSummary).trim() + '）')
              : storeName;
            const txId = 'rh_' + id + '_' + rIdx + '_' + eIdx;
            rowsToAppend.push([
              txId,
              id,
              dateStr,
              storeName,
              receiptTotal,
              cat,
              sub,
              amt,
              fromAcc,
              memo,
              '未取込',
              now,
              owner
            ]);
          });
        });
        if (rowsToAppend.length > 0) {
          ledgerSheet.getRange(ledgerSheet.getLastRow() + 1, 1, rowsToAppend.length, 13).setValues(rowsToAppend);
          SpreadsheetApp.flush();
        }
        stepState.kakeibo = { status: 'done', count: rowsToAppend.length, error: '' };
      } catch (errK) {
        stepState.kakeibo = { status: 'error', count: 0, error: errK.message || String(errK) };
      }
    }

    // --- Step 2: 冷蔵庫在庫データへ食品・調味料を追加 ---
    if (stepState.fridge.status !== 'done') {
      try {
        const fridgeEntries = [];
        receipts.forEach(function (rcpt) {
          (Array.isArray(rcpt.fridgeItems) ? rcpt.fridgeItems : []).forEach(function (fi) {
            if (!fi || fi.enabled === false) return;
            const nm = String(fi.name || '').trim();
            if (!nm) return;
            fridgeEntries.push({
              name: nm,
              category: VALID_MASTER_CATEGORIES.indexOf(fi.category) !== -1 ? fi.category : '野菜',
              aliases: String(fi.receiptText || '').trim(),
              inStock: true
            });
          });
        });

        let updatedFridgeCount = 0;
        if (fridgeEntries.length > 0) {
          const bulkRes = bulkAddMasterItems_(fridgeEntries);
          updatedFridgeCount = (bulkRes && Array.isArray(bulkRes.items)) ? bulkRes.items.length : fridgeEntries.length;
        }
        stepState.fridge = { status: 'done', count: updatedFridgeCount, error: '' };
      } catch (errF) {
        stepState.fridge = { status: 'error', count: 0, error: errF.message || String(errF) };
      }
    }

    // --- Step 3: チェックが入ったGoogle ToDoタスクを一括完了 ---
    if (stepState.tasks.status !== 'done') {
      try {
        const toComplete = matchedTasks
          .filter(function (mt) { return mt && mt.checked !== false && mt.taskId; })
          .map(function (mt) { return { taskId: mt.taskId, title: mt.title || '' }; });
        let completedCount = 0;
        if (toComplete.length > 0) {
          const compRes = bulkCompleteTasksAndSyncStock_(toComplete);
          completedCount = (compRes && typeof compRes.completedCount === 'number') ? compRes.completedCount : toComplete.length;
        }
        stepState.tasks = { status: 'done', count: completedCount, error: '' };
      } catch (errT) {
        stepState.tasks = { status: 'error', count: 0, error: errT.message || String(errT) };
      }
    }

    const allOk =
      stepState.kakeibo.status === 'done' &&
      stepState.fridge.status === 'done' &&
      stepState.tasks.status === 'done';
    const nextStatus = allOk ? 'done' : 'partial';

    // bulkAddMasterItems_ 内で ScriptLock が解放されるため、最終書き込み前に念のため再ロック
    lock.tryLock(5000);
    queueSheet.getRange(rowIdx + 2, 3, 1, 4).setValues([[
      now,
      nextStatus,
      JSON.stringify(dataObj),
      JSON.stringify(stepState)
    ]]);
    SpreadsheetApp.flush();

    return {
      batchId: id,
      status: nextStatus,
      allOk: allOk,
      stepState: stepState
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * KakeiFlowへ渡す確定済み家計簿明細一覧を返す（本人の owner 一致分のみ返却）
 */
function listKakeiboLedger_(includeImported, rawOwner) {
  const owner = normalizeReceiptOwner_(rawOwner);
  if (!owner) {
    return { kakeiFlowTransactions: [], pendingCount: 0, totalCount: 0 };
  }
  const ss = getOrCreateSpreadsheet_();
  const sheet = ensureKakeiboLedgerSheet_(ss);
  const lastRow = sheet.getLastRow();
  const txs = [];
  let pendingCount = 0;
  let ownerTotal = 0;

  if (lastRow >= 2) {
    const cols = Math.max(13, sheet.getLastColumn());
    const vals = sheet.getRange(2, 1, lastRow - 1, cols).getValues();
    for (let i = 0; i < vals.length; i++) {
      const txId = String(vals[i][0] || '').trim();
      if (!txId) continue;
      const rowOwner = normalizeReceiptOwner_(vals[i][12]);
      if (rowOwner !== owner) continue;
      ownerTotal++;
      const importedFlag = String(vals[i][10] || '').trim();
      const isImported = importedFlag === '取込済';
      if (!isImported) pendingCount++;
      if (!includeImported && isImported) continue;

      const dateVal = vals[i][2];
      const dateStr = (dateVal instanceof Date)
        ? Utilities.formatDate(dateVal, 'Asia/Tokyo', 'yyyy-MM-dd')
        : String(dateVal || '').trim().slice(0, 10);

      txs.push({
        id: txId,
        batchId: String(vals[i][1] || '').trim(),
        date: dateStr,
        storeName: String(vals[i][3] || '').trim(),
        receiptTotal: Math.round(Number(vals[i][4] || 0)),
        category: String(vals[i][5] || 'その他・雑費').trim(),
        subCategory: String(vals[i][6] || '').trim(),
        minorCategory: '',
        amount: Math.round(Number(vals[i][7] || 0)),
        fromAccountId: String(vals[i][8] || 'acc-cash-wallet').trim(),
        description: String(vals[i][9] || vals[i][3] || '').trim(),
        imported: isImported,
        owner: rowOwner,
        createdAt: formatCellDateIso_(vals[i][11])
      });
    }
  }

  return {
    kakeiFlowTransactions: txs,
    pendingCount: pendingCount,
    totalCount: ownerTotal
  };
}

/**
 * KakeiFlow側で取り込み完了した明細IDを「取込済」に更新する（本人分のみ）
 */
function markKakeiboImported_(txIds, rawOwner) {
  const owner = normalizeReceiptOwner_(rawOwner);
  const list = Array.isArray(txIds) ? txIds.map(function (x) { return String(x || '').trim(); }).filter(Boolean) : [];
  if (list.length === 0 || !owner) return { markedCount: 0 };
  const idSet = {};
  list.forEach(function (id) { idSet[id] = true; });

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) throw new Error('別の更新処理が実行中です。');
  try {
    const ss = getOrCreateSpreadsheet_();
    const sheet = ensureKakeiboLedgerSheet_(ss);
    const lastRow = sheet.getLastRow();
    let marked = 0;
    if (lastRow >= 2) {
      const cols = Math.max(13, sheet.getLastColumn());
      const vals = sheet.getRange(2, 1, lastRow - 1, cols).getValues();
      for (let i = 0; i < vals.length; i++) {
        const tid = String(vals[i][0] || '').trim();
        const rowOwner = normalizeReceiptOwner_(vals[i][12]);
        if (rowOwner === owner && idSet[tid] && String(vals[i][10] || '').trim() !== '取込済') {
          sheet.getRange(i + 2, 11).setValue('取込済');
          marked++;
        }
      }
      if (marked > 0) SpreadsheetApp.flush();
    }
    return { markedCount: marked };
  } finally {
    lock.releaseLock();
  }
}


// ============================================================
// 分離型確認待ちAPI（家計簿＝本人のみ ／ レシピ帳在庫＆ToDo＝夫婦共有）
// ============================================================

function isStepClosed_(stepObj) {
  const st = stepObj && stepObj.status ? String(stepObj.status) : 'pending';
  return st === 'done' || st === 'discarded';
}

/**
 * 家計簿アプリ用：本人の「家計簿確認待ち」バッチだけを返す（相手の分は一切返さない）
 */
function listKakeiboReviewBatches_(rawOwner) {
  const owner = normalizeReceiptOwner_(rawOwner);
  if (!owner) return { batches: [] };

  const ss = getOrCreateSpreadsheet_();
  const queueSheet = ensureReceiptQueueSheet_(ss);
  const lastRow = queueSheet.getLastRow();
  const dupKeys = getExistingKakeiboDuplicateKeys_(ss, owner);
  const batches = [];

  if (lastRow >= 2) {
    const cols = Math.max(7, queueSheet.getLastColumn());
    const vals = queueSheet.getRange(2, 1, lastRow - 1, cols).getValues();
    for (let i = vals.length - 1; i >= 0; i--) {
      const rowStatus = String(vals[i][3] || '').trim();
      if (rowStatus === 'deleted' || rowStatus === 'done') continue;
      const rowOwner = normalizeReceiptOwner_(vals[i][6]);
      if (rowOwner !== owner) continue;

      let dataObj = {};
      let stepObj = { kakeibo: { status: 'pending' }, fridge: { status: 'pending' }, tasks: { status: 'pending' } };
      try { dataObj = JSON.parse(String(vals[i][4] || '{}')); } catch (ignore) {}
      try { stepObj = JSON.parse(String(vals[i][5] || '{}')); } catch (ignore) {}
      if (isStepClosed_(stepObj.kakeibo)) continue;

      const receipts = (Array.isArray(dataObj.receipts) ? dataObj.receipts : []).map(function (r) {
        const dk = buildDuplicateKey_(r.date, r.storeName, r.receiptTotal);
        return {
          receiptId: r.receiptId || '',
          date: r.date || '',
          storeName: r.storeName || '',
          paymentMethodHint: r.paymentMethodHint || '',
          fromAccountId: r.fromAccountId || 'acc-cash-wallet',
          receiptTotal: Math.round(Number(r.receiptTotal || 0)),
          needsReview: Boolean(r.needsReview),
          reviewReason: r.reviewReason || '',
          isDuplicate: Boolean(dk && dupKeys[dk]),
          kakeiboEntries: Array.isArray(r.kakeiboEntries) ? r.kakeiboEntries : []
        };
      });

      batches.push({
        batchId: String(vals[i][0] || '').trim(),
        owner: rowOwner,
        createdAt: formatCellDateIso_(vals[i][1]),
        receipts: receipts
      });
    }
  }
  return { batches: batches };
}

/**
 * 家計簿アプリ側で確認・確定した明細を履歴へ保存し、kakeiboステップを完了にする
 */
function completeKakeiboReview_(batchId, rawOwner, receipts) {
  const id = String(batchId || '').trim();
  const owner = normalizeReceiptOwner_(rawOwner);
  if (!id || !owner) throw new Error('batchId と利用者(owner)が必要です。');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new Error('別の更新処理が実行中です。');
  try {
    const ss = getOrCreateSpreadsheet_();
    const queueSheet = ensureReceiptQueueSheet_(ss);
    const lastRow = queueSheet.getLastRow();
    if (lastRow < 2) throw new Error('確認待ちデータが見つかりません。');
    const cols = Math.max(7, queueSheet.getLastColumn());
    const vals = queueSheet.getRange(2, 1, lastRow - 1, cols).getValues();

    let rowIdx = -1;
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0] || '').trim() === id) { rowIdx = i; break; }
    }
    if (rowIdx === -1) throw new Error('確認待ちデータが見つかりません: ' + id);
    const rowOwner = normalizeReceiptOwner_(vals[rowIdx][6]);
    if (rowOwner !== owner) throw new Error('別の利用者のデータは操作できません。');

    let stepObj = { kakeibo: { status: 'pending' }, fridge: { status: 'pending' }, tasks: { status: 'pending' } };
    try { stepObj = JSON.parse(String(vals[rowIdx][5] || '{}')); } catch (ignore) {}
    const now = nowIso_();

    const ledgerSheet = ensureKakeiboLedgerSheet_(ss);
    const rowsToAppend = [];
    const list = Array.isArray(receipts) ? receipts : [];
    if (!isStepClosed_(stepObj.kakeibo)) {
      list.forEach(function (rcpt, rIdx) {
        const dateStr = String(rcpt.date || '').trim() || Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
        const storeName = String(rcpt.storeName || '').trim() || '不明な店舗';
        const receiptTotal = Math.round(Number(rcpt.receiptTotal || 0));
        const fromAcc = String(rcpt.fromAccountId || 'acc-cash-wallet').trim();
        (Array.isArray(rcpt.kakeiboEntries) ? rcpt.kakeiboEntries : []).forEach(function (ent, eIdx) {
          if (ent.enabled === false) return;
          const amt = Math.round(Number(ent.amount || 0));
          if (amt === 0) return;
          const cat = String(ent.category || 'その他・雑費').trim();
          const sub = String(ent.subCategory || RECEIPT_DEFAULT_SUBCATEGORY[cat] || '').trim();
          const memo = String(ent.itemsSummary || '').trim() ? (storeName + '（' + String(ent.itemsSummary).trim() + '）') : storeName;
          const txId = 'rh_' + id + '_' + rIdx + '_' + eIdx;
          rowsToAppend.push([txId, id, dateStr, storeName, receiptTotal, cat, sub, amt, fromAcc, memo, '取込済', now, owner]);
        });
      });
      if (rowsToAppend.length > 0) {
        ledgerSheet.getRange(ledgerSheet.getLastRow() + 1, 1, rowsToAppend.length, 13).setValues(rowsToAppend);
      }
    }

    stepObj.kakeibo = { status: 'done', count: rowsToAppend.length, error: '' };
    const allClosed = isStepClosed_(stepObj.kakeibo) && isStepClosed_(stepObj.fridge) && isStepClosed_(stepObj.tasks);
    const nextRowStatus = allClosed ? 'done' : 'partial';
    queueSheet.getRange(rowIdx + 2, 3, 1, 2).setValues([[now, nextRowStatus]]);
    queueSheet.getRange(rowIdx + 2, 6).setValue(JSON.stringify(stepObj));
    SpreadsheetApp.flush();

    return { batchId: id, savedCount: rowsToAppend.length, status: nextRowStatus };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 家計簿アプリ側で確認待ちを破棄（冷蔵庫・ToDo確認待ちは残す）
 */
function discardKakeiboReview_(batchId, rawOwner) {
  const id = String(batchId || '').trim();
  const owner = normalizeReceiptOwner_(rawOwner);
  if (!id || !owner) throw new Error('batchId と利用者(owner)が必要です。');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) throw new Error('別の更新処理が実行中です。');
  try {
    const ss = getOrCreateSpreadsheet_();
    const queueSheet = ensureReceiptQueueSheet_(ss);
    const lastRow = queueSheet.getLastRow();
    if (lastRow < 2) return { discarded: false };
    const cols = Math.max(7, queueSheet.getLastColumn());
    const vals = queueSheet.getRange(2, 1, lastRow - 1, cols).getValues();
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0] || '').trim() !== id) continue;
      if (normalizeReceiptOwner_(vals[i][6]) !== owner) throw new Error('別の利用者のデータは操作できません。');
      let stepObj = { kakeibo: { status: 'pending' }, fridge: { status: 'pending' }, tasks: { status: 'pending' } };
      try { stepObj = JSON.parse(String(vals[i][5] || '{}')); } catch (ignore) {}
      stepObj.kakeibo = { status: 'discarded', count: 0, error: '' };
      const allClosed = isStepClosed_(stepObj.kakeibo) && isStepClosed_(stepObj.fridge) && isStepClosed_(stepObj.tasks);
      const nextRowStatus = allClosed ? 'done' : 'partial';
      queueSheet.getRange(i + 2, 3, 1, 2).setValues([[nowIso_(), nextRowStatus]]);
      queueSheet.getRange(i + 2, 6).setValue(JSON.stringify(stepObj));
      SpreadsheetApp.flush();
      return { discarded: true, batchId: id };
    }
    return { discarded: false };
  } finally {
    lock.releaseLock();
  }
}

/**
 * レシピ帳用：夫婦共有の「冷蔵庫在庫＆ToDo確認待ち」バッチ一覧を返す
 * ※プライバシー保護のため、金額・引き落とし先など家計簿情報は一切含めない
 */
function listFridgeReviewBatches_() {
  const ss = getOrCreateSpreadsheet_();
  const queueSheet = ensureReceiptQueueSheet_(ss);
  const lastRow = queueSheet.getLastRow();
  const batches = [];

  if (lastRow >= 2) {
    const cols = Math.max(7, queueSheet.getLastColumn());
    const vals = queueSheet.getRange(2, 1, lastRow - 1, cols).getValues();
    for (let i = vals.length - 1; i >= 0; i--) {
      const rowStatus = String(vals[i][3] || '').trim();
      if (rowStatus === 'deleted' || rowStatus === 'done') continue;
      let dataObj = {};
      let stepObj = { kakeibo: { status: 'pending' }, fridge: { status: 'pending' }, tasks: { status: 'pending' } };
      try { dataObj = JSON.parse(String(vals[i][4] || '{}')); } catch (ignore) {}
      try { stepObj = JSON.parse(String(vals[i][5] || '{}')); } catch (ignore) {}
      if (isStepClosed_(stepObj.fridge) && isStepClosed_(stepObj.tasks)) continue;

      const receipts = Array.isArray(dataObj.receipts) ? dataObj.receipts : [];
      const mergedFridgeItems = [];
      const storeNames = [];
      let latestDate = '';
      receipts.forEach(function (r) {
        if (r.date && (!latestDate || r.date > latestDate)) latestDate = r.date;
        if (r.storeName && storeNames.indexOf(r.storeName) === -1) storeNames.push(r.storeName);
        (Array.isArray(r.fridgeItems) ? r.fridgeItems : []).forEach(function (fi) {
          if (!fi || !fi.name) return;
          mergedFridgeItems.push({
            existingId: fi.existingId || '',
            name: fi.name,
            category: fi.category || '野菜',
            quantity: fi.quantity || '1',
            receiptText: fi.receiptText || '',
            enabled: fi.enabled !== false
          });
        });
      });

      const matchedTasks = Array.isArray(dataObj.matchedTasks) ? dataObj.matchedTasks : [];
      if (mergedFridgeItems.length === 0 && matchedTasks.length === 0) continue;

      const rowOwner = normalizeReceiptOwner_(vals[i][6]);
      batches.push({
        batchId: String(vals[i][0] || '').trim(),
        createdAt: formatCellDateIso_(vals[i][1]),
        date: latestDate,
        stores: storeNames,
        uploadedBy: rowOwner === 'yuto' ? 'ゆうと' : (rowOwner === 'saya' ? 'さや' : ''),
        fridgeItems: mergedFridgeItems,
        matchedTasks: matchedTasks
      });
    }
  }

  const masters = getMasterItems_();
  const taskData = listTasks_(false, masters);
  const openTasks = (taskData && Array.isArray(taskData.items))
    ? taskData.items.map(function (t) { return { id: t.id, title: stripTaskActionSuffix_(t.title) }; })
    : [];

  return { batches: batches, openTasks: openTasks };
}

/**
 * レシピ帳側で確認・確定した「冷蔵庫在庫＋Google ToDo完了」を実行（夫婦共有・家計簿確認待ちには影響しない）
 */
function commitFridgeReview_(batchId, fridgeItems, matchedTasks) {
  const id = String(batchId || '').trim();
  if (!id) throw new Error('batchId が必要です。');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw new Error('別の更新処理が実行中です。');
  try {
    const ss = getOrCreateSpreadsheet_();
    const queueSheet = ensureReceiptQueueSheet_(ss);
    const lastRow = queueSheet.getLastRow();
    if (lastRow < 2) throw new Error('確認待ちデータが見つかりません。');
    const cols = Math.max(7, queueSheet.getLastColumn());
    const vals = queueSheet.getRange(2, 1, lastRow - 1, cols).getValues();
    let rowIdx = -1;
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0] || '').trim() === id) { rowIdx = i; break; }
    }
    if (rowIdx === -1) throw new Error('確認待ちデータが見つかりません: ' + id);

    let stepObj = { kakeibo: { status: 'pending' }, fridge: { status: 'pending' }, tasks: { status: 'pending' } };
    try { stepObj = JSON.parse(String(vals[rowIdx][5] || '{}')); } catch (ignore) {}

    let fridgeCount = 0;
    if (!isStepClosed_(stepObj.fridge)) {
      const entries = (Array.isArray(fridgeItems) ? fridgeItems : [])
        .filter(function (fi) { return fi && fi.enabled !== false && String(fi.name || '').trim(); })
        .map(function (fi) {
          return {
            name: String(fi.name).trim(),
            category: VALID_MASTER_CATEGORIES.indexOf(fi.category) !== -1 ? fi.category : '野菜',
            aliases: String(fi.receiptText || '').trim(),
            inStock: true
          };
        });
      if (entries.length > 0) {
        const res = bulkAddMasterItems_(entries);
        fridgeCount = (res && Array.isArray(res.items)) ? res.items.length : entries.length;
      }
      stepObj.fridge = { status: 'done', count: fridgeCount, error: '' };
    }

    let taskCount = 0;
    if (!isStepClosed_(stepObj.tasks)) {
      const toComp = (Array.isArray(matchedTasks) ? matchedTasks : [])
        .filter(function (mt) { return mt && mt.checked !== false && mt.taskId; })
        .map(function (mt) { return { taskId: mt.taskId, title: mt.title || '' }; });
      if (toComp.length > 0) {
        const cRes = bulkCompleteTasksAndSyncStock_(toComp);
        taskCount = (cRes && typeof cRes.completedCount === 'number') ? cRes.completedCount : toComp.length;
      }
      stepObj.tasks = { status: 'done', count: taskCount, error: '' };
    }

    const allClosed = isStepClosed_(stepObj.kakeibo) && isStepClosed_(stepObj.fridge) && isStepClosed_(stepObj.tasks);
    const nextRowStatus = allClosed ? 'done' : 'partial';
    lock.tryLock(5000);
    queueSheet.getRange(rowIdx + 2, 3, 1, 2).setValues([[nowIso_(), nextRowStatus]]);
    queueSheet.getRange(rowIdx + 2, 6).setValue(JSON.stringify(stepObj));
    SpreadsheetApp.flush();

    return {
      batchId: id,
      fridgeCount: fridgeCount,
      taskCount: taskCount,
      status: nextRowStatus,
      inventory: getInventoryJoined_(),
      tasks: listTasks_(true)
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * レシピ帳側で在庫＆ToDo確認待ちを破棄（家計簿確認待ちは残す）
 */
function discardFridgeReview_(batchId) {
  const id = String(batchId || '').trim();
  if (!id) throw new Error('batchId が必要です。');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) throw new Error('別の更新処理が実行中です。');
  try {
    const ss = getOrCreateSpreadsheet_();
    const queueSheet = ensureReceiptQueueSheet_(ss);
    const lastRow = queueSheet.getLastRow();
    if (lastRow < 2) return { discarded: false };
    const cols = Math.max(7, queueSheet.getLastColumn());
    const vals = queueSheet.getRange(2, 1, lastRow - 1, cols).getValues();
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0] || '').trim() !== id) continue;
      let stepObj = { kakeibo: { status: 'pending' }, fridge: { status: 'pending' }, tasks: { status: 'pending' } };
      try { stepObj = JSON.parse(String(vals[i][5] || '{}')); } catch (ignore) {}
      stepObj.fridge = { status: 'discarded', count: 0, error: '' };
      stepObj.tasks = { status: 'discarded', count: 0, error: '' };
      const allClosed = isStepClosed_(stepObj.kakeibo) && isStepClosed_(stepObj.fridge) && isStepClosed_(stepObj.tasks);
      const nextRowStatus = allClosed ? 'done' : 'partial';
      queueSheet.getRange(i + 2, 3, 1, 2).setValues([[nowIso_(), nextRowStatus]]);
      queueSheet.getRange(i + 2, 6).setValue(JSON.stringify(stepObj));
      SpreadsheetApp.flush();
      return { discarded: true, batchId: id };
    }
    return { discarded: false };
  } finally {
    lock.releaseLock();
  }
}
