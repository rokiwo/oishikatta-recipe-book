/**
 * おいしかったレシピ帳 バックエンド (Google Apps Script)
 *
 * 主な機能:
 * 1. Googleドライブ内専用フォルダ「おいしかったレシピ帳_データ」へのJSON・画像保存/更新/削除
 * 2. Geminiから「Googleドキュメントにエクスポート」したレシピの自動取り込み（API課金ゼロ・完全無料）
 *    - オーナーのマイドライブ直下にある `[レシピ帳]` / `【レシピ帳】` 付きドキュメント
 *    - 夫婦共有フォルダ（既定: `04_レシピ・料理` ＋ WATCH_FOLDER_IDS で追加したフォルダ）内のドキュメント
 *    - ドキュメント内に貼られた埋め込み画像も自動で吸い出して保存
 * 3. 簡易パスコード（合言葉）認証（スクリプトプロパティ: APP_PASSCODE）
 * 4. スマホ向けWebアプリ（index.html）の HtmlService 配信（GAS URL 1つで完結可能）
 */

const DATA_FOLDER_NAME = 'おいしかったレシピ帳_データ';
const DEFAULT_SHARED_FOLDER_ID = '1KIFa8SbU5iCY3l-qWB0KE5dlpeeINkw1'; // 共有「レシピ集」フォルダ
const IMPORT_LEDGER_FILENAME = '_imported_docs.json';
const INDEX_CACHE_FILENAME = '_index.json';
const COUPLE_FOLDERS_PROP = 'COUPLE_FOLDERS_JSON';
const VALID_CATEGORIES = ['主菜', '副菜', '汁物', 'ご飯・麺', 'スイーツ'];

// ============================================================
// 初回セットアップ・管理用ヘルパー（GASエディタから手動実行）
// ============================================================

/**
 * 【初回に1回実行】簡易パスコードや監視フォルダの初期設定を行います。
 * 必要に応じて下の値を書き換えてから、GASエディタ上部で実行してください。
 */
function setupInitialConfig() {
  const props = PropertiesService.getScriptProperties();

  // 1. パスコード（合言葉）が未設定の場合のみデフォルト値を設定
  if (!props.getProperty('APP_PASSCODE')) {
    props.setProperty('APP_PASSCODE', 'recipe2026'); // ← 好きな合言葉に変更してください
  }

  // 2. 夫婦別フォルダの初期設定（未設定時のみ）
  const coupleFolders = getCoupleFoldersConfig_();

  // 3. フォルダ作成・確認
  const dataFolder = getOrCreateDataFolder_();
  const watchFolders = getResolvedWatchFolders_();

  Logger.log('=== 初期設定が完了しました ===');
  Logger.log('設定中の合言葉 (APP_PASSCODE): ' + props.getProperty('APP_PASSCODE'));
  Logger.log('データ保存フォルダ: ' + dataFolder.getName() + ' / ' + dataFolder.getUrl());
  Logger.log('夫婦別取り込みフォルダ設定: ' + JSON.stringify(coupleFolders));
  watchFolders.forEach(function (entry) {
    Logger.log('  - [' + entry.label + '] ' + entry.name + ' (' + entry.folderId + ') : ' + entry.url);
  });
}

/**
 * 登録済みの定期自動同期トリガーがあればすべて削除します。
 */
function removeAutoSyncTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  triggers.forEach(function (t) {
    if (t.getHandlerFunction() === 'scheduledAutoSync') {
      ScriptApp.deleteTrigger(t);
      removed++;
    }
  });
  PropertiesService.getScriptProperties().deleteProperty('AUTO_TRIGGER_INSTALLED');
  Logger.log('定期同期トリガーを ' + removed + ' 件削除しました。');
}

/**
 * 時間主導トリガーから呼ばれる自動取り込みエントリポイント
 */
function scheduledAutoSync() {
  const result = syncFromDriveDocs_();
  Logger.log('自動同期完了: 新規/更新 ' + result.syncedCount + ' 件');
}

/**
 * 【権限許可＆取り込みテスト】GASエディタから1回実行するとGoogleドキュメント権限の許可画面が出ます。
 */
function testManualSync() {
  // try/catch の外で DocumentApp に触れ、未承認時にGASの権限許可ダイアログを確実に表示させる
  const folders = getResolvedWatchFolders_();
  for (let i = 0; i < folders.length; i++) {
    if (!folders[i].folder) continue;
    const it = folders[i].folder.getFilesByType(MimeType.GOOGLE_DOCS);
    if (it.hasNext()) {
      const firstDoc = it.next();
      DocumentApp.openById(firstDoc.getId()).getName();
      break;
    }
  }
  const result = syncFromDriveDocs_();
  Logger.log(JSON.stringify(result, null, 2));
}

// ============================================================
// Webアプリ エントリポイント (doGet / doPost)
// ============================================================

/**
 * GETリクエスト処理
 * - ?action=list （API呼び出し）: レシピ一覧JSONを返却
 * - パラメータなし（ブラウザ直接アクセス）: index.html をスマホ最適化して配信
 */
function doGet(e) {
  const params = (e && e.parameter) ? e.parameter : {};

  // API呼び出しモード (?action=list または ?action=sync)
  if (params.action === 'list' || params.action === 'sync') {
    try {
      verifyPasscode_(params.passcode || '');
      let syncResult = { syncedCount: 0, errors: [] };
      if (params.action === 'sync' || params.sync === '1') {
        syncResult = syncFromDriveDocs_();
      }
      const payload = buildListResponse_(syncResult);
      return jsonResponse_(payload);
    } catch (err) {
      return jsonResponse_({ status: 'error', message: err.message || String(err) });
    }
  }

  // HtmlService 配信モード（GAS上に index.html がある場合）
  try {
    const html = HtmlService.createHtmlOutputFromFile('index')
      .setTitle('おいしかったレシピ帳')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
    return html;
  } catch (err) {
    // index.html がGASプロジェクトに配置されていない場合はステータスJSONを返す
    return jsonResponse_({
      status: 'ok',
      message: 'おいしかったレシピ帳 GAS API は正常に稼働しています。ブラウザから直接アプリを開くには、GASプロジェクトに index.html を追加して再デプロイしてください。'
    });
  }
}

/**
 * POSTリクエスト処理（CORSプリフライト回避のため Content-Type: text/plain で受信）
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      throw new Error('リクエスト本文が空です。');
    }
    const body = JSON.parse(e.postData.contents);
    const result = handleAction_(body);
    return jsonResponse_(result);
  } catch (err) {
    return jsonResponse_({ status: 'error', message: err.message || String(err) });
  }
}

// ============================================================
// HtmlService (google.script.run) 向けサーバー関数
// ============================================================

/**
 * HtmlService 画面から呼ばれる一覧取得・同期関数
 */
