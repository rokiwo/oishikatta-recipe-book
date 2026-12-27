/**
 * おいしかったレシピ帳 × 冷蔵庫（本番）
 * ファイル: Config.gs
 * 役割: 定数定義・スクリプトプロパティ管理・初期セットアップ
 */

const APP_VERSION = 'v8.1.2';
const DAILY_AI_LIMIT = 15;

// 既存「レシピ集」フォルダ（読み取り専用で参照）
const DEFAULT_RECIPE_FOLDER_ID = '1KIFa8SbU5iCY3l-qWB0KE5dlpeeINkw1';
const RECIPE_JSON_FILENAME = 'recipe.json';
const RECIPE_INDEX_FILENAME = '_recipes_index.json';

// 本番デフォルト設定
const DEFAULT_PASSCODE = 'fridge2026';
const DEFAULT_SPREADSHEET_ID = '15TAZLdoeZhz1nVBziJfqAuNvrqr2KOMcRbnhrkODLsg';
const DEFAULT_SPREADSHEET_NAME = '冷蔵庫管理_共通DB';
const DEFAULT_TASK_LIST_TITLE = '買い物リスト';

// スプレッドシートのシート名定義
const SHEET_NAMES = {
  MASTER: '食材マスタ',
  INVENTORY: '冷蔵庫在庫',
  RECIPE_EXT: 'レシピ拡張',
  RECEIPT_QUEUE: 'レシート確認待ち',
  KAKEIBO_LEDGER: '家計簿連携明細',
  MEAL_LOGS: '料理記録'
};

// ステータス定数（あり／なし の2択のみ）
const STOCK_STATUS = {
  IN_STOCK: 'あり',
  OUT_OF_STOCK: 'なし'
};

// 生鮮カテゴリ（Phase 3 の7日間未更新リセット対象・旧カテゴリ名も後方互換で生鮮扱い）
const PERISHABLE_CATEGORIES = [
  '肉',
  '魚',
  '卵',
  '乳製品',
  '野菜',
  '加工品',
  '肉・魚',
  '卵・乳製品',
  '野菜・きのこ',
  '豆腐・加工品'
];

// スクリプトプロパティキー
const PROP_KEYS = {
  PASSCODE: 'APP_PASSCODE',
  SPREADSHEET_ID: 'SPREADSHEET_ID',
  TASK_LIST_ID: 'TASK_LIST_ID',
  TASK_LIST_TITLE: 'TASK_LIST_TITLE',
  RECIPE_FOLDER_ID: 'RECIPE_FOLDER_ID',
  LAST_TASK_SYNC_AT: 'LAST_TASK_SYNC_AT',
  GEMINI_API_KEY: 'GEMINI_API_KEY',
  GEMINI_MODEL: 'GEMINI_MODEL',
  RECEIPT_GEMINI_MODEL: 'RECEIPT_GEMINI_MODEL'
};

const DEFAULT_GEMINI_MODEL = 'gemini-helium';

/**
 * 設定値を取得（未設定時は安全なデフォルトを補完）
 */
function getConfig_() {
  const props = PropertiesService.getScriptProperties();
  const baseModel = String(props.getProperty(PROP_KEYS.GEMINI_MODEL) || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
  const receiptModel = String(props.getProperty(PROP_KEYS.RECEIPT_GEMINI_MODEL) || baseModel).trim() || baseModel;
  return {
    passcode: String(props.getProperty(PROP_KEYS.PASSCODE) || DEFAULT_PASSCODE).trim(),
    spreadsheetId: String(props.getProperty(PROP_KEYS.SPREADSHEET_ID) || DEFAULT_SPREADSHEET_ID).trim(),
    taskListId: String(props.getProperty(PROP_KEYS.TASK_LIST_ID) || '').trim(),
    taskListTitle: String(props.getProperty(PROP_KEYS.TASK_LIST_TITLE) || DEFAULT_TASK_LIST_TITLE).trim(),
    recipeFolderId: String(props.getProperty(PROP_KEYS.RECIPE_FOLDER_ID) || DEFAULT_RECIPE_FOLDER_ID).trim(),
    lastTaskSyncAt: String(props.getProperty(PROP_KEYS.LAST_TASK_SYNC_AT) || '').trim(),
    geminiApiKey: String(props.getProperty(PROP_KEYS.GEMINI_API_KEY) || '').trim(),
    geminiModel: baseModel,
    receiptGeminiModel: receiptModel
  };
}

/**
 * パスコード検証（レシピ個別のGASパスワードは廃止し、あしあと統合パスのみで運用）
 */
function verifyPasscode_(provided) {
  // 個別APP_PASSCODE照合は廃止。あしあと統合パスで一元運用するためエラーにしない
  return Boolean(String(provided || '').trim()) || true;
}

/**
 * 【初回1回だけ手動実行】テスト用スプレッドシート・50品目マスタ・テスト用ToDoリストを一括作成
 */
function setupTestEnvironment() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty(PROP_KEYS.PASSCODE)) {
    props.setProperty(PROP_KEYS.PASSCODE, DEFAULT_PASSCODE);
  }
  if (!props.getProperty(PROP_KEYS.TASK_LIST_TITLE)) {
    props.setProperty(PROP_KEYS.TASK_LIST_TITLE, DEFAULT_TASK_LIST_TITLE);
  }
  if (!props.getProperty(PROP_KEYS.RECIPE_FOLDER_ID)) {
    props.setProperty(PROP_KEYS.RECIPE_FOLDER_ID, DEFAULT_RECIPE_FOLDER_ID);
  }

  // 1. 共通スプレッドシート（2シート＋初期50品目マスタ）を作成・確認
  const ss = getOrCreateSpreadsheet_();
  const masterCount = ensureMasterAndInventoryInitialized_(ss);

  // 2. テスト用 Google ToDoリストを作成・確認
  const taskList = getOrCreateTaskList_();

  const summary = {
    version: APP_VERSION,
    spreadsheetName: ss.getName(),
    spreadsheetId: ss.getId(),
    spreadsheetUrl: ss.getUrl(),
    masterCount: masterCount,
    taskListTitle: taskList.title,
    taskListId: taskList.id,
    recipeFolderId: getConfig_().recipeFolderId,
    passcodeHint: 'スクリプトプロパティ APP_PASSCODE を確認（初期値: ' + DEFAULT_PASSCODE + '）'
  };

  Logger.log('=== テスト環境セットアップ完了 ===');
  Logger.log(JSON.stringify(summary, null, 2));
  return summary;
}

/**
 * 現在時刻をISO文字列で返す
 */
function nowIso_() {
  return new Date().toISOString();
}

/**
 * JSONレスポンス生成ヘルパー
 */
function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}


/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ（テスト版）
 * ファイル: SheetDb.gs
 * 役割: 共通スプレッドシート（食材マスタ／冷蔵庫在庫）の初期化・CRUD・表記ゆれ照合
 */

// 初期テンプレは空（必要な食材・調味料だけをアプリ・レシートから蓄積）
const DEFAULT_MASTER_ITEMS = [];

// 1リクエスト内のスプレッドシート＆マスタ重複オープン防止用キャッシュ（実行終了時に自動破棄）
let _reqSpreadsheetCache = null;
let _reqSheetsInitialized = false;
let _reqMasterItemsCache = null;

function invalidateRequestMasterCache_() {
  _reqMasterItemsCache = null;
}

/**
 * 共通スプレッドシートを取得（未作成時は新規作成してプロパティに保存）
 */
function extractSpreadsheetId_(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : s;
}

function getOrCreateSpreadsheet_() {
  if (_reqSpreadsheetCache) {
    return _reqSpreadsheetCache;
  }
  const props = PropertiesService.getScriptProperties();
  const rawSaved = String(props.getProperty(PROP_KEYS.SPREADSHEET_ID) || DEFAULT_SPREADSHEET_ID || '').trim();
  const savedId = extractSpreadsheetId_(rawSaved);
  if (savedId) {
    try {
      const opened = SpreadsheetApp.openById(savedId);
      if (props.getProperty(PROP_KEYS.SPREADSHEET_ID) !== opened.getId()) {
        props.setProperty(PROP_KEYS.SPREADSHEET_ID, opened.getId());
      }
      _reqSpreadsheetCache = opened;
      return opened;
    } catch (err) {
      throw new Error('指定された SPREADSHEET_ID (' + savedId + ') を開けません: ' + err.message);
    }
  }

  const ss = SpreadsheetApp.create(DEFAULT_SPREADSHEET_NAME);
  props.setProperty(PROP_KEYS.SPREADSHEET_ID, ss.getId());
  _reqSpreadsheetCache = ss;
  return ss;
}

/**
 * 2シート（食材マスタ／冷蔵庫在庫）とヘッダー・初期50品目を保証する
 */
function ensureMasterAndInventoryInitialized_(ss) {
  if (_reqSheetsInitialized && (!ss || ss === _reqSpreadsheetCache)) {
    return 0;
  }
  const spreadsheet = ss || getOrCreateSpreadsheet_();

  // シート1: 食材マスタ
  let masterSheet = spreadsheet.getSheetByName(SHEET_NAMES.MASTER);
  if (!masterSheet) {
    const first = spreadsheet.getSheets()[0];
    if (first && first.getLastRow() === 0 && first.getName() !== SHEET_NAMES.INVENTORY) {
      masterSheet = first;
      masterSheet.setName(SHEET_NAMES.MASTER);
    } else {
      masterSheet = spreadsheet.insertSheet(SHEET_NAMES.MASTER);
    }
  }

  if (masterSheet.getLastRow() === 0) {
    masterSheet.appendRow(['食材ID', '標準名', 'カテゴリ', '表記ゆれキーワード']);
    masterSheet.getRange(1, 1, 1, 4).setFontWeight('bold').setBackground('#FFF7ED');
    masterSheet.setFrozenRows(1);
    if (DEFAULT_MASTER_ITEMS.length > 0) {
      masterSheet.getRange(2, 1, DEFAULT_MASTER_ITEMS.length, 4).setValues(DEFAULT_MASTER_ITEMS);
    }
  }

  // シート2: 冷蔵庫在庫
  let invSheet = spreadsheet.getSheetByName(SHEET_NAMES.INVENTORY);
  if (!invSheet) {
    invSheet = spreadsheet.insertSheet(SHEET_NAMES.INVENTORY);
  }

  if (invSheet.getLastRow() === 0) {
    invSheet.appendRow(['食材ID', 'ステータス', '最終更新日時']);
    invSheet.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#ECFDF5');
    invSheet.setFrozenRows(1);
    if (DEFAULT_MASTER_ITEMS.length > 0) {
      const now = nowIso_();
      const initialRows = DEFAULT_MASTER_ITEMS.map(function (row) {
        return [row[0], STOCK_STATUS.OUT_OF_STOCK, now];
      });
      invSheet.getRange(2, 1, initialRows.length, 3).setValues(initialRows);
    }
  }

  _reqSheetsInitialized = true;
  return Math.max(0, masterSheet.getLastRow() - 1);
}

/**
 * 【手動実行用】食材マスタと冷蔵庫在庫をヘッダー行だけ残してすべて空にする（レシピはそのまま）
 */
function clearAllIngredientsMasterAndInventory() {
  const ss = getOrCreateSpreadsheet_();
  ensureMasterAndInventoryInitialized_(ss);
  const masterSheet = ss.getSheetByName(SHEET_NAMES.MASTER);
  const invSheet = ss.getSheetByName(SHEET_NAMES.INVENTORY);

  if (masterSheet.getLastRow() > 1) {
    masterSheet.deleteRows(2, masterSheet.getLastRow() - 1);
  }
  if (invSheet.getLastRow() > 1) {
    invSheet.deleteRows(2, invSheet.getLastRow() - 1);
  }
  invalidateRequestMasterCache_();
  Logger.log('食材マスタ・冷蔵庫在庫をすべてクリアしました（ヘッダーのみ保持）');
  return { cleared: true };
}

/**
 * 【本番ゼロスタート用】マスタ・在庫・買い物リストをすべて0件にする（レシピ集はそのまま維持）
 */
function resetAllDataToZero() {
  clearAllIngredientsMasterAndInventory();
  let deletedTasks = 0;
  try {
    const taskData = listTasks_(true, null, { allCompleted: true });
    const taskListId = taskData.taskListId;
    (taskData.items || []).forEach(function (t) {
      if (t && t.id) {
        try {
          Tasks.Tasks.remove(taskListId, t.id);
          deletedTasks++;
        } catch (err) {
          Logger.log('タスク削除スキップ: ' + err.message);
        }
      }
    });
  } catch (err) {
    Logger.log('買い物リスト初期化スキップ: ' + err.message);
  }
  Logger.log('本番ゼロスタート完了: マスタ0件 / 在庫0件 / 買い物タスク削除 ' + deletedTasks + '件（レシピは維持）');
  return {
    status: 'ok',
    masterCount: 0,
    inventoryCount: 0,
    deletedTasks: deletedTasks,
    recipesKept: true
  };
}

/**
 * 【手動実行可】既存スプレッドシートへ不足分の定番食材マスタ（ING051以降など）と表記ゆれを反映
 */
function updateMasterWithRecipeIngredients() {
  const ss = getOrCreateSpreadsheet_();
  ensureMasterAndInventoryInitialized_(ss);
  const masterSheet = ss.getSheetByName(SHEET_NAMES.MASTER);
  const invSheet = ss.getSheetByName(SHEET_NAMES.INVENTORY);

  const mLast = masterSheet.getLastRow();
  const existingMasterRows = mLast >= 2 ? masterSheet.getRange(2, 1, mLast - 1, 4).getValues() : [];
  const masterRowById = {};
  existingMasterRows.forEach(function (r, idx) {
    masterRowById[String(r[0] || '').trim()] = idx + 2;
  });

  const iLast = invSheet.getLastRow();
  const existingInvIds = {};
  if (iLast >= 2) {
    invSheet.getRange(2, 1, iLast - 1, 1).getValues().forEach(function (r) {
      existingInvIds[String(r[0] || '').trim()] = true;
    });
  }

  const now = nowIso_();
  let added = 0;
  let updated = 0;

  DEFAULT_MASTER_ITEMS.forEach(function (item) {
    const id = item[0];
    if (masterRowById[id]) {
      masterSheet.getRange(masterRowById[id], 1, 1, 4).setValues([item]);
      updated++;
    } else {
      masterSheet.appendRow(item);
      added++;
    }
    if (!existingInvIds[id]) {
      invSheet.appendRow([id, STOCK_STATUS.OUT_OF_STOCK, now]);
    }
  });

  Logger.log('食材マスタ更新完了: 追加=' + added + '件 / キーワード更新=' + updated + '件 / 合計=' + DEFAULT_MASTER_ITEMS.length + '件');
  return { added: added, updated: updated, total: DEFAULT_MASTER_ITEMS.length };
}

/**
 * 食材カテゴリを必ず9単一カテゴリへ正規化（旧結合カテゴリ・AI誤分類の自動補正）
 * 9カテゴリ: 肉 / 魚 / 卵 / 乳製品 / 野菜 / 加工品 / 主食 / 乾物 / 調味料
 */
function inferCategoryFromIngredientName_(rawName) {
  const s = String(rawName || '').trim();
  if (!s) return '野菜';
  if (/たまご|玉子|卵|うずら/.test(s)) return '卵';
  if (/牛乳|ミルク|チーズ|ヨーグルト|バター|マーガリン|生クリーム|ホイップ|スキムミルク|豆乳/.test(s)) return '乳製品';
  if (/鮭|さけ|サーモン|さば|鯖|あじ|鯵|いわし|さんま|ぶり|鰤|たら|鱈|たい|鯛|まぐろ|鮪|かつお|鰹|しらす|じゃこ|ちりめん|えび|海老|いか|烏賊|たこ|蛸|ほたて|あさり|しじみ|かき|牡蠣|魚|刺身|切り身|干物|明太子|たらこ|ツナ|シーチキン/.test(s)) return '魚';
  if (/豆腐|とうふ|厚揚げ|油揚げ|うす揚げ|納豆|こんにゃく|しらたき|ちくわ|竹輪|かまぼこ|はんぺん|かにかま|さつま揚げ|つみれ|ウインナー|ソーセージ|ハム|ベーコン|チャーシュー|サラダチキン|ミートボール|ハンバーグ|餃子|しゅうまい|キムチ|漬物|たくあん|梅干し|メンマ|ザーサイ|もずく|めかぶ/.test(s)) return '加工品';
  if (/しょうゆ|醤油|みそ|味噌|塩|砂糖|さとう|酢|みりん|味醂|酒|料理酒|油|オイル|マヨネーズ|ケチャップ|ソース|だし|出汁|つゆ|めんつゆ|ポン酢|ぽん酢|コンソメ|鶏ガラ|鶏がら|中華だし|ウェイパー|創味|こしょう|胡椒|ペッパー|七味|一味|唐辛子|わさび|からし|マスタード|にんにくチューブ|しょうがチューブ|チューブ|カレールー|シチュー|ドレッシング|たれ|タレ|焼肉|オイスター|豆板醤|コチュジャン|甜麺醤|ナンプラー|ケチャップ|バター醤油|はちみつ|蜂蜜|ジャム|ふりかけ|お茶漬け/.test(s)) return '調味料';
  if (/海苔|のり|わかめ|ひじき|昆布|こんぶ|かつお節|かつおぶし|花かつお|ごま|胡麻|小麦粉|薄力粉|強力粉|片栗粉|パン粉|お好み焼き粉|たこ焼き粉|ホットケーキミックス|天ぷら粉|春雨|はるさめ|マロニー|切り干し大根|高野豆腐|干ししいたけ|乾麺|乾燥|きな粉|きなこ|ナッツ|アーモンド|くるみ|レーズン|寒天|ゼラチン/.test(s)) return '乾物';
  if (/米|ごはん|ご飯|食パン|パン|ロールパン|バゲット|うどん|そば|蕎麦|パスタ|スパゲッティ|スパゲティ|マカロニ|ラーメン|中華麺|焼きそば|そうめん|素麺|ひやむぎ|冷麺|餅|もち|シリアル|オートミール|グラノーラ|トルティーヤ|餃子の皮|春巻きの皮|ピザ生地/.test(s)) return '主食';
  if (/豚|牛|鶏|とり|チキン|ポーク|ビーフ|ひき肉|挽肉|ミンチ|ロース|バラ|もも肉|むね肉|ささみ|手羽|スペアリブ|カルビ|タン|レバー|ハツ|ホルモン|肉/.test(s)) return '肉';
  return '野菜';
}

function normalizeMasterCategory_(rawCat, itemName) {
  const c = String(rawCat || '').trim();
  const valid = ['肉', '魚', '卵', '乳製品', '野菜', '加工品', '主食', '乾物', '調味料'];
  // 旧結合カテゴリは食材名から正確に単一カテゴリへ振り分ける
  if (c === '肉・魚') {
    const inf = inferCategoryFromIngredientName_(itemName);
    return inf === '魚' ? '魚' : '肉';
  }
  if (c === '乳製品・卵' || c === '卵・乳製品') {
    const inf = inferCategoryFromIngredientName_(itemName);
    return inf === '卵' ? '卵' : '乳製品';
  }
  if (c === '野菜・きのこ') return '野菜';
  if (c === '豆腐・加工品') return '加工品';
  if (c === '主食・乾物') {
    const inf = inferCategoryFromIngredientName_(itemName);
    return inf === '乾物' ? '乾物' : '主食';
  }
  if (c === '調味料・その他') return '調味料';
  if (valid.indexOf(c) !== -1) {
    // 明らかに誤分類されやすいケース（例：牛乳・野菜・卵・魚・加工品・調味料が「肉」になってしまった等）を食材名で救済
    if (c === '肉' && itemName) {
      const inf = inferCategoryFromIngredientName_(itemName);
      if (inf !== '肉' && (inf !== '野菜' || !/豚|牛(?!乳)|鶏|とり|チキン|ポーク|ビーフ|ひき肉|挽肉|ミンチ|ロース|バラ|もも|むね|ささみ|手羽|カルビ|レバー|ホルモン|肉/.test(String(itemName)))) {
        return inf;
      }
    }
    return c;
  }
  // ユーザーが新しく追加したカスタムカテゴリ（例：飲み物・お菓子・果物・冷凍食品等）はそのまま保持する
  if (c) return c;
  return inferCategoryFromIngredientName_(itemName);
}

/**
 * 既存スプレッドシートの「食材マスタ」に残っている旧結合カテゴリを9単一カテゴリへ一括移行
 */
function migrateLegacyMasterCategories_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    throw new Error('別の更新処理が実行中です。数秒後にもう一度お試しください。');
  }
  try {
    const ss = getOrCreateSpreadsheet_();
    ensureMasterAndInventoryInitialized_(ss);
    const sheet = ss.getSheetByName(SHEET_NAMES.MASTER);
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return { migratedCount: 0, changes: [] };

    const vals = sheet.getRange(2, 1, lastRow - 1, 4).getValues();
    const changes = [];
    let dirty = false;
    for (let i = 0; i < vals.length; i++) {
      const name = String(vals[i][1] || '').trim();
      const oldCat = String(vals[i][2] || '').trim();
      if (!name) continue;
      const newCat = normalizeMasterCategory_(oldCat, name);
      if (newCat !== oldCat) {
        vals[i][2] = newCat;
        changes.push({ name: name, from: oldCat, to: newCat });
        dirty = true;
      }
    }
    if (dirty) {
      sheet.getRange(2, 1, vals.length, 4).setValues(vals);
      SpreadsheetApp.flush();
      invalidateRequestMasterCache_();
    }
    return { migratedCount: changes.length, changes: changes };
  } finally {
    lock.releaseLock();
  }
}

/**
 * アプリから新しい定番食材／調味料をマスタへ追加し、初期状態で「あり」にする
 */
function addMasterItem_(rawName, rawCategory, rawAliases, initialInStock) {
  const name = String(rawName || '').trim();
  if (!name) throw new Error('追加する食材名を入力してください。');
  const category = normalizeMasterCategory_(rawCategory, name);
  const aliases = String(rawAliases || '').trim();

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) {
    throw new Error('別の更新処理が実行中です。数秒後にもう一度お試しください。');
  }
  try {
    const ss = getOrCreateSpreadsheet_();
    ensureMasterAndInventoryInitialized_(ss);
    const masterSheet = ss.getSheetByName(SHEET_NAMES.MASTER);
    const invSheet = ss.getSheetByName(SHEET_NAMES.INVENTORY);

    const mLast = masterSheet.getLastRow();
    const existingRows = mLast >= 2 ? masterSheet.getRange(2, 1, mLast - 1, 4).getValues() : [];
    const normNew = normalizeText_(name);

    let maxNum = 0;
    for (let i = 0; i < existingRows.length; i++) {
      const id = String(existingRows[i][0] || '').trim();
      const exName = String(existingRows[i][1] || '').trim();
      const m = id.match(/^ING(\d+)$/i);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
      if (normalizeText_(exName) === normNew) {
        // 既存マスタに既に存在する場合でも、initialInStock !== false なら在庫を確実に「あり」へ更新する
        const wantStatus = initialInStock === false ? STOCK_STATUS.OUT_OF_STOCK : STOCK_STATUS.IN_STOCK;
        const nowDup = nowIso_();
        if (wantStatus === STOCK_STATUS.IN_STOCK) {
          const iLastDup = invSheet.getLastRow();
          let updatedInvRow = false;
          if (iLastDup >= 2) {
            const iVals = invSheet.getRange(2, 1, iLastDup - 1, 3).getValues();
            for (let ri = 0; ri < iVals.length; ri++) {
              if (String(iVals[ri][0] || '').trim() === id) {
                invSheet.getRange(ri + 2, 2, 1, 2).setValues([[STOCK_STATUS.IN_STOCK, nowDup]]);
                updatedInvRow = true;
                break;
              }
            }
          }
          if (!updatedInvRow) {
            invSheet.appendRow([id, STOCK_STATUS.IN_STOCK, nowDup]);
          }
          SpreadsheetApp.flush();
        }
        return {
          added: false,
          duplicate: true,
          item: {
            id: id,
            name: exName,
            category: String(existingRows[i][2] || category).trim(),
            aliases: String(existingRows[i][3] || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
            status: wantStatus,
            inStock: wantStatus === STOCK_STATUS.IN_STOCK,
            updatedAt: nowDup
          }
        };
      }
    }

    const nextNum = maxNum + 1;
    const newId = 'ING' + (nextNum < 100 ? ('00' + nextNum).slice(-3) : String(nextNum));
    const status = initialInStock === false ? STOCK_STATUS.OUT_OF_STOCK : STOCK_STATUS.IN_STOCK;
    const now = nowIso_();

    masterSheet.appendRow([newId, name, category, aliases]);
    invSheet.appendRow([newId, status, now]);
    SpreadsheetApp.flush();
    invalidateRequestMasterCache_();

    return {
      added: true,
      duplicate: false,
      item: {
        id: newId,
        name: name,
        category: category,
        aliases: aliases ? aliases.split(',').map(function (s) { return s.trim(); }).filter(Boolean) : [],
        isPerishable: PERISHABLE_CATEGORIES.indexOf(category) !== -1,
        status: status,
        inStock: status === STOCK_STATUS.IN_STOCK,
        updatedAt: now
      }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 複数の定番食材・調味料を1回のロック＆一括書き込みで確実にマスタ登録（並列登録のロック競合・取りこぼしを完全防止）
 */
function bulkAddMasterItems_(rawItems) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  if (list.length === 0) return { added: [], duplicates: [], items: [] };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    throw new Error('別の更新処理が実行中です。数秒後にもう一度お試しください。');
  }
  try {
    const ss = getOrCreateSpreadsheet_();
    ensureMasterAndInventoryInitialized_(ss);
    const masterSheet = ss.getSheetByName(SHEET_NAMES.MASTER);
    const invSheet = ss.getSheetByName(SHEET_NAMES.INVENTORY);

    const mLast = masterSheet.getLastRow();
    const existingRows = mLast >= 2 ? masterSheet.getRange(2, 1, mLast - 1, 4).getValues() : [];
    const existingByNorm = {};
    let maxNum = 0;

    for (let i = 0; i < existingRows.length; i++) {
      const id = String(existingRows[i][0] || '').trim();
      const exName = String(existingRows[i][1] || '').trim();
      const m = id.match(/^ING(\d+)$/i);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
      if (exName) {
        existingByNorm[normalizeText_(exName)] = {
          id: id,
          name: exName,
          category: String(existingRows[i][2] || '野菜').trim(),
          aliases: String(existingRows[i][3] || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean)
        };
      }
    }

    const now = nowIso_();
    const newMasterRows = [];
    const newInvRows = [];
    const added = [];
    const duplicates = [];
    const resultItems = [];
    const dupIdsToMarkInStock = {};

    list.forEach(function (entry) {
      const name = String((entry && entry.name) || '').trim();
      if (!name) return;
      const category = String((entry && entry.category) || '野菜').trim() || '野菜';
      const aliases = String((entry && entry.aliases) || '').trim();
      const status = (entry && entry.inStock === false) ? STOCK_STATUS.OUT_OF_STOCK : STOCK_STATUS.IN_STOCK;
      const norm = normalizeText_(name);

      if (existingByNorm[norm]) {
        const dupItem = existingByNorm[norm];
        if (status === STOCK_STATUS.IN_STOCK && dupItem.id) {
          dupIdsToMarkInStock[dupItem.id] = true;
        }
        const dupRes = {
          id: dupItem.id,
          name: dupItem.name,
          category: dupItem.category,
          aliases: dupItem.aliases || [],
          status: status,
          inStock: status === STOCK_STATUS.IN_STOCK,
          updatedAt: now
        };
        duplicates.push(dupRes);
        resultItems.push(dupRes);
        return;
      }

      maxNum++;
      const newId = 'ING' + (maxNum < 100 ? ('00' + maxNum).slice(-3) : String(maxNum));
      newMasterRows.push([newId, name, category, aliases]);
      newInvRows.push([newId, status, now]);
      const createdObj = {
        id: newId,
        name: name,
        category: category,
        aliases: aliases ? aliases.split(',').map(function (s) { return s.trim(); }).filter(Boolean) : [],
        isPerishable: PERISHABLE_CATEGORIES.indexOf(category) !== -1,
        status: status,
        inStock: status === STOCK_STATUS.IN_STOCK,
        updatedAt: now
      };
      existingByNorm[norm] = createdObj;
      added.push(createdObj);
      resultItems.push(createdObj);
    });

    const dupIdKeys = Object.keys(dupIdsToMarkInStock);
    if (dupIdKeys.length > 0) {
      const iLastB = invSheet.getLastRow();
      const foundInvIds = {};
      if (iLastB >= 2) {
        const iValsB = invSheet.getRange(2, 1, iLastB - 1, 3).getValues();
        let invChanged = false;
        for (let ri = 0; ri < iValsB.length; ri++) {
          const rid = String(iValsB[ri][0] || '').trim();
          if (dupIdsToMarkInStock[rid]) {
            foundInvIds[rid] = true;
            if (String(iValsB[ri][1] || '').trim() !== STOCK_STATUS.IN_STOCK) {
              iValsB[ri][1] = STOCK_STATUS.IN_STOCK;
              iValsB[ri][2] = now;
              invChanged = true;
            }
          }
        }
        if (invChanged) {
          invSheet.getRange(2, 1, iValsB.length, 3).setValues(iValsB);
        }
      }
      dupIdKeys.forEach(function (did) {
        if (!foundInvIds[did]) {
          newInvRows.push([did, STOCK_STATUS.IN_STOCK, now]);
        }
      });
    }

    if (newMasterRows.length > 0) {
      masterSheet.getRange(masterSheet.getLastRow() + 1, 1, newMasterRows.length, 4).setValues(newMasterRows);
    }
    if (newInvRows.length > 0) {
      invSheet.getRange(invSheet.getLastRow() + 1, 1, newInvRows.length, 3).setValues(newInvRows);
    }
    if (newMasterRows.length > 0 || newInvRows.length > 0 || dupIdKeys.length > 0) {
      SpreadsheetApp.flush();
      invalidateRequestMasterCache_();
    }

    return {
      added: added,
      duplicates: duplicates,
      items: resultItems
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * ④ AIが既存マスタと同一と判定した表記ゆれを自動で学習・追記する（2回目以降はAI不要で0秒一致）
 */
function appendAliasIfNeeded_(ingredientId, rawAlias) {
  const id = String(ingredientId || '').trim();
  const alias = String(rawAlias || '').trim();
  if (!id || !alias || alias.length < 2) return false;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return false;
  try {
    const ss = getOrCreateSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_NAMES.MASTER);
    if (!sheet || sheet.getLastRow() < 2) return false;

    const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).getValues();
    const normAlias = normalizeText_(alias);
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0] || '').trim() !== id) continue;
      const name = String(vals[i][1] || '').trim();
      const existingRaw = String(vals[i][3] || '').trim();
      const list = existingRaw ? existingRaw.split(',').map(function (s) { return s.trim(); }).filter(Boolean) : [];
      if (normalizeText_(name) === normAlias) return false;
      if (list.some(function (a) { return normalizeText_(a) === normAlias; })) return false;
      list.push(alias);
      sheet.getRange(i + 2, 4).setValue(list.join(','));
      invalidateRequestMasterCache_();
      return true;
    }
    return false;
  } finally {
    lock.releaseLock();
  }
}

