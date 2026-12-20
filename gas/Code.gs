/**
 * おいしかったレシピ帳 バックエンド v5.9 (Google Apps Script)
 *
 * アーキテクチャ（v5.9 循環モデル + 超軽量差分チェック対応）:
 * 1. 保存先は共有フォルダ「レシピ集」（既定ID: 1KIFa8SbU5iCY3l-qWB0KE5dlpeeINkw1）へ一本化
 * 2. アプリから保存・更新すると、「レシピ集 / <レシピタイトル> /」フォルダを自動作成し、
 *    その中に以下の2ファイルをセットで作成・最新同期する:
 *      - <レシピタイトル>（Googleドキュメント：人間が読みやすく、Geminiスキルからも直接参照して好み学習に活用）
 *      - recipe.json（アプリ管理用の構造化JSON）
 *      - （任意）実物写真ファイル
 * 3. 高速一覧キャッシュ（_index.json）は「レシピ集」の外（システム専用キャッシュフォルダ）へ分離し、
 *    共有フォルダ「レシピ集」の中身を「料理名フォルダのみ」の美しい状態に保つ
 * 4. 変更バージョン（DATA_REV）による超軽量差分チェック（?action=list&since=<rev>）：
 *    変更なし時はDriveAppを一切呼ばずに即応答し、夫婦間の自動バックグラウンド同期を実現
 * 5. 簡易パスコード（合言葉）認証（スクリプトプロパティ: APP_PASSCODE）
 */

const DEFAULT_ROOT_FOLDER_ID = '1KIFa8SbU5iCY3l-qWB0KE5dlpeeINkw1'; // 共有「レシピ集」フォルダ
const LEGACY_DATA_FOLDER_NAME = 'おいしかったレシピ帳_データ';
const SYSTEM_CACHE_FOLDER_NAME = 'おいしかったレシピ帳_システムキャッシュ';
const SYSTEM_CACHE_FOLDER_ID_PROP = 'SYSTEM_CACHE_FOLDER_ID';
const ROOT_FOLDER_ID_PROP = 'ROOT_FOLDER_ID';
const DATA_REV_PROP = 'DATA_REV';
const RECIPE_JSON_FILENAME = 'recipe.json';
const INDEX_CACHE_FILENAME = '_index.json';
const VALID_CATEGORIES = ['主菜', '副菜', '汁物', 'ご飯・麺', 'スイーツ'];

function getDataRev_() {
  const props = PropertiesService.getScriptProperties();
  let rev = props.getProperty(DATA_REV_PROP);
  if (!rev) {
    rev = String(Date.now());
    props.setProperty(DATA_REV_PROP, rev);
  }
  return String(rev);
}

function bumpDataRev_() {
  const props = PropertiesService.getScriptProperties();
  const prev = Number(props.getProperty(DATA_REV_PROP) || 0);
  const next = Math.max(Date.now(), isNaN(prev) ? 0 : prev + 1);
  const rev = String(next);
  props.setProperty(DATA_REV_PROP, rev);
  return rev;
}

// ============================================================
// 初回セットアップ・管理用ヘルパー（GASエディタから手動実行）
// ============================================================

/**
 * 【管理用】合言葉や保存先「レシピ集」フォルダの設定確認を行います。
 */
function setupInitialConfig() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('APP_PASSCODE')) {
    props.setProperty('APP_PASSCODE', 'recipe2026');
  }
  const rootFolder = getRootFolder_();
  Logger.log('=== v5.0 設定確認 ===');
  Logger.log('合言葉 (APP_PASSCODE): ' + props.getProperty('APP_PASSCODE'));
  Logger.log('保存先フォルダ: ' + rootFolder.getName() + ' (' + rootFolder.getId() + ') / ' + rootFolder.getUrl());
}

/**
 * 【管理用】旧フォルダ「おいしかったレシピ帳_データ」から「レシピ集」へ手動移行を実行します。
 */
function runLegacyMigration() {
  const rootFolder = getRootFolder_();
  const count = migrateFromLegacyFolder_(rootFolder);
  Logger.log('旧フォルダからの移行完了: ' + count + ' 件');
}