function apiGetRecipes(passcode, shouldSync) {
  try {
    verifyPasscode_(passcode || '');
    const syncResult = shouldSync ? syncFromDriveDocs_() : { syncedCount: 0, errors: [] };
    return buildListResponse_(syncResult);
  } catch (err) {
    return { status: 'error', message: err.message || String(err) };
  }
}

/**
 * HtmlService 画面から呼ばれる保存・更新・削除・同期関数
 */
function apiPostAction(body) {
  try {
    return handleAction_(body || {});
  } catch (err) {
    return { status: 'error', message: err.message || String(err) };
  }
}

// ============================================================
// コアアクションディスパッチャ
// ============================================================

function handleAction_(body) {
  verifyPasscode_(body.passcode || '');
  const action = body.action;

  if (action === 'list') {
    return buildListResponse_({ syncedCount: 0, errors: [] });
  }
  if (action === 'sync') {
    const syncResult = syncFromDriveDocs_();
    return buildListResponse_(syncResult);
  }
  if (action === 'saveConfig') {
    return saveCoupleFoldersConfig_(body.coupleFolders || []);
  }
  if (action === 'save') {
    return saveRecipe_(body.recipe || body);
  }
  if (action === 'update') {
    return updateRecipe_(body.recipe || body);
  }
  if (action === 'delete') {
    return deleteRecipe_(body.id || (body.recipe && body.recipe.id));
  }
  throw new Error('未対応の action です: ' + action);
}

// ============================================================
// パスコード検証
// ============================================================

function verifyPasscode_(provided) {
  const props = PropertiesService.getScriptProperties();
  let expected = props.getProperty('APP_PASSCODE');
  if (!expected) {
    // 初回アクセス時に未設定なら初期合言葉を自動セット（あとでスクリプトプロパティから変更可能）
    expected = 'recipe2026';
    props.setProperty('APP_PASSCODE', expected);
  }
  if (String(provided || '').trim() !== String(expected).trim()) {
    throw new Error('合言葉（パスコード）が正しくありません。設定を確認してください。');
  }
}

// ============================================================
// フォルダ・ファイル操作ヘルパー
// ============================================================

function getOrCreateDataFolder_() {
  const it = DriveApp.getFoldersByName(DATA_FOLDER_NAME);
  if (it.hasNext()) {
    return it.next();
  }
  return DriveApp.createFolder(DATA_FOLDER_NAME);
}

function extractFolderId_(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m1 = s.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (m1) return m1[1];
  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (m2) return m2[1];
  return s.replace(/[^a-zA-Z0-9_-]/g, '');
}

function getCoupleFoldersConfig_() {
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty(COUPLE_FOLDERS_PROP);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(function (item, idx) {
          return {
            key: item.key || (idx === 0 ? 'shared' : 'extra'),
            label: String(item.label || (idx === 0 ? '共有（レシピ集）' : '追加フォルダ')).trim(),
            folderId: extractFolderId_(item.folderId || item.folderUrl || '')
          };
        });
      }
    } catch (err) {
      Logger.log('COUPLE_FOLDERS_JSON 読込エラー: ' + err.message);
    }
  }
  return [
    { key: 'shared', label: '共有（レシピ集）', folderId: DEFAULT_SHARED_FOLDER_ID },
    { key: 'extra', label: '追加フォルダ', folderId: '' }
  ];
}

function saveCoupleFoldersConfig_(inputList) {
  if (!Array.isArray(inputList)) {
    throw new Error('フォルダ設定の形式が正しくありません。');
  }

  const normalized = inputList.slice(0, 4).map(function (item, idx) {
    const label = String((item && item.label) || (idx === 0 ? '共有（レシピ集）' : '追加フォルダ')).trim() || (idx === 0 ? '共有（レシピ集）' : '追加フォルダ');
    const folderId = extractFolderId_((item && (item.folderId || item.folderUrl)) || '');
    return {
      key: (item && item.key) || (idx === 0 ? 'shared' : 'extra'),
      label: label,
      folderId: folderId
    };
  });

  // 入力されたフォルダIDにアクセス可能か検証
  const folderErrors = [];
  normalized.forEach(function (item) {
    if (!item.folderId) return;
    try {
      const f = DriveApp.getFolderById(item.folderId);
      if (f.isTrashed()) {
        folderErrors.push('[' + item.label + '] のフォルダがゴミ箱に入っています。');
      }
    } catch (err) {
      folderErrors.push('[' + item.label + '] のフォルダを開けません。URL・IDが正しいか、ご主人アカウントに共有されているか確認してください。');
    }
  });

  if (folderErrors.length > 0) {
    throw new Error(folderErrors.join(' '));
  }

  PropertiesService.getScriptProperties().setProperty(COUPLE_FOLDERS_PROP, JSON.stringify(normalized));
  const syncResult = syncFromDriveDocs_();
  return buildListResponse_(syncResult);
}

function getResolvedWatchFolders_() {
  const configs = getCoupleFoldersConfig_();
  const resolved = [];

  configs.forEach(function (cfg) {
    const entry = {
      key: cfg.key,
      label: cfg.label,
      folderId: cfg.folderId,
      name: '',
      url: '',
      folder: null,
      error: ''
    };
    if (cfg.folderId) {
      try {
        const f = DriveApp.getFolderById(cfg.folderId);
        if (!f.isTrashed()) {
          entry.folder = f;
          entry.name = f.getName();
          entry.url = f.getUrl();
        } else {
          entry.error = 'フォルダがゴミ箱にあります';
        }
      } catch (err) {
        entry.error = 'アクセス権がありません（共有設定を確認してください）';
      }
    }
    resolved.push(entry);
  });

  return resolved;
}

function buildListResponse_(syncResult) {
  const dataFolder = getOrCreateDataFolder_();
  const forceRebuild = Boolean(syncResult && (syncResult.syncedCount > 0 || syncResult.linkedPhotosCount > 0));
  const recipes = loadAllRecipes_(dataFolder, forceRebuild);
  const resolved = getResolvedWatchFolders_();

  return {
    status: 'ok',
    folderUrl: dataFolder.getUrl(),
    folderName: dataFolder.getName(),
    coupleFolders: resolved.map(function (r) {
      return {
        key: r.key,
        label: r.label,
        folderId: r.folderId,
        name: r.name,
        url: r.url,
        error: r.error
      };
    }),
    watchFolders: resolved.filter(function (r) { return Boolean(r.url); }).map(function (r) {
      return { id: r.folderId, label: r.label, name: r.name, url: r.url };
    }),
    syncedCount: (syncResult && syncResult.syncedCount) || 0,
    linkedPhotosCount: (syncResult && syncResult.linkedPhotosCount) || 0,
    syncErrors: (syncResult && syncResult.errors) || [],
    recipes: recipes
  };
}

function loadAllRecipes_(folder, forceRebuild) {
  if (!forceRebuild) {
    const indexFile = findFileInFolder_(folder, INDEX_CACHE_FILENAME);
    if (indexFile) {
      try {
        const cached = JSON.parse(indexFile.getBlob().getDataAsString('UTF-8'));
        if (Array.isArray(cached) && cached.length > 0) {
          return cached;
        }
      } catch (err) {
        Logger.log('_index.json 読込失敗のため再構築します: ' + err.message);
      }
    }
  }

  return rebuildIndexCache_(folder);
}