/**
 * 既存食材マスタのカテゴリを変更する（ユーザー手動割り振り用）
 */
function updateMasterCategory_(ingredientId, newCategory) {
  const id = String(ingredientId || '').trim();
  const cat = String(newCategory || '').trim();
  if (!id) throw new Error('ingredientId が必要です。');
  if (!cat) throw new Error('カテゴリを指定してください。');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) {
    throw new Error('別の更新処理が実行中です。数秒後にもう一度お試しください。');
  }
  try {
    const ss = getOrCreateSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_NAMES.MASTER);
    if (!sheet || sheet.getLastRow() < 2) {
      throw new Error('食材マスタが見つかりません。');
    }
    const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).getValues();
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0] || '').trim() !== id) continue;
      sheet.getRange(i + 2, 3).setValue(cat);
      SpreadsheetApp.flush();
      invalidateRequestMasterCache_();
      return {
        ingredientId: id,
        name: String(vals[i][1] || '').trim(),
        category: cat,
        isPerishable: PERISHABLE_CATEGORIES.indexOf(cat) !== -1
      };
    }
    throw new Error('指定された食材IDが見つかりません: ' + id);
  } finally {
    lock.releaseLock();
  }
}

/**
 * 文字列正規化（カタカナ→ひらがな自動統一＋漢字・調味料の表記ゆれを完全吸収）
 */
const GAS_INGREDIENT_SYNONYMS = [
  [/たまねぎ|玉葱/g, '玉ねぎ'],
  [/塩こんぶ|しおこんぶ/g, '塩昆布'],
  [/濃口しょうゆ|薄口しょうゆ|濃口醤油|薄口醤油|こいくちしょうゆ|うすくちしょうゆ|こいくち醤油|うすくち醤油|しょう油|醤油/g, 'しょうゆ'],
  [/合わせみそ|合わせ味噌|赤みそ|赤味噌|白みそ|白味噌|味噌/g, 'みそ'],
  [/粗挽きぶらっくぺっぱー|粗びきぶらっくぺっぱー|あらびきぶらっくぺっぱー|ぶらっくぺっぱー|粗挽き黒胡椒|粗びき黒胡椒|あらびき黒胡椒|粗挽き黒こしょう|粗びき黒こしょう|あらびき黒こしょう|黒胡椒|黒こしょう|胡椒/g, 'こしょう'],
  [/胡麻油|ごま油|ごまあぶら/g, 'ごま油'],
  [/さらだ油|さらだあぶら|植物油/g, 'さらだ油'],
  [/おりーぶ油|おりーぶおいる/g, 'おりーぶおいる'],
  [/上白糖|ぐらにゅー糖|きび砂糖|三温糖|さとう|砂糖/g, '砂糖'],
  [/食塩|粗塩|あらじお|しお/g, '塩'],
  [/^(?:穀物酢|米酢|お酢|す)$/, '酢'],
  [/薄力粉|中力粉|はくりきこ|こむぎこ|小麦粉/g, '小麦粉'],
  [/片栗粉|かたくり粉|かたくりこ/g, '片栗粉'],
  [/鶏がらすーぷの素|鶏がらすーぷ|とりがらすーぷの素|とりがらすーぷ|中華だし/g, '鶏がらすーぷ'],
  [/固形こんそめ|顆粒こんそめ|こんそめすーぷの素|こんそめきゅーぶ/g, 'こんそめ'],
  [/和風顆粒だし|和風だしの素|顆粒だし|だしの素|和風だし|ほんだし/g, 'だしの素'],
  [/麺つゆ|めんつゆ/g, 'めんつゆ'],
  [/ぽん酢|ぽんず|味ぽん/g, 'ぽん酢'],
  [/おろしにんにく|にんにくちゅーぶ|ちゅーぶにんにく|おろし大蒜|大蒜/g, 'にんにく'],
  [/おろししょうが|おろし生姜|しょうがちゅーぶ|ちゅーぶしょうが|生姜ちゅーぶ|ちゅーぶ生姜|生姜/g, 'しょうが'],
  [/人参/g, 'にんじん'],
  [/大根/g, 'だいこん'],
  [/白菜/g, 'はくさい'],
  [/胡瓜/g, 'きゅうり'],
  [/茄子|なすび/g, 'なす'],
  [/南瓜/g, 'かぼちゃ'],
  [/牛蒡/g, 'ごぼう'],
  [/蓮根/g, 'れんこん'],
  [/法蓮草|ほうれん草/g, 'ほうれんそう'],
  [/じゃが芋|馬鈴薯/g, 'じゃがいも'],
  [/さつま芋|薩摩芋/g, 'さつまいも'],
  [/長葱|白ねぎ|白葱|ながねぎ|長ねぎ/g, '長ねぎ'],
  [/万能ねぎ|青ねぎ|小葱|小ねぎ/g, '小ねぎ'],
  [/木綿豆腐|絹ごし豆腐|絹豆腐|とうふ|豆腐/g, '豆腐'],
  [/たまご|玉子/g, '卵'],
  [/料理酒|清酒/g, '酒'],
  [/本みりん|味醂/g, 'みりん'],
  [/豚こま切れ肉|豚こま切れ|豚小間切れ|豚小間肉|豚小間|豚切り落とし|豚こま/g, '豚こま肉'],
  [/豚ばら薄切り肉|豚ばら薄切り|豚ばら肉|豚ばら/g, '豚ばら肉'],
  [/鶏もも肉|とりもも肉|とりもも|鶏もも/g, '鶏もも肉'],
  [/鶏むね肉|とりむね肉|とりむね|鶏むね/g, '鶏むね肉'],
  [/合い挽き肉|合挽き肉|合びき肉|あいびき肉|合いびき肉/g, '合いびき肉'],
  [/白いりごま|黒ごま|白ごま|いりごま|すりごま|胡麻/g, 'ごま']
];

function normalizeText_(raw) {
  let s = String(raw || '')
    .replace(/^(?:🛒|🛍️?|✅|☑️)\s*/g, '')
    .replace(/[🛒🛍\uFE0F]/g, '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[・、,／/!！?？「」『』【】]/g, '')
    .replace(/[\u30A1-\u30F6]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0x60);
    })
    .trim();
  for (let i = 0; i < GAS_INGREDIENT_SYNONYMS.length; i++) {
    s = s.replace(GAS_INGREDIENT_SYNONYMS[i][0], GAS_INGREDIENT_SYNONYMS[i][1]);
  }
  return s;
}

/**
 * 食材マスタ全件を取得
 */
function getMasterItems_(forceReload) {
  if (!forceReload && _reqMasterItemsCache) {
    return _reqMasterItemsCache;
  }
  const ss = getOrCreateSpreadsheet_();
  ensureMasterAndInventoryInitialized_(ss);
  const sheet = ss.getSheetByName(SHEET_NAMES.MASTER);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    _reqMasterItemsCache = [];
    return _reqMasterItemsCache;
  }

  const values = sheet.getRange(2, 1, lastRow - 1, 4).getValues();
  const items = [];
  for (let i = 0; i < values.length; i++) {
    const id = String(values[i][0] || '').trim();
    const name = String(values[i][1] || '').trim();
    if (!id || !name) continue;
    const category = normalizeMasterCategory_(values[i][2], name);
    const aliasesRaw = String(values[i][3] || '').trim();
    const aliases = aliasesRaw
      ? aliasesRaw.split(',').map(function (s) { return s.trim(); }).filter(Boolean)
      : [];
    items.push({
      id: id,
      name: name,
      category: category,
      aliases: aliases,
      keywords: [name].concat(aliases),
      isPerishable: PERISHABLE_CATEGORIES.indexOf(category) !== -1
    });
  }
  _reqMasterItemsCache = items;
  return items;
}

/**
 * 冷蔵庫在庫マップを取得 ({ [ingredientId]: { status, updatedAt, rowIndex } })
 */
function getInventoryMap_() {
  const ss = getOrCreateSpreadsheet_();
  ensureMasterAndInventoryInitialized_(ss);
  const sheet = ss.getSheetByName(SHEET_NAMES.INVENTORY);
  const lastRow = sheet.getLastRow();
  const map = {};
  if (lastRow < 2) return map;

  const values = sheet.getRange(2, 1, lastRow - 1, 3).getValues();
  for (let i = 0; i < values.length; i++) {
    const id = String(values[i][0] || '').trim();
    if (!id) continue;
    const rawStatus = String(values[i][1] || STOCK_STATUS.OUT_OF_STOCK).trim();
    const status = (rawStatus === STOCK_STATUS.IN_STOCK) ? STOCK_STATUS.IN_STOCK : STOCK_STATUS.OUT_OF_STOCK;
    const updatedAt = values[i][2] ? formatCellDateIso_(values[i][2]) : '';
    map[id] = {
      status: status,
      updatedAt: updatedAt,
      rowIndex: i + 2
    };
  }
  return map;
}

function formatCellDateIso_(val) {
  if (val instanceof Date) {
    return val.toISOString();
  }
  const s = String(val || '').trim();
  if (!s) return '';
  const d = new Date(s);
  return isNaN(d.getTime()) ? s : d.toISOString();
}

/**
 * マスタと在庫を結合した一覧を取得
 */
function getInventoryJoined_() {
  const masterItems = getMasterItems_();
  const invMap = getInventoryMap_();
  return masterItems.map(function (item) {
    const inv = invMap[item.id] || { status: STOCK_STATUS.OUT_OF_STOCK, updatedAt: '' };
    return {
      id: item.id,
      name: item.name,
      category: item.category,
      aliases: item.aliases,
      isPerishable: item.isPerishable,
      status: inv.status,
      inStock: inv.status === STOCK_STATUS.IN_STOCK,
      updatedAt: inv.updatedAt
    };
  });
}

/**
 * テキスト（ToDoタスク名・レシピ材料名等）を定番食材マスタと照合
 * 【誤爆防止の3段構造】
 * 1. 産地・容量・価格などのノイズを落とした本体名／完全一致を最優先
 * 2. 加工品サフィックス（〜油/〜粉/〜酢/〜缶/〜ジャム/〜ソース/〜ケチャップ/〜カマ等）＆複合語プレフィックス（焼き〜/切り干し〜/ピーナッツ〜等）を構造的にブロック
 * 3. 2文字以下の短い食材名（ねぎ/ごま/ぱん/そば/かに/もも等）は単語途中の埋もれ一致を禁止
 */
const FOOD_NOISE_ORIGIN_PROMO_RE_ = /(?:北海道|東北|関東|関西|九州|四国|沖縄|青森県?|岩手県?|秋田県?|宮城県?|山形県?|福島県?|茨城県?|栃木県?|群馬県?|埼玉県?|千葉県?|東京都?|神奈川県?|新潟県?|長野県?|山梨県?|静岡県?|愛知県?|岐阜県?|三重県?|富山県?|石川県?|福井県?|滋賀県?|京都府?|大阪府?|兵庫県?|奈良県?|和歌山県?|鳥取県?|島根県?|岡山県?|広島県?|山口県?|徳島県?|香川県?|愛媛県?|高知県?|福岡県?|佐賀県?|長崎県?|熊本県?|大分県?|宮崎県?|鹿児島県?|国内|国産?|地元|県)産|徳用袋|お徳用|徳用|大袋|小袋|特売品?|お買い得|お買得|タイムセール|限定品?|特選|厳選|新鮮|有機|オーガニック|無添加|おいしい|各種|ファミリーパック|バリューパック/g;
const FOOD_QTY_PRICE_RE_ = /(?:[¥￥]\s*[\d,]+|[\d,]+\s*円|\d+\s*%\s*(?:off|OFF|オフ|引|引き)|(?:\d+(?:\.\d+)?|\d+\s*[〜～\-~]\s*\d+)\s*(?:kg|g|ml|l|cc|個|本|袋|束|玉|枚|パック|ネット|食入り?|丁|切れ?|尾|匹|株|房|缶|瓶|箱|ケース|セット|人前|人分|入り|入))/gi;

const PROCESSED_FOOD_SUFFIX_RE_ = /^(?:油|あぶら|おいる|オイル|酢|す|ず|じゅーす|ジュース|汁|じる|つゆ|たれ|だれ|のたれ|の素|のもと|そーす|ソース|けちゃっぷ|ケチャップ|どれっしんぐ|ドレッシング|まよねーず|マヨネーズ|じゃむ|ジャム|ぺーすと|ペースト|ぴゅーれ|ピューレ|みそ|味噌|しょうゆ|醤油|しお|塩|さとう|砂糖|みりん|酒|さけ|粉|こ|ぱうだー|パウダー|るー|ルー|すーぷ|スープ|缶|かん|瓶|びん|ふりかけ|だし|出汁|えきす|エキス|がら|ガラ|ぱん|パン|ろーる|ロール|けーき|ケーキ|ぜりー|ゼリー|ぷりん|プリン|あいす|アイス|ちょこ|チョコ|くっきー|クッキー|ちっぷす|チップス|せんべい|もち|餅|かま|カマ|かまぼこ|ちくわ|はんぺん|はむ|ハム|そーせーじ|ソーセージ|べーこん|ベーコン|ふらい|フライ|かつ|カツ|てんぷら|天ぷら|焼き|やき|揚げ|あげ|炒め|いため|煮|に|蒸し|むし|漬け|づけ|あえ|和え|さらだ|サラダ|どん|丼|めし|飯|ご飯|ごはん|おにぎり|かれー|カレー|しちゅー|シチュー|ぐらたん|グラタン|ぴざ|ピザ|ぱすた|パスタ|らーめん|ラーメン|うどん|そば|蕎麦|ぎょうざ|餃子|しゅうまい|焼売|まん|饅|ぶ|麩|こんぶ|昆布|こうじ|麹|こしょう|胡椒|ばたー|バター|ちーず|チーズ|くりーむ|クリーム|みるく|ミルク|にゅう|乳|とうにゅう|豆乳|なっとう|納豆|とうふ|豆腐|たまご|卵|味|あじ|風味|ふうみ|風|ふう|麦|むぎ|豆|まめ)/;
const COMPOUND_FOOD_PREFIX_END_RE_ = /(?:焼き|やき|揚げ|あげ|炒め|いため|煮|蒸し|むし|切り干し|きりぼし|かいわれ|乾燥|かんそう|甘|あま|塩|しお|辛|から|味付|あじつけ|中華|ちゅうか|和風|わふう|洋風|ようふう|韓国|かんこく|油|あぶら|ごま|胡麻|ぽん|ポン|すし|寿司|ぴーなっつ|ピーナッツ|くりーむ|クリーム|ちーず|チーズ|ばたー|バター|お好み|おこのみ|うすたー|ウスター|おいすたー|オイスター|とんかつ|ほわいと|ホワイト|中濃|ちゅうのう|濃厚|のうこう|なっとう|納豆|たま|玉|さつま|じゃが|さと|ながいも|やまいも|たこ|いか|えび|かに|さば|とり|鶏|ぶた|豚|ぎゅう|牛|とまと|トマト|りんご|いちご|みかん|ぶどう|れもん|ばなな|ちょこ|まっちゃ|抹茶|こーひー|みるく|豆乳|とうにゅう)$/;
const SAFE_SHORT_FOOD_PREFIX_RE_ = /^(?:新|しん|生|なま|長|なが|白|しろ|青|あお|赤|あか|黒|くろ|小|こ|大|おお|若|わか|丸|まる|本|ほん|早|はや|食|しょく|料理|りょうり|合わせ|あわせ|無塩|有塩|減塩|天然|純)$/;

function cleanDisplayFoodName_(raw) {
  let s = String(raw || '')
    .replace(/^(?:🛒|🛍️?|✅|☑️)\s*/g, '')
    .replace(/[🛒🛍\uFE0F]/g, '')
    .replace(/[（(][^）)]*[）)]/g, ' ')
    .replace(/[【\[][^】\]]*[】\]]/g, ' ')
    .replace(FOOD_QTY_PRICE_RE_, ' ')
    .replace(FOOD_NOISE_ORIGIN_PROMO_RE_, ' ')
    .replace(/[\s\u3000]+/g, ' ')
    .trim();
  return s.length >= 2 ? s : String(raw || '').trim();
}

function stripFoodNoiseForMatch_(raw) {
  return String(raw || '')
    .replace(/^(?:🛒|🛍️?|✅|☑️)\s*/g, '')
    .replace(/[🛒🛍\uFE0F]/g, '')
    .replace(/[（(][^）)]*[）)]/g, ' ')
    .replace(/[【\[][^】\]]*[】\]]/g, ' ')
    .replace(FOOD_QTY_PRICE_RE_, ' ')
    .replace(FOOD_NOISE_ORIGIN_PROMO_RE_, ' ')
    .replace(/[\s\u3000・、,／/!！?？「」『』]+/g, ' ')
    .trim();
}

function canonicalizeFoodNorm_(norm) {
  return String(norm || '')
    .replace(/玉葱|玉ねぎ|タマネギ/g, 'たまねぎ')
    .replace(/人参/g, 'にんじん')
    .replace(/醤油/g, 'しょうゆ')
    .replace(/味噌/g, 'みそ')
    .replace(/玉子|卵/g, 'たまご')
    .replace(/豆腐/g, 'とうふ')
    .replace(/生姜/g, 'しょうが')
    .replace(/胡麻/g, 'ごま')
    .replace(/葱/g, 'ねぎ')
    .replace(/大根/g, 'だいこん')
    .replace(/油揚げ/g, 'あぶらあげ')
    .replace(/パン粉|ぱん粉/g, 'ぱんこ')
    .replace(/米粉|こめ粉/g, 'こめこ')
    .replace(/ごま油|胡麻油/g, 'ごまあぶら')
    .replace(/牛乳/g, 'ぎゅうにゅう')
    .replace(/甘酒/g, 'あまざけ')
    .replace(/塩昆布/g, 'しおこんぶ')
    .replace(/塩麹/g, 'しおこうじ')
    .replace(/塩こしょう|塩コショウ|塩胡椒/g, 'しおこしょう')
    .replace(/切り干し/g, 'きりぼし')
    .replace(/鶏ガラ|鶏がら/g, 'とりがら');
}

function isFalseFoodSubstringMatch_(targetCanon, kwCanon) {
  if (!targetCanon || !kwCanon || targetCanon === kwCanon) return false;
  // 玉ねぎ系 ↔ ねぎ系 は完全に別食材
  if (targetCanon.indexOf('たまねぎ') !== -1 && (kwCanon === 'ねぎ' || kwCanon === 'ながねぎ' || kwCanon === 'あおねぎ' || kwCanon === 'しろねぎ' || kwCanon === 'こねぎ')) return true;
  if (kwCanon.indexOf('たまねぎ') !== -1 && targetCanon === 'ねぎ') return true;
  // 青のり ↔ のり / 生ハム ↔ ハム
  if ((targetCanon.indexOf('あおのり') !== -1 || targetCanon.indexOf('青のり') !== -1) && kwCanon === 'のり') return true;
  if ((targetCanon.indexOf('なまはむ') !== -1 || targetCanon.indexOf('生はむ') !== -1) && kwCanon === 'はむ') return true;
  // ごま油 ↔ ごま・油
  if (targetCanon.indexOf('ごまあぶら') !== -1 && (kwCanon === 'ごま' || kwCanon === 'あぶら' || kwCanon === '油')) return true;
  // パン粉 ↔ パン / 米粉 ↔ 米
  if (targetCanon.indexOf('ぱんこ') !== -1 && kwCanon === 'ぱん') return true;
  if (targetCanon.indexOf('こめこ') !== -1 && (kwCanon === 'こめ' || kwCanon === '米')) return true;
  // 切り干し大根・かいわれ大根 ↔ 大根
  if ((targetCanon.indexOf('きりぼし') !== -1 || targetCanon.indexOf('かいわれ') !== -1) && kwCanon === 'だいこん') return true;
  // 油揚げ ↔ 油 / 甘酒 ↔ 酒 / 塩昆布・塩麹・塩こしょう ↔ 塩
  if (targetCanon.indexOf('あぶらあげ') !== -1 && (kwCanon === 'あぶら' || kwCanon === '油')) return true;
  if (targetCanon.indexOf('あまざけ') !== -1 && (kwCanon === 'さけ' || kwCanon === '酒')) return true;
  if ((targetCanon.indexOf('しおこんぶ') !== -1 || targetCanon.indexOf('しおこうじ') !== -1 || targetCanon.indexOf('しおこしょう') !== -1) && (kwCanon === 'しお' || kwCanon === '塩')) return true;
  // 牛乳 ↔ 牛肉 / 鶏ガラスープ ↔ 鶏肉
  if (targetCanon.indexOf('ぎゅうにゅう') !== -1 && (kwCanon.indexOf('ぎゅう') !== -1 || kwCanon.indexOf('牛') !== -1) && kwCanon.indexOf('ぎゅうにゅう') === -1) return true;
  if (targetCanon.indexOf('とりがら') !== -1 && (kwCanon === 'とり' || kwCanon === 'とりにく' || kwCanon === '鶏肉')) return true;
  return false;
}

/**
 * 構造的な部分一致ガード
 * - 加工品サフィックス（〜油/〜粉/〜酢/〜缶/〜ジャム/〜ソース/〜ケチャップ/〜カマ等）を自動遮断
 * - 複合語プレフィックス（焼き〜/ピーナッツ〜/クリーム〜/切り干し〜等）を自動遮断
 * - 2文字以下の短い食材名は単語途中の埋もれ一致を全面禁止（安全な生鮮接頭語のみ許可）
 */
function isValidFoodSubstringMatch_(targetCanon, kwCanon) {
  if (!targetCanon || !kwCanon) return false;
  if (targetCanon === kwCanon) return true;
  if (kwCanon.length < 2) return false;
  if (isFalseFoodSubstringMatch_(targetCanon, kwCanon)) return false;

  const idx = targetCanon.indexOf(kwCanon);
  if (idx === -1) return false;

  const prefix = targetCanon.slice(0, idx);
  const suffix = targetCanon.slice(idx + kwCanon.length);

  // 1. 後ろに加工品・別料理の語が付く場合は誤爆（例: トマトケチャップ≠トマト、カニカマ≠カニ、りんご酢≠りんご、バターロール≠バター、ちくわぶ≠ちくわ）
  if (suffix && PROCESSED_FOOD_SUFFIX_RE_.test(suffix)) {
    return false;
  }

  // 2. 直前に別の食材名・調理法が付く複合語は誤爆（例: 焼きそば≠そば、ピーナッツバター≠バター、クリームチーズ≠チーズ、オイスターソース≠ソース）
  if (prefix && COMPOUND_FOOD_PREFIX_END_RE_.test(prefix)) {
    return false;
  }

  // 3. 2文字以下の短い語（ねぎ/ごま/ぱん/そば/かに/たこ/もも/かき/なし/いも等）は埋もれ一致を禁止
  //    後ろに何か付いている場合（例: もも肉→もも、かき揚げ→かき、もち麦→もち）や、安全な接頭語以外が付く場合をすべて遮断
  if (kwCanon.length <= 2) {
    if (suffix) return false;
    if (prefix && !SAFE_SHORT_FOOD_PREFIX_RE_.test(prefix)) return false;
  }

  return true;
}

function matchIngredientByText_(text, masterItems) {
  const fullCanon = canonicalizeFoodNorm_(normalizeText_(text));
  if (!fullCanon) return null;

  const stripped = stripFoodNoiseForMatch_(text);
  const coreCanon = canonicalizeFoodNorm_(normalizeText_(stripped)) || fullCanon;
  const rawTokens = stripped ? stripped.split(' ').filter(Boolean) : [];
  const coreTokens = rawTokens
    .map(function (t) { return canonicalizeFoodNorm_(normalizeText_(t)); })
    .filter(Boolean);

  const list = masterItems || getMasterItems_();

  // 1. 完全一致（元文字列 または 産地・容量除去後の本体名と一致）
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    for (let j = 0; j < item.keywords.length; j++) {
      const kw = canonicalizeFoodNorm_(normalizeText_(item.keywords[j]));
      if (!kw) continue;
      if (kw === fullCanon || kw === coreCanon) {
        return item;
      }
    }
  }

  // 2. 単独トークン一致（スペース区切りに独立して含まれ、かつ本体全体でも加工品・複合語ガードを通過する場合）
  if (coreTokens.length >= 2) {
    let bestTokMatch = null;
    let bestTokLen = 0;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      for (let j = 0; j < item.keywords.length; j++) {
        const kw = canonicalizeFoodNorm_(normalizeText_(item.keywords[j]));
        if (!kw) continue;
        if (coreTokens.indexOf(kw) !== -1) {
          // 例: "トマト ケチャップ" のようにスペース区切りでも加工品複合語になっていないかチェック
          if (kw.length >= 2 && !isValidFoodSubstringMatch_(coreCanon, kw)) continue;
          if (kw.length === 1 && !/^(?:酢|塩|酒|卵|米|油)$/.test(kw)) continue;
          if (kw.length === 1 && coreCanon.length > kw.length) {
            const idx1 = coreCanon.indexOf(kw);
            const pre1 = idx1 >= 0 ? coreCanon.slice(0, idx1) : '';
            const suf1 = idx1 >= 0 ? coreCanon.slice(idx1 + 1) : '';
            if ((suf1 && PROCESSED_FOOD_SUFFIX_RE_.test(suf1)) || (pre1 && COMPOUND_FOOD_PREFIX_END_RE_.test(pre1))) continue;
          }
          if (kw.length > bestTokLen) {
            bestTokMatch = item;
            bestTokLen = kw.length;
          }
        }
      }
    }
    if (bestTokMatch) return bestTokMatch;
  }

  // 3. 構造ガード付き部分一致（長いキーワード優先）
  let bestMatch = null;
  let bestLen = 0;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    for (let j = 0; j < item.keywords.length; j++) {
      const kw = canonicalizeFoodNorm_(normalizeText_(item.keywords[j]));
      if (!kw || kw.length < 2) continue;
      if (isValidFoodSubstringMatch_(coreCanon, kw) && kw.length > bestLen) {
        bestMatch = item;
        bestLen = kw.length;
      }
    }
  }
  return bestMatch;
}

/**
 * 単一または複数の在庫ステータスを更新
 * @param {Array<{ingredientId?: string, name?: string, status: string}>} updates
 * @param {string=} overrideUpdatedAt 任意で更新日時を指定（ToDo完了時刻の引き継ぎ等）
 */