// ============================================================
// Webアプリ エントリポイント (doGet / doPost)
// ============================================================

function doGet(e) {
  const params = (e && e.parameter) ? e.parameter : {};

  if (params.action === 'photo') {
    try {
      verifyPasscode_(params.passcode || '');
      return jsonResponse_(getPhotoDataUrlById_(params.id || ''));
    } catch (err) {
      return jsonResponse_({ status: 'error', message: err.message || String(err) });
    }
  }

  if (params.action === 'photos') {
    try {
      verifyPasscode_(params.passcode || '');
      return jsonResponse_(getPhotosBatchByIds_(params.ids || ''));
    } catch (err) {
      return jsonResponse_({ status: 'error', message: err.message || String(err) });
    }
  }

  if (params.action === 'list' || params.action === 'refresh' || params.action === 'sync') {
    try {
      verifyPasscode_(params.passcode || '');
      const forceRebuild = (params.action === 'refresh' || params.action === 'sync' || params.rebuild === '1');
      const sinceRev = (!forceRebuild && params.since) ? String(params.since).trim() : '';
      if (sinceRev && sinceRev === getDataRev_()) {
        return jsonResponse_({
          status: 'ok',
          version: '5.9',
          unchanged: true,
          rev: sinceRev
        });
      }
      const payload = buildListResponse_(forceRebuild);
      return jsonResponse_(payload);
    } catch (err) {
      return jsonResponse_({ status: 'error', message: err.message || String(err) });
    }
  }

  // HtmlService 配信モード
  try {
    return HtmlService.createHtmlOutputFromFile('index')
      .setTitle('おいしかったレシピ帳')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  } catch (err) {
    return jsonResponse_({
      status: 'ok',
      version: '5.9',
      message: 'おいしかったレシピ帳 GAS API (v5.9) は正常に稼働しています。'
    });
  }
}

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

function apiGetRecipes(passcode, forceRebuild, sinceRev) {
  try {
    verifyPasscode_(passcode || '');
    const rebuild = Boolean(forceRebuild);
    const since = (!rebuild && sinceRev) ? String(sinceRev).trim() : '';
    if (since && since === getDataRev_()) {
      return { status: 'ok', version: '5.9', unchanged: true, rev: since };
    }
    return buildListResponse_(rebuild);
  } catch (err) {
    return { status: 'error', message: err.message || String(err) };
  }
}

function apiGetPhoto(passcode, fileId) {
  try {
    verifyPasscode_(passcode || '');
    return getPhotoDataUrlById_(fileId || '');
  } catch (err) {
    return { status: 'error', message: err.message || String(err) };
  }
}

function apiGetPhotos(passcode, idsCsv) {
  try {
    verifyPasscode_(passcode || '');
    return getPhotosBatchByIds_(idsCsv || '');
  } catch (err) {
    return { status: 'error', message: err.message || String(err) };
  }
}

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
    const since = body.since ? String(body.since).trim() : '';
    if (since && since === getDataRev_()) {
      return { status: 'ok', version: '5.9', unchanged: true, rev: since };
    }
    return buildListResponse_(false);
  }
  if (action === 'refresh' || action === 'sync') {
    return buildListResponse_(true);
  }
  if (action === 'saveConfig') {
    return saveRootFolderConfig_(body.rootFolderUrl || body.rootFolderId || '');
  }
  if (action === 'migrateLegacy') {
    const rootFolder = getRootFolder_();
    const migratedCount = migrateFromLegacyFolder_(rootFolder);
    const resp = buildListResponse_(true);
    resp.migratedCount = migratedCount;
    return resp;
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
    expected = 'recipe2026';
    props.setProperty('APP_PASSCODE', expected);
  }
  if (String(provided || '').trim() !== String(expected).trim()) {
    throw new Error('合言葉（パスコード）が正しくありません。設定を確認してください。');
  }
}

// ============================================================
// 保存先「レシピ集」フォルダ管理
// ============================================================

function extractFolderId_(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m1 = s.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (m1) return m1[1];
  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (m2) return m2[1];
  return s.replace(/[^a-zA-Z0-9_-]/g, '');
}

