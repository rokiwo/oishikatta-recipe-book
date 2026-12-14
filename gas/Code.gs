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
const DEFAULT_WATCH_FOLDER_NAME = '04_レシピ・料理';
const IMPORT_LEDGER_FILENAME = '_imported_docs.json';
const INDEX_CACHE_FILENAME = '_index.json';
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

  // 2. 監視したい共有フォルダID（奥様用フォルダ等を追加したい場合はカンマ区切りで設定）
  // 例: props.setProperty('WATCH_FOLDER_IDS', '1abc...,1def...');
  if (props.getProperty('WATCH_FOLDER_IDS') === null) {
    props.setProperty('WATCH_FOLDER_IDS', '');
  }

  // 3. フォルダ作成・確認
  const dataFolder = getOrCreateDataFolder_();
  const watchFolders = getWatchFolders_();

  Logger.log('=== 初期設定が完了しました ===');
  Logger.log('設定中の合言葉 (APP_PASSCODE): ' + props.getProperty('APP_PASSCODE'));
  Logger.log('データ保存フォルダ: ' + dataFolder.getName() + ' / ' + dataFolder.getUrl());
  Logger.log('自動取り込み監視フォルダ数: ' + watchFolders.length);
  watchFolders.forEach(function (f) {
    Logger.log('  - ' + f.getName() + ' (' + f.getId() + ') : ' + f.getUrl());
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
 * GASエディタから手動で取り込みテストを行いたいときに実行する関数
 */
function testManualSync() {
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

function getWatchFolders_() {
  const folders = [];
  const seen = {};

  // 1. 既定の共有フォルダ（例: 04_レシピ・料理）
  const defaultIt = DriveApp.getFoldersByName(DEFAULT_WATCH_FOLDER_NAME);
  while (defaultIt.hasNext()) {
    const f = defaultIt.next();
    if (!f.isTrashed() && !seen[f.getId()]) {
      seen[f.getId()] = true;
      folders.push(f);
    }
  }

  // 2. スクリプトプロパティ WATCH_FOLDER_IDS に指定された追加フォルダ（奥様用共有フォルダ等）
  const rawIds = PropertiesService.getScriptProperties().getProperty('WATCH_FOLDER_IDS') || '';
  rawIds.split(',').forEach(function (rawId) {
    const id = rawId.trim();
    if (!id || seen[id]) return;
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) {
        seen[id] = true;
        folders.push(f);
      }
    } catch (err) {
      Logger.log('監視フォルダID取得失敗 (' + id + '): ' + err.message);
    }
  });

  return folders;
}

function buildListResponse_(syncResult) {
  const dataFolder = getOrCreateDataFolder_();
  // 新規取り込みがあった場合のみ全ファイル再構築、通常は _index.json 1ファイル読込で高速返却
  const forceRebuild = Boolean(syncResult && syncResult.syncedCount > 0);
  const recipes = loadAllRecipes_(dataFolder, forceRebuild);
  const watchFolders = getWatchFolders_();

  return {
    status: 'ok',
    folderUrl: dataFolder.getUrl(),
    folderName: dataFolder.getName(),
    watchFolders: watchFolders.map(function (f) {
      return { id: f.getId(), name: f.getName(), url: f.getUrl() };
    }),
    syncedCount: (syncResult && syncResult.syncedCount) || 0,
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
        if (Array.isArray(cached)) {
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
 * マイドライブ直下の目印付きドキュメント & 夫婦共有フォルダ内のドキュメントを自動取り込み
 */
function syncFromDriveDocs_() {
  const dataFolder = getOrCreateDataFolder_();
  const ledger = loadImportLedger_(dataFolder);
  const candidateDocs = collectCandidateDocs_();

  let syncedCount = 0;
  const errors = [];
  let ledgerDirty = false;

  candidateDocs.forEach(function (file) {
    const docId = file.getId();
    const lastUpdated = file.getLastUpdated().getTime();
    const record = ledger[docId];

    // すでに同じ更新日時で取り込み済みならスキップ
    if (record && record.lastUpdated === lastUpdated) {
      return;
    }

    try {
      const importedIds = importSingleGoogleDoc_(file, dataFolder, record);
      if (importedIds.length > 0) {
        ledger[docId] = {
          lastUpdated: lastUpdated,
          title: file.getName(),
          recipeIds: importedIds,
          importedAt: new Date().toISOString()
        };
        ledgerDirty = true;
        syncedCount += importedIds.length;
      }
    } catch (err) {
      errors.push(file.getName() + ': ' + err.message);
      Logger.log('ドキュメント取り込みエラー (' + file.getName() + '): ' + err.message);
    }
  });

  if (ledgerDirty) {
    saveImportLedger_(dataFolder, ledger);
  }

  return { syncedCount: syncedCount, errors: errors };
}

/**
 * 取り込み候補のGoogleドキュメントを収集（重複除外）
 */
function collectCandidateDocs_() {
  const docs = [];
  const seen = {};

  function addIfDoc(file) {
    if (!file || file.isTrashed()) return;
    if (file.getMimeType() !== MimeType.GOOGLE_DOCS) return;
    const id = file.getId();
    if (seen[id]) return;
    seen[id] = true;
    docs.push(file);
  }

  // 1. 夫婦共有フォルダ（既定: 04_レシピ・料理 ＋ WATCH_FOLDER_IDS）内のすべてのGoogleドキュメント
  const watchFolders = getWatchFolders_();
  watchFolders.forEach(function (folder) {
    const it = folder.getFilesByType(MimeType.GOOGLE_DOCS);
    while (it.hasNext()) {
      addIfDoc(it.next());
    }
  });

  // 2. マイドライブ全体からタイトルに目印付き（[レシピ帳] / 【レシピ帳】）Googleドキュメントを検索
  //    ※Geminiから「Googleドキュメントにエクスポート」した際、1行目の見出しが自動でファイル名になるため、
  //      設計書や無関係なメモを誤取り込みしないようタイトル一致で安全に抽出する
  const queries = [
    "mimeType = 'application/vnd.google-apps.document' and trashed = false and (title contains '[レシピ帳]' or title contains '【レシピ帳】')"
  ];
  queries.forEach(function (q) {
    try {
      const it = DriveApp.searchFiles(q);
      let count = 0;
      while (it.hasNext() && count < 50) {
        addIfDoc(it.next());
        count++;
      }
    } catch (err) {
      Logger.log('Drive検索エラー: ' + err.message);
    }
  });

  return docs;
}

/**
 * 1つのGoogleドキュメントを解析してレシピJSON（＋埋め込み画像）として保存
 */
function importSingleGoogleDoc_(file, dataFolder, prevRecord) {
  const docId = file.getId();
  const docUrl = file.getUrl();
  const docName = file.getName();
  const doc = DocumentApp.openById(docId);
  const body = doc.getBody();

  // ドキュメントの所有者をデフォルト登録者にする
  let ownerName = '';
  try {
    const owner = file.getOwner();
    if (owner) {
      ownerName = owner.getName() || owner.getEmail().split('@')[0];
    }
  } catch (err) {
    // 共有ファイル等で取得できない場合は空文字
  }

  // ドキュメント内の埋め込み画像を取得
  const inlineImages = body.getImages();

  // 構造化パース（1ドキュメント内に複数レシピがある場合にも対応）
  const parsedRecipes = parseGoogleDocBody_(body, docName);
  if (parsedRecipes.length === 0) return [];

  const savedIds = [];
  const prevIds = (prevRecord && prevRecord.recipeIds) || [];

  parsedRecipes.forEach(function (parsed, idx) {
    // 以前同じドキュメントから取り込んだIDがあれば再利用して上書き更新（お気に入り・手動メモを保持）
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

    // 埋め込み画像があり、まだ写真未設定（またはドキュメント再更新）の場合に保存
    let photoUrl = (existing && existing.photoUrl) || '';
    let photoFileId = (existing && existing.photoFileId) || '';

    const targetImg = inlineImages[idx] || (idx === 0 ? inlineImages[0] : null);
    if (targetImg && !photoFileId) {
      try {
        const blob = targetImg.getBlob();
        const mime = blob.getContentType() || 'image/png';
        const ext = mime.indexOf('jpeg') !== -1 || mime.indexOf('jpg') !== -1 ? 'jpg' : 'png';
        const imgResult = saveBlobImage_(dataFolder, blob, 'img_' + recipeId + '_' + Date.now() + '.' + ext);
        photoUrl = imgResult.photoUrl;
        photoFileId = imgResult.photoFileId;
      } catch (err) {
        Logger.log('埋め込み画像抽出失敗 (' + docName + '): ' + err.message);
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
      author: parsed.author || ownerName,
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

  return savedIds;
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

    // 水平線や区切り文字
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