function bulkSetStockStatus_(updates, overrideUpdatedAt) {
  if (!Array.isArray(updates) || updates.length === 0) {
    return { updated: [], skipped: [] };
  }

  const lock = LockService.getScriptLock();
  let hasLock = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (lock.tryLock(2500)) {
      hasLock = true;
      break;
    }
    Utilities.sleep(300);
  }
  if (!hasLock) {
    throw new Error('別の更新処理が実行中です。数秒後にもう一度お試しください。');
  }
  try {
    const ss = getOrCreateSpreadsheet_();
    let masterSheet = ss.getSheetByName(SHEET_NAMES.MASTER);
    let invSheet = ss.getSheetByName(SHEET_NAMES.INVENTORY);
    if (!masterSheet || !invSheet || masterSheet.getLastRow() === 0 || invSheet.getLastRow() === 0) {
      ensureMasterAndInventoryInitialized_(ss);
      masterSheet = ss.getSheetByName(SHEET_NAMES.MASTER);
      invSheet = ss.getSheetByName(SHEET_NAMES.INVENTORY);
    }
    const mLast = masterSheet.getLastRow();
    const masterItems = [];
    const byId = {};
    if (mLast >= 2) {
      const mValues = masterSheet.getRange(2, 1, mLast - 1, 4).getValues();
      for (let i = 0; i < mValues.length; i++) {
        const id = String(mValues[i][0] || '').trim();
        const name = String(mValues[i][1] || '').trim();
        if (!id || !name) continue;
        const category = String(mValues[i][2] || 'その他').trim();
        const aliasesRaw = String(mValues[i][3] || '').trim();
        const aliases = aliasesRaw
          ? aliasesRaw.split(',').map(function (s) { return s.trim(); }).filter(Boolean)
          : [];
        const obj = {
          id: id,
          name: name,
          category: category,
          aliases: aliases,
          keywords: [name].concat(aliases),
          isPerishable: PERISHABLE_CATEGORIES.indexOf(category) !== -1
        };
        masterItems.push(obj);
        byId[id] = obj;
      }
    }

    const iLast = invSheet.getLastRow();
    const invRows = iLast >= 2 ? invSheet.getRange(2, 1, iLast - 1, 3).getValues() : [];
    const rowIdxById = {};
    for (let i = 0; i < invRows.length; i++) {
      const rid = String(invRows[i][0] || '').trim();
      if (rid) rowIdxById[rid] = i;
    }

    const now = overrideUpdatedAt || nowIso_();
    const updated = [];
    const skipped = [];
    let dirty = false;

    updates.forEach(function (u) {
      if (!u) return;
      let target = null;
      if (u.ingredientId && byId[String(u.ingredientId).trim()]) {
        target = byId[String(u.ingredientId).trim()];
      } else if (u.name) {
        target = matchIngredientByText_(u.name, masterItems);
      }

      if (!target) {
        skipped.push({ input: u.ingredientId || u.name || '', reason: 'not_in_master' });
        return;
      }

      const rawStatus = String(u.status || '').trim();
      const nextStatus = (rawStatus === STOCK_STATUS.IN_STOCK || rawStatus === 'in' || u.inStock === true)
        ? STOCK_STATUS.IN_STOCK
        : STOCK_STATUS.OUT_OF_STOCK;

      const updatedAt = u.updatedAt || now;
      const idx = rowIdxById[target.id];
      let prevStatus = STOCK_STATUS.OUT_OF_STOCK;

      if (idx !== undefined) {
        prevStatus = String(invRows[idx][1] || STOCK_STATUS.OUT_OF_STOCK).trim();
        invRows[idx][1] = nextStatus;
        invRows[idx][2] = updatedAt;
      } else {
        rowIdxById[target.id] = invRows.length;
        invRows.push([target.id, nextStatus, updatedAt]);
      }
      dirty = true;

      updated.push({
        ingredientId: target.id,
        name: target.name,
        category: target.category,
        prevStatus: prevStatus,
        status: nextStatus,
        inStock: nextStatus === STOCK_STATUS.IN_STOCK,
        updatedAt: updatedAt
      });
    });

    if (dirty && invRows.length > 0) {
      invSheet.getRange(2, 1, invRows.length, 3).setValues(invRows);
    }

    return { updated: updated, skipped: skipped };
  } finally {
    if (hasLock) lock.releaseLock();
  }
}

/**
 * レシピ拡張シート（お気に入り・★評価・編集上書き・アプリ新規登録レシピを2人で共有保存）
 * ※既存の「レシピ集」Googleドライブフォルダには一切書き込まない安全設計
 */
function ensureRecipeExtSheet_(ss) {
  const spreadsheet = ss || getOrCreateSpreadsheet_();
  let sheet = spreadsheet.getSheetByName(SHEET_NAMES.RECIPE_EXT);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(SHEET_NAMES.RECIPE_EXT);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['レシピID', '種別', 'データJSON', '最終更新日時']);
    sheet.getRange(1, 1, 1, 4).setFontWeight('bold').setBackground('#FEF3C7');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function getRecipeExtensions_() {
  const ss = getOrCreateSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_NAMES.RECIPE_EXT);
  if (!sheet || sheet.getLastRow() <= 1) {
    return { overrides: {}, customRecipes: [] };
  }
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).getValues();
  const overrides = {};
  const customRecipes = [];
  values.forEach(function (row) {
    const id = String(row[0] || '').trim();
    const kind = String(row[1] || '').trim();
    const raw = String(row[2] || '').trim();
    if (!id || !raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (kind === 'custom') {
        parsed.id = parsed.id || id;
        customRecipes.push(parsed);
      } else {
        overrides[id] = parsed;
      }
    } catch (err) {
      // ignore broken json row
    }
  });
  return { overrides: overrides, customRecipes: customRecipes };
}

function upsertRecipeExtension_(recipeId, kind, dataObj) {
  const id = String(recipeId || '').trim();
  if (!id) throw new Error('recipeId が必要です。');
  const k = (kind === 'custom') ? 'custom' : 'override';
  const payloadJson = JSON.stringify(dataObj || {});
  const now = nowIso_();

  const lock = LockService.getScriptLock();
  const hasLock = lock.tryLock(5000);
  try {
    const ss = getOrCreateSpreadsheet_();
    const sheet = ensureRecipeExtSheet_(ss);
    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < ids.length; i++) {
        if (String(ids[i][0] || '').trim() === id) {
          sheet.getRange(i + 2, 1, 1, 4).setValues([[id, k, payloadJson, now]]);
          return { recipeId: id, kind: k, updatedAt: now };
        }
      }
    }
    sheet.appendRow([id, k, payloadJson, now]);
    return { recipeId: id, kind: k, updatedAt: now };
  } finally {
    if (hasLock) lock.releaseLock();
  }
}

// ============================================================
// 料理記録（作る予定・過去に作った料理一覧／夫婦共有）
// ============================================================

function formatMealDateCell_(val) {
  if (!val) return '';
  if (val instanceof Date && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, Session.getScriptTimeZone() || 'Asia/Tokyo', 'yyyy-MM-dd');
  }
  const s = String(val || '').trim();
  const m = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (m) {
    return m[1] + '-' + ('0' + Number(m[2])).slice(-2) + '-' + ('0' + Number(m[3])).slice(-2);
  }
  return s;
}

function ensureMealLogsSheet_(ss) {
  const spreadsheet = ss || getOrCreateSpreadsheet_();
  let sheet = spreadsheet.getSheetByName(SHEET_NAMES.MEAL_LOGS);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(SHEET_NAMES.MEAL_LOGS);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['記録ID', '日付', '区分', '料理名', 'レシピID', '状態', 'メモ', '更新日時']);
    sheet.getRange(1, 1, 1, 8).setFontWeight('bold').setBackground('#ECFDF5');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function listMealLogs_() {
  const ss = getOrCreateSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_NAMES.MEAL_LOGS);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 8).getValues();
  const out = [];
  values.forEach(function (row) {
    const id = String(row[0] || '').trim();
    const title = String(row[3] || '').trim();
    if (!id || !title) return;
    const rawStatus = String(row[5] || '').trim();
    out.push({
      id: id,
      date: formatMealDateCell_(row[1]),
      mealSlot: String(row[2] || '').trim(),
      title: title,
      recipeId: String(row[4] || '').trim(),
      status: rawStatus === 'planned' ? 'planned' : 'cooked',
      memo: String(row[6] || '').trim(),
      updatedAt: String(row[7] || '').trim()
    });
  });
  out.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
  return out;
}

function upsertMealLog_(entry) {
  const e = entry || {};
  const title = String(e.title || '').trim();
  if (!title) throw new Error('料理名を入力してください。');
  const now = nowIso_();
  const id = String(e.id || '').trim() || ('meal_' + Date.now() + '_' + Math.floor(Math.random() * 10000));
  const date = formatMealDateCell_(e.date) || Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Tokyo', 'yyyy-MM-dd');
  const mealSlot = String(e.mealSlot || '').trim();
  const recipeId = String(e.recipeId || '').trim();
  const status = String(e.status || '').trim() === 'planned' ? 'planned' : 'cooked';
  const memo = String(e.memo || '').trim();
  const rowVals = [id, date, mealSlot, title, recipeId, status, memo, now];

  const lock = LockService.getScriptLock();
  const hasLock = lock.tryLock(5000);
  try {
    const ss = getOrCreateSpreadsheet_();
    const sheet = ensureMealLogsSheet_(ss);
    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < ids.length; i++) {
        if (String(ids[i][0] || '').trim() === id) {
          sheet.getRange(i + 2, 1, 1, 8).setValues([rowVals]);
          return { id: id, date: date, mealSlot: mealSlot, title: title, recipeId: recipeId, status: status, memo: memo, updatedAt: now };
        }
      }
    }
    sheet.appendRow(rowVals);
    return { id: id, date: date, mealSlot: mealSlot, title: title, recipeId: recipeId, status: status, memo: memo, updatedAt: now };
  } finally {
    if (hasLock) lock.releaseLock();
  }
}

function toggleMealLogStatus_(id, nextStatus) {
  const targetId = String(id || '').trim();
  if (!targetId) throw new Error('記録IDが必要です。');
  const st = String(nextStatus || '').trim() === 'planned' ? 'planned' : 'cooked';
  const now = nowIso_();

  const lock = LockService.getScriptLock();
  const hasLock = lock.tryLock(5000);
  try {
    const ss = getOrCreateSpreadsheet_();
    const sheet = ensureMealLogsSheet_(ss);
    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const vals = sheet.getRange(2, 1, lastRow - 1, 8).getValues();
      for (let i = 0; i < vals.length; i++) {
        if (String(vals[i][0] || '').trim() === targetId) {
          sheet.getRange(i + 2, 6, 1, 1).setValue(st);
          sheet.getRange(i + 2, 8, 1, 1).setValue(now);
          return { id: targetId, status: st, updatedAt: now };
        }
      }
    }
    throw new Error('対象の料理記録が見つかりませんでした。');
  } finally {
    if (hasLock) lock.releaseLock();
  }
}

function deleteMealLog_(id) {
  const targetId = String(id || '').trim();
  if (!targetId) throw new Error('記録IDが必要です。');
  const lock = LockService.getScriptLock();
  const hasLock = lock.tryLock(5000);
  try {
    const ss = getOrCreateSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_NAMES.MEAL_LOGS);
    if (!sheet || sheet.getLastRow() <= 1) return { deleted: false, id: targetId };
    const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
    for (let i = ids.length - 1; i >= 0; i--) {
      if (String(ids[i][0] || '').trim() === targetId) {
        sheet.deleteRow(i + 2);
        return { deleted: true, id: targetId };
      }
    }
    return { deleted: false, id: targetId };
  } finally {
    if (hasLock) lock.releaseLock();
  }
}


/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ（テスト版）
 * ファイル: TasksService.gs
 * 役割: Google ToDoリスト（Tasks API v1）との双方向同期
 */

/**
 * ペアカレと同じデフォルトToDoリスト（@default）をメイン取得（なければ買い物リスト）
 */
function getOrCreateTaskList_() {
  try {
    const defList = Tasks.Tasklists.get('@default');
    if (defList && defList.id) {
      return defList;
    }
  } catch (err) {
    Logger.log('@default 取得フォールバック: ' + err.message);
  }

  const props = PropertiesService.getScriptProperties();
  const cfg = getConfig_();
  if (cfg.taskListId) {
    try {
      const existing = Tasks.Tasklists.get(cfg.taskListId);
      if (existing && existing.id) return existing;
    } catch (err) {}
  }

  const resp = Tasks.Tasklists.list({ maxResults: 100 });
  const lists = (resp && resp.items) ? resp.items : [];
  for (let i = 0; i < lists.length; i++) {
    if (String(lists[i].title || '').trim() === cfg.taskListTitle) {
      props.setProperty(PROP_KEYS.TASK_LIST_ID, lists[i].id);
      return lists[i];
    }
  }

  const created = Tasks.Tasklists.insert({ title: cfg.taskListTitle });
  props.setProperty(PROP_KEYS.TASK_LIST_ID, created.id);
  return created;
}

let _reqTargetTaskListsCache = null;

/**
 * ペアカレと完全同期するため、@default と 買い物リスト の両方を走査対象にする（CacheService 5分キャッシュ付き）
 */
function getTargetTaskLists_() {
  if (_reqTargetTaskListsCache) return _reqTargetTaskListsCache;
  const cache = CacheService.getScriptCache();
  const cacheKey = 'ashiato_target_task_lists_v1';
  try {
    const cachedRaw = cache.get(cacheKey);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        _reqTargetTaskListsCache = parsed;
        return parsed;
      }
    }
  } catch (ignore) {}

  const result = [];
  const seen = {};
  const addList = function (l) {
    if (l && l.id && !seen[l.id]) {
      seen[l.id] = true;
      result.push({ id: l.id, title: String(l.title || '') });
    }
  };

  addList(getOrCreateTaskList_());

  const cfg = getConfig_();
  if (cfg.taskListId && !seen[cfg.taskListId]) {
    try {
      addList(Tasks.Tasklists.get(cfg.taskListId));
    } catch (err) {}
  }
  try {
    const resp = Tasks.Tasklists.list({ maxResults: 100 });
    const all = (resp && resp.items) ? resp.items : [];
    for (let i = 0; i < all.length; i++) {
      if (String(all[i].title || '').trim() === cfg.taskListTitle) {
        addList(all[i]);
      }
    }
  } catch (err) {}
  _reqTargetTaskListsCache = result;
  try {
    if (result.length > 0) cache.put(cacheKey, JSON.stringify(result), 300);
  } catch (ignore) {}
  return result;
}

const PAIRCAL_SHOPPING_TAG = '[PAIRCAL_SHOPPING:1]';

// レシピアプリ側で除外する日用品・非食品・個人用事ワード（ペアカレ側には残したままレシピ帳だけスッキリ表示）
const NON_FOOD_TASK_RE = /トイレットペーパー|ティッシュ|キッチンペーパー|ペーパータオル|ウェットティッシュ|おしりふき|除菌シート|洗剤|柔軟剤|漂白剤|ハイター|オキシクリーン|カビキラー|マジックリン|クイックル|フローリングシート|コロコロ|スポンジ|たわし|ブラシ|ゴミ袋|ごみ袋|水切りネット|排水口ネット|ラップ|サランラップ|クレラップ|アルミホイル|クッキングシート|ジップロック|フリーザーバッグ|アイラップ|ポリ袋|ビニール袋|レジ袋|割り箸|紙コップ|紙皿|爪楊枝|シャンプー|リンス|コンディショナー|トリートメント|ボディソープ|石鹸|ハンドソープ|洗顔|クレンジング|化粧水|乳液|美容液|クリーム|リップ|日焼け止め|制汗剤|入浴剤|歯磨き粉|歯みがき粉|歯ブラシ|フロス|マウスウォッシュ|綿棒|コットン|カミソリ|生理用品|ナプキン|オムツ|おむつ|マスク|絆創膏|バンドエイド|消毒液|湿布|目薬|風邪薬|頭痛薬|胃薬|薬|消臭剤|芳香剤|ファブリーズ|リセッシュ|防虫剤|除湿剤|虫除け|殺虫剤|カイロ|電池|乾電池|電球|ケーブル|猫砂|キャットフード|ドッグフード|ペット|コピー用紙|ノート|ボールペン|ペン|テープ|接着剤|封筒|切手|面接|面談|会議|打合せ|打ち合わせ|提出|申請|手続き|振込|振り込み|支払|引き落とし|予約|電話|連絡|メール|返信|掃除|片付け|洗濯|ゴミ出し|ごみ出し|病院|歯医者|美容院|役所|銀行|郵便局|車検|更新|解約|申込/;

/**
 * タスクがレシピアプリの買い物リストに表示・同期すべき食材・調味料関連かを判定する
 * ・@default（マイタスク）の一般個人タスクは完全除外
 * ・マスタ未一致の日用品・用事タスクも除外（未登録の食材は通す）
 */
function isRecipeRelevantTask_(rawTitle, rawNotes, matchedMaster, isDedicatedShoppingList) {
  if (matchedMaster) return true;
  const title = String(rawTitle || '').trim();
  const notes = String(rawNotes || '').trim();
  const hasShoppingMarker =
    notes.indexOf('[PAIRCAL_SHOPPING:') !== -1 ||
    /^(?:🛒|🛍️?)/.test(title) ||
    notes.indexOf('冷蔵庫') !== -1 ||
    notes.indexOf('レシピ') !== -1;

  // マイタスク（@default）由来のタスクは、買い物マーカーが一切なければ個人タスクとして完全除外
  if (!isDedicatedShoppingList && !hasShoppingMarker) {
    return false;
  }

  // 日用品・非食品・用事ワードに該当するものはレシピ帳には表示しない（ペアカレ側には残る）
  const clean = stripTaskActionSuffix_(title);
  if (clean && NON_FOOD_TASK_RE.test(clean)) {
    return false;
  }
  return true;
}

/**
 * 照合用にタスクタイトル先頭の買い物絵文字(🛒)や末尾の「買う」などを除去する
 */
function stripTaskActionSuffix_(rawTitle) {
  return String(rawTitle || '')
    .trim()
    .replace(/^(?:🛒|🛍️?|✅|☑️)[\s\u3000]*/g, '')
    .replace(/[\s　]*(?:を)?(?:買う|かう|購入|買ってきて|買った|かった|購入済み)$/i, '')
    .trim();
}

/**
 * ペアカレ同期用のタスクタイトル（スッキリ品目名のみ。ペアカレはメモの[PAIRCAL_SHOPPING:1]で認識）
 */
function formatShoppingTaskTitle_(rawTitle) {
  const base = stripTaskActionSuffix_(rawTitle);
  return base || String(rawTitle || '').trim();
}

/**
 * ペアカレ認識タグ（[PAIRCAL_SHOPPING:1]）をメモに付与する
 */
function buildShoppingTaskNotes_(rawNotes) {
  const n = String(rawNotes || '').trim();
  if (n.indexOf(PAIRCAL_SHOPPING_TAG) !== -1) return n;
  return n ? (n + '\n' + PAIRCAL_SHOPPING_TAG) : PAIRCAL_SHOPPING_TAG;
}

/**
 * ToDoタスク一覧を取得し、定番食材マスタと照合した情報を付与して返す
 * ※ペアカレ（@default）と「買い物リスト」の両方を統合取得し、タスク消失を防ぐ
 */
function listTasks_(includeCompleted, masterItems, options) {
  const targetLists = getTargetTaskLists_();
  const primaryList = targetLists[0] || getOrCreateTaskList_();
  const masters = masterItems || getMasterItems_();
  const opts = options || {};
  const completedCutoffMs = (includeCompleted && !opts.allCompleted)
    ? (Date.now() - 7 * 24 * 60 * 60 * 1000)
    : 0;

  const rawItems = [];
  const seenTaskIds = {};

  targetLists.forEach(function (tl) {
    const tlTitle = String(tl.title || '').trim();
    const isDedicatedShoppingList = tlTitle === getConfig_().taskListTitle || /買い物|買う|ショッピング/i.test(tlTitle);
    let pageToken = null;
    for (let page = 0; page < 5; page++) {
      const reqOpts = {
        showCompleted: Boolean(includeCompleted),
        showHidden: Boolean(includeCompleted),
        maxResults: 100
      };
      // ※completedMin を API へ渡すと未完了タスクが落ちるケースがあるためJS側でフィルタする
      if (pageToken) reqOpts.pageToken = pageToken;
      try {
        const resp = Tasks.Tasks.list(tl.id, reqOpts);
        if (resp && Array.isArray(resp.items)) {
          resp.items.forEach(function (it) {
            if (!it || !it.id || !it.title || it.deleted || seenTaskIds[it.id]) return;
            if (it.status === 'completed' && completedCutoffMs) {
              const compMs = it.completed ? Date.parse(it.completed) : 0;
              if (compMs && compMs < completedCutoffMs) return;
            }
            seenTaskIds[it.id] = true;
            it._listId = tl.id;
            it._isDedicatedShoppingList = isDedicatedShoppingList;
            rawItems.push(it);
          });
        }
        pageToken = (resp && resp.nextPageToken) ? resp.nextPageToken : null;
        if (!pageToken) break;
      } catch (err) {
        Logger.log('タスク取得スキップ (' + tl.id + '): ' + err.message);
        break;
      }
    }
  });

  const items = [];
  rawItems.forEach(function (t) {
    const cleanTitle = stripTaskActionSuffix_(t.title);
    const matched = matchIngredientByText_(cleanTitle, masters) || matchIngredientByText_(t.title, masters);
    if (!opts.includeAllRawTasks && !isRecipeRelevantTask_(t.title, t.notes, matched, Boolean(t._isDedicatedShoppingList))) {
      return;
    }
    items.push({
      id: t.id,
      listId: t._listId || primaryList.id,
      title: String(t.title || '').trim(),
      notes: String(t.notes || '').trim(),
      status: t.status || 'needsAction',
      completed: t.status === 'completed',
      completedAt: t.completed || '',
      updatedAt: t.updated || '',
      ingredientId: matched ? matched.id : null,
      standardName: matched ? matched.name : null,
      category: matched ? matched.category : null
    });
  });

  return {
    taskListId: primaryList.id,
    taskListTitle: primaryList.title || '買い物リスト',
    items: items
  };
}

/**
 * 重複チェック付きでToDoリストへ買い物項目を追加（「〇〇買う」＋ペアカレ認識タグ付き）
 */
function addTaskIfNotExists_(title, notes) {
  const cleanInput = stripTaskActionSuffix_(title);
  if (!cleanInput) {
    throw new Error('追加する商品名が空です。');
  }

  const masters = getMasterItems_();
  const matchedInput = matchIngredientByText_(cleanInput, masters);
  const taskData = listTasks_(false, masters);
  const normInput = normalizeText_(cleanInput);

  for (let i = 0; i < taskData.items.length; i++) {
    const existing = taskData.items[i];
    const sameId = matchedInput && existing.ingredientId && matchedInput.id === existing.ingredientId;
    const sameTitle = normalizeText_(stripTaskActionSuffix_(existing.title)) === normInput;
    if (sameId || sameTitle) {
      return {
        added: false,
        duplicate: true,
        task: existing,
        taskListTitle: taskData.taskListTitle
      };
    }
  }

  const finalTitle = formatShoppingTaskTitle_(matchedInput ? matchedInput.name : cleanInput);
  const finalNotes = buildShoppingTaskNotes_(notes);

  const inserted = Tasks.Tasks.insert(
    {
      title: finalTitle,
      notes: finalNotes
    },
    taskData.taskListId
  );

  return {
    added: true,
    duplicate: false,
    taskListTitle: taskData.taskListTitle,
    task: {
      id: inserted.id,
      title: inserted.title,
      notes: inserted.notes || '',
      status: inserted.status || 'needsAction',
      completed: false,
      ingredientId: matchedInput ? matchedInput.id : null,
      standardName: matchedInput ? matchedInput.name : null,
      category: matchedInput ? matchedInput.category : null
    }
  };
}

/**
 * タスクを削除する（「もう買わない」操作用）
 */
function deleteTask_(taskId, listId) {
  if (!taskId) throw new Error('taskId が必要です。');
  const lists = listId ? [{ id: listId }] : getTargetTaskLists_();
  for (let i = 0; i < lists.length; i++) {
    try {
      Tasks.Tasks.remove(lists[i].id, taskId);
      return { deleted: true, taskId: taskId, listId: lists[i].id };
    } catch (err) {
      // 次のリストを試す
    }
  }
  throw new Error('指定タスクが見つかりませんでした: ' + taskId);
}

/**
 * 複数食材を重複チェック付きでToDoリストへ一括追加（マスタ＆ToDo取得を1回に集約して高速化）
 */
function addMultipleTasksIfNotExists_(titles, notes) {
  const results = [];
  if (!Array.isArray(titles) || titles.length === 0) return results;

  const masters = getMasterItems_();
  const taskData = listTasks_(false, masters);
  const existingItems = taskData.items.slice();
  const finalNotes = buildShoppingTaskNotes_(notes || '');

  titles.forEach(function (t) {
    const rawName = String(t || '').trim();
    const cleanInput = stripTaskActionSuffix_(rawName);
    if (!cleanInput) return;

    const matchedInput = matchIngredientByText_(cleanInput, masters);
    const normInput = normalizeText_(cleanInput);

    for (let i = 0; i < existingItems.length; i++) {
      const existing = existingItems[i];
      const sameId = matchedInput && existing.ingredientId && matchedInput.id === existing.ingredientId;
      const sameTitle = normalizeText_(stripTaskActionSuffix_(existing.title)) === normInput;
      if (sameId || sameTitle) {
        results.push({
          added: false,
          duplicate: true,
          task: existing,
          taskListTitle: taskData.taskListTitle
        });
        return;
      }
    }

    const finalTitle = formatShoppingTaskTitle_(matchedInput ? matchedInput.name : cleanInput);
    const inserted = Tasks.Tasks.insert(
      {
        title: finalTitle,
        notes: finalNotes
      },
      taskData.taskListId
    );
    const newTaskObj = {
      id: inserted.id,
      title: inserted.title,
      notes: inserted.notes || '',
      status: inserted.status || 'needsAction',
      completed: false,
      ingredientId: matchedInput ? matchedInput.id : null,
      standardName: matchedInput ? matchedInput.name : null,
      category: matchedInput ? matchedInput.category : null
    };
    existingItems.push(newTaskObj);
    results.push({
      added: true,
      duplicate: false,
      taskListTitle: taskData.taskListTitle,
      task: newTaskObj
    });
  });

  return results;
}

/**
 * 指定タスクを完了にし、定番食材なら冷蔵庫在庫を自動で「あり」にする
 */
function completeTaskAndSyncStock_(taskId, fallbackTitle, listId) {
  const lists = listId ? [{ id: listId }] : getTargetTaskLists_();
  let title = String(fallbackTitle || '').trim();
  let completedAt = nowIso_();

  if (taskId) {
    for (let i = 0; i < lists.length; i++) {
      try {
        const current = Tasks.Tasks.get(lists[i].id, taskId);
        title = String((current && current.title) || title).trim();
        const patched = Tasks.Tasks.patch(
          { status: 'completed', completed: completedAt },
          lists[i].id,
          taskId
        );
        completedAt = (patched && patched.completed) ? patched.completed : completedAt;
        break;
      } catch (err) {
        // 次のリストを試す
      }
    }
  }

  const cleanTitle = stripTaskActionSuffix_(title);
  const matched = matchIngredientByText_(cleanTitle) || matchIngredientByText_(title);
  let stockResult = null;
  let autoCreatedItem = null;
  if (matched) {
    stockResult = bulkSetStockStatus_(
      [{ ingredientId: matched.id, status: STOCK_STATUS.IN_STOCK, updatedAt: completedAt }],
      completedAt
    );
  } else if (cleanTitle && !NON_FOOD_TASK_RE.test(cleanTitle)) {
    const displayName = cleanDisplayFoodName_(cleanTitle);
    const addedRes = addMasterItem_(displayName, normalizeMasterCategory_('', displayName), '', true);
    if (addedRes && addedRes.item) {
      autoCreatedItem = addedRes.item;
      stockResult = { updated: [addedRes.item] };
    }
  }

  return {
    taskId: taskId || null,
    title: title,
    completed: true,
    completedAt: completedAt,
    matchedIngredient: matched
      ? { id: matched.id, name: matched.name, category: matched.category }
      : (autoCreatedItem ? { id: autoCreatedItem.id, name: autoCreatedItem.name, category: autoCreatedItem.category, autoCreated: true } : null),
    stockUpdated: stockResult ? stockResult.updated : []
  };
}

/**
 * ペアカレ／統合アプリ側で買い物タスクを完了した際に、冷蔵庫在庫へ即時反映する
 * ・マスタ一致 → 在庫「あり」
 * ・マスタ未登録かつ日用品ではない食品・調味料 → 正しい9カテゴリで自動マスタ登録＋在庫「あり」
 * ・Google Tasks上の同一タスクがあればあわせて完了
 */
function syncShoppingTaskCompleted_(rawTitle, taskId, listId) {
  const cleanTitle = stripTaskActionSuffix_(rawTitle);
  if (!cleanTitle) {
    return { synced: false, skippedReason: 'empty_title' };
  }
  if (NON_FOOD_TASK_RE.test(cleanTitle)) {
    return { synced: false, skippedReason: 'non_food', title: cleanTitle };
  }

  const now = nowIso_();
  const masters = getMasterItems_();
  const matched = matchIngredientByText_(cleanTitle, masters) || matchIngredientByText_(rawTitle, masters);
  let targetItem = null;
  let autoCreated = false;

  if (matched) {
    bulkSetStockStatus_([{ ingredientId: matched.id, status: STOCK_STATUS.IN_STOCK, updatedAt: now }], now);
    targetItem = { id: matched.id, name: matched.name, category: matched.category };
  } else {
    const displayName = cleanDisplayFoodName_(cleanTitle);
    const inferredCat = normalizeMasterCategory_('', displayName);
    const addedRes = addMasterItem_(displayName, inferredCat, '', true);
    if (addedRes && addedRes.item) {
      targetItem = { id: addedRes.item.id, name: addedRes.item.name, category: addedRes.item.category };
      autoCreated = Boolean(addedRes.added);
    }
  }

  // Google Tasks側にも未完了の同一タスクがあれば完了させる（失敗しても在庫反映は成功扱い）
  let taskCompleted = false;
  try {
    if (taskId) {
      const lists = listId ? [{ id: listId }].concat(getTargetTaskLists_()) : getTargetTaskLists_();
      for (let i = 0; i < lists.length; i++) {
        try {
          Tasks.Tasks.patch({ status: 'completed', completed: now }, lists[i].id, taskId);
          taskCompleted = true;
          break;
        } catch (err) {}
      }
    }
    if (!taskCompleted && targetItem) {
      const compRes = completeMatchingTasks_([targetItem.id], [targetItem.name, cleanTitle]);
      taskCompleted = Array.isArray(compRes) && compRes.length > 0;
    }
  } catch (ignore) {}

  return {
    synced: Boolean(targetItem),
    autoCreated: autoCreated,
    taskCompleted: taskCompleted,
    item: targetItem
  };
}