function getRootFolder_() {
  const props = PropertiesService.getScriptProperties();
  const configuredId = extractFolderId_(props.getProperty(ROOT_FOLDER_ID_PROP) || '') || DEFAULT_ROOT_FOLDER_ID;
  try {
    const f = DriveApp.getFolderById(configuredId);
    if (!f.isTrashed()) return f;
  } catch (err) {
    Logger.log('指定フォルダIDにアクセスできません (' + configuredId + '): ' + err.message);
  }
  // フォールバック：マイドライブから「レシピ集」フォルダを検索または作成
  const it = DriveApp.getFoldersByName('レシピ集');
  if (it.hasNext()) return it.next();
  return DriveApp.createFolder('レシピ集');
}

function saveRootFolderConfig_(rawUrlOrId) {
  const props = PropertiesService.getScriptProperties();
  const folderId = extractFolderId_(rawUrlOrId) || DEFAULT_ROOT_FOLDER_ID;

  try {
    const f = DriveApp.getFolderById(folderId);
    if (f.isTrashed()) {
      throw new Error('指定されたフォルダがゴミ箱に入っています。');
    }
  } catch (err) {
    throw new Error('フォルダを開けません。URL・IDが正しいか、Googleドライブのアクセス権を確認してください。');
  }

  props.setProperty(ROOT_FOLDER_ID_PROP, folderId);
  bumpDataRev_();
  return buildListResponse_(true);
}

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

// ============================================================
// 一覧取得 & 高速インデックス（システム専用キャッシュへ分離）
// ============================================================

function getSystemCacheFolder_() {
  const props = PropertiesService.getScriptProperties();
  const savedId = props.getProperty(SYSTEM_CACHE_FOLDER_ID_PROP);
  if (savedId) {
    try {
      const f = DriveApp.getFolderById(savedId);
      if (!f.isTrashed()) return f;
    } catch (err) {
      // recreate below
    }
  }
  const it = DriveApp.getFoldersByName(SYSTEM_CACHE_FOLDER_NAME);
  let folder = null;
  while (it.hasNext()) {
    const cand = it.next();
    if (!cand.isTrashed()) {
      folder = cand;
      break;
    }
  }
  if (!folder) {
    folder = DriveApp.createFolder(SYSTEM_CACHE_FOLDER_NAME);
  }
  props.setProperty(SYSTEM_CACHE_FOLDER_ID_PROP, folder.getId());
  return folder;
}

function getIndexCacheFilename_(rootFolder) {
  return '_index_' + rootFolder.getId() + '.json';
}

/**
 * 共有フォルダ「レシピ集」直下にはみ出していた旧 _index.json があれば自動でゴミ箱へ片付ける
 */
function cleanupStrayIndexInRoot_(rootFolder) {
  try {
    const it = rootFolder.getFilesByName(INDEX_CACHE_FILENAME);
    let cleaned = 0;
    while (it.hasNext()) {
      const f = it.next();
      if (!f.isTrashed()) {
        f.setTrashed(true);
        cleaned++;
      }
    }
    return cleaned;
  } catch (err) {
    Logger.log('旧 _index.json 片付けスキップ: ' + err.message);
    return 0;
  }
}

function hasAnyRecipeSubfolder_(rootFolder) {
  const folders = rootFolder.getFolders();
  while (folders.hasNext()) {
    const sub = folders.next();
    if (!sub.isTrashed() && findFileInFolder_(sub, RECIPE_JSON_FILENAME)) {
      return true;
    }
  }
  return false;
}

function buildListResponse_(forceRebuild) {
  const rootFolder = getRootFolder_();
  const cleanedStrayIndex = cleanupStrayIndexInRoot_(rootFolder);
  let migratedCount = 0;

  // 初回v5.0移行チェック：システムキャッシュも料理名フォルダも未作成の初回のみ自動引き継ぎ
  const cacheFolder = getSystemCacheFolder_();
  const hasIndex = Boolean(findFileInFolder_(cacheFolder, getIndexCacheFilename_(rootFolder)));
  if (!hasIndex && !hasAnyRecipeSubfolder_(rootFolder)) {
    migratedCount = migrateFromLegacyFolder_(rootFolder);
  }

  const recipes = loadAllRecipes_(rootFolder, forceRebuild || migratedCount > 0);
  return {
    status: 'ok',
    version: '5.9',
    rev: getDataRev_(),
    folderId: rootFolder.getId(),
    folderName: rootFolder.getName(),
    folderUrl: rootFolder.getUrl(),
    migratedCount: migratedCount,
    cleanedStrayIndex: cleanedStrayIndex,
    recipes: recipes
  };
}

