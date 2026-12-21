/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ（テスト版）
 * ファイル: RecipeService.gs
 * 役割: 既存Googleドライブ「レシピ集」フォルダからの読み取り専用レシピ取得
 *       （Phase 2で在庫マッチング・ソート表示を本格連携）
 *
 * ※既存フォルダ・ファイルへの書き込み・変更は一切行いません。
 */

const RECIPE_CACHE_KEY = 'fridge_sync_recipes_v2';
const RECIPE_CACHE_TTL_SEC = 1800; // 30分キャッシュ（20秒 → 約1.4秒へ高速化）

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
    try {
      const cachedRaw = cache.get(RECIPE_CACHE_KEY);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw);
        if (parsed && Array.isArray(parsed.recipes)) {
          parsed.cached = true;
          return parsed;
        }
      }
    } catch (err) {
      Logger.log('レシピキャッシュ読込スキップ: ' + err.message);
    }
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

  // CacheService の1キー上限（約100KB）未満なら保存
  try {
    const serialized = JSON.stringify(payload);
    if (serialized.length < 95000) {
      cache.put(RECIPE_CACHE_KEY, serialized, RECIPE_CACHE_TTL_SEC);
    }
  } catch (err) {
    Logger.log('レシピキャッシュ保存スキップ: ' + err.message);
  }

  return payload;
}