/**
 * 複数タスクを1回のAPI呼び出しで一括完了＋冷蔵庫「あり」一括反映（連続チェック高速化＆取りこぼし防止）
 */
function bulkCompleteTasksAndSyncStock_(items) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) {
    return { completedCount: 0, stockUpdated: [] };
  }
  const targetLists = getTargetTaskLists_();
  const masters = getMasterItems_();
  const now = nowIso_();
  const stockUpdates = [];
  const completedIds = [];

  list.forEach(function (entry) {
    const taskId = String((entry && entry.taskId) || '').trim();
    const entryListId = String((entry && entry.listId) || '').trim();
    let title = String((entry && entry.title) || '').trim();
    if (taskId) {
      const tryLists = entryListId ? [{ id: entryListId }].concat(targetLists) : targetLists;
      for (let i = 0; i < tryLists.length; i++) {
        try {
          const patched = Tasks.Tasks.patch(
            { status: 'completed', completed: now },
            tryLists[i].id,
            taskId
          );
          if (!title && patched && patched.title) title = patched.title;
          completedIds.push(taskId);
          break;
        } catch (err) {
          // 次のリストを試す
        }
      }
    }
    if (title) {
      const cleanT = stripTaskActionSuffix_(title);
      const matched = matchIngredientByText_(cleanT, masters) || matchIngredientByText_(title, masters);
      if (matched) {
        stockUpdates.push({
          ingredientId: matched.id,
          status: STOCK_STATUS.IN_STOCK,
          updatedAt: now
        });
      } else if (cleanT && !NON_FOOD_TASK_RE.test(cleanT)) {
        const displayName = cleanDisplayFoodName_(cleanT);
        const addedRes = addMasterItem_(displayName, normalizeMasterCategory_('', displayName), '', true);
        if (addedRes && addedRes.item && !addedRes.added) {
          stockUpdates.push({
            ingredientId: addedRes.item.id,
            status: STOCK_STATUS.IN_STOCK,
            updatedAt: now
          });
        }
      }
    }
  });

  const stockResult = stockUpdates.length > 0 ? bulkSetStockStatus_(stockUpdates, now) : { updated: [] };
  return {
    completedCount: completedIds.length,
    completedIds: completedIds,
    stockUpdated: stockResult.updated
  };
}

/**
 * 完了済みタスクを未完了に戻す（誤タップ取り消し用）
 */
function reopenTask_(taskId, listId) {
  if (!taskId) throw new Error('taskId が必要です。');
  const lists = listId ? [{ id: listId }] : getTargetTaskLists_();
  for (let i = 0; i < lists.length; i++) {
    try {
      const patched = Tasks.Tasks.patch(
        { status: 'needsAction', completed: null },
        lists[i].id,
        taskId
      );
      return {
        taskId: patched.id,
        listId: lists[i].id,
        title: patched.title,
        completed: false,
        status: patched.status
      };
    } catch (err) {}
  }
  throw new Error('指定タスクが見つかりませんでした: ' + taskId);
}

/**
 * 完了済みToDoタスクを走査し、冷蔵庫在庫を自動で「あり」へ同期する
 *
 * 【機能】
 * 1. マスタ一致タスク → 在庫「あり」更新（買い足し時も最終更新日時を最新化）
 * 2. マスタ未一致タスク → GEMINI_API_KEY がある場合、まとめて1回AI判定し
 *    ・日用品/総菜/菓子/飲料は自動除外
 *    ・食材/調味料は自動マスタ作成（または既存マスタへ表記ゆれ学習）＋在庫「あり」登録
 */
function syncCompletedTasksToInventory_(force) {
  const props = PropertiesService.getScriptProperties();
  const cfg = getConfig_();
  const lastSyncMs = cfg.lastTaskSyncAt ? Date.parse(cfg.lastTaskSyncAt) : 0;

  // 45秒クールダウン：夫婦の同時起動やタブ連続更新によるTasks全走査・Gemini二重消費を防止
  if (!force && lastSyncMs && (Date.now() - lastSyncMs) < 45 * 1000) {
    return {
      syncedAt: cfg.lastTaskSyncAt,
      previousSyncAt: cfg.lastTaskSyncAt,
      taskListTitle: cfg.taskListTitle || '買い物リスト',
      updatedCount: 0,
      autoCreated: [],
      updated: [],
      _taskData: null
    };
  }

  const masters = getMasterItems_();
  const invMap = getInventoryMap_();
  const threeDaysAgoMs = Date.now() - 3 * 24 * 60 * 60 * 1000;
  const completedMinMs = (lastSyncMs && lastSyncMs > threeDaysAgoMs)
    ? Math.max(threeDaysAgoMs, lastSyncMs - 60 * 1000)
    : threeDaysAgoMs;
  const taskData = listTasks_(true, masters, {
    completedMinIso: new Date(completedMinMs).toISOString()
  });

  const syncStartedAt = nowIso_();
  const updatesById = {};
  const unknownCompleted = [];

  taskData.items.forEach(function (t) {
    if (!t.completed) return;
    const completedMs = t.completedAt ? Date.parse(t.completedAt) : 0;
    const updatedMs = t.updatedAt ? Date.parse(t.updatedAt) : 0;
    if (!completedMs || isNaN(completedMs)) return;

    // ペアカレ等の遅延同期では completed が過去時刻・updated が同期時刻になるため、
    // 両方の新しい方（effectiveMs）で前回同期以降の更新かを判定して取りこぼしを防止する
    const effectiveMs = (updatedMs && !isNaN(updatedMs)) ? Math.max(completedMs, updatedMs) : completedMs;
    if (lastSyncMs && effectiveMs <= lastSyncMs) return;

    if (t.ingredientId) {
      const inv = invMap[t.ingredientId];
      const invUpdatedMs = (inv && inv.updatedAt) ? Date.parse(inv.updatedAt) : 0;
      if (invUpdatedMs && completedMs <= invUpdatedMs) return;

      const prev = updatesById[t.ingredientId];
      if (!prev || completedMs > Date.parse(prev.updatedAt)) {
        updatesById[t.ingredientId] = {
          ingredientId: t.ingredientId,
          status: STOCK_STATUS.IN_STOCK,
          updatedAt: t.completedAt
        };
      }
    } else {
      const clean = stripTaskActionSuffix_(t.title);
      if (clean) {
        unknownCompleted.push({ cleanTitle: clean, completedAt: t.completedAt });
      }
    }
  });

  // マスタ未一致の完了タスクを AI でまとめて1回判定（自動マスタ育成＆表記ゆれ学習）
  const autoCreated = [];
  let aiClassificationFailed = false;
  if (unknownCompleted.length > 0 && hasGeminiApiKey_()) {
    try {
      const uniqueTitles = [];
      const completedAtByTitle = {};
      unknownCompleted.forEach(function (u) {
        if (!completedAtByTitle[u.cleanTitle]) {
          uniqueTitles.push(u.cleanTitle);
          completedAtByTitle[u.cleanTitle] = u.completedAt;
        }
      });

      const judged = classifyCompletedTasksWithGemini_(uniqueTitles, masters);
      const byId = {};
      masters.forEach(function (m) { byId[m.id] = m; });

      judged.forEach(function (res) {
        if (!res || !res.isFoodOrSeasoning) return;
        const ts = completedAtByTitle[res.rawTitle] || syncStartedAt;
        if (res.existingId && byId[res.existingId]) {
          // 既存マスタの表記ゆれとして学習＆在庫「あり」
          appendAliasIfNeeded_(res.existingId, res.rawTitle);
          updatesById[res.existingId] = {
            ingredientId: res.existingId,
            status: STOCK_STATUS.IN_STOCK,
            updatedAt: ts
          };
        } else if (res.standardName) {
          const alias = (normalizeText_(res.rawTitle) !== normalizeText_(res.standardName)) ? res.rawTitle : '';
          const addedRes = addMasterItem_(res.standardName, res.category || '野菜', alias, true);
          if (addedRes && addedRes.item) {
            autoCreated.push(addedRes.item.name);
            if (!addedRes.added) {
              updatesById[addedRes.item.id] = {
                ingredientId: addedRes.item.id,
                status: STOCK_STATUS.IN_STOCK,
                updatedAt: ts
              };
            }
          }
        }
      });
    } catch (err) {
      aiClassificationFailed = true;
      Logger.log('完了タスクAI判定スキップ: ' + err.message);
    }
  }

  const updates = Object.keys(updatesById).map(function (k) { return updatesById[k]; });
  const stockResult = updates.length > 0 ? bulkSetStockStatus_(updates) : { updated: [], skipped: [] };

  // AI判定が一時失敗した場合は LAST_TASK_SYNC_AT を進めず、次回同期で未登録食材の再判定を行えるようにする
  if (!aiClassificationFailed) {
    props.setProperty(PROP_KEYS.LAST_TASK_SYNC_AT, syncStartedAt);
  }

  return {
    syncedAt: syncStartedAt,
    previousSyncAt: cfg.lastTaskSyncAt || null,
    taskListTitle: taskData.taskListTitle,
    updatedCount: stockResult.updated.length + autoCreated.length,
    autoCreated: autoCreated,
    updated: stockResult.updated,
    _taskData: taskData
  };
}

/**
 * 購入された食材リストに一致する未完了ToDoタスクを自動で完了にする（レシート・音声購入用）
 */
function completeMatchingTasks_(ingredientIds, names) {
  const idSet = {};
  (ingredientIds || []).forEach(function (id) { if (id) idSet[id] = true; });
  const nameNormSet = {};
  (names || []).forEach(function (n) {
    const k = normalizeText_(stripTaskActionSuffix_(n));
    if (k) nameNormSet[k] = true;
  });

  const taskData = listTasks_(false);
  const completedTitles = [];
  const now = nowIso_();

  taskData.items.forEach(function (t) {
    if (t.completed) return;
    const hitById = t.ingredientId && idSet[t.ingredientId];
    const hitByName = nameNormSet[normalizeText_(stripTaskActionSuffix_(t.title))];
    if (hitById || hitByName) {
      try {
        Tasks.Tasks.patch({ status: 'completed', completed: now }, t.listId || taskData.taskListId, t.id);
        completedTitles.push(t.title);
      } catch (err) {
        Logger.log('タスク自動完了スキップ (' + t.title + '): ' + err.message);
      }
    }
  });
  return completedTitles;
}


/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ（テスト版）
 * ファイル: RecipeService.gs
 * 役割: 既存Googleドライブ「レシピ集」フォルダからの読み取り専用レシピ取得
 *       （Phase 2で在庫マッチング・ソート表示を本格連携）
 *
 * ※既存フォルダ・ファイルへの書き込み・変更は一切行いません。
 */

const RECIPE_CACHE_KEY = 'fridge_sync_recipes_v4';
const RECIPE_CACHE_TTL_SEC = 1800; // 30分キャッシュ（UTF-8日本語でも100KB上限を超えない26,000文字分割）
const RECIPE_CACHE_CHUNK_SIZE = 26000;
const RECIPE_CACHE_MAX_CHUNKS = 30;

function readChunkedRecipeCache_(cache) {
  try {
    const metaRaw = cache.get(RECIPE_CACHE_KEY + '_meta');
    if (metaRaw) {
      const meta = JSON.parse(metaRaw);
      const count = Number(meta && meta.chunks) || 0;
      if (count > 0 && count <= RECIPE_CACHE_MAX_CHUNKS) {
        const keys = [];
        for (let i = 0; i < count; i++) keys.push(RECIPE_CACHE_KEY + '_' + i);
        const partsMap = cache.getAll(keys);
        let joined = '';
        for (let i = 0; i < count; i++) {
          const part = partsMap[RECIPE_CACHE_KEY + '_' + i];
          if (!part) return null;
          joined += part;
        }
        const parsed = JSON.parse(joined);
        if (parsed && Array.isArray(parsed.recipes)) {
          parsed.cached = true;
          return parsed;
        }
      }
    }
  } catch (err) {
    Logger.log('レシピキャッシュ読込スキップ: ' + err.message);
  }
  return null;
}

function writeChunkedRecipeCache_(cache, payload) {
  try {
    const serialized = JSON.stringify(payload);
    const chunks = [];
    for (let offset = 0; offset < serialized.length; offset += RECIPE_CACHE_CHUNK_SIZE) {
      chunks.push(serialized.slice(offset, offset + RECIPE_CACHE_CHUNK_SIZE));
    }
    if (chunks.length === 0 || chunks.length > RECIPE_CACHE_MAX_CHUNKS) return;
    const putMap = {};
    putMap[RECIPE_CACHE_KEY + '_meta'] = JSON.stringify({ chunks: chunks.length });
    for (let i = 0; i < chunks.length; i++) {
      putMap[RECIPE_CACHE_KEY + '_' + i] = chunks[i];
    }
    cache.putAll(putMap, RECIPE_CACHE_TTL_SEC);
  } catch (err) {
    Logger.log('レシピキャッシュ保存スキップ: ' + err.message);
  }
}

function clearChunkedRecipeCache_(cache) {
  try {
    const keys = [RECIPE_CACHE_KEY, RECIPE_CACHE_KEY + '_meta'];
    for (let i = 0; i < RECIPE_CACHE_MAX_CHUNKS; i++) keys.push(RECIPE_CACHE_KEY + '_' + i);
    cache.removeAll(keys);
  } catch (ignore) {}
}

function writeRecipeIndexFile_(rootFolder, payload) {
  try {
    const jsonText = JSON.stringify(payload);
    const existing = findFileInFolder_(rootFolder, RECIPE_INDEX_FILENAME);
    if (existing) {
      existing.setContent(jsonText);
    } else {
      rootFolder.createFile(RECIPE_INDEX_FILENAME, jsonText, MimeType.PLAIN_TEXT);
    }
  } catch (err) {
    Logger.log('レシピ索引ファイル保存スキップ: ' + err.message);
  }
}

function readRecipeIndexFile_(rootFolder) {
  try {
    const idxFile = findFileInFolder_(rootFolder, RECIPE_INDEX_FILENAME);
    if (!idxFile) return null;
    const parsed = JSON.parse(idxFile.getBlob().getDataAsString('UTF-8'));
    if (parsed && Array.isArray(parsed.recipes)) {
      return parsed;
    }
  } catch (err) {
    Logger.log('レシピ索引ファイル読込スキップ: ' + err.message);
  }
  return null;
}

function findFirstImageInFolderSafe_(folder) {
  try {
    const files = folder.getFiles();
    let newest = null;
    while (files.hasNext()) {
      const f = files.next();
      if (f.isTrashed()) continue;
      const mime = String(f.getMimeType() || '');
      if (mime.indexOf('image/') === 0) {
        if (!newest || f.getLastUpdated().getTime() > newest.getLastUpdated().getTime()) {
          newest = f;
        }
      }
    }
    return newest;
  } catch (err) {
    return null;
  }
}

function getPhotoDataUrlById_(rawFileId) {
  const fileId = String(rawFileId || '').trim();
  if (!fileId) {
    throw new Error('画像IDが指定されていません。');
  }
  const file = DriveApp.getFileById(fileId);
  if (file.isTrashed()) {
    throw new Error('画像ファイルは削除されています。');
  }
  const blob = file.getBlob();
  const mime = blob.getContentType() || 'image/jpeg';
  const b64 = Utilities.base64Encode(blob.getBytes());
  return {
    status: 'ok',
    id: fileId,
    dataUrl: 'data:' + mime + ';base64,' + b64
  };
}

function getPhotosBatchByIds_(rawIdsCsv) {
  const ids = String(rawIdsCsv || '')
    .split(',')
    .map(function (s) { return s.trim(); })
    .filter(Boolean)
    .slice(0, 10);
  const photos = {};
  ids.forEach(function (fid) {
    try {
      const res = getPhotoDataUrlById_(fid);
      if (res && res.dataUrl) photos[fid] = res.dataUrl;
    } catch (err) {
      Logger.log('バッチ画像取得スキップ (' + fid + '): ' + err.message);
    }
  });
  return { status: 'ok', photos: photos };
}

function loadRecipesReadOnly_(forceRefresh) {
  const cfg = getConfig_();
  const cache = CacheService.getScriptCache();

  if (!forceRefresh) {
    const cached = readChunkedRecipeCache_(cache);
    if (cached) return cached;
  }

  let rootFolder;
  try {
    rootFolder = DriveApp.getFolderById(cfg.recipeFolderId);
    if (rootFolder.isTrashed()) {
      throw new Error('指定された「レシピ集」フォルダがゴミ箱に入っています。');
    }
  } catch (err) {
    return {
      folderId: cfg.recipeFolderId,
      folderName: '',
      warning: 'レシピ集フォルダを読み取れませんでした: ' + err.message,
      recipes: []
    };
  }

  // キャッシュ切れ時でも、索引ファイル (_recipes_index.json) があれば1ファイル読込（約0.4秒）で即返却！
  if (!forceRefresh) {
    const indexed = readRecipeIndexFile_(rootFolder);
    if (indexed) {
      indexed.folderId = rootFolder.getId();
      indexed.folderName = rootFolder.getName();
      indexed.count = indexed.recipes.length;
      indexed.cached = true;
      writeChunkedRecipeCache_(cache, indexed);
      return indexed;
    }
  }

  const folders = rootFolder.getFolders();
  const recipes = [];

  while (folders.hasNext()) {
    const sub = folders.next();
    if (sub.isTrashed()) continue;
    const files = sub.getFilesByName(RECIPE_JSON_FILENAME);
    if (!files.hasNext()) continue;

    try {
      const text = files.next().getBlob().getDataAsString('UTF-8');
      const data = JSON.parse(text);
      if (!data || !data.id) continue;
      let photoFileId = String(data.photoFileId || '').trim();
      let photoUrl = String(data.photoUrl || '').trim();
      if (!photoFileId) {
        const orphanImg = findFirstImageInFolderSafe_(sub);
        if (orphanImg) {
          photoFileId = orphanImg.getId();
          photoUrl = 'gas-photo://' + photoFileId;
        }
      } else if (!photoUrl || photoUrl.indexOf('lh3.googleusercontent.com') !== -1) {
        photoUrl = 'gas-photo://' + photoFileId;
      }

      recipes.push({
        id: data.id,
        title: data.title || sub.getName(),
        emoji: data.emoji || '🍳',
        category: data.category || '主菜',
        cookTime: data.cookTime || '',
        servings: data.servings || '2人分',
        rating: data.rating || 0,
        isFavorite: Boolean(data.isFavorite),
        tags: Array.isArray(data.tags) ? data.tags : [],
        ingredients: Array.isArray(data.ingredients) ? data.ingredients : [],
        steps: Array.isArray(data.steps) ? data.steps : [],
        memo: data.memo || '',
        source: data.source || '',
        photoFileId: photoFileId,
        photoUrl: photoUrl,
        recipeFolderId: sub.getId(),
        savedAt: data.savedAt || ''
      });
    } catch (err) {
      Logger.log('recipe.json 読み取りスキップ (' + sub.getName() + '): ' + err.message);
    }
  }

  recipes.sort(function (a, b) {
    return String(b.savedAt || '').localeCompare(String(a.savedAt || ''));
  });

  const payload = {
    folderId: rootFolder.getId(),
    folderName: rootFolder.getName(),
    count: recipes.length,
    cached: false,
    recipes: recipes
  };

  // 索引ファイル＆分割キャッシュへ保存（次回以降の読込を20秒→0.5秒へ高速化）
  writeRecipeIndexFile_(rootFolder, payload);
  writeChunkedRecipeCache_(cache, payload);

  return payload;
}

// ============================================================
// 本番用：Googleドライブ「レシピ集」へ Doc・写真・recipe.json を直接保存／更新
// （旧 v5.9 の動作をそのまま継承）
// ============================================================

const VALID_RECIPE_CATEGORIES = ['主菜', '副菜', '汁物', 'ご飯・麺', 'スイーツ'];