function loadAllRecipes_(rootFolder, forceRebuild) {
  if (!forceRebuild) {
    const cacheFolder = getSystemCacheFolder_();
    const indexFile = findFileInFolder_(cacheFolder, getIndexCacheFilename_(rootFolder));
    if (indexFile) {
      try {
        const cached = JSON.parse(indexFile.getBlob().getDataAsString('UTF-8'));
        if (Array.isArray(cached)) {
          return cached;
        }
      } catch (err) {
        Logger.log('システムキャッシュ読込失敗のため再構築します: ' + err.message);
      }
    }
  }
  return rebuildIndexCache_(rootFolder);
}

function rebuildIndexCache_(rootFolder) {
  const folders = rootFolder.getFolders();
  const entries = [];

  while (folders.hasNext()) {
    const sub = folders.next();
    if (sub.isTrashed()) continue;
    const jsonFile = findFileInFolder_(sub, RECIPE_JSON_FILENAME);
    if (!jsonFile) continue;

    try {
      const text = jsonFile.getBlob().getDataAsString('UTF-8');
      const data = JSON.parse(text);
      if (data && data.id) {
        let dirty = false;
        if (!data.recipeFolderId) { data.recipeFolderId = sub.getId(); dirty = true; }
        if (!data.recipeFolderUrl) { data.recipeFolderUrl = sub.getUrl(); dirty = true; }
        // フォルダ内に未紐付けの写真ファイルが残っていれば自動復元して紐付ける
        if (!data.photoFileId) {
          const orphanImg = findFirstImageInFolder_(sub);
          if (orphanImg) {
            data.photoFileId = orphanImg.getId();
            data.photoUrl = 'gas-photo://' + data.photoFileId;
            dirty = true;
          }
        } else if (data.photoUrl && data.photoUrl.indexOf('lh3.googleusercontent.com') !== -1) {
          data.photoUrl = 'gas-photo://' + data.photoFileId;
          dirty = true;
        }
        if (dirty) {
          try { writeRecipeJsonToFolder_(sub, data); } catch (e) {}
        }
        entries.push({
          createdMs: sub.getDateCreated().getTime(),
          savedAt: String(data.savedAt || ''),
          recipe: data
        });
      }
    } catch (err) {
      Logger.log('recipe.json 読込スキップ (' + sub.getName() + '): ' + err.message);
    }
  }

  entries.sort(function (a, b) {
    if (b.savedAt !== a.savedAt) return b.savedAt.localeCompare(a.savedAt);
    return b.createdMs - a.createdMs;
  });

  const recipes = entries.map(function (e) { return e.recipe; });
  saveIndexCache_(rootFolder, recipes);
  bumpDataRev_();
  return recipes;
}

function saveIndexCache_(rootFolder, recipes) {
  try {
    const text = JSON.stringify(recipes);
    const cacheFolder = getSystemCacheFolder_();
    const filename = getIndexCacheFilename_(rootFolder);
    const indexFile = findFileInFolder_(cacheFolder, filename);
    if (indexFile) {
      indexFile.setContent(text);
    } else {
      cacheFolder.createFile(filename, text, MimeType.PLAIN_TEXT);
    }
    cleanupStrayIndexInRoot_(rootFolder);
  } catch (err) {
    Logger.log('システムキャッシュ保存エラー: ' + err.message);
  }
}

function upsertIndexCacheItem_(rootFolder, recipe) {
  const list = loadAllRecipes_(rootFolder, false);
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
  saveIndexCache_(rootFolder, next);
}

function removeIndexCacheItem_(rootFolder, id) {
  const list = loadAllRecipes_(rootFolder, false);
  const next = list.filter(function (item) {
    return item && item.id !== id;
  });
  saveIndexCache_(rootFolder, next);
}

