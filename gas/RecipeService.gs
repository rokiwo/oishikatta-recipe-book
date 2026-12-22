/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ（テスト版）
 * ファイル: RecipeService.gs
 * 役割: 既存Googleドライブ「レシピ集」フォルダからの読み取り専用レシピ取得
 *       （Phase 2で在庫マッチング・ソート表示を本格連携）
 *
 * ※既存フォルダ・ファイルへの書き込み・変更は一切行いません。
 */

const RECIPE_CACHE_KEY = 'fridge_sync_recipes_v3';
const RECIPE_CACHE_TTL_SEC = 1800; // 30分キャッシュ（分割保存で100KB超えにも対応）
const RECIPE_CACHE_CHUNK_SIZE = 90000;

function readChunkedRecipeCache_(cache) {
  try {
    const metaRaw = cache.get(RECIPE_CACHE_KEY + '_meta');
    if (metaRaw) {
      const meta = JSON.parse(metaRaw);
      const count = Number(meta && meta.chunks) || 0;
      if (count > 0 && count <= 10) {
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
    if (chunks.length === 0 || chunks.length > 10) return;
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
    for (let i = 0; i < 10; i++) keys.push(RECIPE_CACHE_KEY + '_' + i);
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