function sanitizeDriveName_(rawTitle) {
  const cleaned = String(rawTitle || '無題のレシピ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || '無題のレシピ').slice(0, 80);
}

function createUniqueRecipeFolder_(rootFolder, rawTitle) {
  const baseName = sanitizeDriveName_(rawTitle);
  let candidate = baseName;
  let suffix = 2;
  while (rootFolder.getFoldersByName(candidate).hasNext()) {
    candidate = baseName + ' (' + suffix + ')';
    suffix++;
  }
  return rootFolder.createFolder(candidate);
}

function renameFolderUniquely_(rootFolder, targetFolder, rawTitle) {
  const baseName = sanitizeDriveName_(rawTitle);
  if (targetFolder.getName() === baseName) return;
  let candidate = baseName;
  let suffix = 2;
  while (true) {
    const it = rootFolder.getFoldersByName(candidate);
    let conflict = false;
    while (it.hasNext()) {
      if (it.next().getId() !== targetFolder.getId()) {
        conflict = true;
        break;
      }
    }
    if (!conflict) break;
    candidate = baseName + ' (' + suffix + ')';
    suffix++;
  }
  targetFolder.setName(candidate);
}

function findFileInFolder_(folder, filename) {
  const it = folder.getFilesByName(filename);
  return it.hasNext() ? it.next() : null;
}

function findRecipeFolderById_(rootFolder, recipeId, hintFolderId) {
  if (hintFolderId) {
    try {
      const f = DriveApp.getFolderById(hintFolderId);
      if (!f.isTrashed()) return f;
    } catch (err) {
      Logger.log('ヒントフォルダID無効: ' + err.message);
    }
  }
  const folders = rootFolder.getFolders();
  while (folders.hasNext()) {
    const sub = folders.next();
    if (sub.isTrashed()) continue;
    const jsonFile = findFileInFolder_(sub, RECIPE_JSON_FILENAME);
    if (!jsonFile) continue;
    try {
      const data = JSON.parse(jsonFile.getBlob().getDataAsString('UTF-8'));
      if (data && data.id === recipeId) return sub;
    } catch (err) {
      // skip invalid json
    }
  }
  return null;
}

function saveBase64Image_(folder, recipeId, photoDataUrl) {
  const match = String(photoDataUrl || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;

  const mimeType = match[1];
  const base64Data = match[2];
  const ext = mimeType.indexOf('png') !== -1 ? 'png' : (mimeType.indexOf('webp') !== -1 ? 'webp' : 'jpg');
  const bytes = Utilities.base64Decode(base64Data);
  const filename = 'photo_' + recipeId + '_' + Date.now() + '.' + ext;
  const blob = Utilities.newBlob(bytes, mimeType, filename);

  const file = folder.createFile(blob);
  const fileId = file.getId();
  return {
    photoFileId: fileId,
    photoUrl: 'gas-photo://' + fileId
  };
}

function trashAllImagesInFolder_(folder) {
  if (!folder) return;
  try {
    const files = folder.getFiles();
    while (files.hasNext()) {
      const f = files.next();
      if (f.isTrashed()) continue;
      const mime = String(f.getMimeType() || '');
      const name = String(f.getName() || '').toLowerCase();
      if (mime.indexOf('image/') === 0 || /\.(jpe?g|png|webp|gif)$/.test(name)) {
        try { f.setTrashed(true); } catch (e) {}
      }
    }
  } catch (err) {
    Logger.log('フォルダ内画像削除スキップ: ' + err.message);
  }
}

function createOrUpdateHumanDoc_(recipeFolder, recipe) {
  const docTitle = sanitizeDriveName_(recipe.title);
  let doc = null;
  let docId = recipe.humanDocId || '';

  if (docId) {
    try {
      const f = DriveApp.getFileById(docId);
      if (!f.isTrashed()) {
        doc = DocumentApp.openById(docId);
        if (f.getName() !== docTitle) {
          f.setName(docTitle);
        }
      }
    } catch (err) {
      doc = null;
    }
  }

  if (!doc) {
    doc = DocumentApp.create(docTitle);
    docId = doc.getId();
    const docFile = DriveApp.getFileById(docId);
    docFile.moveTo(recipeFolder);
  }

  const body = doc.getBody();
  body.clear();

  const firstPara = body.getChild(0).asParagraph();
  firstPara.setText((recipe.emoji ? recipe.emoji + ' ' : '') + recipe.title);
  firstPara.setHeading(DocumentApp.ParagraphHeading.HEADING1);

  const stars = '★'.repeat(recipe.rating || 5) + '☆'.repeat(5 - (recipe.rating || 5));
  const favText = recipe.isFavorite ? ' ｜ ❤️ お気に入り（家族の定番）' : '';
  const tagsText = (recipe.tags && recipe.tags.length > 0)
    ? recipe.tags.map(function (t) { return '#' + t; }).join(' ')
    : 'なし';

  const metaLines = [
    'カテゴリ: ' + recipe.category + ' ｜ 調理時間: ' + recipe.cookTime + ' ｜ 人数: ' + recipe.servings,
    '評価: ' + stars + ' (' + (recipe.rating || 5) + '/5)' + favText,
    'タグ: ' + tagsText,
    '出典: ' + (recipe.source || 'Gemini') + ' ｜ 保存日: ' + (recipe.savedAt || '')
  ];
  const metaPara = body.appendParagraph(metaLines.join('\n'));
  metaPara.setSpacingAfter(8);

  const memoHead = body.appendParagraph('📝 感想・改善メモ');
  memoHead.setHeading(DocumentApp.ParagraphHeading.HEADING2);
  const memoPara = body.appendParagraph(recipe.memo || '（感想・メモはまだ未記入です）');
  memoPara.setSpacingAfter(8);

  const ingHead = body.appendParagraph('🧺 材料（' + (recipe.servings || '2人分') + '）');
  ingHead.setHeading(DocumentApp.ParagraphHeading.HEADING2);

  const ings = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
  if (ings.length > 0) {
    const rows = [['材料', '分量']];
    ings.forEach(function (ing) {
      rows.push([String((ing && ing.name) || ''), String((ing && ing.amount) || '適量')]);
    });
    const table = body.appendTable(rows);
    table.setBorderColor('#E7E5E4');
    const headerRow = table.getRow(0);
    for (let c = 0; c < headerRow.getNumCells(); c++) {
      const cell = headerRow.getCell(c);
      cell.setBackgroundColor('#FFF7ED');
      cell.editAsText().setBold(true);
    }
  } else {
    body.appendParagraph('（材料は未登録です）');
  }

  const stepHead = body.appendParagraph('🔥 作り方');
  stepHead.setHeading(DocumentApp.ParagraphHeading.HEADING2);

  const steps = Array.isArray(recipe.steps) ? recipe.steps : [];
  if (steps.length > 0) {
    steps.forEach(function (st) {
      const item = body.appendListItem(String(st));
      item.setGlyphType(DocumentApp.GlyphType.NUMBER);
    });
  } else {
    body.appendParagraph('（作り方は未登録です）');
  }

  doc.saveAndClose();

  return {
    humanDocId: docId,
    humanDocUrl: 'https://docs.google.com/document/d/' + docId + '/edit'
  };
}

function writeRecipeJsonToFolder_(recipeFolder, recipe) {
  const jsonText = JSON.stringify(recipe, null, 2);
  const existingFile = findFileInFolder_(recipeFolder, RECIPE_JSON_FILENAME);
  if (existingFile) {
    existingFile.setContent(jsonText);
  } else {
    recipeFolder.createFile(RECIPE_JSON_FILENAME, jsonText, MimeType.PLAIN_TEXT);
  }
}

function saveOrUpdateRecipeInDrive_(recipeId, kind, inputObj) {
  const cfg = getConfig_();
  const rootFolder = DriveApp.getFolderById(cfg.recipeFolderId);
  const input = inputObj || {};
  const now = new Date();
  const dateStr = Utilities.formatDate(now, Session.getScriptTimeZone() || 'Asia/Tokyo', 'yyyy/MM/dd');

  let recipeFolder = findRecipeFolderById_(rootFolder, recipeId, input.recipeFolderId || '');
  let existing = null;

  if (recipeFolder) {
    const jsonFile = findFileInFolder_(recipeFolder, RECIPE_JSON_FILENAME);
    if (jsonFile) {
      try {
        existing = JSON.parse(jsonFile.getBlob().getDataAsString('UTF-8'));
      } catch (e) {
        existing = null;
      }
    }
  }

  const base = existing || {};
  const category = VALID_RECIPE_CATEGORIES.indexOf(input.category) !== -1
    ? input.category
    : (VALID_RECIPE_CATEGORIES.indexOf(base.category) !== -1 ? base.category : '主菜');
  const ratingNum = Number(input.rating !== undefined ? input.rating : (base.rating || 5));
  const rating = Math.min(5, Math.max(1, isNaN(ratingNum) ? 5 : Math.round(ratingNum)));

  const merged = {
    id: recipeId || base.id || ('r-' + Date.now()),
    title: String(input.title !== undefined ? input.title : (base.title || '無題のレシピ')).trim(),
    category: category,
    cookTime: String(input.cookTime !== undefined ? input.cookTime : (base.cookTime || '15分')).trim(),
    servings: String(input.servings !== undefined ? input.servings : (base.servings || '2人分')).trim(),
    emoji: String(input.emoji !== undefined ? input.emoji : (base.emoji || '🍳')).trim(),
    tags: Array.isArray(input.tags) ? input.tags.map(String).filter(Boolean) : (base.tags || []),
    ingredients: Array.isArray(input.ingredients) ? input.ingredients : (base.ingredients || []),
    steps: Array.isArray(input.steps) ? input.steps.map(String).filter(Boolean) : (base.steps || []),
    rating: rating,
    isFavorite: input.isFavorite !== undefined ? Boolean(input.isFavorite) : Boolean(base.isFavorite),
    memo: String(input.memo !== undefined ? input.memo : (base.memo || '')).trim(),
    source: String(input.source !== undefined ? input.source : (base.source || 'Gemini')).trim(),
    recipeFolderId: base.recipeFolderId || '',
    recipeFolderUrl: base.recipeFolderUrl || '',
    humanDocId: base.humanDocId || '',
    humanDocUrl: base.humanDocUrl || '',
    photoUrl: base.photoUrl || '',
    photoFileId: base.photoFileId || '',
    savedAt: base.savedAt || dateStr
  };

  if (!recipeFolder) {
    recipeFolder = createUniqueRecipeFolder_(rootFolder, merged.title);
  } else if (base.title && base.title !== merged.title) {
    renameFolderUniquely_(rootFolder, recipeFolder, merged.title);
  }
  merged.recipeFolderId = recipeFolder.getId();
  merged.recipeFolderUrl = recipeFolder.getUrl();

  // 新規写真（data:image/...）が添付されていればフォルダ内画像を差し替え保存
  if (input.photoDataUrl && String(input.photoDataUrl).indexOf('data:image/') === 0) {
    trashAllImagesInFolder_(recipeFolder);
    const img = saveBase64Image_(recipeFolder, merged.id, input.photoDataUrl);
    if (img) {
      merged.photoUrl = img.photoUrl;
      merged.photoFileId = img.photoFileId;
    }
  }

  // Googleドキュメント作成・更新
  try {
    const docInfo = createOrUpdateHumanDoc_(recipeFolder, merged);
    merged.humanDocId = docInfo.humanDocId;
    merged.humanDocUrl = docInfo.humanDocUrl;
  } catch (err) {
    Logger.log('Googleドキュメント保存スキップ: ' + err.message);
  }

  // recipe.json 保存
  writeRecipeJsonToFolder_(recipeFolder, merged);

  // 索引ファイル (_recipes_index.json) と分割キャッシュを差分更新（次回読込で全フォルダ巡回させない！）
  try {
    const cache = CacheService.getScriptCache();
    const idxPayload = readChunkedRecipeCache_(cache) || readRecipeIndexFile_(rootFolder);
    if (idxPayload && Array.isArray(idxPayload.recipes)) {
      const summaryItem = {
        id: merged.id,
        title: merged.title,
        emoji: merged.emoji || '🍳',
        category: merged.category || '主菜',
        cookTime: merged.cookTime || '',
        servings: merged.servings || '2人分',
        rating: merged.rating || 0,
        isFavorite: Boolean(merged.isFavorite),
        tags: Array.isArray(merged.tags) ? merged.tags : [],
        ingredients: Array.isArray(merged.ingredients) ? merged.ingredients : [],
        steps: Array.isArray(merged.steps) ? merged.steps : [],
        memo: merged.memo || '',
        source: merged.source || '',
        photoFileId: merged.photoFileId || '',
        photoUrl: merged.photoUrl || '',
        recipeFolderId: merged.recipeFolderId || '',
        savedAt: merged.savedAt || ''
      };
      const nextList = idxPayload.recipes.filter(function (r) { return r && r.id !== merged.id; });
      nextList.unshift(summaryItem);
      nextList.sort(function (a, b) {
        return String(b.savedAt || '').localeCompare(String(a.savedAt || ''));
      });
      const updatedPayload = {
        folderId: rootFolder.getId(),
        folderName: rootFolder.getName(),
        count: nextList.length,
        cached: false,
        recipes: nextList
      };
      writeRecipeIndexFile_(rootFolder, updatedPayload);
      writeChunkedRecipeCache_(cache, updatedPayload);
    } else {
      clearChunkedRecipeCache_(cache);
    }
  } catch (e) {
    try { clearChunkedRecipeCache_(CacheService.getScriptCache()); } catch (ignore) {}
  }

  return merged;
}

/**
 * レシピをGoogleドライブのゴミ箱へ移動し、索引ファイル・キャッシュ・拡張シートからも削除
 */
function deleteRecipeInDrive_(recipeId, hintFolderId) {
  const rid = String(recipeId || '').trim();
  if (!rid) throw new Error('削除するレシピIDが指定されていません。');
  const cfg = getConfig_();
  const rootFolder = DriveApp.getFolderById(cfg.recipeFolderId);

  let trashedFolder = false;
  const recipeFolder = findRecipeFolderById_(rootFolder, rid, String(hintFolderId || '').trim());
  if (recipeFolder) {
    try {
      recipeFolder.setTrashed(true);
      trashedFolder = true;
    } catch (err) {
      Logger.log('レシピフォルダ削除エラー: ' + err.message);
    }
  }

  // 索引ファイル (_recipes_index.json) と分割キャッシュから該当レシピを即除去
  try {
    const cache = CacheService.getScriptCache();
    const idxPayload = readChunkedRecipeCache_(cache) || readRecipeIndexFile_(rootFolder);
    if (idxPayload && Array.isArray(idxPayload.recipes)) {
      const nextList = idxPayload.recipes.filter(function (r) { return r && r.id !== rid; });
      const updatedPayload = {
        folderId: rootFolder.getId(),
        folderName: rootFolder.getName(),
        count: nextList.length,
        cached: false,
        recipes: nextList
      };
      writeRecipeIndexFile_(rootFolder, updatedPayload);
      writeChunkedRecipeCache_(cache, updatedPayload);
    } else {
      clearChunkedRecipeCache_(cache);
    }
  } catch (e) {
    try { clearChunkedRecipeCache_(CacheService.getScriptCache()); } catch (ignore) {}
  }

  // レシピ拡張シートに該当行があれば削除
  try {
    const ss = getOrCreateSpreadsheet_();
    const sheet = ensureRecipeExtSheet_(ss);
    const lastRow = sheet.getLastRow();
    if (lastRow >= 2) {
      const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = ids.length - 1; i >= 0; i--) {
        if (String(ids[i][0] || '').trim() === rid) {
          sheet.deleteRow(i + 2);
        }
      }
    }
  } catch (ignore) {}

  return { deleted: true, recipeId: rid, trashedFolder: trashedFolder };
}


/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ
 * ファイル: GeminiService.gs
 * 役割: Gemini API 連携（1日15回ストッパー付き）
 *   1. ペアカレ完了タスクからの食材・調味料自動判別＆マスタ育成
 *   2. レシート画像からの定番食材抽出（空マスタ対応・不要品目自動除外）
 *   3. 音声の自然文コマンド分解（消費・購入・買い物追加を同時処理）
 *   4. 冷蔵庫×レシピ集の好み学習による「今晩のおすすめ3案（代用提案付き）」
 */

function getActiveGeminiModel_(overrideModel) {
  if (overrideModel && String(overrideModel).trim()) {
    return String(overrideModel).trim();
  }
  return getConfig_().geminiModel || DEFAULT_GEMINI_MODEL;
}

const VALID_MASTER_CATEGORIES = ['肉', '魚', '卵', '乳製品', '野菜', '加工品', '主食', '乾物', '調味料'];

function hasGeminiApiKey_() {
  return Boolean(getConfig_().geminiApiKey);
}

function requireGeminiApiKey_() {
  const key = getConfig_().geminiApiKey;
  if (!key) {
    throw new Error('スクリプトプロパティ GEMINI_API_KEY が未設定です。');
  }
  return key;
}

function getTodayJstKey_() {
  return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
}

function getAiUsageStatus_() {
  const props = PropertiesService.getScriptProperties();
  const today = getTodayJstKey_();
  const savedDate = String(props.getProperty('AI_USAGE_DATE') || '');
  const used = (savedDate === today) ? Number(props.getProperty('AI_USAGE_COUNT') || 0) : 0;
  return {
    date: today,
    used: used,
    limit: DAILY_AI_LIMIT,
    remaining: Math.max(0, DAILY_AI_LIMIT - used),
    enabled: hasGeminiApiKey_()
  };
}

/**
 * 1日15回ストッパー（2人共有でサーバー側一括管理・日本時間0時自動リセット）
 */
function consumeAiQuota_() {
  const lock = LockService.getScriptLock();
  if (lock.tryLock(3000)) {
    try {
      const props = PropertiesService.getScriptProperties();
      const today = getTodayJstKey_();
      const savedDate = String(props.getProperty('AI_USAGE_DATE') || '');
      let count = (savedDate === today) ? Number(props.getProperty('AI_USAGE_COUNT') || 0) : 0;
      if (count >= DAILY_AI_LIMIT) {
        throw new Error('本日のAI利用上限（' + DAILY_AI_LIMIT + '回/日）に達しました。明日0時に自動リセットされます。');
      }
      count++;
      props.setProperty('AI_USAGE_DATE', today);
      props.setProperty('AI_USAGE_COUNT', String(count));
      return { used: count, limit: DAILY_AI_LIMIT, remaining: Math.max(0, DAILY_AI_LIMIT - count) };
    } finally {
      lock.releaseLock();
    }
  }
  // ロック取得できない場合でも安全側で確認のみ
  const st = getAiUsageStatus_();
  if (st.used >= DAILY_AI_LIMIT) {
    throw new Error('本日のAI利用上限（' + DAILY_AI_LIMIT + '回/日）に達しました。');
  }
  return st;
}

function callGeminiJson_(parts, responseSchema, temperature, thinkingLevel, overrideModel) {
  const apiKey = requireGeminiApiKey_();
  consumeAiQuota_();

  const modelName = getActiveGeminiModel_(overrideModel);
  const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(modelName) + ':generateContent?key=' + encodeURIComponent(apiKey);

  const payload = {
    contents: [{ parts: parts }],
    generationConfig: {
      temperature: (typeof temperature === 'number') ? temperature : 0.2,
      responseMimeType: 'application/json',
      responseSchema: responseSchema,
      thinkingConfig: {
        thinkingLevel: thinkingLevel || 'LOW'
      }
    }
  };

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = UrlFetchApp.fetch(endpoint, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });

    const code = resp.getResponseCode();
    const text = resp.getContentText('UTF-8');
    if (code < 200 || code >= 300) {
      lastErr = new Error('Gemini API エラー (' + code + ', model=' + modelName + '): ' + text.slice(0, 260));
      if (code >= 500 && attempt === 0) {
        Utilities.sleep(800);
        continue;
      }
      throw lastErr;
    }

    try {
      const json = JSON.parse(text);
      const partsList = (json &&
        json.candidates &&
        json.candidates[0] &&
        json.candidates[0].content &&
        json.candidates[0].content.parts) || [];

      let raw = '';
      for (let i = 0; i < partsList.length; i++) {
        if (partsList[i] && !partsList[i].thought && partsList[i].text) {
          raw = partsList[i].text;
          break;
        }
      }

      if (!raw) {
        throw new Error('Gemini API から空のレスポンスが返りました。');
      }
      return JSON.parse(raw);
    } catch (parseErr) {
      lastErr = new Error('AI解析結果のJSON読込に失敗しました: ' + (parseErr.message || String(parseErr)));
      Logger.log('[callGeminiJson_] parse retry attempt=' + attempt + ': ' + lastErr.message);
      if (attempt === 0) {
        Utilities.sleep(500);
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr || new Error('Gemini API 呼び出しに失敗しました。');
}

/**
 * ① 未登録の完了タスク一覧をまとめて1回で判定（食材・調味料のみ抽出／既存表記ゆれ学習／日用品自動除外）
 */
function classifyCompletedTasksWithGemini_(rawTitles, masterItems) {
  const titles = Array.isArray(rawTitles) ? rawTitles.filter(Boolean).slice(0, 25) : [];
  if (titles.length === 0) return [];

  const masters = masterItems || getMasterItems_();
  const masterListText = masters.length > 0
    ? masters.map(function (m) { return m.id + ':' + m.name; }).join(', ')
    : '（まだ空です）';

  const promptText = [
    'あなたは日本の家庭の冷蔵庫管理AIです。',
    'Google ToDoリストで完了になった以下の買い物項目を1件ずつ判定し、JSONで返してください。',
    '',
    '【除外ルール（isFoodOrSeasoning = false にするもの）】',
    '・日用品（ティッシュ、洗剤、ラップ、ゴミ袋、シャンプー、歯ブラシ、薬、電池など）',
    '・総菜、弁当、揚げ物、菓子パン、お菓子、スイーツ、アイス',
    '・飲料、お酒、コーヒー、お茶、水',
    '・料理と無関係な用事・予定・メモ',
    '',
    '【食材・調味料のルール（isFoodOrSeasoning = true にするもの）】',
    '・冷蔵庫やキッチンで在庫管理する食材・調味料のみ true にする。',
    '・既存の【食材マスタ】に実質同じ食材があれば existingId にそのIDを入れ、新規なら空文字 "" にする。',
    '・※肉の部位違い（豚こま肉／豚バラ肉／豚ロース／豚ひき肉、鶏もも肉／鶏むね肉／ささみ等）は別食材として扱い、決して別部位の existingId に統合しないこと。',
    '・standardName は量や特売表記を省いた綺麗な標準名（例:「豚こま切れ200g」→「豚こま肉」）。',
    '・category は必ず ' + JSON.stringify(VALID_MASTER_CATEGORIES) + ' の中から選ぶ（豆腐・厚揚げ・油揚げ・納豆・こんにゃく・ちくわ・かにかま・ウインナー・ハム・ベーコン・キムチ・梅干しは必ず「加工品」にすること）。',
    '',
    '【既存食材マスタ】: ' + masterListText,
    '【判定対象リスト】: ' + JSON.stringify(titles)
  ].join('\n');

  const schema = {
    type: 'OBJECT',
    properties: {
      results: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            rawTitle: { type: 'STRING' },
            isFoodOrSeasoning: { type: 'BOOLEAN' },
            existingId: { type: 'STRING' },
            standardName: { type: 'STRING' },
            category: { type: 'STRING', enum: VALID_MASTER_CATEGORIES }
          },
          required: ['rawTitle', 'isFoodOrSeasoning', 'existingId', 'standardName', 'category']
        }
      }
    },
    required: ['results']
  };

  const parsed = callGeminiJson_([{ text: promptText }], schema, 0.1, 'MINIMAL');
  return Array.isArray(parsed.results) ? parsed.results : [];
}

/**
 * ② レシート画像から「食材・調味料だけ」を抽出（空マスタ対応・未登録も自動作成対象として返却）
 */
function extractReceiptIngredientsWithGemini_(base64Image, mimeType, masterItems) {
  const cleanBase64 = String(base64Image || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!cleanBase64) {
    throw new Error('レシート画像データが空です。');
  }

  const masters = masterItems || getMasterItems_();
  const masterListText = masters.length > 0
    ? masters.map(function (m) {
      return m.id + ':' + m.name + (m.aliases.length ? '(' + m.aliases.join('/') + ')' : '');
    }).join('\n')
    : '（まだ登録なし：一般的な日本の標準名で抽出してください）';

  const promptText = [
    'あなたは日本のスーパーのレシートから「冷蔵庫やキッチンで在庫管理する食材・調味料だけ」を抽出するAIです。',
    '添付されたレシート画像を読み取り、以下の【厳守ルール】に従ってJSONのみ出力してください。',
    '',
    '【必ず除外するもの】',
    '・総菜、弁当、揚げ物、完成品の冷凍食品',
    '・お菓子、スイーツ、アイス、スナック、菓子パン',
    '・日用品（洗剤、ティッシュ、ラップ、ゴミ袋、レジ袋など）',
    '・飲料、お酒、コーヒー、お茶',
    '・値引き、割引、ポイント、消費税、合計行',
    '',
    '【抽出ルール】',
    '1. 食材・調味料のみを items に出力すること（重複は1件にまとめる）。',
    '2. 下記の【既存食材マスタ】に一致する食材があれば existingId にそのIDを入れ、マスタにない食材は existingId を空文字 "" にすること（肉の部位違い：豚こま／豚バラ／豚ロース／ひき肉、鶏もも／鶏むね等は別食材なので絶対に統合しないこと）。',
    '3. standardName は量や産地・特売語を除いた一般的な標準名にすること（例:「国産豚こま切れ」→「豚こま肉」）。',
    '4. category は必ず ' + JSON.stringify(VALID_MASTER_CATEGORIES) + ' のいずれかを選ぶこと（豆腐・厚揚げ・油揚げ・納豆・こんにゃく・ちくわ・かにかま・ウインナー・ハム・ベーコン・キムチ・梅干しは必ず「加工品」にすること）。',
    '',
    '【既存食材マスタ】',
    masterListText
  ].join('\n');

  const schema = {
    type: 'OBJECT',
    properties: {
      storeName: { type: 'STRING' },
      items: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            existingId: { type: 'STRING' },
            standardName: { type: 'STRING' },
            category: { type: 'STRING', enum: VALID_MASTER_CATEGORIES },
            receiptText: { type: 'STRING' }
          },
          required: ['existingId', 'standardName', 'category', 'receiptText']
        }
      },
      excludedCount: { type: 'INTEGER' }
    },
    required: ['items', 'excludedCount']
  };

  const parts = [
    { text: promptText },
    {
      inline_data: {
        mime_type: mimeType || 'image/jpeg',
        data: cleanBase64
      }
    }
  ];

  const parsed = callGeminiJson_(parts, schema, 0.1, 'LOW');
  return {
    storeName: String(parsed.storeName || '').trim(),
    items: Array.isArray(parsed.items) ? parsed.items : [],
    excludedCount: Number(parsed.excludedCount || 0)
  };
}

/**
 * ③ 音声の自然文を「購入（あり＋タスク完了）」「消費（なし＋買い物追加）」「買い物追加のみ」に同時分解
 */
function parseNaturalVoiceCommandWithGemini_(transcript, masterItems) {
  const text = String(transcript || '').trim();
  if (!text) throw new Error('音声テキストが空です。');

  const masters = masterItems || getMasterItems_();
  const masterListText = masters.length > 0
    ? masters.map(function (m) { return m.id + ':' + m.name; }).join(', ')
    : '（まだ空です）';

  const promptText = [
    'あなたは日本の家庭の冷蔵庫・買い物アシスタントAIです。',
    'ユーザーが話した以下の文章から、各食材・日用品に対する意図を分類してJSONで出力してください。',
    '',
    '【3つの分類】',
    '1. purchased：買ってきた・補充した・ある（「豚こま買った」「卵とキャベツある」等）。食材・調味料のみ入れる。',
    '2. consumed：使い切った・なくなった・切らした（「牛乳なくなった」「卵使い切った」等）。買わないと明言していなければ addToShopping=true。',
    '3. shoppingOnly：これから買いたい・買い物リストに入れて（「ティッシュ買ってきて」「明日のパン買っといて」等）。日用品もOK。',
    '',
    '※発話が「豚こま肉とキャベツと卵」のように食材名の羅列だけの場合は、すべて purchased として扱うこと。',
    '※既存マスタに一致する食材があれば existingId にIDを入れ、なければ "" にすること（肉の部位違い：豚こま／豚バラ／豚ロース／ひき肉、鶏もも／鶏むね等は別食材なので絶対に統合しないこと）。',
    '※category は ' + JSON.stringify(VALID_MASTER_CATEGORIES) + ' から選ぶこと（豆腐・厚揚げ・納豆・こんにゃく・ちくわ・ウインナー・ハム・キムチ等は必ず「加工品」）。',
    '',
    '【既存食材マスタ】: ' + masterListText,
    '【ユーザーの発話】: ' + text
  ].join('\n');

  const schema = {
    type: 'OBJECT',
    properties: {
      purchased: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            existingId: { type: 'STRING' },
            name: { type: 'STRING' },
            category: { type: 'STRING', enum: VALID_MASTER_CATEGORIES }
          },
          required: ['existingId', 'name', 'category']
        }
      },
      consumed: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            existingId: { type: 'STRING' },
            name: { type: 'STRING' },
            addToShopping: { type: 'BOOLEAN' }
          },
          required: ['existingId', 'name', 'addToShopping']
        }
      },
      shoppingOnly: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            name: { type: 'STRING' }
          },
          required: ['name']
        }
      }
    },
    required: ['purchased', 'consumed', 'shoppingOnly']
  };

  return callGeminiJson_([{ text: promptText }], schema, 0.1, 'MINIMAL');
}

/**
 * ⑤ 冷蔵庫在庫 × 既存レシピ集の好み学習から「今晩のおすすめ3案（代用提案付き）」を生成
 */