// ============================================================
// 人間＆Geminiスキル用 Googleドキュメント生成・最新同期
// ============================================================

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
      Logger.log('既存Googleドキュメントを開けないため新規作成します: ' + err.message);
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

  // 1. タイトル見出し
  const firstPara = body.getChild(0).asParagraph();
  firstPara.setText((recipe.emoji ? recipe.emoji + ' ' : '') + recipe.title);
  firstPara.setHeading(DocumentApp.ParagraphHeading.HEADING1);

  // 2. メタ情報（Geminiスキルが好み・評価・定番度をすぐ読み取れる形式）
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

  // 3. 感想・メモ（好み学習の最重要情報）
  const memoHead = body.appendParagraph('📝 感想・改善メモ');
  memoHead.setHeading(DocumentApp.ParagraphHeading.HEADING2);
  const memoPara = body.appendParagraph(recipe.memo || '（感想・メモはまだ未記入です）');
  memoPara.setSpacingAfter(8);

  // 4. 材料テーブル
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

  // 5. 作り方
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

// ============================================================
// 画像ヘルパー（共有権限変更不要・GAS認証経由でプライベート安全配信）
// ============================================================

function findFirstImageInFolder_(folder) {
  const files = folder.getFiles();
  let newest = null;
  let newestMs = -1;
  while (files.hasNext()) {
    const f = files.next();
    if (f.isTrashed()) continue;
    const mime = String(f.getMimeType() || '');
    const name = String(f.getName() || '').toLowerCase();
    if (mime.indexOf('image/') === 0 || /\.(jpe?g|png|webp|gif)$/.test(name)) {
      const ms = f.getDateCreated().getTime();
      if (ms > newestMs) {
        newest = f;
        newestMs = ms;
      }
    }
  }
  return newest;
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

function saveBase64Image_(folder, recipeId, photoDataUrl) {
  const match = String(photoDataUrl).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;

  const mimeType = match[1];
  const base64Data = match[2];
  const ext = mimeType.indexOf('png') !== -1 ? 'png' : (mimeType.indexOf('webp') !== -1 ? 'webp' : 'jpg');
  const bytes = Utilities.base64Decode(base64Data);
  const filename = 'photo_' + recipeId + '_' + Date.now() + '.' + ext;
  const blob = Utilities.newBlob(bytes, mimeType, filename);

  // 共有フォルダで「権限変更禁止」でもエラーにならないよう setSharing は呼ばず、GAS認証経由で安全に配信する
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
    Logger.log('フォルダ内画像一括削除スキップ: ' + err.message);
  }
}

function trashFileByIdSafe_(fileId) {
  if (!fileId) return;
  try {
    DriveApp.getFileById(fileId).setTrashed(true);
  } catch (err) {
    Logger.log('ファイルゴミ箱移動スキップ (' + fileId + '): ' + err.message);
  }
}

// ============================================================
// レシピ CRUD (save / update / delete)
// ============================================================

function guessEmoji_(category) {
  const map = { '主菜': '🍳', '副菜': '🥗', '汁物': '🍲', 'ご飯・麺': '🍜', 'スイーツ': '🍮' };
  return map[category] || '🍽️';
}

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
    recipeFolderId: input.recipeFolderId !== undefined ? input.recipeFolderId : (base.recipeFolderId || ''),
    recipeFolderUrl: input.recipeFolderUrl !== undefined ? input.recipeFolderUrl : (base.recipeFolderUrl || ''),
    humanDocId: input.humanDocId !== undefined ? input.humanDocId : (base.humanDocId || ''),
    humanDocUrl: input.humanDocUrl !== undefined ? input.humanDocUrl : (base.humanDocUrl || ''),
    photoUrl: input.photoUrl !== undefined ? input.photoUrl : (base.photoUrl || ''),
    photoFileId: input.photoFileId !== undefined ? input.photoFileId : (base.photoFileId || ''),
    photoThumb: input.photoThumb !== undefined ? input.photoThumb : (base.photoThumb || ''),
    savedAt: input.savedAt || base.savedAt || dateStr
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

