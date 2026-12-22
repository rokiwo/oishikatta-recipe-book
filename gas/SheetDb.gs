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
 * アプリから新しい定番食材／調味料をマスタへ追加し、初期状態で「あり」にする
 */
function addMasterItem_(rawName, rawCategory, rawAliases, initialInStock) {
  const name = String(rawName || '').trim();
  if (!name) throw new Error('追加する食材名を入力してください。');
  const category = String(rawCategory || '野菜').trim() || '野菜';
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
    const category = String(values[i][2] || 'その他').trim();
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
 * 1. 完全一致を最優先
 * 2. 部分一致は長いキーワード優先（誤爆防止）
 */
function matchIngredientByText_(text, masterItems) {
  const normalized = normalizeText_(text);
  if (!normalized) return null;

  const list = masterItems || getMasterItems_();

  // 1. 完全一致
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    for (let j = 0; j < item.keywords.length; j++) {
      if (normalizeText_(item.keywords[j]) === normalized) {
        return item;
      }
    }
  }

  // 2. 部分一致（キーワード長降順）
  let bestMatch = null;
  let bestLen = 0;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    for (let j = 0; j < item.keywords.length; j++) {
      const kw = normalizeText_(item.keywords[j]);
      if (!kw || kw.length < 2) continue;
      if (normalized.indexOf(kw) !== -1 && kw.length > bestLen) {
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