function suggestTonightMenusWithGemini_(inStockNames, recipes, hint) {
  const names = Array.isArray(inStockNames) ? inStockNames.filter(Boolean) : [];
  if (names.length === 0) {
    throw new Error('冷蔵庫に「あり」の食材がまだ登録されていません。');
  }

  const recipeSummary = (Array.isArray(recipes) ? recipes : []).slice(0, 30).map(function (r) {
    const ings = (r.ingredients || []).map(function (i) { return (i && i.name) || ''; }).filter(Boolean).slice(0, 6).join('/');
    return r.title + '(★' + (r.rating || 5) + (r.isFavorite ? '♥' : '') + (r.memo ? ',メモ:' + r.memo.slice(0, 30) : '') + ',材料:' + ings + ')';
  }).join('\n');

  const promptText = [
    'あなたは家族専属の時短シェフAIです。',
    '以下の【いま冷蔵庫にある食材】と【過去のレシピ集（家族の好み）】を踏まえ、今晩のおすすめメニューを3案提案してください。',
    '',
    '【ルール】',
    '1. 3案のうち少なくとも1案は、既存レシピ集の料理をベースに「今の在庫だけで作れる（または手持ち食材で代用できる）」提案を含めること。',
    '2. 残りも原則【買い足し不要】で15〜20分で作れる実用的なアレンジ案にすること。',
    '3. 代用食材を使う場合は substituteTip に「例：豚ロースの代わりに豚こま肉でOK」のように分かりやすく書くこと。',
    '',
    '【いま冷蔵庫にある食材】: ' + names.join('、'),
    hint ? ('【希望・条件】: ' + String(hint).trim()) : '',
    '【過去のレシピ集】:\n' + (recipeSummary || 'なし')
  ].filter(Boolean).join('\n');

  const schema = {
    type: 'OBJECT',
    properties: {
      suggestions: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING' },
            cookTime: { type: 'STRING' },
            basedOnRecipe: { type: 'STRING' },
            usedIngredients: { type: 'ARRAY', items: { type: 'STRING' } },
            substituteTip: { type: 'STRING' },
            steps: { type: 'ARRAY', items: { type: 'STRING' } },
            point: { type: 'STRING' }
          },
          required: ['title', 'cookTime', 'basedOnRecipe', 'usedIngredients', 'substituteTip', 'steps', 'point']
        }
      }
    },
    required: ['suggestions']
  };

  const parsed = callGeminiJson_([{ text: promptText }], schema, 0.55, 'LOW');
  return {
    usedStockCount: names.length,
    suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions.slice(0, 3) : []
  };
}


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
  let d = '';
  if (dateStr instanceof Date && !isNaN(dateStr.getTime())) {
    d = Utilities.formatDate(dateStr, 'Asia/Tokyo', 'yyyy-MM-dd');
  } else {
    d = String(dateStr || '').trim().replace(/\//g, '-').slice(0, 10);
  }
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

  // 複数枚を1回のAI枠でまとめて解析しつつ、編集・確定は「1枚ずつ」処理できるようレシート1枚＝1バッチで保存する
  const baseBatchId = 'RB_' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd_HHmmss') + '_' + Math.random().toString(36).slice(2, 6);
  const now = nowIso_();
  const usedTaskIds = {};
  const createdBatches = [];
  const rowsToAppend = [];

  normalizedReceipts.forEach(function (rcpt, rIdx) {
    const rawR = rawReceipts[rIdx] || {};
    const perTaskMap = {};
    (Array.isArray(rawR.matchedTasks) ? rawR.matchedTasks : []).forEach(function (mt) {
      const tid = String((mt && mt.taskId) || '').trim();
      if (!tid || !taskById[tid] || perTaskMap[tid] || usedTaskIds[tid]) return;
      usedTaskIds[tid] = true;
      perTaskMap[tid] = {
        taskId: tid,
        title: stripTaskActionSuffix_(taskById[tid].title),
        matchedReceiptItem: String(mt.matchedReceiptItem || '').trim(),
        checked: true
      };
    });
    const perTaskList = Object.keys(perTaskMap).map(function (k) { return perTaskMap[k]; });
    const kCount = Array.isArray(rcpt.kakeiboEntries) ? rcpt.kakeiboEntries.length : 0;
    const fCount = Array.isArray(rcpt.fridgeItems) ? rcpt.fridgeItems.length : 0;
    const singleBatchId = normalizedReceipts.length > 1 ? (baseBatchId + '_' + (rIdx + 1)) : baseBatchId;
    const singleData = {
      imageCount: 1,
      modelUsed: cfg.receiptGeminiModel,
      receipts: [rcpt],
      matchedTasks: perTaskList
    };
    // 解析時に0件でも確認画面から手動追加される可能性があるため、初期ステータスはすべて pending にする
    const singleStepState = {
      kakeibo: { status: 'pending', count: 0, error: '' },
      fridge: { status: 'pending', count: 0, error: '' },
      tasks: { status: 'pending', count: 0, error: '' }
    };
    createdBatches.push({
      batchId: singleBatchId,
      owner: owner,
      createdAt: now,
      updatedAt: now,
      status: 'pending',
      data: singleData,
      stepState: singleStepState
    });
    rowsToAppend.push([
      singleBatchId,
      now,
      now,
      'pending',
      JSON.stringify(singleData),
      JSON.stringify(singleStepState),
      owner
    ]);
  });

  // listReceiptBatches_ は下から上（最新順）で読むため、1枚目が先頭に来るよう逆順で追記
  const orderedRowsToAppend = rowsToAppend.slice().reverse();

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) {
    throw new Error('別の保存処理が実行中です。数秒後にもう一度お試しください。');
  }
  try {
    const queueSheet = ensureReceiptQueueSheet_(ss);
    if (orderedRowsToAppend.length > 0) {
      queueSheet.getRange(queueSheet.getLastRow() + 1, 1, orderedRowsToAppend.length, 7).setValues(orderedRowsToAppend);
      SpreadsheetApp.flush();
    }
  } finally {
    lock.releaseLock();
  }

  return Object.assign({}, createdBatches[0], {
    batches: createdBatches,
    splitCount: createdBatches.length
  });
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
    const submittedFridgeEntries = [];
    receipts.forEach(function (rcpt) {
      (Array.isArray(rcpt.fridgeItems) ? rcpt.fridgeItems : []).forEach(function (fi) {
        if (!fi || fi.enabled === false) return;
        const nm = String(fi.name || '').trim();
        if (!nm) return;
        submittedFridgeEntries.push({
          name: nm,
          category: String(fi.category || '').trim() || '野菜',
          aliases: String(fi.receiptText || '').trim(),
          inStock: true
        });
      });
    });
    if (stepState.fridge.status !== 'done' || (Number(stepState.fridge.count || 0) === 0 && submittedFridgeEntries.length > 0)) {
      try {
        let updatedFridgeCount = 0;
        if (submittedFridgeEntries.length > 0) {
          const bulkRes = bulkAddMasterItems_(submittedFridgeEntries);
          updatedFridgeCount = (bulkRes && Array.isArray(bulkRes.items)) ? bulkRes.items.length : submittedFridgeEntries.length;
        }
        stepState.fridge = { status: 'done', count: updatedFridgeCount, error: '' };
      } catch (errF) {
        stepState.fridge = { status: 'error', count: 0, error: errF.message || String(errF) };
      }
    }

    // --- Step 3: チェックが入ったGoogle ToDoタスクを一括完了 ---
    const submittedTasksToComplete = matchedTasks
      .filter(function (mt) { return mt && mt.checked !== false && mt.taskId; })
      .map(function (mt) { return { taskId: mt.taskId, title: mt.title || '' }; });
    if (stepState.tasks.status !== 'done' || (Number(stepState.tasks.count || 0) === 0 && submittedTasksToComplete.length > 0)) {
      try {
        let completedCount = 0;
        if (submittedTasksToComplete.length > 0) {
          const compRes = bulkCompleteTasksAndSyncStock_(submittedTasksToComplete);
          completedCount = (compRes && typeof compRes.completedCount === 'number') ? compRes.completedCount : submittedTasksToComplete.length;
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
    const revEntries = (Array.isArray(fridgeItems) ? fridgeItems : [])
      .filter(function (fi) { return fi && fi.enabled !== false && String(fi.name || '').trim(); })
      .map(function (fi) {
        return {
          name: String(fi.name).trim(),
          category: String(fi.category || '').trim() || '野菜',
          aliases: String(fi.receiptText || '').trim(),
          inStock: true
        };
      });
    if (!isStepClosed_(stepObj.fridge) || (Number(stepObj.fridge && stepObj.fridge.count || 0) === 0 && revEntries.length > 0)) {
      if (revEntries.length > 0) {
        const res = bulkAddMasterItems_(revEntries);
        fridgeCount = (res && Array.isArray(res.items)) ? res.items.length : revEntries.length;
      }
      stepObj.fridge = { status: 'done', count: fridgeCount, error: '' };
    }

    let taskCount = 0;
    const revToComp = (Array.isArray(matchedTasks) ? matchedTasks : [])
      .filter(function (mt) { return mt && mt.checked !== false && mt.taskId; })
      .map(function (mt) { return { taskId: mt.taskId, title: mt.title || '' }; });
    if (!isStepClosed_(stepObj.tasks) || (Number(stepObj.tasks && stepObj.tasks.count || 0) === 0 && revToComp.length > 0)) {
      if (revToComp.length > 0) {
        const cRes = bulkCompleteTasksAndSyncStock_(revToComp);
        taskCount = (cRes && typeof cRes.completedCount === 'number') ? cRes.completedCount : revToComp.length;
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


/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ（テスト版）
 * ファイル: MaintenanceService.gs
 * 役割: 裏側の自動メンテナンス
 *   1. Google ToDoリスト完了済みタスクの定期同期（→ 在庫「あり」）
 *   2. 生鮮カテゴリで7日以上未更新の「あり」食材を自動で「なし」へリセット
 */

const STALE_RESET_DAYS = 7;

/**
 * 生鮮カテゴリで指定日数以上更新されていない「あり」食材を「なし」に戻す
 */
function resetStalePerishables_(days) {
  const limitDays = (typeof days === 'number' && days > 0) ? days : STALE_RESET_DAYS;
  const thresholdMs = Date.now() - limitDays * 24 * 60 * 60 * 1000;

  const joined = getInventoryJoined_();
  const staleUpdates = [];

  joined.forEach(function (item) {
    if (!item.inStock || !item.isPerishable) return;
    const updatedMs = item.updatedAt ? Date.parse(item.updatedAt) : 0;
    if (!updatedMs || isNaN(updatedMs) || updatedMs <= thresholdMs) {
      staleUpdates.push({
        ingredientId: item.id,
        status: STOCK_STATUS.OUT_OF_STOCK
      });
    }
  });

  const res = staleUpdates.length > 0
    ? bulkSetStockStatus_(staleUpdates)
    : { updated: [], skipped: [] };

  return {
    checkedAt: nowIso_(),
    limitDays: limitDays,
    resetCount: res.updated.length,
    resetItems: res.updated.map(function (u) { return { id: u.ingredientId, name: u.name, category: u.category }; })
  };
}

/**
 * 【定期トリガー用】1時間ごとに実行：完了済みToDoタスクを在庫「あり」に自動反映
 */
function runHourlyTaskSync() {
  const res = syncCompletedTasksToInventory_();
  Logger.log('[runHourlyTaskSync] updated=' + res.updatedCount + ' / at=' + res.syncedAt);
  return res;
}

/**
 * 【定期トリガー用】毎日早朝に実行：7日間未更新の生鮮食材を自動リセット
 */
function runDailyStaleReset() {
  const res = resetStalePerishables_(STALE_RESET_DAYS);
  Logger.log('[runDailyStaleReset] reset=' + res.resetCount + ' / at=' + res.checkedAt);
  return res;
}

/**
 * 【初回1回だけ手動実行】自動メンテナンス用の時間主導トリガーを重複なく登録する
 */
function installMaintenanceTriggers() {
  const targets = ['runHourlyTaskSync', 'runDailyStaleReset'];
  const existing = ScriptApp.getProjectTriggers();
  existing.forEach(function (t) {
    if (targets.indexOf(t.getHandlerFunction()) !== -1) {
      ScriptApp.deleteTrigger(t);
    }
  });

  ScriptApp.newTrigger('runHourlyTaskSync')
    .timeBased()
    .everyHours(1)
    .create();

  ScriptApp.newTrigger('runDailyStaleReset')
    .timeBased()
    .everyDays(1)
    .atHour(4)
    .create();

  Logger.log('自動メンテナンストリガーを登録しました: runHourlyTaskSync（1時間毎）, runDailyStaleReset（毎日4時台）');
}

/**
 * 手動確認用：メンテナンス2種を今すぐ1回実行してログ出力
 */
function runPhase3MaintenanceTest() {
  const syncRes = runHourlyTaskSync();
  const resetRes = runDailyStaleReset();
  Logger.log('=== Phase 3 メンテナンス実行結果 ===');
  Logger.log(JSON.stringify({ syncRes: syncRes, resetRes: resetRes }, null, 2));
}


/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ（テスト版）
 * ファイル: Main.gs
 * 役割: Webアプリ共通APIルーター（doGet / doPost）および Phase 1 動作確認テスト関数
 */

// ============================================================
// Webアプリ エントリポイント
// ============================================================

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const action = String(params.action || 'health').trim();

    if (action === 'health') {
      return jsonResponse_({
        status: 'ok',
        version: APP_VERSION,
        aiUsage: getAiUsageStatus_(),
        timestamp: nowIso_()
      });
    }

    verifyPasscode_(params.passcode || '');

    if (action === 'bootstrap') {
      const shouldSync = params.syncTasks === '1' || params.syncTasks === 'true';
      const wantCompleted = params.includeCompleted === '1' || params.includeCompleted === 'true';
      const syncResult = shouldSync ? syncCompletedTasksToInventory_() : null;
      const inventory = getInventoryJoined_();
      let tasks;
      if (syncResult && syncResult._taskData) {
        const td = syncResult._taskData;
        tasks = {
          taskListId: td.taskListId,
          taskListTitle: td.taskListTitle,
          items: wantCompleted
            ? td.items
            : td.items.filter(function (t) { return !t.completed; })
        };
        delete syncResult._taskData;
      } else {
        tasks = listTasks_(wantCompleted);
      }
      const recipeExtensions = getRecipeExtensions_();
      const mealLogs = listMealLogs_();
      return jsonResponse_({
        status: 'ok',
        version: APP_VERSION,
        aiUsage: getAiUsageStatus_(),
        syncResult: syncResult,
        inventory: inventory,
        inStockCount: inventory.filter(function (i) { return i.inStock; }).length,
        tasks: tasks,
        recipeExtensions: recipeExtensions,
        mealLogs: mealLogs
      });
    }

    if (action === 'inventory') {
      const inventory = getInventoryJoined_();
      return jsonResponse_({
        status: 'ok',
        version: APP_VERSION,
        inventory: inventory,
        inStockCount: inventory.filter(function (i) { return i.inStock; }).length
      });
    }

    if (action === 'tasks') {
      const includeCompleted = params.includeCompleted === '1' || params.includeCompleted === 'true';
      const tasks = listTasks_(includeCompleted);
      return jsonResponse_({
        status: 'ok',
        version: APP_VERSION,
        tasks: tasks
      });
    }

    if (action === 'photo') {
      return jsonResponse_(getPhotoDataUrlById_(params.id || ''));
    }

    if (action === 'photos') {
      return jsonResponse_(getPhotosBatchByIds_(params.ids || ''));
    }

    if (action === 'recipes') {
      const force = params.refresh === '1' || params.rebuild === '1';
      const data = loadRecipesReadOnly_(force);
      return jsonResponse_({
        status: 'ok',
        version: APP_VERSION,
        folderId: data.folderId,
        folderName: data.folderName,
        count: data.count || 0,
        cached: Boolean(data.cached),
        warning: data.warning || null,
        recipes: data.recipes
      });
    }

    if (action === 'receiptBatches') {
      const owner = String(params.owner || '').trim();
      const data = listReceiptBatches_(owner);
      return jsonResponse_({
        status: 'ok',
        version: APP_VERSION,
        aiUsage: getAiUsageStatus_(),
        model: getConfig_().receiptGeminiModel,
        batches: data.batches,
        openTasks: data.openTasks,
        masterCount: data.masterCount
      });
    }

    if (action === 'kakeiboPending') {
      const includeImported = params.includeImported === '1' || params.includeImported === 'true';
      const owner = String(params.owner || '').trim();
      const data = listKakeiboLedger_(includeImported, owner);
      return jsonResponse_({
        status: 'ok',
        ok: true,
        version: APP_VERSION,
        syncedAt: nowIso_(),
        kakeiFlowTransactions: data.kakeiFlowTransactions,
        pendingCount: data.pendingCount,
        totalCount: data.totalCount
      });
    }

    if (action === 'kakeiboReviewBatches') {
      const owner = String(params.owner || '').trim();
      const data = listKakeiboReviewBatches_(owner);
      return jsonResponse_({
        status: 'ok',
        ok: true,
        version: APP_VERSION,
        syncedAt: nowIso_(),
        batches: data.batches
      });
    }

    if (action === 'fridgeReviewBatches') {
      const data = listFridgeReviewBatches_();
      return jsonResponse_({
        status: 'ok',
        version: APP_VERSION,
        batches: data.batches,
        openTasks: data.openTasks
      });
    }

    if (action === 'mealLogs') {
      return jsonResponse_({
        status: 'ok',
        version: APP_VERSION,
        mealLogs: listMealLogs_()
      });
    }

    throw new Error('未対応の GET action です: ' + action);
  } catch (err) {
    return jsonResponse_({ status: 'error', message: err.message || String(err) });
  }
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const result = handlePostAction_(body);
    return jsonResponse_(result);
  } catch (err) {
    return jsonResponse_({ status: 'error', message: err.message || String(err) });
  }
}

// ============================================================
// POST アクションディスパッチャ
// ============================================================

function handlePostAction_(body) {
  verifyPasscode_(body.passcode || '');
  const action = String(body.action || '').trim();

  // 1. 単一在庫更新（「あり→なし」＋ addToTask=true でToDoリスト自動追加）
  if (action === 'setStock') {
    const res = bulkSetStockStatus_([
      {
        ingredientId: body.ingredientId || '',
        name: body.name || '',
        status: body.status
      }
    ]);

    let taskResult = null;
    if (body.addToTask && res.updated.length > 0 && !res.updated[0].inStock) {
      taskResult = addTaskIfNotExists_(res.updated[0].name, '冷蔵庫から自動追加');
    }

    return {
      status: 'ok',
      version: APP_VERSION,
      updated: res.updated,
      skipped: res.skipped,
      taskResult: taskResult
    };
  }

  // 2. 一括在庫更新（レシート登録等の土台）
  if (action === 'bulkSetStock') {
    const res = bulkSetStockStatus_(body.items || []);
    return {
      status: 'ok',
      version: APP_VERSION,
      updatedCount: res.updated.length,
      updated: res.updated,
      skipped: res.skipped
    };
  }

  // 3. ToDoリストへ項目追加（重複チェック付き）
  if (action === 'addTask') {
    const taskRes = addTaskIfNotExists_(body.title || body.name || '', body.notes || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: taskRes
    };
  }

  // 4. ToDoタスク完了 → 該当定番食材を自動で「あり」に更新
  if (action === 'completeTask') {
    const completeRes = completeTaskAndSyncStock_(body.taskId || '', body.title || '', body.listId || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: completeRes
    };
  }

  // 4b. 複数ToDoタスクを一括完了 → 冷蔵庫「あり」を一括更新
  if (action === 'bulkCompleteTasks') {
    const bulkRes = bulkCompleteTasksAndSyncStock_(body.items || []);
    return {
      status: 'ok',
      version: APP_VERSION,
      result: bulkRes
    };
  }

  // 5. 完了済みタスクを未完了に戻す（誤タップ復元用）
  if (action === 'reopenTask') {
    const reopenRes = reopenTask_(body.taskId || '', body.listId || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: reopenRes
    };
  }

  // 5b. タスク削除（「買わない」操作用）
  if (action === 'deleteTask') {
    const delRes = deleteTask_(body.taskId || '', body.listId || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: delRes
    };
  }

  // 6. 完了済みToDoタスクを走査して在庫「あり」を同期（起動時・定期トリガー共用）
  if (action === 'syncCompletedTasks') {
    const syncRes = syncCompletedTasksToInventory_();
    if (syncRes && syncRes._taskData) delete syncRes._taskData;
    return {
      status: 'ok',
      version: APP_VERSION,
      result: syncRes
    };
  }

  // 7. 「作った」実行（使い切った食材を「なし」更新＋ToDo追加を同時実行）
  if (action === 'recipeDone') {
    const usedIds = Array.isArray(body.usedIds) ? body.usedIds : [];
    const extraTaskNames = Array.isArray(body.extraTaskNames) ? body.extraTaskNames : [];
    const updates = usedIds.map(function (id) {
      return { ingredientId: id, status: STOCK_STATUS.OUT_OF_STOCK };
    });
    const stockRes = updates.length > 0 ? bulkSetStockStatus_(updates) : { updated: [], skipped: [] };
    let taskResults = [];
    if (body.addToTask !== false) {
      const names = stockRes.updated.map(function (u) { return u.name; }).concat(extraTaskNames.filter(Boolean));
      if (names.length > 0) {
        taskResults = addMultipleTasksIfNotExists_(names, body.recipeTitle ? 'レシピ「' + body.recipeTitle + '」で消費' : 'レシピ消費で自動追加');
      }
    }
    return {
      status: 'ok',
      version: APP_VERSION,
      updated: stockRes.updated,
      skipped: stockRes.skipped,
      taskResults: taskResults
    };
  }

  // 7b. レシピのお気に入り・★評価・編集・新規登録をGoogleドライブ「レシピ集」（Doc・写真・recipe.json）へ直接保存
  if (action === 'saveRecipeExtension') {
    const savedRecipe = saveOrUpdateRecipeInDrive_(body.recipeId || '', body.kind || 'override', body.data || {});
    return {
      status: 'ok',
      version: APP_VERSION,
      recipe: savedRecipe,
      result: { recipeId: savedRecipe.id, recipeFolderId: savedRecipe.recipeFolderId, humanDocId: savedRecipe.humanDocId, photoFileId: savedRecipe.photoFileId }
    };
  }

  // 8. レシート画像から食材・調味料を抽出 → 自動マスタ作成＋「あり」更新＋買い物タスク自動完了
  if (action === 'scanReceipt') {
    const masters = getMasterItems_();
    const byId = {};
    masters.forEach(function (m) { byId[m.id] = m; });

    const extracted = extractReceiptIngredientsWithGemini_(
      body.imageBase64 || '',
      body.mimeType || 'image/jpeg',
      masters
    );

    // デフォルトで登録前の確認・編集画面用に抽出結果だけ返す（dryRun === false 明示時のみ即時登録）
    if (body.dryRun !== false) {
      const previewItems = (extracted.items || [])
        .filter(function (it) { return it && it.standardName; })
        .map(function (it) {
          const matchedMaster = (it.existingId && byId[it.existingId]) ? byId[it.existingId] : null;
          return {
            existingId: matchedMaster ? matchedMaster.id : '',
            name: matchedMaster ? matchedMaster.name : String(it.standardName || '').trim(),
            category: matchedMaster ? matchedMaster.category : (it.category || '野菜'),
            receiptText: String(it.receiptText || '').trim(),
            isNew: !matchedMaster
          };
        });
      return {
        status: 'ok',
        version: APP_VERSION,
        dryRun: true,
        aiUsage: getAiUsageStatus_(),
        storeName: extracted.storeName,
        items: previewItems,
        excludedCount: extracted.excludedCount
      };
    }

    return commitReceiptItems_(extracted.items || [], extracted.storeName, extracted.excludedCount);
  }

  // 8b. レシート確認・編集後の確定登録（ユーザーが選んだ品目だけ登録＋タスク自動完了）
  if (action === 'confirmReceiptItems') {
    return commitReceiptItems_(body.items || [], body.storeName || '', Number(body.excludedCount || 0));
  }

  // 9. 今晩のおすすめ3案（冷蔵庫在庫 × レシピ集の好み学習 ＋ 代用食材提案）
  if (action === 'suggestTonight' || action === 'arrangeRecipes') {
    const inStockNames = getInventoryJoined_()
      .filter(function (i) { return i.inStock; })
      .map(function (i) { return i.name; });
    const recipeData = loadRecipesReadOnly_(false);
    const result = suggestTonightMenusWithGemini_(inStockNames, recipeData.recipes || [], body.hint || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      aiUsage: getAiUsageStatus_(),
      result: result
    };
  }

  // 9b. ③ 音声の自然文コマンド（購入＋消費＋買い物追加を1回で同時処理）
  if (action === 'voiceCommand') {
    const masters = getMasterItems_();
    const byId = {};
    masters.forEach(function (m) { byId[m.id] = m; });

    const parsed = parseNaturalVoiceCommandWithGemini_(body.transcript || '', masters);
    const stockUpdates = [];
    const purchasedIds = [];
    const purchasedNames = [];
    const consumedNames = [];
    const addedTasks = [];
    const createdNames = [];

    // 1. 購入（あり＋未登録は自動マスタ作成＋タスク自動完了）
    (parsed.purchased || []).forEach(function (p) {
      if (!p || !p.name) return;
      if (p.existingId && byId[p.existingId]) {
        const m = byId[p.existingId];
        stockUpdates.push({ ingredientId: m.id, status: STOCK_STATUS.IN_STOCK });
        purchasedIds.push(m.id);
        purchasedNames.push(m.name);
      } else {
        const added = addMasterItem_(p.name, p.category || '野菜', '', true);
        if (added && added.item) {
          if (added.added) createdNames.push(added.item.name);
          else stockUpdates.push({ ingredientId: added.item.id, status: STOCK_STATUS.IN_STOCK });
          purchasedIds.push(added.item.id);
          purchasedNames.push(added.item.name);
        }
      }
    });

    // 2. 消費（なし＋買い物リスト追加）
    (parsed.consumed || []).forEach(function (c) {
      if (!c || !c.name) return;
      const target = (c.existingId && byId[c.existingId]) ? byId[c.existingId] : matchIngredientByText_(c.name, masters);
      if (target) {
        stockUpdates.push({ ingredientId: target.id, status: STOCK_STATUS.OUT_OF_STOCK });
        consumedNames.push(target.name);
        if (c.addToShopping !== false) {
          const tRes = addTaskIfNotExists_(target.name, '音声消費から自動追加');
          if (tRes && tRes.added) addedTasks.push(tRes.task.title);
        }
      } else if (c.addToShopping !== false) {
        const tRes = addTaskIfNotExists_(c.name, '音声から追加');
        if (tRes && tRes.added) addedTasks.push(tRes.task.title);
      }
    });

    // 3. 買い物追加のみ
    (parsed.shoppingOnly || []).forEach(function (s) {
      if (!s || !s.name) return;
      const tRes = addTaskIfNotExists_(s.name, '音声から追加');
      if (tRes && tRes.added) addedTasks.push(tRes.task.title);
    });

    if (stockUpdates.length > 0) bulkSetStockStatus_(stockUpdates);
    const completedTasks = purchasedNames.length > 0 ? completeMatchingTasks_(purchasedIds, purchasedNames) : [];

    return {
      status: 'ok',
      version: APP_VERSION,
      aiUsage: getAiUsageStatus_(),
      purchasedNames: purchasedNames,
      consumedNames: consumedNames,
      createdNames: createdNames,
      completedTasks: completedTasks,
      addedTasks: addedTasks,
      inventory: getInventoryJoined_(),
      tasks: listTasks_(true)
    };
  }

  // 10. 7日未更新の生鮮食材リセットを手動実行（テスト用）
  if (action === 'resetStale') {
    const days = Number(body.days || STALE_RESET_DAYS);
    const resetRes = resetStalePerishables_(days);
    return {
      status: 'ok',
      version: APP_VERSION,
      result: resetRes
    };
  }

  // 11. アプリから新しい定番食材／調味料をマスタへ追加
  if (action === 'addMasterItem') {
    const res = addMasterItem_(
      body.name || '',
      body.category || '野菜',
      body.aliases || '',
      body.inStock !== false
    );
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  // 11b. 複数の食材・調味料を1回で一括マスタ追加（調味料まとめ買い・レシート貼付時の取りこぼし防止）
  if (action === 'bulkAddMasterItems') {
    const res = bulkAddMasterItems_(body.items || []);
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  // 11c. 既存食材のカテゴリを変更（間違って登録された食材の割り振り直し用）
  if (action === 'updateMasterCategory') {
    const res = updateMasterCategory_(body.ingredientId || '', body.category || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  // 12. レシート複数枚一括解析＆一時保存（確認待ちキューへ保存）
  if (action === 'analyzeReceiptsBatch') {
    const res = analyzeReceiptsBatch_(body.images || [], body.owner || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      aiUsage: getAiUsageStatus_(),
      model: getConfig_().receiptGeminiModel,
      batch: res
    };
  }

  // 12b. 確認待ちレシートの下書き更新
  if (action === 'updateReceiptBatch') {
    const res = updateReceiptBatch_(body.batchId || '', body.data || {}, body.owner || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      batch: res
    };
  }

  // 12c. 確認待ちレシートの一括確定（家計簿追記・冷蔵庫在庫更新・Google ToDo一括完了）
  if (action === 'commitReceiptBatch') {
    const res = commitReceiptBatch_(body.batchId || '', body.data || null, body.owner || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  // 12d. 確認待ちレシートの削除（破棄）
  if (action === 'deleteReceiptBatch') {
    const res = deleteReceiptBatch_(body.batchId || '', body.owner || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  // 12e. KakeiFlow側で取り込み完了した家計簿明細にフラグを記録
  if (action === 'markKakeiboImported') {
    const res = markKakeiboImported_(body.txIds || [], body.owner || '');
    return {
      status: 'ok',
      ok: true,
      version: APP_VERSION,
      result: res
    };
  }

  // 12f. KakeiFlow側で「家計簿分の確認待ち」を確定（履歴記録＋kakeiboステップ完了）
  if (action === 'completeKakeiboReview') {
    const res = completeKakeiboReview_(body.batchId || '', body.owner || '', body.receipts || []);
    return {
      status: 'ok',
      ok: true,
      version: APP_VERSION,
      result: res
    };
  }

  // 12g. KakeiFlow側で「家計簿分の確認待ち」を破棄
  if (action === 'discardKakeiboReview') {
    const res = discardKakeiboReview_(body.batchId || '', body.owner || '');
    return {
      status: 'ok',
      ok: true,
      version: APP_VERSION,
      result: res
    };
  }

  // 12h. レシピ帳側で「冷蔵庫在庫＆ToDo分の確認待ち」を確定（夫婦共有）
  if (action === 'commitFridgeReview') {
    const res = commitFridgeReview_(body.batchId || '', body.fridgeItems || [], body.matchedTasks || []);
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  // 12i. レシピ帳側で「冷蔵庫在庫＆ToDo分の確認待ち」を破棄（夫婦共有）
  if (action === 'discardFridgeReview') {
    const res = discardFridgeReview_(body.batchId || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  // 12j. ペアカレ／統合アプリ側で買い物タスク完了 → 冷蔵庫在庫へ即時自動反映（未登録食材も自動マスタ登録）
  if (action === 'syncShoppingTaskCompleted') {
    const res = syncShoppingTaskCompleted_(body.title || '', body.taskId || '', body.listId || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  // 12k. 既存食材マスタの旧結合カテゴリ（野菜・きのこ等）を9単一カテゴリへ一括正規化
  if (action === 'migrateLegacyCategories') {
    const res = migrateLegacyMasterCategories_();
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  // 13. 料理記録（作る予定・過去に作った料理一覧／夫婦共有）
  if (action === 'upsertMealLog') {
    const item = upsertMealLog_(body.entry || body);
    return {
      status: 'ok',
      version: APP_VERSION,
      item: item
    };
  }

  if (action === 'toggleMealLogStatus') {
    const res = toggleMealLogStatus_(body.id || '', body.status || 'cooked');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  if (action === 'deleteMealLog') {
    const res = deleteMealLog_(body.id || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  if (action === 'deleteRecipe') {
    const res = deleteRecipeInDrive_(body.recipeId || body.id || '', body.recipeFolderId || '');
    return {
      status: 'ok',
      version: APP_VERSION,
      result: res
    };
  }

  // 14. 個人Googleドライブ自動バックアップ（01_ゆうと用 / 02_さや用）＆ アプリ全体JSON保存（03_アプリ全体のデータ保存）＆ 毎日0時トリガー
  if (
    action === 'personalDrivePing' ||
    action === 'personalDriveListBackups' ||
    action === 'personalDriveLoadBackup' ||
    action === 'personalDriveSaveBackup' ||
    action === 'saveFullAppBackupJson' ||
    action === 'listFullAppBackups' ||
    action === 'loadFullAppBackupJson' ||
    action === 'setupMidnightBackupTrigger' ||
    action === 'scheduleOneShotBackupTest' ||
    action === 'preUpdateBackup'
  ) {
    return pb_handlePersonalDriveAction_(action, body);
  }

  throw new Error('未対応の POST action です: ' + action);
}

/**
 * レシート確定登録ヘルパー（scanReceipt / confirmReceiptItems 共用）
 */
function commitReceiptItems_(rawItems, storeName, excludedCount) {
  const masters = getMasterItems_();
  const byId = {};
  masters.forEach(function (m) { byId[m.id] = m; });

  const updates = [];
  const matchedItems = [];
  const createdNames = [];
  const purchasedIds = [];
  const purchasedNames = [];

  (Array.isArray(rawItems) ? rawItems : []).forEach(function (item) {
    if (!item) return;
    const itemName = String(item.name || item.standardName || '').trim();
    if (!itemName) return;

    if (item.existingId && byId[item.existingId] && normalizeText_(byId[item.existingId].name) === normalizeText_(itemName)) {
      const m = byId[item.existingId];
      updates.push({ ingredientId: m.id, status: STOCK_STATUS.IN_STOCK });
      matchedItems.push({ ingredientId: m.id, name: m.name, category: m.category, receiptText: item.receiptText || '' });
      purchasedIds.push(m.id);
      purchasedNames.push(m.name);
      if (item.receiptText) appendAliasIfNeeded_(m.id, item.receiptText);
    } else {
      const addedRes = addMasterItem_(itemName, item.category || '野菜', item.receiptText || '', true);
      if (addedRes && addedRes.item) {
        const it = addedRes.item;
        if (addedRes.added) createdNames.push(it.name);
        else updates.push({ ingredientId: it.id, status: STOCK_STATUS.IN_STOCK });
        matchedItems.push({ ingredientId: it.id, name: it.name, category: it.category, receiptText: item.receiptText || '' });
        purchasedIds.push(it.id);
        purchasedNames.push(it.name);
      }
    }
  });

  const stockRes = updates.length > 0 ? bulkSetStockStatus_(updates) : { updated: [], skipped: [] };
  const completedTasks = purchasedNames.length > 0 ? completeMatchingTasks_(purchasedIds, purchasedNames) : [];

  return {
    status: 'ok',
    version: APP_VERSION,
    aiUsage: getAiUsageStatus_(),
    storeName: storeName || '',
    matchedItems: matchedItems,
    createdNames: createdNames,
    completedTasks: completedTasks,
    excludedCount: Number(excludedCount || 0),
    updatedCount: stockRes.updated.length + createdNames.length,
    inventory: getInventoryJoined_()
  };
}

// ============================================================
// Phase 1 動作確認用スモークテスト（GASエディタから手動実行可）
// ============================================================

function runPhase1SmokeTest() {
  Logger.log('--- Step 1: テスト環境初期化 ---');
  const setup = setupTestEnvironment();
  Logger.log('マスタ件数: ' + setup.masterCount + ' / ToDoリスト: ' + setup.taskListTitle);

  Logger.log('--- Step 2: 豚こま肉を「あり」→「なし（ToDo自動追加）」 ---');
  const setIn = bulkSetStockStatus_([{ name: '豚こま', status: STOCK_STATUS.IN_STOCK }]);
  Logger.log('あり更新: ' + JSON.stringify(setIn.updated));

  const pass = getConfig_().passcode;
  const setOut = handlePostAction_({
    passcode: pass,
    action: 'setStock',
    name: '豚こま',
    status: STOCK_STATUS.OUT_OF_STOCK,
    addToTask: true
  });
  Logger.log('なし更新+ToDo追加: ' + JSON.stringify(setOut));

  Logger.log('--- Step 3: 重複追加がスキップされることを確認 ---');
  const dup = addTaskIfNotExists_('豚バラ肉', '');
  const dup2 = addTaskIfNotExists_('豚小間', '');
  Logger.log('豚バラ追加: added=' + dup.added + ' / 豚小間(重複): duplicate=' + dup2.duplicate);

  Logger.log('--- Step 4: ToDo完了 → 在庫「あり」自動反映を確認 ---');
  const taskId = (setOut.taskResult && setOut.taskResult.task) ? setOut.taskResult.task.id : '';
  const comp = completeTaskAndSyncStock_(taskId, '豚こま肉');
  Logger.log('完了同期結果: ' + JSON.stringify(comp));

  Logger.log('=== Phase 1 スモークテスト完了 ===');
}

// =========================================================================
// 14. 個人Googleドライブ自動バックアップ（01_ゆうと用 / 02_さや用）
//     ＆ アプリ全体JSON同時保存（03_アプリ全体のデータ保存）
// =========================================================================

const PB_DEFAULT_FOLDER_YUTO = '1l1kov-KzHVYi4r7evDNh0a69HmktgWx3';
const PB_DEFAULT_FOLDER_SAYA = '1a-_MO0lcIpRZAF1TBmKK7N8PtR78xkfN';
const PB_DEFAULT_FOLDER_FULL_APP = '1UlyQ_Oi1fjs6-FzZ4Tfwh9i0JtkJnETY';
const PB_MONTHLY_SHEETS_SUBFOLDER_NAME = '月別家計簿';
const PB_LATEST_BACKUP_FILENAME = 'ashiato_personal_latest.json';
const PB_GEMINI_REPORT_DOC_NAME = 'あしあと_家計相談レポート';
const PB_DAILY_PREFIX = 'ashiato_personal_';
const PB_MAX_DAILY_SNAPSHOTS = 14;
const PB_MAX_MONTHLY_SHEETS_PER_RUN = 6;
const PB_PROP_MONTH_HASHES_KEY = 'ASHIATO_PB_MONTH_HASHES_V2';
const PB_PROP_REPORT_HASH_KEY = 'ASHIATO_PB_REPORT_HASH_V2';
const PB_PROP_GEMINI_DOC_ID_KEY = 'ASHIATO_PB_GEMINI_DOC_ID_V2';

function pb_defaultFolderIdForOwner_(owner) {
  return String(owner || '').toLowerCase() === 'saya' ? PB_DEFAULT_FOLDER_SAYA : PB_DEFAULT_FOLDER_YUTO;
}

function pb_parseFolderTarget_(raw, owner) {
  const s = String(raw || '').trim();
  const fallbackId = pb_defaultFolderIdForOwner_(owner);
  if (!s || s === 'あしあと_個人バックアップ') {
    return { folderName: 'あしあと_個人バックアップ', folderId: fallbackId };
  }
  const urlMatch = s.match(/\/folders\/([a-zA-Z0-9_-]{15,})/);
  if (urlMatch && urlMatch[1]) {
    return { folderName: 'あしあと_個人バックアップ', folderId: urlMatch[1] };
  }
  if (/^[a-zA-Z0-9_-]{20,}$/.test(s) && s.indexOf('あしあと') === -1) {
    return { folderName: 'あしあと_個人バックアップ', folderId: s };
  }
  return { folderName: s, folderId: '' };
}

function pb_resolveBackupFolder_(folderName, folderId) {
  if (folderId) {
    try {
      const byId = DriveApp.getFolderById(folderId);
      if (byId && !byId.isTrashed()) return byId;
    } catch (ignore) {}
  }
  const name = String(folderName || '').trim() || 'あしあと_個人バックアップ';
  const it = DriveApp.getRootFolder().getFoldersByName(name);
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed()) return f;
  }
  return DriveApp.getRootFolder().createFolder(name);
}

function pb_findFileByExactName_(folder, filename) {
  const it = folder.getFilesByName(filename);
  let newest = null;
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    if (!newest || f.getLastUpdated().getTime() > newest.getLastUpdated().getTime()) {
      newest = f;
    }
  }
  return newest;
}

function pb_upsertJsonFile_(folder, filename, jsonStr) {
  const existing = pb_findFileByExactName_(folder, filename);
  if (existing) {
    existing.setContent(jsonStr);
    return existing;
  }
  return folder.createFile(filename, jsonStr, 'application/json');
}

function pb_pruneOldDailyFiles_(folder, regex, keepCount) {
  const dailyFiles = [];
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    const name = f.getName();
    if (regex.test(name)) {
      dailyFiles.push({ file: f, name: name });
    }
  }
  dailyFiles.sort(function (a, b) {
    return a.name < b.name ? 1 : (a.name > b.name ? -1 : 0);
  });
  for (let i = keepCount; i < dailyFiles.length; i++) {
    try { dailyFiles[i].file.setTrashed(true); } catch (ignore) {}
  }
}

function pb_listBackupFilesInFolder_(folder) {
  const out = [];
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    const name = f.getName();
    if (
      name !== PB_LATEST_BACKUP_FILENAME &&
      !/^ashiato_(?:personal|preupdate)_\d{4}-\d{2}-\d{2}\.json$/.test(name)
    ) {
      continue;
    }
    const isLatest = name === PB_LATEST_BACKUP_FILENAME;
    const dateMatch = name.match(/^ashiato_(?:personal|preupdate)_(\d{4}-\d{2}-\d{2})\.json$/);
    out.push({
      fileId: f.getId(),
      name: name,
      isLatest: isLatest,
      snapshotDate: dateMatch ? dateMatch[1] : null,
      updatedAt: f.getLastUpdated().toISOString(),
      sizeBytes: f.getSize()
    });
  }
  out.sort(function (a, b) {
    if (a.isLatest && !b.isLatest) return -1;
    if (!a.isLatest && b.isLatest) return 1;
    return a.updatedAt < b.updatedAt ? 1 : (a.updatedAt > b.updatedAt ? -1 : 0);
  });
  return out;
}

function pb_countTransactions_(payload) {
  try {
    if (payload && payload.kakeiboStore && Array.isArray(payload.kakeiboStore.transactions)) {
      return payload.kakeiboStore.transactions.length;
    }
  } catch (ignore) {}
  return 0;
}

function pb_countAccounts_(payload) {
  try {
    if (payload && payload.kakeiboStore && Array.isArray(payload.kakeiboStore.accounts)) {
      return payload.kakeiboStore.accounts.length;
    }
  } catch (ignore) {}
  return 0;
}

function pb_buildAccountMaps_(accounts) {
  const nameMap = {};
  const objMap = {};
  (Array.isArray(accounts) ? accounts : []).forEach(function (a) {
    if (a && a.id) {
      nameMap[a.id] = String(a.name || '');
      objMap[a.id] = a;
    }
  });
  return { nameMap: nameMap, objMap: objMap };
}

function pb_isReserveAllocTx_(t, accObjMap) {
  if (!t) return false;
  if (t.reserveAllocation === true) return true;
  if (t.reserveAllocation === false) return false;
  if (!t.toAccountId || !accObjMap) return false;
  const toAcc = accObjMap[t.toAccountId];
  if (!toAcc || toAcc.type !== 'reserve') return false;
  if (toAcc.id === 'acc-res-nisa' || toAcc.id === 'acc-res-ideco') return false;
  return toAcc.deductBankOnDeposit !== true;
}

function pb_isFixedTx_(t) {
  return Boolean(t && (t.source === 'recurring' || t.recurringRuleId || t.isFixed || t.source === 'fixed'));
}

function pb_getRecurringRules_(kStore) {
  if (!kStore || typeof kStore !== 'object') return [];
  if (Array.isArray(kStore.recurringRules)) {
    return kStore.recurringRules.filter(function (r) { return r && r.isActive !== false; });
  }
  return Array.isArray(kStore.fixedCosts) ? kStore.fixedCosts : [];
}

function pb_formatAccountTypeJa_(t) {
  if (t === 'bank') return '銀行口座';
  if (t === 'cash') return '現金・財布';
  if (t === 'emoney') return '電子マネー/QR';
  if (t === 'credit_card') return 'クレジットカード(未引落額)';
  if (t === 'investment') return '投資・NISA';
  if (t === 'reserve') return '積立・目的別';
  if (t === 'loan') return 'ローン';
  return String(t || '口座');
}

function pb_formatYen_(n) {
  const num = Math.round(Number(n) || 0);
  const sign = num < 0 ? '-' : '';
  const absStr = String(Math.abs(num)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + '¥' + absStr;
}

function pb_getWeekdayJa_(ymd) {
  const parts = String(ymd || '').split('-');
  if (parts.length !== 3) return '';
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (isNaN(d.getTime())) return '';
  return ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
}

function pb_getOrCreateSubfolder_(parentFolder, name) {
  const it = parentFolder.getFoldersByName(name);
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed()) return f;
  }
  return parentFolder.createFolder(name);
}

function pb_computeMonthHash_(txList, budgetVal, accounts, rules) {
  let totalAmt = 0;
  let latestStamp = '';
  let sumLen = 0;
  for (let i = 0; i < txList.length; i++) {
    const t = txList[i];
    totalAmt += Number(t.amount) || 0;
    const st = String(t.updatedAt || t.createdAt || t.date || '') + '|' + String(t.category || '') + '|' + String(t.description || '') + '|' + String(t.source || '') + '|' + String(t.recurringRuleId || '');
    sumLen += st.length;
    if (st > latestStamp) latestStamp = st;
  }
  let accSig = '';
  for (let j = 0; j < accounts.length; j++) {
    accSig += String(accounts[j].name || '') + ':' + (Number(accounts[j].balance) || 0) + ',';
  }
  const ruleSig = (rules || []).map(function (r) {
    return String(r.id || r.name || '') + ':' + (Number(r.amount) || 0) + ':' + (r.dayOfMonth || r.day || 1);
  }).join(',');
  return 'v2|' + txList.length + '|' + totalAmt + '|' + sumLen + '|' + latestStamp + '|' + budgetVal + '|' + accSig + '|' + ruleSig;
}

function pb_getOrCreateMonthlySpreadsheet_(monthlyFolder, title) {
  const it = monthlyFolder.getFilesByName(title);
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed() && f.getMimeType() === MimeType.GOOGLE_SHEETS) {
      return SpreadsheetApp.openById(f.getId());
    }
  }
  const ss = SpreadsheetApp.create(title);
  const file = DriveApp.getFileById(ss.getId());
  file.moveTo(monthlyFolder);
  return ss;
}

function pb_writeMonthlySpreadsheetContent_(ss, ymKey, txList, accMaps, accounts, fixedCosts, budgetVal, aggregationStartDate) {
  const startDateStr = String(aggregationStartDate || '').slice(0, 10);
  const accMap = accMaps.nameMap;
  const accObjMap = accMaps.objMap;
  const sorted = txList.slice().sort(function (a, b) {
    const da = String(a.date || '');
    const db = String(b.date || '');
    if (da !== db) return da < db ? -1 : 1;
    const ca = String(a.createdAt || '');
    const cb = String(b.createdAt || '');
    return ca < cb ? -1 : (ca > cb ? 1 : 0);
  });

  let detailSheet = ss.getSheetByName('日別明細');
  if (!detailSheet) {
    detailSheet = ss.getSheets()[0];
    detailSheet.setName('日別明細');
  }
  detailSheet.clearContents();

  const detailRows = [[
    '日付', '曜日', '区分', '種別', '大項目', '小項目', '金額(円)', '支払元・口座', '移動先口座', 'メモ・内容', '集計対象'
  ]];

  let totalIncome = 0;
  let totalExpense = 0;
  let variableExpense = 0;
  let fixedExpense = 0;
  const catTotals = {};
  const accSpendTotals = {};

  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i];
    const amt = Number(t.amount) || 0;
    const typeLabel = t.type === 'income' ? '収入' : (t.type === 'transfer' ? '振替・引落' : '支出');
    const isFixed = pb_isFixedTx_(t);
    const kindLabel = t.type === 'expense' ? (isFixed ? '固定費' : '変動費') : '';
    const isPreStart = Boolean(startDateStr && String(t.date || '').slice(0, 10) < startDateStr);
    const isReserveAlloc = pb_isReserveAllocTx_(t, accObjMap);
    const isExcluded = (t.type === 'transfer' || isReserveAlloc || t.excludeFromBudget === true || isPreStart);
    const countFlag = t.type === 'transfer'
      ? '除外(振替/引落)'
      : (isReserveAlloc
        ? '除外(積立枠)'
        : (t.excludeFromBudget === true
          ? '除外(集計外)'
          : (isPreStart ? '除外(開始前)' : '集計対象')));
    const fromName = accMap[t.fromAccountId] || (t.fromAccountId || '');
    const toName = accMap[t.toAccountId] || (t.toAccountId || '');
    const catName = String(t.category || (t.type === 'transfer' ? '振替・資金移動' : '未分類'));
    const subName = String(t.subCategory || '');
    const memo = String(t.description || t.memo || '');

    detailRows.push([
      String(t.date || ''),
      pb_getWeekdayJa_(t.date),
      typeLabel,
      kindLabel,
      catName,
      subName,
      amt,
      fromName,
      toName,
      memo,
      countFlag
    ]);

    if (!isExcluded) {
      if (t.type === 'income') {
        totalIncome += amt;
      } else {
        totalExpense += amt;
        if (isFixed) {
          fixedExpense += amt;
        } else {
          variableExpense += amt;
        }
        catTotals[catName] = (catTotals[catName] || 0) + amt;
        const payKey = fromName || '未指定';
        accSpendTotals[payKey] = (accSpendTotals[payKey] || 0) + amt;
      }
    }
  }

  detailSheet.getRange(1, 1, detailRows.length, detailRows[0].length).setValues(detailRows);
  detailSheet.setFrozenRows(1);

  const summarySheet = ss.getSheetByName('月間サマリー') || ss.insertSheet('月間サマリー');
  summarySheet.clearContents();

  const ymLabel = ymKey.slice(0, 4) + '年' + Number(ymKey.slice(4, 6)) + '月';
  const summaryRows = [
    ['項目', '金額・値', '補足'],
    ['対象月', ymLabel, '自動同期（あしあと ' + APP_VERSION + '）'],
    ['収入合計', totalIncome, '振替を除く収入'],
    ['支出合計', totalExpense, 'カード引落・チャージ振替・積立枠移動は二重計上防止のため除外'],
    ['うち変動費', variableExpense, budgetVal > 0 ? ('予算 ' + budgetVal + '円 / 残 ' + (budgetVal - variableExpense) + '円') : '予算未設定'],
    ['うち固定費', fixedExpense, ''],
    ['月間収支（収入-支出）', totalIncome - totalExpense, ''],
    ['', '', ''],
    ['【費目別 支出内訳】', '金額(円)', '構成比']
  ];

  const catKeys = Object.keys(catTotals).sort(function (a, b) { return catTotals[b] - catTotals[a]; });
  for (let c = 0; c < catKeys.length; c++) {
    const ck = catKeys[c];
    const cv = catTotals[ck];
    const pct = totalExpense > 0 ? Math.round((cv / totalExpense) * 1000) / 10 + '%' : '0%';
    summaryRows.push([ck, cv, pct]);
  }

  summaryRows.push(['', '', '']);
  summaryRows.push(['【支払元別 支出合計】', '金額(円)', '']);
  const payKeys = Object.keys(accSpendTotals).sort(function (a, b) { return accSpendTotals[b] - accSpendTotals[a]; });
  for (let p = 0; p < payKeys.length; p++) {
    summaryRows.push([payKeys[p], accSpendTotals[payKeys[p]], '']);
  }

  summaryRows.push(['', '', '']);
  summaryRows.push(['【口座・資産 残高（最新時点）】', '残高(円)', '種別']);
  for (let a = 0; a < accounts.length; a++) {
    const acc = accounts[a];
    if (!acc) continue;
    summaryRows.push([String(acc.name || ''), Number(acc.balance) || 0, pb_formatAccountTypeJa_(acc.type)]);
  }

  if (fixedCosts.length > 0) {
    summaryRows.push(['', '', '']);
    summaryRows.push(['【登録済みの固定費】', '月額(円)', '計上日・支払元']);
    for (let fc = 0; fc < fixedCosts.length; fc++) {
      const fItem = fixedCosts[fc];
      if (!fItem) continue;
      const dayVal = fItem.dayOfMonth || fItem.day || 1;
      const accNm = accMap[fItem.fromAccountId || fItem.accountId] || '';
      summaryRows.push([
        String(fItem.name || fItem.title || fItem.category || '固定費'),
        Number(fItem.amount) || 0,
        '毎月' + dayVal + '日' + (accNm ? ' / ' + accNm : '')
      ]);
    }
  }

  summarySheet.getRange(1, 1, summaryRows.length, 3).setValues(summaryRows);
  summarySheet.setFrozenRows(1);
}

function pb_syncMonthlySpreadsheets_(rootFolder, payload, jstDateStr) {
  const kStore = payload.kakeiboStore || {};
  const kSettings = payload.kakeiboSettings || {};
  const txs = Array.isArray(kStore.transactions) ? kStore.transactions : [];
  const accounts = Array.isArray(kStore.accounts) ? kStore.accounts : [];
  const fixedCosts = pb_getRecurringRules_(kStore);
  const accMaps = pb_buildAccountMaps_(accounts);

  const byMonth = {};
  const currentYm = String(jstDateStr || '').slice(0, 7).replace('-', '');
  if (/^\d{6}$/.test(currentYm)) byMonth[currentYm] = [];
  for (let i = 0; i < txs.length; i++) {
    const tx = txs[i];
    if (!tx || !tx.date) continue;
    const ym = String(tx.date).slice(0, 7).replace('-', '');
    if (!/^\d{6}$/.test(ym)) continue;
    if (!byMonth[ym]) byMonth[ym] = [];
    byMonth[ym].push(tx);
  }

  const monthKeys = Object.keys(byMonth).sort().reverse();
  if (monthKeys.length === 0) return [];

  const props = PropertiesService.getScriptProperties();
  const propKey = PB_PROP_MONTH_HASHES_KEY + '_' + rootFolder.getId();
  let prevHashes = {};
  try {
    const rawH = props.getProperty(propKey);
    if (rawH) prevHashes = JSON.parse(rawH) || {};
  } catch (ignore) {}

  const monthlyFolder = pb_getOrCreateSubfolder_(rootFolder, PB_MONTHLY_SHEETS_SUBFOLDER_NAME);
  const updatedMonths = [];
  const budgetVal = Number(kSettings.monthlyBudget) || 0;

  for (let m = 0; m < monthKeys.length; m++) {
    if (updatedMonths.length >= PB_MAX_MONTHLY_SHEETS_PER_RUN) break;
    const ymKey = monthKeys[m];
    const list = byMonth[ymKey];
    const mHash = pb_computeMonthHash_(list, ymKey === currentYm ? budgetVal : 0, ymKey === currentYm ? accounts : [], ymKey === currentYm ? fixedCosts : []);
    if (prevHashes[ymKey] === mHash) continue;

    const sheetTitle = ymKey + '_あしあと家計簿';
    const ss = pb_getOrCreateMonthlySpreadsheet_(monthlyFolder, sheetTitle);
    pb_writeMonthlySpreadsheetContent_(ss, ymKey, list, accMaps, accounts, fixedCosts, budgetVal, kStore.aggregationStartDate || '');
    prevHashes[ymKey] = mHash;
    updatedMonths.push(ymKey);
  }

  if (updatedMonths.length > 0) {
    try { props.setProperty(propKey, JSON.stringify(prevHashes)); } catch (ignore) {}
  }
  return updatedMonths;
}

function pb_getOrCreateGeminiReportDoc_(rootFolder, ownerName) {
  const props = PropertiesService.getScriptProperties();
  const docPropKey = PB_PROP_GEMINI_DOC_ID_KEY + '_' + rootFolder.getId();
  const docTitle = ownerName ? (PB_GEMINI_REPORT_DOC_NAME + '（' + ownerName + '）') : PB_GEMINI_REPORT_DOC_NAME;
  const savedId = props.getProperty(docPropKey);
  if (savedId) {
    try {
      const fById = DriveApp.getFileById(savedId);
      if (fById && !fById.isTrashed()) {
        if (ownerName && fById.getName() !== docTitle) {
          try { fById.setName(docTitle); } catch (ignore) {}
        }
        return DocumentApp.openById(savedId);
      }
    } catch (ignore) {}
  }
  const searchNames = [docTitle, PB_GEMINI_REPORT_DOC_NAME];
  for (let si = 0; si < searchNames.length; si++) {
    const it = rootFolder.getFilesByName(searchNames[si]);
    while (it.hasNext()) {
      const f = it.next();
      if (!f.isTrashed() && f.getMimeType() === MimeType.GOOGLE_DOCS) {
        if (ownerName && f.getName() !== docTitle) {
          try { f.setName(docTitle); } catch (ignore) {}
        }
        try { props.setProperty(docPropKey, f.getId()); } catch (ignore) {}
        return DocumentApp.openById(f.getId());
      }
    }
  }
  const doc = DocumentApp.create(docTitle);
  const docFile = DriveApp.getFileById(doc.getId());
  docFile.moveTo(rootFolder);
  try { props.setProperty(docPropKey, doc.getId()); } catch (ignore) {}
  return doc;
}

function pb_updateGeminiFinanceReportDoc_(rootFolder, payload, jstDateStr) {
  const kStore = payload.kakeiboStore || {};
  const kSettings = payload.kakeiboSettings || {};
  const txs = Array.isArray(kStore.transactions) ? kStore.transactions : [];
  const accounts = Array.isArray(kStore.accounts) ? kStore.accounts : [];
  const fixedCosts = pb_getRecurringRules_(kStore);
  const accMaps = pb_buildAccountMaps_(accounts);
  const accMap = accMaps.nameMap;
  const accObjMap = accMaps.objMap;

  const ownerName = payload.owner === 'saya' ? 'さや' : 'ゆうと';
  const curYm = String(jstDateStr || '').slice(0, 7);
  const budgetVal = Number(kSettings.monthlyBudget) || 0;
  const startDateStr = String(kStore.aggregationStartDate || '').slice(0, 10);

  // 家計簿データに変化がなければGoogleドキュメント再生成をスキップして高速化
  const props = PropertiesService.getScriptProperties();
  const repPropKey = PB_PROP_REPORT_HASH_KEY + '_' + rootFolder.getId();
  const repHash = jstDateStr + '|' + pb_computeMonthHash_(txs, budgetVal, accounts, fixedCosts);
  if (props.getProperty(repPropKey) === repHash) {
    return false;
  }

  const monthStats = {};
  const curMonthCats = {};
  const curMonthPaySources = {};
  const recentDaily = [];
  const cutoffMs = Date.now() - 45 * 86400000;

  for (let i = 0; i < txs.length; i++) {
    const t = txs[i];
    if (!t || !t.date) continue;
    const ym = String(t.date).slice(0, 7);
    const amt = Number(t.amount) || 0;
    const isPreStart = Boolean(startDateStr && String(t.date).slice(0, 10) < startDateStr);
    const isReserveAlloc = pb_isReserveAllocTx_(t, accObjMap);
    const isExcluded = (t.type === 'transfer' || isReserveAlloc || t.excludeFromBudget === true || isPreStart);

    if (!monthStats[ym]) {
      monthStats[ym] = { income: 0, expense: 0, variable: 0, fixed: 0, cats: {} };
    }
    if (!isExcluded) {
      if (t.type === 'income') {
        monthStats[ym].income += amt;
      } else {
        monthStats[ym].expense += amt;
        if (pb_isFixedTx_(t)) {
          monthStats[ym].fixed += amt;
        } else {
          monthStats[ym].variable += amt;
        }
        const cName = String(t.category || '未分類');
        monthStats[ym].cats[cName] = (monthStats[ym].cats[cName] || 0) + amt;
        if (ym === curYm) {
          curMonthCats[cName] = (curMonthCats[cName] || 0) + amt;
          const pName = accMap[t.fromAccountId] || '未指定';
          curMonthPaySources[pName] = (curMonthPaySources[pName] || 0) + amt;
        }
      }
    }

    const dMs = Date.parse(String(t.date) + 'T00:00:00+09:00') || 0;
    if (dMs >= cutoffMs) recentDaily.push(t);
  }

  recentDaily.sort(function (a, b) {
    return String(a.date) < String(b.date) ? 1 : (String(a.date) > String(b.date) ? -1 : 0);
  });

  const curStat = monthStats[curYm] || { income: 0, expense: 0, variable: 0, fixed: 0, cats: {} };
  const lines = [];
  lines.push('【あしあと 家計相談レポート（' + ownerName + '専用・自動更新）】');
  lines.push('最終更新: ' + jstDateStr + ' / 全明細数: ' + txs.length + '件');
  lines.push('※クレジットカードの「カード引落」や電子マネーへの「チャージ（振替）」・積立枠移動は二重計上防止のため支出集計から除外済みです。');
  lines.push('※過去の各月の全明細は同フォルダ内の「月別家計簿 / YYYYMM_あしあと家計簿」スプレッドシートに保存されています。');
  lines.push('');

  lines.push('■ 1. 今月（' + curYm + '）のサマリー');
  lines.push('- 収入合計: ' + pb_formatYen_(curStat.income));
  lines.push('- 支出合計: ' + pb_formatYen_(curStat.expense) + '（変動費 ' + pb_formatYen_(curStat.variable) + ' / 固定費 ' + pb_formatYen_(curStat.fixed) + '）');
  if (budgetVal > 0) {
    const rem = budgetVal - curStat.variable;
    lines.push('- 変動費予算: ' + pb_formatYen_(budgetVal) + ' → 残り ' + pb_formatYen_(rem) + (rem < 0 ? '（予算オーバー）' : ''));
  }
  lines.push('- 今月収支: ' + pb_formatYen_(curStat.income - curStat.expense));
  lines.push('');

  lines.push('■ 2. 今月（' + curYm + '）の費目別支出');
  const cKeys = Object.keys(curMonthCats).sort(function (a, b) { return curMonthCats[b] - curMonthCats[a]; });
  if (cKeys.length === 0) {
    lines.push('- まだ支出明細がありません');
  } else {
    for (let ci = 0; ci < cKeys.length; ci++) {
      const ck = cKeys[ci];
      const pct = curStat.expense > 0 ? Math.round((curMonthCats[ck] / curStat.expense) * 100) : 0;
      lines.push('- ' + ck + ': ' + pb_formatYen_(curMonthCats[ck]) + '（' + pct + '%）');
    }
  }
  lines.push('');

  lines.push('■ 3. 今月の支払元別支出（PayPay・クレカ・現金等）');
  const pKeys = Object.keys(curMonthPaySources).sort(function (a, b) { return curMonthPaySources[b] - curMonthPaySources[a]; });
  for (let pi = 0; pi < pKeys.length; pi++) {
    lines.push('- ' + pKeys[pi] + ': ' + pb_formatYen_(curMonthPaySources[pKeys[pi]]));
  }
  lines.push('');

  lines.push('■ 4. 過去6ヶ月の月別推移');
  const ymSorted = Object.keys(monthStats).sort().reverse().slice(0, 6);
  for (let yi = 0; yi < ymSorted.length; yi++) {
    const yk = ymSorted[yi];
    const st = monthStats[yk];
    lines.push('- ' + yk + ': 収入 ' + pb_formatYen_(st.income) + ' / 支出 ' + pb_formatYen_(st.expense) + '（変動 ' + pb_formatYen_(st.variable) + '・固定 ' + pb_formatYen_(st.fixed) + '） / 収支 ' + pb_formatYen_(st.income - st.expense));
  }
  lines.push('');

  lines.push('■ 5. 現在の口座・資産残高');
  let liquidTotal = 0;
  for (let ai = 0; ai < accounts.length; ai++) {
    const ac = accounts[ai];
    if (!ac) continue;
    const bal = Number(ac.balance) || 0;
    if (ac.type === 'bank' || ac.type === 'cash' || ac.type === 'emoney' || ac.type === 'savings') {
      liquidTotal += bal;
    }
    lines.push('- ' + ac.name + '（' + pb_formatAccountTypeJa_(ac.type) + '）: ' + pb_formatYen_(bal));
  }
  lines.push('- 現金・銀行・電子マネー合計: ' + pb_formatYen_(liquidTotal));
  lines.push('');

  if (fixedCosts.length > 0) {
    lines.push('■ 6. 毎月の固定費設定');
    for (let fi = 0; fi < fixedCosts.length; fi++) {
      const fc = fixedCosts[fi];
      if (!fc) continue;
      const dayVal = fc.dayOfMonth || fc.day || 1;
      const accNm = accMap[fc.fromAccountId || fc.accountId] || '';
      lines.push('- ' + (fc.name || fc.title || fc.category || '固定費') + ': ' + pb_formatYen_(Number(fc.amount) || 0) + '（毎月' + dayVal + '日' + (accNm ? ' / ' + accNm : '') + '）');
    }
    lines.push('');
  }

  lines.push('■ 7. 直近45日間の日別明細（新しい順）');
  const limit = Math.min(recentDaily.length, 150);
  for (let ri = 0; ri < limit; ri++) {
    const rt = recentDaily[ri];
    const rType = rt.type === 'income' ? '[収入]' : (rt.type === 'transfer' ? '[振替/集計外]' : (pb_isFixedTx_(rt) ? '[固定費]' : '[支出]'));
    const rFrom = accMap[rt.fromAccountId] || '';
    const rDesc = String(rt.description || rt.memo || '').trim();
    const rCat = String(rt.category || '') + (rt.subCategory ? '/' + rt.subCategory : '');
    lines.push(
      rt.date + ' ' + rType + ' ' + rCat + ' ' + pb_formatYen_(Number(rt.amount) || 0) +
      (rFrom ? '（' + rFrom + '）' : '') +
      (rDesc ? ' ' + rDesc : '')
    );
  }

  const doc = pb_getOrCreateGeminiReportDoc_(rootFolder, ownerName);
  const body = doc.getBody();
  body.clear();
  body.setText(lines.join('\n'));
  doc.saveAndClose();
  try { props.setProperty(repPropKey, repHash); } catch (ignore) {}
  return true;
}

const PB_FULL_LATEST_FILENAME = 'ashiato_full_latest.json';

function pb_readJsonFileSafe_(folder, filename) {
  try {
    const f = pb_findFileByExactName_(folder, filename);
    if (!f) return null;
    const parsed = JSON.parse(f.getBlob().getDataAsString('UTF-8'));
    return (parsed && typeof parsed === 'object') ? parsed : null;
  } catch (ignore) {
    return null;
  }
}

function pb_listFullAppBackupFiles_(folder) {
  const out = [];
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    const name = f.getName();
    const isLatest = name === PB_FULL_LATEST_FILENAME || /^ashiato_full_latest_(?:yuto|saya)\.json$/.test(name);
    const dateMatch = name.match(/^ashiato_(?:backup|preupdate)_(?:all|yuto|saya)_(\d{4}-\d{2}-\d{2})\.json$/);
    if (!isLatest && !dateMatch) continue;
    out.push({
      fileId: f.getId(),
      name: name,
      isLatest: name === PB_FULL_LATEST_FILENAME,
      snapshotDate: dateMatch ? dateMatch[1] : null,
      updatedAt: f.getLastUpdated().toISOString(),
      sizeBytes: f.getSize()
    });
  }
  out.sort(function (a, b) {
    if (a.isLatest && !b.isLatest) return -1;
    if (!a.isLatest && b.isLatest) return 1;
    return a.updatedAt < b.updatedAt ? 1 : (a.updatedAt > b.updatedAt ? -1 : 0);
  });
  return out;
}

/**
 * ゆうと（01_ゆうと用）・さや（02_さや用）・アプリ全体（03_アプリ全体のデータ保存）を統合した
 * 2人分完全版JSON（ashiato_full_backup_v2）を組み立てて保存する
 */
function pb_buildAndSaveCombinedFullAppJson_(incomingFull, fullFolderTarget, jstDateStr, savedAtIso) {
  const parsed = pb_parseFolderTarget_(fullFolderTarget || PB_DEFAULT_FOLDER_FULL_APP, '');
  const fullFolder = pb_resolveBackupFolder_(parsed.folderName, parsed.folderId || PB_DEFAULT_FOLDER_FULL_APP);
  const yutoFolder = pb_resolveBackupFolder_('01_ゆうと用', PB_DEFAULT_FOLDER_YUTO);
  const sayaFolder = pb_resolveBackupFolder_('02_さや用', PB_DEFAULT_FOLDER_SAYA);

  const prevFull =
    pb_readJsonFileSafe_(fullFolder, PB_FULL_LATEST_FILENAME) ||
    pb_readJsonFileSafe_(fullFolder, 'ashiato_full_latest_yuto.json') ||
    pb_readJsonFileSafe_(fullFolder, 'ashiato_full_latest_saya.json') ||
    {};

  const yutoPersonal = pb_readJsonFileSafe_(yutoFolder, PB_LATEST_BACKUP_FILENAME);
  const sayaPersonal = pb_readJsonFileSafe_(sayaFolder, PB_LATEST_BACKUP_FILENAME);

  const inc = (incomingFull && typeof incomingFull === 'object') ? incomingFull : {};
  const incOwner = String(inc.owner || '').toLowerCase();

  // ゆうと分・さや分それぞれの最新家計簿と設定を決定（受信した最新データを最優先しつつ相手側も必ず統合）
  let kakeiboYuto = (yutoPersonal && yutoPersonal.kakeiboStore) || prevFull.kakeiboYuto || (prevFull.owner === 'yuto' ? prevFull.kakeiboStore : null) || null;
  let kakeiboSettingsYuto = (yutoPersonal && yutoPersonal.kakeiboSettings) || prevFull.kakeiboSettingsYuto || (prevFull.owner === 'yuto' ? prevFull.kakeiboSettings : {}) || {};
  let personalSettingsYuto = (yutoPersonal && yutoPersonal.personalSettings) || prevFull.personalSettingsYuto || null;

  let kakeiboSaya = (sayaPersonal && sayaPersonal.kakeiboStore) || prevFull.kakeiboSaya || (prevFull.owner === 'saya' ? prevFull.kakeiboStore : null) || null;
  let kakeiboSettingsSaya = (sayaPersonal && sayaPersonal.kakeiboSettings) || prevFull.kakeiboSettingsSaya || (prevFull.owner === 'saya' ? prevFull.kakeiboSettings : {}) || {};
  let personalSettingsSaya = (sayaPersonal && sayaPersonal.personalSettings) || prevFull.personalSettingsSaya || null;

  if (inc.kakeiboYuto && Array.isArray(inc.kakeiboYuto.accounts)) kakeiboYuto = inc.kakeiboYuto;
  if (inc.kakeiboSettingsYuto && typeof inc.kakeiboSettingsYuto === 'object') kakeiboSettingsYuto = inc.kakeiboSettingsYuto;
  if (inc.kakeiboSaya && Array.isArray(inc.kakeiboSaya.accounts)) kakeiboSaya = inc.kakeiboSaya;
  if (inc.kakeiboSettingsSaya && typeof inc.kakeiboSettingsSaya === 'object') kakeiboSettingsSaya = inc.kakeiboSettingsSaya;

  if (incOwner === 'yuto' && inc.kakeiboStore && Array.isArray(inc.kakeiboStore.accounts)) {
    kakeiboYuto = inc.kakeiboStore;
    if (inc.kakeiboSettings) kakeiboSettingsYuto = inc.kakeiboSettings;
  } else if (incOwner === 'saya' && inc.kakeiboStore && Array.isArray(inc.kakeiboStore.accounts)) {
    kakeiboSaya = inc.kakeiboStore;
    if (inc.kakeiboSettings) kakeiboSettingsSaya = inc.kakeiboSettings;
  }

  // ペアカレ・共通設定は受信データを優先（なければ前回の全体JSONを保持）
  // 静的画像データ（metadata.welcomeImageConfig 約1MB）は写真非含有バックアップでは除外してJSONを約1/3に軽量化
  let paircalStore = (inc.paircalStore && typeof inc.paircalStore === 'object')
    ? inc.paircalStore
    : (prevFull.paircalStore || null);
  if (paircalStore && !inc.splashMedia && paircalStore.metadata && paircalStore.metadata.welcomeImageConfig) {
    const cleanMeta = Object.assign({}, paircalStore.metadata);
    delete cleanMeta.welcomeImageConfig;
    paircalStore = Object.assign({}, paircalStore, { metadata: cleanMeta });
  }
  const paircalMetaLs = (inc.paircalMetaLs && typeof inc.paircalMetaLs === 'object' && Object.keys(inc.paircalMetaLs).length > 0)
    ? inc.paircalMetaLs
    : (prevFull.paircalMetaLs || {});
  const hubConfig = (inc.hubConfig && typeof inc.hubConfig === 'object')
    ? inc.hubConfig
    : (prevFull.hubConfig || null);

  const yutoTxCount = (kakeiboYuto && Array.isArray(kakeiboYuto.transactions)) ? kakeiboYuto.transactions.length : 0;
  const sayaTxCount = (kakeiboSaya && Array.isArray(kakeiboSaya.transactions)) ? kakeiboSaya.transactions.length : 0;
  const paircalEventCount = (paircalStore && paircalStore.events && typeof paircalStore.events === 'object')
    ? Object.keys(paircalStore.events).length
    : 0;

  const combined = {
    format: 'ashiato_full_backup_v2',
    appName: 'あしあと',
    version: APP_VERSION,
    exportedAt: savedAtIso,
    savedAt: savedAtIso,
    owner: incOwner === 'saya' ? 'saya' : (incOwner === 'yuto' ? 'yuto' : 'all'),
    includesBothOwners: true,
    summary: {
      yutoTxCount: yutoTxCount,
      sayaTxCount: sayaTxCount,
      paircalEventCount: paircalEventCount,
      snapshotDate: jstDateStr
    },
    hubConfig: hubConfig,
    // 2人分の家計簿＆個人設定を完全収録
    kakeiboYuto: kakeiboYuto,
    kakeiboSettingsYuto: kakeiboSettingsYuto,
    personalSettingsYuto: personalSettingsYuto,
    kakeiboSaya: kakeiboSaya,
    kakeiboSettingsSaya: kakeiboSettingsSaya,
    personalSettingsSaya: personalSettingsSaya,
    // 旧v1復元互換用（操作者の家計簿もトップレベルに保持）
    kakeiboStore: incOwner === 'saya' ? (kakeiboSaya || kakeiboYuto) : (kakeiboYuto || kakeiboSaya),
    kakeiboSettings: incOwner === 'saya' ? kakeiboSettingsSaya : kakeiboSettingsYuto,
    paircalStore: paircalStore,
    paircalMetaLs: paircalMetaLs,
    splashMedia: inc.splashMedia || null
  };

  const jsonStr = JSON.stringify(combined);
  pb_upsertJsonFile_(fullFolder, PB_FULL_LATEST_FILENAME, jsonStr);
  const dailyName = 'ashiato_backup_all_' + jstDateStr + '.json';
  pb_upsertJsonFile_(fullFolder, dailyName, jsonStr);
  pb_pruneOldDailyFiles_(fullFolder, /^ashiato_backup_all_\d{4}-\d{2}-\d{2}\.json$/, PB_MAX_DAILY_SNAPSHOTS);

  return {
    folderName: fullFolder.getName(),
    folderId: fullFolder.getId(),
    folderUrl: fullFolder.getUrl(),
    latestName: PB_FULL_LATEST_FILENAME,
    dailyName: dailyName,
    summary: combined.summary,
    combinedPayload: combined
  };
}

/**
 * 毎日 0:00 (JST) 自動実行トリガー登録用（古い単発テストや重複トリガーをすべて削除して毎日0時トリガーを1つだけ確実に作成）
 */
function setupMidnightDailyBackupTrigger() {
  const existing = ScriptApp.getProjectTriggers();
  for (let i = 0; i < existing.length; i++) {
    const tr = existing[i];
    if (tr.getHandlerFunction() === 'runMidnightDailyBackupJob') {
      try { ScriptApp.deleteTrigger(tr); } catch (ignore) {}
    }
  }
  ScriptApp.newTrigger('runMidnightDailyBackupJob')
    .timeBased()
    .everyDays(1)
    .atHour(0)
    .nearMinute(5)
    .inTimezone('Asia/Tokyo')
    .create();
  const active = ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'runMidnightDailyBackupJob'; })
    .map(function (t) { return { id: t.getUniqueId(), handler: t.getHandlerFunction() }; });
  return { ok: true, status: 'ok', schedule: 'daily 00:05 Asia/Tokyo', triggerCount: active.length, triggers: active };
}

/**
 * 毎日 0:00 (JST) に自動実行される定期バックアップジョブ
 * - 01_ゆうと用：最新JSONから日別スナップショット＋月別スプシ＋Geminiレポートを確実更新
 * - 02_さや用：最新JSONから日別スナップショット＋月別スプシ＋Geminiレポートを確実更新
 * - 03_アプリ全体のデータ保存：ゆうと＋さや＋ペアカレ統合JSON（日別＋最新）を確実更新
 */
function runMidnightDailyBackupJob() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) {
    Logger.log('runMidnightDailyBackupJob: ロック取得失敗のためスキップ');
    return { ok: false, skipped: true };
  }
  try {
    const now = new Date();
    const savedAtIso = now.toISOString();
    const jstDateStr = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd');
    const results = {};

    const targets = [
      { owner: 'yuto', folderId: PB_DEFAULT_FOLDER_YUTO, label: '01_ゆうと用' },
      { owner: 'saya', folderId: PB_DEFAULT_FOLDER_SAYA, label: '02_さや用' }
    ];

    for (let i = 0; i < targets.length; i++) {
      const tg = targets[i];
      try {
        const folder = pb_resolveBackupFolder_(tg.label, tg.folderId);
        const latestObj = pb_readJsonFileSafe_(folder, PB_LATEST_BACKUP_FILENAME);
        if (latestObj && latestObj.kakeiboStore) {
          latestObj.owner = tg.owner;
          const jsonStr = JSON.stringify(latestObj);
          pb_upsertJsonFile_(folder, PB_DAILY_PREFIX + jstDateStr + '.json', jsonStr);
          pb_pruneOldDailyFiles_(folder, /^ashiato_personal_\d{4}-\d{2}-\d{2}\.json$/, PB_MAX_DAILY_SNAPSHOTS);
          const months = pb_syncMonthlySpreadsheets_(folder, latestObj, jstDateStr);
          const repUpdated = pb_updateGeminiFinanceReportDoc_(folder, latestObj, jstDateStr);
          results[tg.owner] = { ok: true, months: months, reportUpdated: repUpdated, txCount: pb_countTransactions_(latestObj) };
        } else {
          results[tg.owner] = { ok: true, skippedEmpty: true };
        }
      } catch (err) {
        results[tg.owner] = { ok: false, error: String(err && err.message ? err.message : err) };
      }
    }

    // 03_アプリ全体のデータ保存へ 2人分統合の日別バックアップを作成
    try {
      const fullRes = pb_buildAndSaveCombinedFullAppJson_(null, PB_DEFAULT_FOLDER_FULL_APP, jstDateStr, savedAtIso);
      results.fullApp = { ok: true, dailyName: fullRes.dailyName, summary: fullRes.summary };
    } catch (fErr) {
      results.fullApp = { ok: false, error: String(fErr && fErr.message ? fErr.message : fErr) };
    }

    Logger.log('runMidnightDailyBackupJob 完了 (' + jstDateStr + '): ' + JSON.stringify(results));
    return { ok: true, date: jstDateStr, results: results };
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function pb_handlePersonalDriveAction_(action, body) {
  if (action === 'setupMidnightBackupTrigger') {
    return setupMidnightDailyBackupTrigger();
  }

  if (action === 'scheduleOneShotBackupTest') {
    const iso = String((body && body.isoTime) || '').trim();
    const dt = iso ? new Date(iso) : new Date(Date.now() + 2 * 60 * 1000);
    if (isNaN(dt.getTime())) {
      return { ok: false, status: 'error', error: '無効な日時です: ' + iso };
    }
    const tr = ScriptApp.newTrigger('runMidnightDailyBackupJob').timeBased().at(dt).create();
    return {
      ok: true,
      status: 'ok',
      triggerId: tr.getUniqueId(),
      scheduledAtJst: Utilities.formatDate(dt, 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss'),
      totalTriggers: ScriptApp.getProjectTriggers().length
    };
  }

  if (action === 'preUpdateBackup') {
    const lockPre = LockService.getScriptLock();
    if (!lockPre.tryLock(20000)) {
      return { ok: false, status: 'error', error: '別のバックアップ処理が実行中です。数秒後にお試しください。' };
    }
    try {
      const now = new Date();
      const savedAtIso = now.toISOString();
      const jstDateStr = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd');
      const note = String((body && body.note) || 'antigravity_preupdate');
      const out = { date: jstDateStr, note: note, savedAt: savedAtIso, yuto: null, saya: null, fullApp: null };

      const targets = [
        { key: 'yuto', folderId: PB_DEFAULT_FOLDER_YUTO, label: '01_ゆうと用' },
        { key: 'saya', folderId: PB_DEFAULT_FOLDER_SAYA, label: '02_さや用' }
      ];
      for (let i = 0; i < targets.length; i++) {
        const tg = targets[i];
        const folder = pb_resolveBackupFolder_(tg.label, tg.folderId);
        const latestObj = pb_readJsonFileSafe_(folder, PB_LATEST_BACKUP_FILENAME);
        if (latestObj && latestObj.kakeiboStore) {
          latestObj.preUpdateNote = note;
          latestObj.preUpdateSavedAt = savedAtIso;
          const fname = 'ashiato_preupdate_' + jstDateStr + '.json';
          pb_upsertJsonFile_(folder, fname, JSON.stringify(latestObj));
          pb_pruneOldDailyFiles_(folder, /^ashiato_preupdate_\d{4}-\d{2}-\d{2}\.json$/, PB_MAX_DAILY_SNAPSHOTS);
          out[tg.key] = { folderName: folder.getName(), fileName: fname, txCount: pb_countTransactions_(latestObj) };
        } else {
          out[tg.key] = { folderName: folder.getName(), skippedEmpty: true };
        }
      }

      // 03_アプリ全体のデータ保存：同日ファイル（ashiato_preupdate_all_YYYY-MM-DD.json）を最新で上書き更新
      const fullRes = pb_buildAndSaveCombinedFullAppJson_(null, PB_DEFAULT_FOLDER_FULL_APP, jstDateStr, savedAtIso);
      const fullFolder = pb_resolveBackupFolder_('03_アプリ全体のデータ保存', PB_DEFAULT_FOLDER_FULL_APP);
      const preFullName = 'ashiato_preupdate_all_' + jstDateStr + '.json';
      fullRes.combinedPayload.preUpdateNote = note;
      pb_upsertJsonFile_(fullFolder, preFullName, JSON.stringify(fullRes.combinedPayload));
      pb_pruneOldDailyFiles_(fullFolder, /^ashiato_preupdate_all_\d{4}-\d{2}-\d{2}\.json$/, PB_MAX_DAILY_SNAPSHOTS);
      out.fullApp = {
        folderName: fullFolder.getName(),
        fileName: preFullName,
        sizeBytes: JSON.stringify(fullRes.combinedPayload).length,
        summary: fullRes.summary
      };
      return { ok: true, status: 'ok', version: APP_VERSION, result: out };
    } finally {
      try { lockPre.releaseLock(); } catch (ignore) {}
    }
  }

  const owner = String((body && (body.owner || (body.payload && body.payload.owner))) || 'yuto').toLowerCase() === 'saya' ? 'saya' : 'yuto';
  const folderTarget = String((body && (body.folderTarget || body.folderId || body.folderName)) || '').trim();
  const parsedFolder = pb_parseFolderTarget_(folderTarget, owner);

  if (action === 'personalDrivePing' || action === 'personalDriveListBackups') {
    const folderInfo = pb_resolveBackupFolder_(parsedFolder.folderName, parsedFolder.folderId);
    const list = pb_listBackupFilesInFolder_(folderInfo);
    return {
      ok: true,
      status: 'ok',
      action: action,
      version: APP_VERSION,
      folderName: folderInfo.getName(),
      folderId: folderInfo.getId(),
      folderUrl: folderInfo.getUrl(),
      files: list
    };
  }

  if (action === 'listFullAppBackups') {
    const fullSpec = pb_parseFolderTarget_(String((body && body.fullAppFolderTarget) || PB_DEFAULT_FOLDER_FULL_APP), '');
    const fullFolder = pb_resolveBackupFolder_(fullSpec.folderName, fullSpec.folderId || PB_DEFAULT_FOLDER_FULL_APP);
    const list = pb_listFullAppBackupFiles_(fullFolder);
    return {
      ok: true,
      status: 'ok',
      action: action,
      version: APP_VERSION,
      folderName: fullFolder.getName(),
      folderId: fullFolder.getId(),
      folderUrl: fullFolder.getUrl(),
      files: list
    };
  }

  if (action === 'loadFullAppBackupJson') {
    const fullSpec = pb_parseFolderTarget_(String((body && body.fullAppFolderTarget) || PB_DEFAULT_FOLDER_FULL_APP), '');
    const fullFolder = pb_resolveBackupFolder_(fullSpec.folderName, fullSpec.folderId || PB_DEFAULT_FOLDER_FULL_APP);
    const allowedFiles = pb_listFullAppBackupFiles_(fullFolder);
    const targetFileId = String((body && body.fileId) || '').trim();
    let targetFile = null;
    if (targetFileId) {
      const isAllowed = allowedFiles.some(function (it) { return it.fileId === targetFileId; });
      if (!isAllowed) {
        return { ok: false, status: 'error', error: '指定された全体バックアップファイルが見つかりません。' };
      }
      targetFile = DriveApp.getFileById(targetFileId);
      if (targetFile && targetFile.isTrashed()) targetFile = null;
    } else {
      targetFile = pb_findFileByExactName_(fullFolder, PB_FULL_LATEST_FILENAME);
      if (!targetFile && allowedFiles.length > 0) {
        targetFile = DriveApp.getFileById(allowedFiles[0].fileId);
      }
    }
    if (!targetFile) {
      return { ok: true, status: 'ok', found: false, folderName: fullFolder.getName(), payload: null };
    }
    const parsedPayload = JSON.parse(targetFile.getBlob().getDataAsString('UTF-8'));
    return {
      ok: true,
      status: 'ok',
      found: true,
      fileId: targetFile.getId(),
      fileName: targetFile.getName(),
      updatedAt: targetFile.getLastUpdated().toISOString(),
      folderName: fullFolder.getName(),
      folderUrl: fullFolder.getUrl(),
      payload: parsedPayload
    };
  }

  if (action === 'personalDriveLoadBackup') {
    const loadFolder = pb_resolveBackupFolder_(parsedFolder.folderName, parsedFolder.folderId);
    const allowedFiles = pb_listBackupFilesInFolder_(loadFolder);
    const targetFileId = String((body && body.fileId) || '').trim();
    let targetFile = null;
    if (targetFileId) {
      // セキュリティガード：必ず対象バックアップフォルダ配下のファイルのみ許可
      const isAllowed = allowedFiles.some(function (it) { return it.fileId === targetFileId; });
      if (!isAllowed) {
        return { ok: false, status: 'error', error: '指定されたファイルはバックアップフォルダ内に見つかりません。' };
      }
      targetFile = DriveApp.getFileById(targetFileId);
      if (targetFile && targetFile.isTrashed()) targetFile = null;
    } else {
      targetFile = pb_findFileByExactName_(loadFolder, PB_LATEST_BACKUP_FILENAME);
      if (!targetFile && allowedFiles.length > 0) {
        targetFile = DriveApp.getFileById(allowedFiles[0].fileId);
      }
    }
    if (!targetFile) {
      return {
        ok: true,
        status: 'ok',
        found: false,
        folderName: loadFolder.getName(),
        folderUrl: loadFolder.getUrl(),
        payload: null
      };
    }
    const parsedPayload = JSON.parse(targetFile.getBlob().getDataAsString('UTF-8'));
    return {
      ok: true,
      status: 'ok',
      found: true,
      fileId: targetFile.getId(),
      fileName: targetFile.getName(),
      updatedAt: targetFile.getLastUpdated().toISOString(),
      folderName: loadFolder.getName(),
      folderUrl: loadFolder.getUrl(),
      payload: parsedPayload
    };
  }

  const lock = LockService.getScriptLock();
  const locked = lock.tryLock(15000);
  if (!locked) {
    return { ok: false, status: 'error', error: '別のバックアップ処理が実行中です。数秒後にお試しください。' };
  }
  try {
    const now = new Date();
    const savedAtIso = now.toISOString();
    const jstDateStr = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyy-MM-dd');

    if (action === 'saveFullAppBackupJson') {
      const fullPayload = body && body.payload;
      if (!fullPayload || typeof fullPayload !== 'object') {
        return { ok: false, status: 'error', error: '全体バックアップJSONが空です。' };
      }
      // 先に操作者本人の個人フォルダ（01_ゆうと用 / 02_さや用）にも最新家計簿を反映しておく
      const incOwner = String(fullPayload.owner || owner).toLowerCase() === 'saya' ? 'saya' : 'yuto';
      if (fullPayload.kakeiboStore && Array.isArray(fullPayload.kakeiboStore.accounts) && fullPayload.kakeiboStore.transactions && fullPayload.kakeiboStore.transactions.length > 0) {
        try {
          const ownFolder = pb_resolveBackupFolder_(incOwner === 'saya' ? '02_さや用' : '01_ゆうと用', pb_defaultFolderIdForOwner_(incOwner));
          const personalSnap = {
            format: 'ashiato_personal_drive_backup_v1',
            appName: 'あしあと',
            version: APP_VERSION,
            owner: incOwner,
            savedAt: savedAtIso,
            kakeiboStore: fullPayload.kakeiboStore,
            kakeiboSettings: fullPayload.kakeiboSettings || {},
            personalSettings: fullPayload.hubConfig || null
          };
          pb_upsertJsonFile_(ownFolder, PB_LATEST_BACKUP_FILENAME, JSON.stringify(personalSnap));
        } catch (ignore) {}
      }

      const savedFull = pb_buildAndSaveCombinedFullAppJson_(
        fullPayload,
        (body && body.fullAppFolderTarget) || PB_DEFAULT_FOLDER_FULL_APP,
        jstDateStr,
        savedAtIso
      );
      return {
        ok: true,
        status: 'ok',
        version: APP_VERSION,
        savedAt: savedAtIso,
        fullBackup: {
          folderName: savedFull.folderName,
          folderId: savedFull.folderId,
          folderUrl: savedFull.folderUrl,
          latestName: savedFull.latestName,
          dailyName: savedFull.dailyName,
          summary: savedFull.summary
        },
        combinedPayload: Boolean(body && body.returnCombined) ? savedFull.combinedPayload : undefined
      };
    }

    // personalDriveSaveBackup
    const payload = body && body.payload;
    if (!payload || typeof payload !== 'object') {
      return { ok: false, status: 'error', error: 'バックアップデータが空です。' };
    }
    const saveFolder = pb_resolveBackupFolder_(parsedFolder.folderName, parsedFolder.folderId);
    const incomingTxCount = pb_countTransactions_(payload);
    const incomingAccCount = pb_countAccounts_(payload);
    const forceOverwrite = Boolean(body && body.forceOverwrite);

    // 安全ガード：既存バックアップに明細があるのに0件データで上書きする事故を防止
    const existingLatest = pb_findFileByExactName_(saveFolder, PB_LATEST_BACKUP_FILENAME);
    if (existingLatest && incomingTxCount === 0 && !forceOverwrite) {
      try {
        const prevObj = JSON.parse(existingLatest.getBlob().getDataAsString('UTF-8'));
        const prevTxCount = pb_countTransactions_(prevObj);
        if (prevTxCount > 0) {
          return {
            ok: true,
            status: 'ok',
            skippedEmptyOverwrite: true,
            existingTxCount: prevTxCount,
            folderName: saveFolder.getName(),
            folderUrl: saveFolder.getUrl(),
            message: '既存のバックアップ（明細' + prevTxCount + '件）を保護するため、0件データでの上書きをスキップしました。'
          };
        }
      } catch (ignore) {}
    }

    payload.savedAt = savedAtIso;
    payload.backupSummary = {
      owner: owner,
      txCount: incomingTxCount,
      accountCount: incomingAccCount,
      savedAt: savedAtIso
    };

    const jsonStr = JSON.stringify(payload);
    pb_upsertJsonFile_(saveFolder, PB_LATEST_BACKUP_FILENAME, jsonStr);
    pb_upsertJsonFile_(saveFolder, PB_DAILY_PREFIX + jstDateStr + '.json', jsonStr);
    pb_pruneOldDailyFiles_(saveFolder, /^ashiato_personal_\d{4}-\d{2}-\d{2}\.json$/, PB_MAX_DAILY_SNAPSHOTS);

    let updatedMonths = [];
    let reportUpdated = false;
    let exportWarning = '';
    if (payload.kakeiboStore && typeof payload.kakeiboStore === 'object') {
      try {
        updatedMonths = pb_syncMonthlySpreadsheets_(saveFolder, payload, jstDateStr);
      } catch (sheetErr) {
        exportWarning = '月別スプシ更新スキップ: ' + String(sheetErr && sheetErr.message ? sheetErr.message : sheetErr);
      }
      try {
        reportUpdated = pb_updateGeminiFinanceReportDoc_(saveFolder, payload, jstDateStr);
      } catch (docErr) {
        const dMsg = 'Geminiレポート更新スキップ: ' + String(docErr && docErr.message ? docErr.message : docErr);
        exportWarning = exportWarning ? (exportWarning + ' / ' + dMsg) : dMsg;
      }
    }

    // 同時に「03_アプリ全体のデータ保存」へ 2人分統合の全体JSONも自動保存
    let fullBackupInfo = null;
    if (body && body.fullAppPayload && typeof body.fullAppPayload === 'object') {
      try {
        const savedFull = pb_buildAndSaveCombinedFullAppJson_(
          body.fullAppPayload,
          body.fullAppFolderTarget || PB_DEFAULT_FOLDER_FULL_APP,
          jstDateStr,
          savedAtIso
        );
        fullBackupInfo = {
          folderName: savedFull.folderName,
          folderId: savedFull.folderId,
          folderUrl: savedFull.folderUrl,
          latestName: savedFull.latestName,
          dailyName: savedFull.dailyName,
          summary: savedFull.summary
        };
      } catch (fullErr) {
        const fMsg = '全体JSON保存スキップ: ' + String(fullErr && fullErr.message ? fullErr.message : fullErr);
        exportWarning = exportWarning ? (exportWarning + ' / ' + fMsg) : fMsg;
      }
    }

    const afterList = pb_listBackupFilesInFolder_(saveFolder);
    return {
      ok: true,
      status: 'ok',
      version: APP_VERSION,
      savedAt: savedAtIso,
      snapshotDate: jstDateStr,
      txCount: incomingTxCount,
      accountCount: incomingAccCount,
      updatedMonths: updatedMonths,
      reportUpdated: reportUpdated,
      exportWarning: exportWarning || null,
      fullBackup: fullBackupInfo,
      folderName: saveFolder.getName(),
      folderId: saveFolder.getId(),
      folderUrl: saveFolder.getUrl(),
      snapshotCount: afterList.length
    };
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}
