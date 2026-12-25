/**
 * おいしかったレシピ帳 × 冷蔵庫（本番）
 * ファイル: Config.gs
 * 役割: 定数定義・スクリプトプロパティ管理・初期セットアップ
 */

const APP_VERSION = 'v8.1.0';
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
 * 簡易パスコード検証
 */
function verifyPasscode_(provided) {
  const cfg = getConfig_();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty(PROP_KEYS.PASSCODE)) {
    props.setProperty(PROP_KEYS.PASSCODE, DEFAULT_PASSCODE);
  }
  if (String(provided || '').trim() !== cfg.passcode) {
    throw new Error('合言葉（パスコード）が正しくありません。');
  }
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