function saveRecipe_(raw) {
  const rootFolder = getRootFolder_();
  const recipe = normalizeRecipe_(raw, null);

  // 1. レシピタイトル名の専用フォルダを「レシピ集」配下に作成
  const recipeFolder = createUniqueRecipeFolder_(rootFolder, recipe.title);
  recipe.recipeFolderId = recipeFolder.getId();
  recipe.recipeFolderUrl = recipeFolder.getUrl();

  // 2. 写真添付があればレシピ専用フォルダ内に保存
  if (raw.photoDataUrl) {
    const img = saveBase64Image_(recipeFolder, recipe.id, raw.photoDataUrl);
    if (img) {
      recipe.photoUrl = img.photoUrl;
      recipe.photoFileId = img.photoFileId;
    }
    if (raw.photoThumb) recipe.photoThumb = String(raw.photoThumb);
  }

  // 3. 人間＆Geminiスキル用のGoogleドキュメントを作成
  let docWarning = '';
  try {
    const docInfo = createOrUpdateHumanDoc_(recipeFolder, recipe);
    recipe.humanDocId = docInfo.humanDocId;
    recipe.humanDocUrl = docInfo.humanDocUrl;
  } catch (err) {
    docWarning = 'Googleドキュメント作成スキップ: ' + err.message;
    Logger.log(docWarning);
  }

  // 4. アプリ管理用の recipe.json を同じフォルダへ保存
  writeRecipeJsonToFolder_(recipeFolder, recipe);

  // 5. 高速一覧インデックスを更新＆変更リビジョン更新
  upsertIndexCacheItem_(rootFolder, recipe);
  const rev = bumpDataRev_();

  return {
    status: 'ok',
    rev: rev,
    recipe: recipe,
    folderUrl: rootFolder.getUrl(),
    docWarning: docWarning
  };
}

function updateRecipe_(raw) {
  if (!raw || !raw.id) {
    throw new Error('更新対象のレシピIDが指定されていません。');
  }
  const rootFolder = getRootFolder_();

  // キャッシュからヒントとなるフォルダIDを取得
  const cachedList = loadAllRecipes_(rootFolder, false);
  const cachedMatch = cachedList.find(function (r) { return r && r.id === raw.id; }) || null;
  let recipeFolder = findRecipeFolderById_(rootFolder, raw.id, raw.recipeFolderId || (cachedMatch && cachedMatch.recipeFolderId));

  let existing = cachedMatch;
  if (recipeFolder) {
    const jsonFile = findFileInFolder_(recipeFolder, RECIPE_JSON_FILENAME);
    if (jsonFile) {
      try {
        existing = JSON.parse(jsonFile.getBlob().getDataAsString('UTF-8'));
      } catch (err) {
        // fallback to cachedMatch
      }
    }
  }

  const recipe = normalizeRecipe_(raw, existing);

  if (!recipeFolder) {
    recipeFolder = createUniqueRecipeFolder_(rootFolder, recipe.title);
  } else if (existing && existing.title !== recipe.title) {
    renameFolderUniquely_(rootFolder, recipeFolder, recipe.title);
  }

  recipe.recipeFolderId = recipeFolder.getId();
  recipe.recipeFolderUrl = recipeFolder.getUrl();

  // 写真の更新・削除
  if (raw.photoDataUrl) {
    const oldPhotoId = existing && existing.photoFileId;
    const img = saveBase64Image_(recipeFolder, recipe.id, raw.photoDataUrl);
    if (img) {
      recipe.photoUrl = img.photoUrl;
      recipe.photoFileId = img.photoFileId;
      if (oldPhotoId && oldPhotoId !== img.photoFileId) {
        trashFileByIdSafe_(oldPhotoId);
      }
    }
    if (raw.photoThumb) recipe.photoThumb = String(raw.photoThumb);
  } else if (raw.removePhoto === true) {
    if (existing && existing.photoFileId) {
      trashFileByIdSafe_(existing.photoFileId);
    }
    trashAllImagesInFolder_(recipeFolder);
    recipe.photoUrl = '';
    recipe.photoFileId = '';
    recipe.photoThumb = '';
  }

  // 人間＆Geminiスキル用のGoogleドキュメントも最新内容へ同期更新
  let docWarning = '';
  try {
    const docInfo = createOrUpdateHumanDoc_(recipeFolder, recipe);
    recipe.humanDocId = docInfo.humanDocId;
    recipe.humanDocUrl = docInfo.humanDocUrl;
  } catch (err) {
    docWarning = 'Googleドキュメント更新スキップ: ' + err.message;
    Logger.log(docWarning);
  }

  writeRecipeJsonToFolder_(recipeFolder, recipe);
  upsertIndexCacheItem_(rootFolder, recipe);
  const rev = bumpDataRev_();

  return {
    status: 'ok',
    rev: rev,
    recipe: recipe,
    folderUrl: rootFolder.getUrl(),
    docWarning: docWarning
  };
}