function rebuildIndexCache_(folder) {
  const files = folder.getFiles();
  const entries = [];

  while (files.hasNext()) {
    const file = files.next();
    const name = file.getName();
    if (!name.endsWith('.json') || name === IMPORT_LEDGER_FILENAME || name === INDEX_CACHE_FILENAME) continue;

    try {
      const text = file.getBlob().getDataAsString('UTF-8');
      const data = JSON.parse(text);
      if (data && data.id) {
        entries.push({
          createdMs: file.getDateCreated().getTime(),
          recipe: data
        });
      }
    } catch (err) {
      Logger.log('JSON読込スキップ (' + name + '): ' + err.message);
    }
  }

  entries.sort(function (a, b) {
    return b.createdMs - a.createdMs;
  });

  const recipes = entries.map(function (item) {
    return item.recipe;
  });
  saveIndexCache_(folder, recipes);
  return recipes;
}

function saveIndexCache_(folder, recipes) {
  try {
    const text = JSON.stringify(recipes);
    const indexFile = findFileInFolder_(folder, INDEX_CACHE_FILENAME);
    if (indexFile) {
      indexFile.setContent(text);
    } else {
      folder.createFile(INDEX_CACHE_FILENAME, text, MimeType.PLAIN_TEXT);
    }
  } catch (err) {
    Logger.log('_index.json 保存エラー: ' + err.message);
  }
}

function upsertIndexCacheItem_(folder, recipe) {
  const list = loadAllRecipes_(folder, false);
  let found = false;
  const next = list.map(function (item) {
    if (item && item.id === recipe.id) {
      found = true;
      return recipe;
    }
    return item;
  });
  if (!found) {
    next.unshift(recipe);
  }
  saveIndexCache_(folder, next);
}

function removeIndexCacheItem_(folder, id) {
  const list = loadAllRecipes_(folder, false);
  const next = list.filter(function (item) {
    return item && item.id !== id;
  });
  saveIndexCache_(folder, next);
}

function findFileInFolder_(folder, filename) {
  const it = folder.getFilesByName(filename);
  return it.hasNext() ? it.next() : null;
}

function saveBase64Image_(folder, recipeId, photoDataUrl) {
  const match = String(photoDataUrl).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;

  const mimeType = match[1];
  const base64Data = match[2];
  const ext = mimeType.indexOf('png') !== -1 ? 'png' : (mimeType.indexOf('webp') !== -1 ? 'webp' : 'jpg');
  const bytes = Utilities.base64Decode(base64Data);
  const filename = 'img_' + recipeId + '_' + Date.now() + '.' + ext;
  const blob = Utilities.newBlob(bytes, mimeType, filename);

  return saveBlobImage_(folder, blob, filename);
}

function saveBlobImage_(folder, blob, filename) {
  blob.setName(filename);
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  const fileId = file.getId();
  return {
    photoFileId: fileId,
    photoUrl: 'https://lh3.googleusercontent.com/d/' + fileId + '=w1000'
  };
}

function trashFileByIdSafe_(fileId) {
  if (!fileId) return;
  try {
    DriveApp.getFileById(fileId).setTrashed(true);
  } catch (err) {
    Logger.log('旧ファイルゴミ箱移動スキップ (' + fileId + '): ' + err.message);
  }
}

// ============================================================
// レシピ CRUD (save / update / delete)
// ============================================================

function normalizeRecipe_(input, existing) {
  const now = new Date();
  const dateStr = Utilities.formatDate(now, Session.getScriptTimeZone() || 'Asia/Tokyo', 'yyyy/MM/dd');
  const base = existing || {};

  const category = VALID_CATEGORIES.indexOf(input.category) !== -1
    ? input.category
    : (VALID_CATEGORIES.indexOf(base.category) !== -1 ? base.category : '主菜');

  const ratingNum = Number(input.rating !== undefined ? input.rating : (base.rating || 5));
  const rating = Math.min(5, Math.max(1, isNaN(ratingNum) ? 5 : Math.round(ratingNum)));

  return {
    id: input.id || base.id || ('r-' + Date.now() + '-' + Math.floor(Math.random() * 1000)),
    title: String(input.title || base.title || '無題のレシピ').trim(),
    category: category,
    cookTime: String(input.cookTime !== undefined ? input.cookTime : (base.cookTime || '15分')).trim(),
    servings: String(input.servings !== undefined ? input.servings : (base.servings || '2人分')).trim(),
    emoji: String(input.emoji || base.emoji || guessEmoji_(category)).trim(),
    tags: Array.isArray(input.tags) ? input.tags.map(String).filter(Boolean) : (base.tags || []),
    ingredients: Array.isArray(input.ingredients) ? input.ingredients : (base.ingredients || []),
    steps: Array.isArray(input.steps) ? input.steps.map(String).filter(Boolean) : (base.steps || []),
    rating: rating,
    isFavorite: input.isFavorite !== undefined ? Boolean(input.isFavorite) : Boolean(base.isFavorite),
    memo: String(input.memo !== undefined ? input.memo : (base.memo || '')).trim(),
    source: String(input.source !== undefined ? input.source : (base.source || 'Gemini')).trim(),
    author: String(input.author !== undefined ? input.author : (base.author || '')).trim(),
    sourceDocId: input.sourceDocId !== undefined ? input.sourceDocId : (base.sourceDocId || ''),
    sourceDocUrl: input.sourceDocUrl !== undefined ? input.sourceDocUrl : (base.sourceDocUrl || ''),
    photoUrl: input.photoUrl !== undefined ? input.photoUrl : (base.photoUrl || ''),
    photoFileId: input.photoFileId !== undefined ? input.photoFileId : (base.photoFileId || ''),
    savedAt: input.savedAt || base.savedAt || dateStr
  };
}

function saveRecipe_(raw) {
  const folder = getOrCreateDataFolder_();
  const recipe = normalizeRecipe_(raw, null);

  if (raw.photoDataUrl) {
    const img = saveBase64Image_(folder, recipe.id, raw.photoDataUrl);
    if (img) {
      recipe.photoUrl = img.photoUrl;
      recipe.photoFileId = img.photoFileId;
    }
  }

  const filename = recipe.id + '.json';
  const existingFile = findFileInFolder_(folder, filename);
  const jsonText = JSON.stringify(recipe, null, 2);

  if (existingFile) {
    existingFile.setContent(jsonText);
  } else {
    folder.createFile(filename, jsonText, MimeType.PLAIN_TEXT);
  }
  upsertIndexCacheItem_(folder, recipe);

  return { status: 'ok', recipe: recipe, folderUrl: folder.getUrl() };
}

function updateRecipe_(raw) {
  if (!raw || !raw.id) {
    throw new Error('更新対象のレシピIDが指定されていません。');
  }
  const folder = getOrCreateDataFolder_();
  const filename = raw.id + '.json';
  const file = findFileInFolder_(folder, filename);

  let existing = null;
  if (file) {
    existing = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
  }

  const recipe = normalizeRecipe_(raw, existing);

  // 新しい画像が渡された場合は保存し、古い画像をゴミ箱へ
  if (raw.photoDataUrl) {
    const oldPhotoId = existing && existing.photoFileId;
    const img = saveBase64Image_(folder, recipe.id, raw.photoDataUrl);
    if (img) {
      recipe.photoUrl = img.photoUrl;
      recipe.photoFileId = img.photoFileId;
      if (oldPhotoId && oldPhotoId !== img.photoFileId) {
        trashFileByIdSafe_(oldPhotoId);
      }
    }
  } else if (raw.removePhoto === true) {
    if (existing && existing.photoFileId) {
      trashFileByIdSafe_(existing.photoFileId);
    }
    recipe.photoUrl = '';
    recipe.photoFileId = '';
  }

  const jsonText = JSON.stringify(recipe, null, 2);
  if (file) {
    file.setContent(jsonText);
  } else {
    folder.createFile(filename, jsonText, MimeType.PLAIN_TEXT);
  }
  upsertIndexCacheItem_(folder, recipe);

  return { status: 'ok', recipe: recipe };
}

function deleteRecipe_(id) {
  if (!id) {
    throw new Error('削除対象のレシピIDが指定されていません。');
  }
  const folder = getOrCreateDataFolder_();
  const file = findFileInFolder_(folder, id + '.json');

  if (file) {
    try {
      const data = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
      if (data && data.photoFileId) {
        trashFileByIdSafe_(data.photoFileId);
      }
    } catch (err) {
      Logger.log('削除前JSON読込エラー: ' + err.message);
    }
    file.setTrashed(true);
  }
  removeIndexCacheItem_(folder, id);

  return { status: 'ok', deletedId: id };
}

// ============================================================
// Googleドキュメント自動取り込みエンジン（API課金ゼロ・完全無料）
// ============================================================

function loadImportLedger_(dataFolder) {
  const file = findFileInFolder_(dataFolder, IMPORT_LEDGER_FILENAME);
  if (!file) return {};
  try {
    return JSON.parse(file.getBlob().getDataAsString('UTF-8')) || {};
  } catch (err) {
    return {};
  }
}

function saveImportLedger_(dataFolder, ledger) {
  const text = JSON.stringify(ledger, null, 2);
  const file = findFileInFolder_(dataFolder, IMPORT_LEDGER_FILENAME);
  if (file) {
    file.setContent(text);
  } else {
    dataFolder.createFile(IMPORT_LEDGER_FILENAME, text, MimeType.PLAIN_TEXT);
  }
}

/**
 * 指定フォルダ内のGoogleドキュメント・Markdown/テキスト（＋同フォルダの料理画像）を自動取り込み
 */
function syncFromDriveDocs_() {
  const dataFolder = getOrCreateDataFolder_();
  const ledger = loadImportLedger_(dataFolder);
  if (!ledger._linkedImages || typeof ledger._linkedImages !== 'object') {
    ledger._linkedImages = {};
  }
  const resolvedFolders = getResolvedWatchFolders_();

  let syncedCount = 0;
  let linkedPhotosCount = 0;
  const errors = [];
  let ledgerDirty = false;
  const seenDocIds = {};

  resolvedFolders.forEach(function (entry) {
    if (!entry.folder) {
      if (entry.folderId && entry.error) {
        errors.push('[' + entry.label + '] ' + entry.error);
      }
      return;
    }

    // 同じフォルダ内の画像ファイルを収集（すでに別レシピへ紐付け済みの画像は除外）
    const folderImages = collectImagesInFolder_(entry.folder, ledger._linkedImages);

    const files = entry.folder.getFiles();
    while (files.hasNext()) {
      const file = files.next();
      if (file.isTrashed()) continue;
      const mime = file.getMimeType() || '';
      const name = file.getName() || '';
      const isGoogleDoc = (mime === MimeType.GOOGLE_DOCS);
      const isTextDoc = (!isGoogleDoc && (mime === 'text/plain' || mime === 'text/markdown' || /\.(md|txt)$/i.test(name)));
      if (!isGoogleDoc && !isTextDoc) continue;

      const docId = file.getId();
      if (seenDocIds[docId]) continue;
      seenDocIds[docId] = true;

      const lastUpdated = file.getLastUpdated().getTime();
      const record = ledger[docId];

      // すでに同じ更新日時で取り込み済みならスキップ（あとから置かれた画像は下のフェーズで自動紐付け）
      if (record && record.lastUpdated === lastUpdated) {
        continue;
      }

      try {
        const importRes = isGoogleDoc
          ? importSingleGoogleDoc_(file, dataFolder, record, '', folderImages, ledger._linkedImages)
          : importSingleTextFile_(file, dataFolder, record, '', folderImages, ledger._linkedImages);

        if (importRes.savedIds.length > 0) {
          ledger[docId] = {
            lastUpdated: lastUpdated,
            createdMs: file.getDateCreated().getTime(),
            title: name,
            recipeIds: importRes.savedIds,
            importedAt: new Date().toISOString()
          };
          ledgerDirty = true;
          syncedCount += importRes.savedIds.length;
          linkedPhotosCount += importRes.linkedPhotos;
        }
      } catch (err) {
        errors.push('[' + entry.label + '] ' + name + ': ' + err.message);
        Logger.log('取り込みエラー (' + name + '): ' + err.message);
      }
    }

    // フェーズ2: あとから同じフォルダに入れられた画像ファイルを、写真未設定のレシピへ自動紐付け
    const extraLinked = attachLooseFolderImages_(dataFolder, folderImages, ledger);
    if (extraLinked > 0) {
      linkedPhotosCount += extraLinked;
      ledgerDirty = true;
    }
  });

  if (ledgerDirty) {
    saveImportLedger_(dataFolder, ledger);
    rebuildIndexCache_(dataFolder);
  }

  return { syncedCount: syncedCount, linkedPhotosCount: linkedPhotosCount, errors: errors };
}

/**
 * あとからフォルダへ入れられた未紐付け画像を、写真未設定の既存レシピへ自動紐付け
 */