function deleteRecipe_(id) {
  if (!id) {
    throw new Error('削除対象のレシピIDが指定されていません。');
  }
  const rootFolder = getRootFolder_();
  const cachedList = loadAllRecipes_(rootFolder, false);
  const cachedMatch = cachedList.find(function (r) { return r && r.id === id; }) || null;
  const recipeFolder = findRecipeFolderById_(rootFolder, id, cachedMatch && cachedMatch.recipeFolderId);

  if (recipeFolder) {
    recipeFolder.setTrashed(true);
  }
  removeIndexCacheItem_(rootFolder, id);
  const rev = bumpDataRev_();

  return { status: 'ok', rev: rev, deletedId: id };
}

// ============================================================
// 旧フォルダ「おいしかったレシピ帳_データ」からの安全なデータ引き継ぎ
// ============================================================

function migrateFromLegacyFolder_(rootFolder) {
  const legacyIt = DriveApp.getFoldersByName(LEGACY_DATA_FOLDER_NAME);
  if (!legacyIt.hasNext()) return 0;
  const legacyFolder = legacyIt.next();
  if (legacyFolder.getId() === rootFolder.getId()) return 0;

  // すでにレシピ集配下に存在するレシピIDを収集
  const existingIds = {};
  const existingFolders = rootFolder.getFolders();
  while (existingFolders.hasNext()) {
    const sub = existingFolders.next();
    if (sub.isTrashed()) continue;
    const jf = findFileInFolder_(sub, RECIPE_JSON_FILENAME);
    if (!jf) continue;
    try {
      const d = JSON.parse(jf.getBlob().getDataAsString('UTF-8'));
      if (d && d.id) existingIds[d.id] = true;
    } catch (err) {
      // skip
    }
  }

  let migrated = 0;
  const files = legacyFolder.getFiles();
  while (files.hasNext()) {
    const file = files.next();
    const name = file.getName();
    if (!name.endsWith('.json') || name === INDEX_CACHE_FILENAME || name === '_imported_docs.json') continue;

    try {
      const legacyData = JSON.parse(file.getBlob().getDataAsString('UTF-8'));
      if (!legacyData || !legacyData.id || existingIds[legacyData.id]) continue;

      const recipe = normalizeRecipe_(legacyData, null);
      recipe.recipeFolderId = '';
      recipe.recipeFolderUrl = '';
      recipe.humanDocId = '';
      recipe.humanDocUrl = '';

      const recipeFolder = createUniqueRecipeFolder_(rootFolder, recipe.title);
      recipe.recipeFolderId = recipeFolder.getId();
      recipe.recipeFolderUrl = recipeFolder.getUrl();

      try {
        const docInfo = createOrUpdateHumanDoc_(recipeFolder, recipe);
        recipe.humanDocId = docInfo.humanDocId;
        recipe.humanDocUrl = docInfo.humanDocUrl;
      } catch (docErr) {
        Logger.log('移行時ドキュメント作成スキップ (' + recipe.title + '): ' + docErr.message);
      }

      writeRecipeJsonToFolder_(recipeFolder, recipe);
      existingIds[recipe.id] = true;
      migrated++;
    } catch (err) {
      Logger.log('旧レシピ移行スキップ (' + name + '): ' + err.message);
    }
  }

  if (migrated > 0) {
    rebuildIndexCache_(rootFolder);
  }
  return migrated;
}

// ============================================================
// JSONレスポンス生成
// ============================================================

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