function attachLooseFolderImages_(dataFolder, folderImages, ledger) {
  const unusedImages = (folderImages || []).filter(function (img) {
    return !img.used && !ledger._linkedImages[img.id];
  });
  if (unusedImages.length === 0) return 0;

  const allRecipes = loadAllRecipes_(dataFolder, false);
  const photoMissing = allRecipes.filter(function (r) {
    return r && r.id && !r.photoUrl && !r.photoFileId;
  });
  if (photoMissing.length === 0) return 0;

  let linked = 0;

  photoMissing.forEach(function (recipe) {
    const recLedger = recipe.sourceDocId ? ledger[recipe.sourceDocId] : null;
    const refCreatedMs = (recLedger && recLedger.createdMs) ? recLedger.createdMs : Date.now();
    const allowSingleFallback = (photoMissing.length === 1 && unusedImages.filter(function (i) { return !i.used; }).length === 1);

    const matched = findMatchingFolderImage_(unusedImages, recipe.title, (recLedger && recLedger.title) || recipe.title, refCreatedMs, allowSingleFallback);
    if (!matched) return;

    try {
      const blob = matched.getBlob();
      const mime = blob.getContentType() || 'image/jpeg';
      const ext = mime.indexOf('png') !== -1 ? 'png' : 'jpg';
      const imgResult = saveBlobImage_(dataFolder, blob, 'img_' + recipe.id + '_' + Date.now() + '.' + ext);
      recipe.photoUrl = imgResult.photoUrl;
      recipe.photoFileId = imgResult.photoFileId;

      const file = findFileInFolder_(dataFolder, recipe.id + '.json');
      if (file) {
        file.setContent(JSON.stringify(recipe, null, 2));
      }
      ledger._linkedImages[matched.getId()] = recipe.id;
      linked++;
    } catch (err) {
      Logger.log('後入れ画像紐付けエラー (' + matched.getName() + '): ' + err.message);
    }
  });

  return linked;
}

/**
 * 指定フォルダ内の画像ファイル一覧を収集
 */
function collectImagesInFolder_(folder, linkedMap) {
  const imgs = [];
  const files = folder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    if (f.isTrashed()) continue;
    const mime = f.getMimeType() || '';
    const id = f.getId();
    if (linkedMap && linkedMap[id]) continue;
    if (mime.indexOf('image/') === 0) {
      imgs.push({
        file: f,
        id: id,
        name: f.getName(),
        baseName: f.getName().replace(/\.[^.]+$/, '').toLowerCase(),
        createdMs: f.getDateCreated().getTime(),
        used: false
      });
    }
  }
  // 新しい画像を優先チェックできるよう降順ソート
  imgs.sort(function (a, b) { return b.createdMs - a.createdMs; });
  return imgs;
}

/**
 * 同フォルダ内の画像ファイルからレシピに合いそうな画像を自動マッチング
 * 1) ファイル名一致  2) 作成時刻が前後24時間以内  3) 未設定レシピ1件＆未紐付け画像1枚なら確定紐付け
 */
function findMatchingFolderImage_(folderImages, recipeTitle, docTitle, docCreatedMs, allowSingleFallback) {
  if (!folderImages || folderImages.length === 0) return null;
  const titleKey = String(recipeTitle || '').replace(/[\s　・!！?？]/g, '').toLowerCase();
  const docKey = String(docTitle || '').replace(/[\s　・!！?？]/g, '').toLowerCase();

  // 1. ファイル名に料理名またはドキュメント名の一部が一致する画像を優先
  for (let i = 0; i < folderImages.length; i++) {
    const img = folderImages[i];
    if (img.used) continue;
    const key = img.baseName.replace(/[\s　・!！?？_-]/g, '');
    if (key.length >= 2 && (titleKey.indexOf(key) !== -1 || key.indexOf(titleKey) !== -1 || docKey.indexOf(key) !== -1)) {
      img.used = true;
      return img.file;
    }
  }

  // 2. ドキュメント作成時刻の前後24時間以内に同じフォルダへ置かれた画像を紐付け
  let best = null;
  let bestDiff = 24 * 60 * 60 * 1000;
  for (let i = 0; i < folderImages.length; i++) {
    const img = folderImages[i];
    if (img.used) continue;
    const diff = Math.abs(img.createdMs - docCreatedMs);
    if (diff <= bestDiff) {
      bestDiff = diff;
      best = img;
    }
  }
  if (best) {
    best.used = true;
    return best.file;
  }

  // 3. 写真未設定レシピ1件に対して未紐付け画像が1枚だけなら迷わず紐付け
  if (allowSingleFallback) {
    for (let i = 0; i < folderImages.length; i++) {
      if (!folderImages[i].used) {
        folderImages[i].used = true;
        return folderImages[i].file;
      }
    }
  }

  return null;
}

/**
 * フォルダ内のMarkdown / テキストファイル（.md / .txt）を解析して保存
 */
function importSingleTextFile_(file, dataFolder, prevRecord, autoAuthor, folderImages, linkedImagesMap) {
  const docId = file.getId();
  const docUrl = file.getUrl();
  const docName = file.getName().replace(/\.(md|txt)$/i, '');
  const docCreatedMs = file.getDateCreated().getTime();
  const rawText = file.getBlob().getDataAsString('UTF-8');

  const parsedRecipes = parsePlainTextRecipes_(rawText, docName);
  if (parsedRecipes.length === 0) return { savedIds: [], linkedPhotos: 0 };

  const savedIds = [];
  let linkedPhotos = 0;
  const prevIds = (prevRecord && prevRecord.recipeIds) || [];

  parsedRecipes.forEach(function (parsed, idx) {
    const recipeId = prevIds[idx] || ('doc-' + docId.substring(0, 12) + (idx > 0 ? ('-' + (idx + 1)) : ''));
    const existingFile = findFileInFolder_(dataFolder, recipeId + '.json');
    let existing = null;
    if (existingFile) {
      try { existing = JSON.parse(existingFile.getBlob().getDataAsString('UTF-8')); } catch (err) { existing = null; }
    }

    let photoUrl = (existing && existing.photoUrl) || '';
    let photoFileId = (existing && existing.photoFileId) || '';

    if (!photoFileId && folderImages && folderImages.length > 0) {
      const matchedFile = findMatchingFolderImage_(folderImages, parsed.title, docName, docCreatedMs, parsedRecipes.length === 1);
      if (matchedFile) {
        try {
          const blob = matchedFile.getBlob();
          const mime = blob.getContentType() || 'image/jpeg';
          const ext = mime.indexOf('png') !== -1 ? 'png' : 'jpg';
          const imgResult = saveBlobImage_(dataFolder, blob, 'img_' + recipeId + '_' + Date.now() + '.' + ext);
          photoUrl = imgResult.photoUrl;
          photoFileId = imgResult.photoFileId;
          if (linkedImagesMap) linkedImagesMap[matchedFile.getId()] = recipeId;
          linkedPhotos++;
        } catch (err) {
          Logger.log('フォルダ画像コピー失敗: ' + err.message);
        }
      }
    }

    const merged = normalizeRecipe_({
      id: recipeId,
      title: parsed.title,
      category: parsed.category || guessCategory_(parsed.title, parsed.tags),
      cookTime: parsed.cookTime || '15分',
      servings: parsed.servings || '2人分',
      emoji: parsed.emoji || guessEmoji_(parsed.category || guessCategory_(parsed.title, parsed.tags)),
      tags: parsed.tags && parsed.tags.length > 0 ? parsed.tags : extractAutoTags_(parsed.title, parsed.ingredients),
      ingredients: parsed.ingredients,
      steps: parsed.steps,
      rating: existing ? existing.rating : (parsed.rating || 5),
      isFavorite: existing ? existing.isFavorite : false,
      memo: (existing && existing.memo) ? existing.memo : (parsed.memo || ''),
      source: parsed.source || 'Gemini',
      author: parsed.author || autoAuthor || '',
      sourceDocId: docId,
      sourceDocUrl: docUrl,
      photoUrl: photoUrl,
      photoFileId: photoFileId,
      savedAt: (existing && existing.savedAt) || Utilities.formatDate(file.getDateCreated(), Session.getScriptTimeZone() || 'Asia/Tokyo', 'yyyy/MM/dd')
    }, existing);

    const filename = merged.id + '.json';
    const jsonText = JSON.stringify(merged, null, 2);
    if (existingFile) existingFile.setContent(jsonText);
    else dataFolder.createFile(filename, jsonText, MimeType.PLAIN_TEXT);

    savedIds.push(merged.id);
  });

  return { savedIds: savedIds, linkedPhotos: linkedPhotos };
}

function parsePlainTextRecipes_(rawText, fallbackTitle) {
  let targetText = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // コードブロック（```text 〜 ```）が含まれる場合は内側を優先抽出
  const fenceMatches = [];
  const fenceRe = /```(?:[a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let fm;
  while ((fm = fenceRe.exec(targetText)) !== null) {
    if (fm[1] && fm[1].trim()) fenceMatches.push(fm[1].trim());
  }
  if (fenceMatches.length > 0) {
    targetText = fenceMatches.find(function (b) {
      return /\[レシピ帳\]|【レシピ帳】|\[材料\]|\[作り方\]|材料/.test(b);
    }) || fenceMatches[0];
  }

  const lines = targetText.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
  const current = createEmptyParsed_(cleanRecipeTitle_(fallbackTitle));
  let mode = 'meta';

  lines.forEach(function (line) {
    if (/^```/.test(line)) return;
    if (/^[-ー=＝_*＊]{3,}$/.test(line) || /^\|[\s:-]+\|/.test(line)) return;
    const secClean = line.replace(/^[#＃\s・●■◆【\[]+/, '').replace(/[】\]：:\s]+$/, '');
    if (/^(材料|食材|用意するもの)/.test(secClean) && line.length <= 24) { mode = 'ingredients'; return; }
    if (/^(作り方|手順|調理手順|つくり方)/.test(secClean) && line.length <= 24) { mode = 'steps'; return; }
    if (/^(メモ|ポイント|コツ|感想)/.test(secClean) && line.length <= 24) { mode = 'memo'; return; }

    if (/^(?:#+\s*)?(\[レシピ帳\]|【レシピ帳】)/.test(line) || /^#\s+/.test(line)) {
      const cleaned = cleanRecipeTitle_(line);
      if (cleaned) current.title = cleaned;
      return;
    }

    const meta = line.match(/^(?:[-・*•]\s*)?(カテゴリ|カテゴリー|調理時間|時間|人数|絵文字|評価|星|タグ|出典|ソース|登録者|作成者|メモ|感想|ポイント)\s*[:：]\s*(.+)$/);
    if (meta) {
      const k = meta[1], v = meta[2].trim();
      if (k === 'カテゴリ' || k === 'カテゴリー') { if (VALID_CATEGORIES.indexOf(v) !== -1) current.category = v; }
      else if (k === '調理時間' || k === '時間') current.cookTime = v;
      else if (k === '人数') current.servings = v;
      else if (k === '絵文字') current.emoji = v;
      else if (k === '評価' || k === '星') { const m = v.match(/[1-5]/); if (m) current.rating = Number(m[0]); }
      else if (k === 'タグ') current.tags = v.split(/[、,，\s#＃]+/).filter(Boolean);
      else if (k === '出典' || k === 'ソース') current.source = v;
      else if (k === '登録者' || k === '作成者') current.author = v;
      else if (k === 'メモ' || k === '感想' || k === 'ポイント') current.memo = current.memo ? (current.memo + '\n' + v) : v;
      return;
    }

    if (line.indexOf('|') === 0 && line.lastIndexOf('|') === line.length - 1) {
      const cols = line.slice(1, -1).split('|').map(function (c) { return c.trim(); });
      if (cols.length >= 2 && cols[0] && !/^(材料|食材)$/.test(cols[0])) {
        current.ingredients.push({ name: cols[0], amount: cols[1] || '適量' });
      }
      return;
    }

    if (mode === 'ingredients') {
      const ing = parseIngredientLine_(line);
      if (ing) current.ingredients.push(ing);
    } else if (mode === 'steps') {
      const step = line.replace(/^(?:ステップ|Step|STEP)?\s*[0-9０-９]+[\.\)）:：\s]+/, '').trim();
      if (step) current.steps.push(step);
    } else if (mode === 'memo') {
      current.memo = current.memo ? (current.memo + '\n' + line) : line;
    }
  });

  if (current.ingredients.length === 0 && current.steps.length === 0) return [];
  return [current];
}

/**
 * 1つのGoogleドキュメントを解析してレシピJSON（＋埋め込み画像 or 同フォルダ画像）として保存
 */
function importSingleGoogleDoc_(file, dataFolder, prevRecord, folderAuthorLabel, folderImages, linkedImagesMap) {
  const docId = file.getId();
  const docUrl = file.getUrl();
  const docName = file.getName();
  const docCreatedMs = file.getDateCreated().getTime();
  const doc = DocumentApp.openById(docId);
  const body = doc.getBody();

  const inlineImages = body.getImages();
  const parsedRecipes = parseGoogleDocBody_(body, docName);
  if (parsedRecipes.length === 0) return { savedIds: [], linkedPhotos: 0 };

  const savedIds = [];
  let linkedPhotos = 0;
  const prevIds = (prevRecord && prevRecord.recipeIds) || [];

  parsedRecipes.forEach(function (parsed, idx) {
    const recipeId = prevIds[idx] || ('doc-' + docId.substring(0, 12) + (idx > 0 ? ('-' + (idx + 1)) : ''));
    const existingFile = findFileInFolder_(dataFolder, recipeId + '.json');
    let existing = null;
    if (existingFile) {
      try {
        existing = JSON.parse(existingFile.getBlob().getDataAsString('UTF-8'));
      } catch (err) {
        existing = null;
      }
    }

    let photoUrl = (existing && existing.photoUrl) || '';
    let photoFileId = (existing && existing.photoFileId) || '';

    // 1) ドキュメント内埋め込み画像があれば抽出
    const targetImg = inlineImages[idx] || (idx === 0 ? inlineImages[0] : null);
    if (targetImg && !photoFileId) {
      try {
        const blob = targetImg.getBlob();
        const mime = blob.getContentType() || 'image/png';
        const ext = mime.indexOf('jpeg') !== -1 || mime.indexOf('jpg') !== -1 ? 'jpg' : 'png';
        const imgResult = saveBlobImage_(dataFolder, blob, 'img_' + recipeId + '_' + Date.now() + '.' + ext);
        photoUrl = imgResult.photoUrl;
        photoFileId = imgResult.photoFileId;
        linkedPhotos++;
      } catch (err) {
        Logger.log('埋め込み画像抽出失敗 (' + docName + '): ' + err.message);
      }
    }

    // 2) 埋め込み画像がなければ、同じフォルダに置かれた画像ファイルから自動マッチング
    if (!photoFileId && folderImages && folderImages.length > 0) {
      const matchedFile = findMatchingFolderImage_(folderImages, parsed.title, docName, docCreatedMs, parsedRecipes.length === 1);
      if (matchedFile) {
        try {
          const blob = matchedFile.getBlob();
          const mime = blob.getContentType() || 'image/jpeg';
          const ext = mime.indexOf('png') !== -1 ? 'png' : 'jpg';
          const imgResult = saveBlobImage_(dataFolder, blob, 'img_' + recipeId + '_' + Date.now() + '.' + ext);
          photoUrl = imgResult.photoUrl;
          photoFileId = imgResult.photoFileId;
          if (linkedImagesMap) linkedImagesMap[matchedFile.getId()] = recipeId;
          linkedPhotos++;
        } catch (err) {
          Logger.log('フォルダ画像コピー失敗 (' + matchedFile.getName() + '): ' + err.message);
        }
      }
    }

    const merged = normalizeRecipe_({
      id: recipeId,
      title: parsed.title,
      category: parsed.category || guessCategory_(parsed.title, parsed.tags),
      cookTime: parsed.cookTime || '15分',
      servings: parsed.servings || '2人分',
      emoji: parsed.emoji || guessEmoji_(parsed.category || guessCategory_(parsed.title, parsed.tags)),
      tags: parsed.tags && parsed.tags.length > 0 ? parsed.tags : extractAutoTags_(parsed.title, parsed.ingredients),
      ingredients: parsed.ingredients,
      steps: parsed.steps,
      rating: existing ? existing.rating : (parsed.rating || 5),
      isFavorite: existing ? existing.isFavorite : false,
      memo: (existing && existing.memo) ? existing.memo : (parsed.memo || ''),
      source: parsed.source || 'Gemini',
      author: parsed.author || folderAuthorLabel || '',
      sourceDocId: docId,
      sourceDocUrl: docUrl,
      photoUrl: photoUrl,
      photoFileId: photoFileId,
      savedAt: (existing && existing.savedAt) || Utilities.formatDate(file.getDateCreated(), Session.getScriptTimeZone() || 'Asia/Tokyo', 'yyyy/MM/dd')
    }, existing);

    const filename = merged.id + '.json';
    const jsonText = JSON.stringify(merged, null, 2);
    if (existingFile) {
      existingFile.setContent(jsonText);
    } else {
      dataFolder.createFile(filename, jsonText, MimeType.PLAIN_TEXT);
    }

    savedIds.push(merged.id);
  });

  return { savedIds: savedIds, linkedPhotos: linkedPhotos };
}

/**
 * Googleドキュメントの要素（見出し・箇条書き・表・段落）を解析しレシピ配列を返す
 * - 専用Gemフォーマット（# [レシピ帳] ...）に完全対応
 * - 通常のGeminiエクスポート（例: 塩ちゃんこ鍋の締めレシピ）にも対応
 */
function parseGoogleDocBody_(body, fallbackTitle) {
  const numChildren = body.getNumChildren();
  const blocks = [];

  for (let i = 0; i < numChildren; i++) {
    const child = body.getChild(i);
    const type = child.getType();

    if (type === DocumentApp.ElementType.PARAGRAPH) {
      const p = child.asParagraph();
      const text = p.getText().trim();
      if (!text) continue;
      blocks.push({
        type: 'paragraph',
        heading: p.getHeading(),
        text: text
      });
    } else if (type === DocumentApp.ElementType.LIST_ITEM) {
      const li = child.asListItem();
      const text = li.getText().trim();
      if (!text) continue;
      const glyph = li.getGlyphType();
      const isNumbered = (
        glyph === DocumentApp.GlyphType.NUMBER ||
        glyph === DocumentApp.GlyphType.LATIN_LOWER ||
        glyph === DocumentApp.GlyphType.LATIN_UPPER ||
        glyph === DocumentApp.GlyphType.ROMAN_LOWER ||
        glyph === DocumentApp.GlyphType.ROMAN_UPPER
      );
      blocks.push({
        type: 'list',
        isNumbered: isNumbered,
        text: text
      });
    } else if (type === DocumentApp.ElementType.TABLE) {
      const table = child.asTable();
      const rows = [];
      for (let r = 0; r < table.getNumRows(); r++) {
        const row = table.getRow(r);
        const cells = [];
        for (let c = 0; c < row.getNumCells(); c++) {
          cells.push(row.getCell(c).getText().trim());
        }
        rows.push(cells);
      }
      blocks.push({ type: 'table', rows: rows });
    }
  }

  // セクション分割（複数レシピ入りのDocに対応）
  const recipes = [];
  let current = createEmptyParsed_(cleanRecipeTitle_(fallbackTitle));
  let mode = 'meta'; // 'meta' | 'ingredients' | 'steps' | 'memo'

  function hasRecipeContent(r) {
    return (r.ingredients && r.ingredients.length > 0) || (r.steps && r.steps.length > 0);
  }

  function isSectionHeading(text) {
    const normalized = text.replace(/^[#＃\s・●■◆【\[]+/, '').replace(/[】\]：:\s]+$/, '');
    if (/^(材料|食材|用意するもの|材料一覧)/.test(normalized)) return 'ingredients';
    if (/^(作り方|手順|調理手順|つくり方|レシピ手順)/.test(normalized)) return 'steps';
    if (/^(メモ|ポイント|コツ|感想|アレンジ)/.test(normalized)) return 'memo';
    return null;
  }

  blocks.forEach(function (b) {
    if (b.type === 'table') {
      // 表は材料テーブルとして取り込む
      b.rows.forEach(function (cells, rowIdx) {
        if (cells.length < 2) return;
        const c0 = cells[0].trim();
        const c1 = cells[1].trim();
        if (!c0) return;
        // ヘッダー行スキップ
        if (rowIdx === 0 && /^(材料|食材|品目|項目)$/.test(c0)) return;
        current.ingredients.push({ name: c0, amount: c1 || '適量' });
      });
      return;
    }

    const text = b.text;

    // コードブロック境界行・水平線や区切り文字
    if (/^```/.test(text)) return;
    if (/^[-ー=＝_*＊]{3,}$/.test(text)) return;

    // 1. セクション見出し判定（材料 / 作り方 / メモ）
    const sec = isSectionHeading(text);
    if (sec && text.length <= 24) {
      mode = sec;
      return;
    }

    // 2. 新しいレシピタイトル判定
    const isMarkedTitle = /^(?:#+\s*)?(\[レシピ帳\]|【レシピ帳】)/.test(text);
    const isMajorHeading = (
      b.type === 'paragraph' && (
        b.heading === DocumentApp.ParagraphHeading.TITLE ||
        b.heading === DocumentApp.ParagraphHeading.HEADING1 ||
        b.heading === DocumentApp.ParagraphHeading.HEADING2
      )
    );

    if (isMarkedTitle || (isMajorHeading && !sec)) {
      const cleaned = cleanRecipeTitle_(text);
      if (cleaned) {
        if (hasRecipeContent(current)) {
          recipes.push(current);
          current = createEmptyParsed_(cleaned);
        } else {
          current.title = cleaned;
        }
        mode = 'meta';
        return;
      }
    }

    // 3. メタ情報の Key: Value パース（どのモードでも先頭が一致すれば抽出）
    const metaMatch = text.match(/^(?:[-・*•]\s*)?(カテゴリ|カテゴリー|調理時間|時間|人数|分量目安|絵文字|評価|星|タグ|出典|ソース|元ネタ|登録者|作成者|メモ|感想|ポイント)\s*[:：]\s*(.+)$/);
    if (metaMatch) {
      const key = metaMatch[1];
      const val = metaMatch[2].trim();
      if (key === 'カテゴリ' || key === 'カテゴリー') {
        if (VALID_CATEGORIES.indexOf(val) !== -1) current.category = val;
      } else if (key === '調理時間' || key === '時間') {
        current.cookTime = val;
      } else if (key === '人数' || key === '分量目安') {
        current.servings = val;
      } else if (key === '絵文字') {
        current.emoji = val;
      } else if (key === '評価' || key === '星') {
        const m = val.match(/[1-5]/);
        if (m) current.rating = Number(m[0]);
      } else if (key === 'タグ') {
        current.tags = val.split(/[、,，\s#＃]+/).map(function (s) { return s.trim(); }).filter(Boolean);
      } else if (key === '出典' || key === 'ソース' || key === '元ネタ') {
        current.source = val;
      } else if (key === '登録者' || key === '作成者') {
        current.author = val;
      } else if (key === 'メモ' || key === '感想' || key === 'ポイント') {
        current.memo = current.memo ? (current.memo + '\n' + val) : val;
      }
      return;
    }

    // 4. モードごとの本文取り込み
    if (mode === 'ingredients') {
      const ing = parseIngredientLine_(text);
      if (ing) current.ingredients.push(ing);
    } else if (mode === 'steps') {
      const stepText = text.replace(/^(?:ステップ|Step|STEP)?\s*\d+[\.\)）:：\s]+/, '').trim();
      if (stepText) current.steps.push(stepText);
    } else if (mode === 'memo') {
      current.memo = current.memo ? (current.memo + '\n' + text) : text;
    } else if (b.type === 'list' && b.isNumbered) {
      current.steps.push(text);
    } else if (b.type === 'paragraph' && !current.memo && text.length <= 140 && !hasRecipeContent(current)) {
      // タイトル直下の紹介文は初期メモとして拾う
      current.memo = text;
    }
  });

  if (hasRecipeContent(current)) {
    recipes.push(current);
  }

  return recipes;
}

function createEmptyParsed_(title) {
  return {
    title: title || '無題のレシピ',
    category: '',
    cookTime: '',
    servings: '',
    emoji: '',
    rating: 5,
    tags: [],
    source: 'Gemini',
    author: '',
    memo: '',
    ingredients: [],
    steps: []
  };
}

function cleanRecipeTitle_(raw) {
  return String(raw || '')
    .replace(/^#+\s*/, '')
    .replace(/^(\[レシピ帳\]|【レシピ帳】)\s*/g, '')
    .replace(/^\d+[\.\)）]\s*/, '')
    .trim();
}

function parseIngredientLine_(line) {
  const cleaned = line.replace(/^[-・*•●○]\s*/, '').trim();
  if (!cleaned) return null;

  // v4.0 コードブロック標準形式：「- 食材名 | 分量」または「食材名 | 分量」
  if (cleaned.indexOf('|') !== -1 || cleaned.indexOf('｜') !== -1) {
    const cols = cleaned.split(/[|｜]/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (cols.length >= 2 && !/^(材料|食材|品目)$/.test(cols[0])) {
      return { name: cols[0], amount: cols.slice(1).join(' ') };
    }
  }

  // 「材料：分量」「材料 … 分量」「材料  分量」に対応
  const colonMatch = cleaned.match(/^(.+?)\s*[:：…・]\s*(.+)$/);
  if (colonMatch) {
    return { name: colonMatch[1].trim(), amount: colonMatch[2].trim() };
  }
  const spaceMatch = cleaned.match(/^(.+?)\s{2,}(.+)$/);
  if (spaceMatch) {
    return { name: spaceMatch[1].trim(), amount: spaceMatch[2].trim() };
  }
  const lastSpaceMatch = cleaned.match(/^(.+?)\s+([0-9０-９一二三四五六七八九十半少適大小約].*)$/);
  if (lastSpaceMatch) {
    return { name: lastSpaceMatch[1].trim(), amount: lastSpaceMatch[2].trim() };
  }
  return { name: cleaned, amount: '適量' };
}

function guessCategory_(title, tags) {
  const text = (String(title || '') + ' ' + (tags || []).join(' '));
  if (/ケーキ|プリン|クッキー|タルト|スイーツ|デザート|アイス|チョコ|パンケーキ|パフェ|ゼリー|マフィン/.test(text)) return 'スイーツ';
  if (/汁|スープ|味噌汁|みそ汁|ポタージュ|シチュー|鍋|ちゃんこ|コンソメ/.test(text)) return '汁物';
  if (/ご飯|ごはん|丼|チャーハン|炒飯|パスタ|スパゲティ|うどん|そば|ラーメン|雑炊|リゾット|オムライス|カレー|焼きそば|麺/.test(text)) return 'ご飯・麺';
  if (/サラダ|和え|あえ|おひたし|ナムル|きんぴら|マリネ|漬物|副菜|ピクルス|ポテト/.test(text)) return '副菜';
  return '主菜';
}

function guessEmoji_(category) {
  const map = {
    '主菜': '🍳',
    '副菜': '🥗',
    '汁物': '🍲',
    'ご飯・麺': '🍜',
    'スイーツ': '🍮'
  };
  return map[category] || '🍽️';
}

function extractAutoTags_(title, ingredients) {
  const tags = [];
  (ingredients || []).slice(0, 3).forEach(function (ing) {
    if (ing && ing.name && ing.name.length <= 10) {
      tags.push(ing.name.replace(/（.*?）|\(.*?\)/g, '').trim());
    }
  });
  return tags.filter(Boolean);
}

// ============================================================
// JSONレスポンス生成
// ============================================================

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
