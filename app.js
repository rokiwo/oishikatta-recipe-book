(() => {
  'use strict';

  // ============================================================
  // 定数・キャッシュキー
  // ============================================================
  const STORAGE_KEYS = {
    SETTINGS: 'oishikattaFridge.settings.v1',
    CACHE: 'oishikattaFridge.cache.v1'
  };

  const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbyY3xqAnhJdvk9gd8Tf1ZU36cp_764ChF9tW7ZGlg8jK5a6y8-9Ssi4EcfB5UfA_dfBCQ/exec';
  const DEFAULT_PASSCODE = 'fridge2026';

  const GEMINI_ARRANGE_SKILL_PROMPT = [
    'あなたは家族専用の「レシピ作成・余り食材アレンジ・レシピ登録」アシスタントです。',
    'Googleドライブ共有フォルダ「レシピ集」の過去レシピ（★評価・お気に入り・感想メモ）から家族の好みを踏まえて提案します。',
    '',
    '【普段の会話・提案モード】',
    '・冷蔵庫の「あり」食材だけ（＋基本調味料）を使い、買い足し不要で15〜20分程度で作れる案を3案提案する。',
    '・合わせ調味料（2種類以上）は必ず【A】（2組目は【B】）でグループ化する。',
    '',
    '【レシピ帳への登録モード】',
    'ユーザーから「これ登録して」「登録して」と言われたら、以下のコードブロック1つだけを出力する：',
    '```text',
    '# [レシピ帳] （料理名）',
    'カテゴリ: （主菜 / 副菜 / 汁物 / ご飯・麺 / スイーツ）',
    '調理時間: （例: 15分）',
    '人数: （例: 2人分）',
    '絵文字: （例: 🍳）',
    '評価: 5',
    'タグ: （カンマ区切り）',
    '出典: Gemini',
    'メモ: （感想・アレンジポイント）',
    '',
    '[材料]',
    '- （食材名） | （分量）',
    '- [A] （合わせ調味料1） | （分量）',
    '',
    '[作り方]',
    '1. （手順1）',
    '2. 混ぜ合わせた【A】を加えて絡める。',
    '```'
  ].join('\n');

  const GEMINI_RECEIPT_SKILL_PROMPT = [
    '【自動起動トリガー】',
    'ユーザーからレシート画像（レシートの写真・スクリーンショット・購入明細）が送信されたら、追加の指示がなくても必ずこの手順を自動で実行すること。',
    '',
    '添付したレシート画像から「冷蔵庫やキッチンで管理する食材・調味料だけ」を抽出してください。',
    '',
    '【必ず除外するもの】',
    '・総菜、弁当、揚げ物、完成品の冷凍食品',
    '・お菓子、スイーツ、アイス、スナック',
    '・日用品（洗剤、ティッシュ、ラップ、ゴミ袋、レジ袋など）',
    '・飲料、お酒、コーヒー、お茶',
    '・値引き、割引、ポイント、消費税、合計行',
    '',
    '【出力ルール（厳守）】',
    '説明文や箇条書きは書かず、一般的な食材名・調味料名だけを「読点（、）」区切りで1行にまとめ、必ず下記のコードブロック形式で出力してください。',
    '```text',
    '豚こま肉、玉ねぎ、にんじん、卵、牛乳、しょうゆ',
    '```'
  ].join('\n');

  const CATEGORY_ORDER = [
    '肉',
    '魚',
    '卵',
    '乳製品',
    '野菜',
    '加工品',
    '主食',
    '乾物',
    '調味料'
  ];

  const SEASONING_CATEGORIES = new Set(['調味料', '調味料・その他']);
  const FISH_ITEM_RE = /鮭|さけ|サケ|サバ|さば|魚|マグロ|まぐろ|ぶり|ブリ|タラ|たら|アジ|あじ|イワシ|いわし|サンマ|さんま|タイ|鯛|えび|エビ|海老|いか|イカ|たこ|タコ|貝|あさり|しじみ|ほたて|ホタテ|しらす|明太|たらこ|かつお|カツオ|うなぎ|サーモン|シシャモ|ししゃも/;
  const EGG_ITEM_RE = /卵|たまご|玉子|うずら/;
  const DRY_ITEM_RE = /海苔|のり|ノリ|昆布|こんぶ|わかめ|ワカメ|ひじき|春雨|マロニー|かつお節|鰹節|ごま|ゴマ|干し|切り干し|乾燥|高野豆腐|麩|ふ|きくらげ|片栗粉|小麦粉|パン粉/;

  const PROCESSED_FOOD_RE = /豆腐|とうふ|木綿|絹ごし|厚揚げ|油揚げ|納豆|キムチ|梅干し|うめぼし|こんにゃく|しらたき|糸こんにゃく|ちくわ|かまぼこ|かにかま|カニカマ|ウインナー|ソーセージ|ハム|ベーコン|はんぺん|つみれ|さつま揚げ|ツナ|鯖缶|サバ缶|鮭フレーク|漬け物|漬物|たくあん/;

  function normalizeCategoryName(rawCat, itemName) {
    const nameStr = String(itemName || '').trim();
    const c = String(rawCat || '').trim();
    // 新しい9カテゴリが明示設定されている場合はユーザーの割り振りをそのまま尊重する
    if (CATEGORY_ORDER.includes(c)) return c;
    // 旧カテゴリ名からの後方互換自動振り分け
    if (c === '肉・魚') return (nameStr && FISH_ITEM_RE.test(nameStr)) ? '魚' : '肉';
    if (c === '卵・乳製品' || c === '乳製品・卵') return (nameStr && EGG_ITEM_RE.test(nameStr)) ? '卵' : '乳製品';
    if (c === '野菜・きのこ') return '野菜';
    if (c === '豆腐・加工品') return '加工品';
    if (c === '主食・乾物') return (nameStr && DRY_ITEM_RE.test(nameStr)) ? '乾物' : '主食';
    if (c === '調味料・その他') return '調味料';
    if (nameStr && PROCESSED_FOOD_RE.test(nameStr)) return '加工品';
    return nameStr ? guessIngredientCategory(nameStr) : '野菜';
  }

  // ============================================================
  // デモデータ（GAS URL 未設定時の動作確認用）
  // ============================================================
  function buildDemoState() {
    const now = new Date().toISOString();
    const inventory = [];
    const tasks = [];

    const recipes = [
      {
        id: 'demo-r1',
        emoji: '🥘',
        title: '豚こまとキャベツの甘辛炒め',
        category: '主菜',
        cookTime: '15分',
        servings: '2人分',
        ingredients: [
          { name: '豚こま肉', amount: '200g' },
          { name: 'キャベツ', amount: '1/4玉' },
          { name: '玉ねぎ', amount: '1/2個' },
          { name: 'しょうゆ', amount: '大さじ2' }
        ],
        steps: ['豚こま肉と野菜を食べやすく切る。', 'フライパンで肉を炒めて色が変わったら野菜を加える。', '甘辛ダレを絡めて完成。']
      },
      {
        id: 'demo-r2',
        emoji: '🍲',
        title: '豆腐と卵のとろみスープ',
        category: '汁物',
        cookTime: '10分',
        servings: '2人分',
        ingredients: [
          { name: '豆腐', amount: '1/2丁' },
          { name: '卵', amount: '2個' },
          { name: '長ねぎ', amount: '1/3本' },
          { name: '鶏ガラスープの素', amount: '小さじ2' }
        ],
        steps: ['鍋に湯とスープの素を沸かし、豆腐を入れる。', '溶き卵を回し入れて長ねぎを散らす。']
      },
      {
        id: 'demo-r3',
        emoji: '🍛',
        title: '基本の肉じゃが',
        category: '主菜',
        cookTime: '25分',
        servings: '2人分',
        ingredients: [
          { name: '豚こま肉', amount: '150g' },
          { name: 'じゃがいも', amount: '3個' },
          { name: '玉ねぎ', amount: '1個' },
          { name: 'にんじん', amount: '1本' }
        ],
        steps: ['具材を切って炒め、だしと調味料で15分煮込む。']
      },
      {
        id: 'demo-r4',
        emoji: '🍝',
        title: 'ベーコンとしめじのクリームパスタ',
        category: 'ご飯・麺',
        cookTime: '20分',
        servings: '2人分',
        ingredients: [
          { name: 'パスタ', amount: '200g' },
          { name: 'ベーコン', amount: '4枚' },
          { name: 'しめじ', amount: '1袋' },
          { name: '牛乳', amount: '200ml' }
        ],
        steps: ['パスタを茹でながらベーコンとしめじを炒める。', '牛乳を加えて軽く煮詰め、パスタを絡める。']
      }
    ];

    return {
      inventory,
      tasks,
      taskListTitle: '【デモ】買い物リスト',
      recipes,
      lastSyncedAt: now
    };
  }

  // ============================================================
  // アプリ状態
  // ============================================================
  const CATEGORY_ICONS = {
    '肉': '🥩',
    '魚': '🐟',
    '卵': '🥚',
    '乳製品': '🥛',
    '野菜': '🥬',
    '加工品': '🧀',
    '主食': '🍚',
    '乾物': '🌿',
    '調味料': '🧂'
  };

  const CATEGORY_THEME = {
    '肉': 'cat-meat',
    '魚': 'cat-fish',
    '卵': 'cat-egg',
    '乳製品': 'cat-dairy',
    '野菜': 'cat-veg',
    '加工品': 'cat-proc',
    '主食': 'cat-staple',
    '乾物': 'cat-dry',
    '調味料': 'cat-season'
  };

  let settings = loadSettings();
  let state = loadCache() || buildDemoState();
  let currentTab = 'catalog';
  let catalogCategory = 'すべて';
  let readyCategory = 'すべて';
  let fridgeKindFilter = 'all'; // 'all' | 'food' | 'seasoning'
  let fridgeSelectedCategory = 'すべて';
  let settingsFridgeKindFilter = 'all'; // 'all' | 'food' | 'seasoning'
  // 食材カテゴリは最初から開いて一覧性アップ、調味料だけ初期折りたたみ
  const openFridgeCats = new Set(['肉', '魚', '卵', '乳製品', '野菜', '加工品', '主食', '乾物']);
  const openRestockCats = new Set(); // 設定内は初期閉じた状態
  const pendingStockUpdates = new Map(); // { ingredientId -> { ingredientId, status, updatedAt } }
  let batchTimer = null;
  let isFlushingBatch = false;
  let toastTimer = null;
  let toastUndoHandler = null;
  let toastAltHandler = null;
  let activeRecipeId = null;
  let registerPhotoDataUrl = '';
  let photoCache = {};
  let isHydratingPhotos = false;
  let hydrateQueued = false;
  let photoIdbPromise = null;
  let photoIdbLoadedPromise = null;

  // ============================================================
  // IndexedDB 写真キャッシュ（localStorage 5MB上限を撤廃 → 2回目以降ノータイム表示）
  // ============================================================
  function openPhotoIdb() {
    if (photoIdbPromise) return photoIdbPromise;
    photoIdbPromise = new Promise((resolve) => {
      if (!window.indexedDB) { resolve(null); return; }
      try {
        const req = indexedDB.open('FridgeSyncPhotoDB', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('photos')) {
            db.createObjectStore('photos');
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return photoIdbPromise;
  }

  function loadAllPhotosFromIdb() {
    if (photoIdbLoadedPromise) return photoIdbLoadedPromise;
    photoIdbLoadedPromise = (async () => {
      const db = await openPhotoIdb();
      if (!db) return;
      await new Promise((resolve) => {
        try {
          const tx = db.transaction('photos', 'readonly');
          const store = tx.objectStore('photos');
          const req = store.openCursor();
          let loaded = 0;
          req.onsuccess = (ev) => {
            const cursor = ev.target.result;
            if (cursor) {
              photoCache[cursor.key] = cursor.value;
              loaded++;
              cursor.continue();
            } else {
              if (loaded > 0) {
                Object.entries(photoCache).forEach(([fid, dataUrl]) => {
                  document.querySelectorAll(`img[data-gas-photo-id="${CSS.escape(fid)}"]`).forEach(el => {
                    applyPhotoToElement(el, dataUrl);
                  });
                });
              }
              resolve();
            }
          };
          req.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    })();
    return photoIdbLoadedPromise;
  }

  async function savePhotoToIdb(fid, dataUrl) {
    if (!fid || !dataUrl) return;
    const db = await openPhotoIdb();
    if (!db) return;
    try {
      const tx = db.transaction('photos', 'readwrite');
      tx.objectStore('photos').put(dataUrl, fid);
    } catch {
      // ignore
    }
  }

  function savePhotoCache() {
    // IndexedDB 個別保存へ移行済み
  }

  function resolveRecipePhotoInfo(recipe) {
    const url = String((recipe && recipe.photoUrl) || '').trim();
    const fid = String((recipe && recipe.photoFileId) || '').trim();
    if (url && (url.startsWith('data:image/') || url.startsWith('https://') || url.startsWith('http://'))) {
      return { src: url, gasFileId: '' };
    }
    const id = fid || (url.startsWith('gas-photo://') ? url.replace('gas-photo://', '') : '');
    if (id) {
      return { src: photoCache[id] || '', gasFileId: id };
    }
    return { src: '', gasFileId: '' };
  }

  function renderPhotoBoxHtml(recipe, cls) {
    const info = resolveRecipePhotoInfo(recipe);
    const emoji = escapeHtml(recipe.emoji || '🍳');
    if (info.src) {
      return `<div class="${cls}"><img src="${escapeHtml(info.src)}" alt="${escapeHtml(recipe.title)}" loading="lazy" /></div>`;
    }
    if (info.gasFileId) {
      return `<div class="${cls}"><img data-gas-photo-id="${escapeHtml(info.gasFileId)}" data-emoji="${emoji}" alt="${escapeHtml(recipe.title)}" style="display:none;" /><span class="photo-fallback">${emoji}</span></div>`;
    }
    return `<div class="${cls}">${emoji}</div>`;
  }

  function applyPhotoDataToDom(fid, dataUrl) {
    if (!dataUrl) return;
    photoCache[fid] = dataUrl;
    savePhotoToIdb(fid, dataUrl);
    document.querySelectorAll(`img[data-gas-photo-id="${CSS.escape(fid)}"]`).forEach(el => {
      applyPhotoToElement(el, dataUrl);
    });
  }

  async function hydrateVisiblePhotos() {
    if (!isLiveMode()) return;
    // 必ず IndexedDB の復元完了を待ってから未キャッシュ分だけを判定する
    await loadAllPhotosFromIdb();
    if (isHydratingPhotos) {
      hydrateQueued = true;
      return;
    }

    const imgs = [...document.querySelectorAll('img[data-gas-photo-id]')].filter(el => {
      const fid = el.getAttribute('data-gas-photo-id');
      return fid && !el.getAttribute('src');
    });
    if (imgs.length === 0) return;

    // すでにキャッシュにあるものを即時反映
    const missingIds = [];
    imgs.forEach(img => {
      const fid = img.getAttribute('data-gas-photo-id');
      if (photoCache[fid]) {
        applyPhotoToElement(img, photoCache[fid]);
      } else if (!missingIds.includes(fid)) {
        missingIds.push(fid);
      }
    });
    if (missingIds.length === 0) return;

    isHydratingPhotos = true;
    hydrateQueued = false;
    try {
      // タイムアウト防止のため 5枚ずつ、最大3並列で高速取得（約3倍速）
      const chunks = [];
      for (let i = 0; i < missingIds.length; i += 5) {
        chunks.push(missingIds.slice(i, i + 5));
      }
      const totalMissing = missingIds.length;
      let doneCount = 0;
      setSyncState('syncing', `写真読み込み中… (0 / ${totalMissing})`);

      const loadChunk = async (chunk) => {
        let chunkOk = false;
        try {
          const resp = await apiGet('photos', { ids: chunk.join(',') });
          const map = (resp && resp.photos) || {};
          let updated = false;
          chunk.forEach(fid => {
            if (map[fid]) {
              applyPhotoDataToDom(fid, map[fid]);
              updated = true;
            }
          });
          if (updated) savePhotoCache();
          chunkOk = true;
        } catch {
          chunkOk = false;
        }

        const stillMissing = chunkOk ? chunk.filter(fid => !photoCache[fid]) : chunk;
        for (const fid of stillMissing) {
          try {
            const single = await apiGet('photo', { id: fid });
            if (single && single.dataUrl) {
              applyPhotoDataToDom(fid, single.dataUrl);
              savePhotoCache();
            }
          } catch {
            // 個別エラーはスキップ
          }
        }
        doneCount += chunk.length;
        setSyncState('syncing', `写真読み込み中… (${Math.min(doneCount, totalMissing)} / ${totalMissing})`);
      };

      for (let i = 0; i < chunks.length; i += 3) {
        await Promise.all(chunks.slice(i, i + 3).map(loadChunk));
      }
      setSyncState('idle', '');
    } finally {
      isHydratingPhotos = false;
      if (hydrateQueued) {
        hydrateQueued = false;
        setTimeout(hydrateVisiblePhotos, 80);
      }
    }
  }

  function applyPhotoToElement(imgEl, dataUrl) {
    imgEl.src = dataUrl;
    imgEl.style.display = 'block';
    const fb = imgEl.parentElement && imgEl.parentElement.querySelector('.photo-fallback');
    if (fb) fb.style.display = 'none';
  }

  // ============================================================
  // 設定・キャッシュ読み書き
  // ============================================================
  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
      if (!raw) return { apiUrl: DEFAULT_API_URL, passcode: DEFAULT_PASSCODE };
      const parsed = JSON.parse(raw);
      return {
        apiUrl: String(parsed.apiUrl || DEFAULT_API_URL).trim(),
        passcode: String(parsed.passcode || DEFAULT_PASSCODE).trim()
      };
    } catch {
      return { apiUrl: DEFAULT_API_URL, passcode: DEFAULT_PASSCODE };
    }
  }

  function saveSettings(next) {
    settings = next;
    localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
  }

  function loadCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.CACHE);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveCache() {
    try {
      localStorage.setItem(STORAGE_KEYS.CACHE, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
  }

  function isLiveMode() {
    return Boolean(settings.apiUrl);
  }

  // ============================================================
  // 文字列正規化 & 定番食材マスタ照合
  // ============================================================
  const INGREDIENT_SYNONYMS = [
    [/たまねぎ|玉葱/g, '玉ねぎ'],
    [/塩こんぶ|しおこんぶ/g, '塩昆布'],
    [/濃口しょうゆ|薄口しょうゆ|濃口醤油|薄口醤油|こいくちしょうゆ|うすくちしょうゆ|こいくち醤油|うすくち醤油|しょう油|醤油/g, 'しょうゆ'],
    [/合わせみそ|合わせ味噌|赤みそ|赤味噌|白みそ|白味噌|味噌/g, 'みそ'],
    [/粗挽きぶらっくぺっぱー|粗びきぶらっくぺっぱー|あらびきぶらっくぺっぱー|ぶらっくぺっぱー|粗挽き黒胡椒|粗びき黒胡椒|あらびき黒胡椒|粗挽き黒こしょう|粗びき黒こしょう|あらびき黒こしょう|黒胡椒|黒こしょう|胡椒/g, 'こしょう'],
    [/胡麻油|ごま油|ごまあぶら/g, 'ごま油'],
    [/さらだ油|さらだあぶら|サラダ油|植物油/g, 'さらだ油'],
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

  const SEASONING_NAME_KEYWORDS = [
    '塩', 'しょうゆ', 'みりん', '酒', '砂糖', '酢', 'みそ', 'ごま油', 'サラダ油',
    'オリーブオイル', '油', 'こしょう', '塩こしょう', 'コンソメ', '鶏ガラスープ',
    'めんつゆ', 'ポン酢', 'オイスターソース', 'マヨネーズ', 'ケチャップ', 'ソース',
    'ウスターソース', '中濃ソース', '片栗粉', '小麦粉', '薄力粉', 'だしの素',
    'ほんだし', '和風だし', '顆粒だし', 'バター', 'マーガリン', '塩昆布',
    'わさび', 'からし', '豆板醤', 'コチュジャン', '甜麺醤', 'カレールウ',
    'シチュールウ', '焼肉のたれ', '白だし', 'ごま', 'すりごま', 'いりごま',
    'かつお節', '七味', '一味', 'にんにくチューブ', 'しょうがチューブ', 'はちみつ',
    '砂糖', 'きび砂糖', '黒糖', '粉チーズ', 'パセリ', '青のり', 'のり'
  ];

  function katakanaToHiragana(str) {
    return String(str || '').replace(/[\u30A1-\u30F6]/g, ch =>
      String.fromCharCode(ch.charCodeAt(0) - 0x60)
    );
  }

  function canonicalizeIngredientText(norm) {
    let s = katakanaToHiragana(norm);
    for (const [re, rep] of INGREDIENT_SYNONYMS) {
      s = s.replace(re, rep);
    }
    return s;
  }

  function normalizeText(raw) {
    const base = String(raw || '')
      .replace(/^\s*(?:🛒|🛍️?|✅|☑️)\s*/g, '')
      .replace(/[🛒🛍\uFE0F]/g, '')
      .replace(/^\s*(?:\[[A-Za-z0-9]\]|【[A-Za-z0-9]】)\s*/g, '')
      .toLowerCase()
      .replace(/[\s\u3000]+/g, '')
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/[・、,／/!！?？「」『』【】\[\]]/g, '')
      .trim();
    return canonicalizeIngredientText(base);
  }

  function isIgnoredWaterIngredient(rawName) {
    const n = normalizeText(rawName);
    return !n || ['水', 'お湯', '湯', 'ぬるま湯', '熱湯', '氷', '氷水'].includes(n);
  }

  function isSeasoningByName(rawName, matchedItem) {
    if (matchedItem && isSeasoningItem(matchedItem)) return true;
    const raw = String(rawName || '').trim();
    const norm = normalizeText(raw);
    if (!norm) return false;
    for (const kw of SEASONING_NAME_KEYWORDS) {
      const nkw = normalizeText(kw);
      if (norm === nkw) return true;
      if (nkw.length >= 2 && norm.includes(nkw)) return true;
    }
    if (/^(?:\[[A-Za-z0-9]\]|【[A-Za-z0-9]】)/.test(raw) && norm.length <= 8) {
      return true;
    }
    return false;
  }

  function matchIngredient(text) {
    const norm = normalizeText(text);
    if (!norm) return null;

    // 1. 完全一致
    for (const item of state.inventory) {
      const kws = [item.name].concat(item.aliases || []);
      for (const kw of kws) {
        if (normalizeText(kw) === norm) return item;
      }
    }

    // 2. 長いキーワード優先の部分一致（双方向）
    let best = null;
    let bestScore = 0;
    for (const item of state.inventory) {
      const kws = [item.name].concat(item.aliases || []);
      for (const kw of kws) {
        const nkw = normalizeText(kw);
        if (!nkw || nkw.length < 2) continue;
        if (norm.includes(nkw)) {
          const score = nkw.length * 2;
          if (score > bestScore) {
            best = item;
            bestScore = score;
          }
        } else if (norm.length >= 2 && nkw.includes(norm)) {
          const score = norm.length;
          if (score > bestScore) {
            best = item;
            bestScore = score;
          }
        }
      }
    }
    return best;
  }

  function applyRecipeExtensions(baseRecipes) {
    const ext = state.recipeExtensions || { overrides: {}, customRecipes: [] };
    const overrides = ext.overrides || {};
    const customRecipes = Array.isArray(ext.customRecipes) ? ext.customRecipes : [];
    const seen = new Set();
    const merged = [];

    customRecipes.forEach(r => {
      if (!r || !r.id) return;
      const ov = overrides[r.id] || {};
      merged.push({ ...r, ...ov, id: r.id });
      seen.add(r.id);
    });

    (Array.isArray(baseRecipes) ? baseRecipes : []).forEach(r => {
      if (!r || !r.id || seen.has(r.id)) return;
      const ov = overrides[r.id] || {};
      merged.push({ ...r, ...ov, id: r.id });
      seen.add(r.id);
    });

    return merged;
  }

  function persistRecipeExtension(recipeId, kind, dataObj, toastMsg) {
    if (!state.recipeExtensions) {
      state.recipeExtensions = { overrides: {}, customRecipes: [] };
    }
    if (kind === 'custom') {
      const list = state.recipeExtensions.customRecipes || [];
      const idx = list.findIndex(r => r.id === recipeId);
      if (idx >= 0) list[idx] = { ...list[idx], ...dataObj, id: recipeId };
      else list.unshift({ ...dataObj, id: recipeId });
      state.recipeExtensions.customRecipes = list;
    } else {
      state.recipeExtensions.overrides[recipeId] = {
        ...(state.recipeExtensions.overrides[recipeId] || {}),
        ...dataObj
      };
    }

    // state.recipes にも即時反映
    const rIdx = state.recipes.findIndex(r => r.id === recipeId);
    if (rIdx >= 0) {
      state.recipes[rIdx] = { ...state.recipes[rIdx], ...dataObj, id: recipeId };
    } else if (kind === 'custom') {
      state.recipes.unshift({ ...dataObj, id: recipeId });
    }
    saveCache();
    renderAll();
    if (toastMsg) showToast(toastMsg);

    if (isLiveMode()) {
      const targetRecipe = state.recipes.find(r => r.id === recipeId) || dataObj;
      const newPhotoData = (dataObj.photoUrl && String(dataObj.photoUrl).startsWith('data:image/'))
        ? dataObj.photoUrl
        : '';
      const payloadToSave = kind === 'custom'
        ? { ...targetRecipe, photoUrl: '', photoDataUrl: newPhotoData }
        : { ...state.recipeExtensions.overrides[recipeId], recipeFolderId: targetRecipe.recipeFolderId || '', photoUrl: '', photoDataUrl: newPhotoData };
      apiPost('saveRecipeExtension', { recipeId, kind, data: payloadToSave })
        .then(resp => {
          if (resp && resp.recipe) {
            const idx = state.recipes.findIndex(r => r.id === recipeId);
            if (idx >= 0) {
              state.recipes[idx] = { ...state.recipes[idx], ...resp.recipe };
            }
            // Drive保存が確定したのでローカル一時上書きをクリア（2人目の編集を上書きするバグを防止）
            if (state.recipeExtensions) {
              if (state.recipeExtensions.overrides) delete state.recipeExtensions.overrides[recipeId];
              if (Array.isArray(state.recipeExtensions.customRecipes)) {
                state.recipeExtensions.customRecipes = state.recipeExtensions.customRecipes.filter(r => r.id !== recipeId);
              }
            }
            saveCache();
          }
        })
        .catch(() => {});
    }
  }

  function toggleRecipeFavorite(recipe) {
    const nextFav = !Boolean(recipe.isFavorite);
    const kind = String(recipe.id || '').startsWith('local-') ? 'custom' : 'override';
    persistRecipeExtension(
      recipe.id,
      kind,
      { isFavorite: nextFav },
      nextFav ? `❤️「${recipe.title}」をお気に入りに登録しました` : `「${recipe.title}」のお気に入りを解除しました`
    );
  }

  function setRecipeRating(recipe, rating) {
    const rVal = Math.max(1, Math.min(5, Number(rating) || 5));
    const kind = String(recipe.id || '').startsWith('local-') ? 'custom' : 'override';
    persistRecipeExtension(recipe.id, kind, { rating: rVal }, `★${rVal} に評価を更新しました`);
  }

  function renderAiUsageStatus() {
    const usageEl = document.getElementById('aiUsageStatusText');
    if (!usageEl) return;
    const u = state.aiUsage;
    usageEl.textContent = u
      ? (u.enabled ? `本日のAI利用: ${u.used} / ${u.limit}回（2人共有・0時リセット）` : '本日のAI利用: GEMINI_API_KEY 未設定')
      : '本日のAI利用: 同期後に表示（上限15回/日）';
  }

  // ============================================================
  // GAS API 通信
  // ============================================================
  async function apiGet(action, extraParams = {}) {
    const url = new URL(settings.apiUrl);
    url.searchParams.set('action', action);
    url.searchParams.set('passcode', settings.passcode);
    Object.entries(extraParams).forEach(([k, v]) => url.searchParams.set(k, String(v)));

    const res = await fetch(url.toString(), { method: 'GET' });
    const data = await res.json();
    if (data.status !== 'ok') {
      throw new Error(data.message || 'API通信エラー');
    }
    return data;
  }

  // POST 送信を必ず1本ずつ直列化し、連続タップ時の GAS ロック競合・ロールバックを完全に防ぐ
  let postQueueChain = Promise.resolve();

  function apiPost(action, payload = {}, retryCount = 0) {
    const run = async () => {
      const res = await fetch(settings.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // GAS CORSプリフライト回避
        body: JSON.stringify({
          action,
          passcode: settings.passcode,
          ...payload
        })
      });
      const data = await res.json();
      if (data.status !== 'ok') {
        const msg = String(data.message || 'API更新エラー');
        if (retryCount < 2 && /ロック|lock|実行中/i.test(msg)) {
          await new Promise(r => setTimeout(r, 900 + retryCount * 700));
          return apiPostRaw_(action, payload, retryCount + 1);
        }
        throw new Error(msg);
      }
      return data;
    };

    const next = postQueueChain.then(run, run);
    postQueueChain = next.catch(() => {});
    return next;
  }

  async function apiPostRaw_(action, payload = {}, retryCount = 0) {
    const res = await fetch(settings.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action,
        passcode: settings.passcode,
        ...payload
      })
    });
    const data = await res.json();
    if (data.status !== 'ok') {
      const msg = String(data.message || 'API更新エラー');
      if (retryCount < 2 && /ロック|lock|実行中/i.test(msg)) {
        await new Promise(r => setTimeout(r, 900 + retryCount * 700));
        return apiPostRaw_(action, payload, retryCount + 1);
      }
      throw new Error(msg);
    }
    return data;
  }

  const RECIPE_LOCAL_TTL_MS = 30 * 60 * 1000; // 30分以内は端末キャッシュのレシピを即利用

  async function syncAllFromServer({ silent = false, forceRecipes = false, fetchRecipes = false } = {}) {
    if (!isLiveMode()) {
      updateModeBadge();
      return;
    }
    setSyncState('syncing', silent ? '' : '同期中…');
    try {
      // 2. レシピ集の更新要否を先に判定し、必要なら bootstrap と並列実行して待ち時間を合算させない！
      const lastRecipeMs = state.lastRecipesSyncedAt ? Date.parse(state.lastRecipesSyncedAt) : 0;
      const needRecipes = forceRecipes ||
        fetchRecipes ||
        !Array.isArray(state.recipes) ||
        state.recipes.length <= 4 ||
        !lastRecipeMs ||
        (Date.now() - lastRecipeMs) > RECIPE_LOCAL_TTL_MS;

      const recipePromise = needRecipes
        ? apiGet('recipes', forceRecipes ? { refresh: '1' } : {})
        : null;

      // 1. まず軽い bootstrap（在庫＋ToDo）を取得して即反映！
      const boot = await apiGet('bootstrap', { syncTasks: '1', includeCompleted: '1' });

      const serverInventory = boot.inventory || state.inventory;
      // 送信中の新規マスタ（TMP_）が同期で消えないように保護
      const inFlightTempItems = (state.inventory || []).filter(item =>
        String(item.id || '').startsWith('TMP_') &&
        !serverInventory.some(s => normalizeText(s.name) === normalizeText(item.name))
      );
      // 未送信バッチ変更がある食材はローカル状態を優先して消失を防ぐ
      const mergedInv = pendingStockUpdates.size > 0
        ? serverInventory.map(item => {
            const pend = pendingStockUpdates.get(item.id);
            if (!pend) return item;
            return {
              ...item,
              status: pend.status,
              inStock: pend.status === 'あり',
              updatedAt: pend.updatedAt
            };
          })
        : serverInventory;
      state.inventory = mergedInv.concat(inFlightTempItems);
      const serverTasks = (boot.tasks && boot.tasks.items) ? boot.tasks.items : [];
      if (pendingCompleteTasks.size > 0) {
        state.tasks = serverTasks.map(t => {
          const pend = pendingCompleteTasks.get(t.id);
          return pend ? { ...t, completed: true, completedAt: pend.completedAt } : t;
        });
      } else {
        state.tasks = serverTasks;
      }
      state.taskListTitle = (boot.tasks && boot.tasks.taskListTitle) || '買い物リスト';
      if (boot.aiUsage) state.aiUsage = boot.aiUsage;
      if (boot.recipeExtensions) {
        state.recipeExtensions = boot.recipeExtensions;
        state.recipes = applyRecipeExtensions(state.recipes);
      }
      state.lastSyncedAt = new Date().toISOString();
      saveCache();
      renderAll();

      const syncedCount = boot.syncResult ? boot.syncResult.updatedCount : 0;
      const autoCreated = (boot.syncResult && Array.isArray(boot.syncResult.autoCreated)) ? boot.syncResult.autoCreated : [];
      if (autoCreated.length > 0) {
        showToast(`買い物完了から ${syncedCount}件反映（新規マスタ: ${autoCreated.join('・')}）`);
      } else if (syncedCount > 0) {
        showToast(`買い物完了から ${syncedCount}件 を冷蔵庫「あり」に反映しました`);
      }
      setSyncState('idle', '');

      // 並列開始していたレシピ取得結果を反映
      if (recipePromise) {
        setSyncState('syncing', 'レシピ集を読み込み中…');
        recipePromise
          .then(recipeResp => {
            if (Array.isArray(recipeResp.recipes) && recipeResp.recipes.length > 0) {
              state.recipes = applyRecipeExtensions(recipeResp.recipes);
              state.lastRecipesSyncedAt = new Date().toISOString();
              saveCache();
              renderNavCounts();
              if (currentTab === 'recipes') renderRecipesTab();
              if (currentTab === 'catalog') renderCatalogTab();
              setTimeout(hydrateVisiblePhotos, 50);
            }
            setSyncState('idle', '');
          })
          .catch(err => {
            setSyncState('error', 'レシピ読込エラー: ' + (err && err.message ? err.message : '通信失敗'));
          });
      }
    } catch (err) {
      setSyncState('error', '同期エラー: ' + err.message);
      if (!silent) showToast('同期に失敗しました: ' + err.message);
    }
  }

  // ============================================================
  // UI 補助（同期バー・トースト・Undo）
  // ============================================================
  function setSyncState(mode, text) {
    const bar = document.getElementById('syncBar');
    const icon = document.getElementById('syncIcon');
    bar.className = 'sync-bar';
    icon.classList.remove('spinning');

    if (mode === 'syncing') {
      icon.classList.add('spinning');
      if (text) {
        bar.textContent = text;
        bar.classList.add('active');
      }
    } else if (mode === 'error') {
      bar.textContent = text;
      bar.classList.add('error');
    } else {
      bar.textContent = '';
    }
  }

  function stripTaskActionSuffix(rawTitle) {
    return String(rawTitle || '')
      .trim()
      .replace(/^(?:🛒|🛍️?|✅|☑️)[\s\u3000]*/g, '')
      .replace(/[\s　]*(?:を)?(?:買う|かう|購入|買ってきて|買った|かった|購入済み|買ったよ)$/i, '')
      .trim();
  }

  function formatShoppingTaskTitle(rawTitle) {
    const base = stripTaskActionSuffix(rawTitle);
    return base || String(rawTitle || '').trim();
  }

  function showToast(message, undoFn = null, altOption = null) {
    const el = document.getElementById('toast');
    const textEl = document.getElementById('toastText');
    const undoBtn = document.getElementById('toastUndoBtn');
    const altBtn = document.getElementById('toastAltBtn');

    textEl.textContent = message;
    toastUndoHandler = undoFn;
    toastAltHandler = altOption ? altOption.onClick : null;

    undoBtn.hidden = !undoFn;
    if (altBtn) {
      altBtn.hidden = !altOption;
      if (altOption) altBtn.textContent = altOption.label || '買わない';
    }
    el.hidden = false;

    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
      toastUndoHandler = null;
      toastAltHandler = null;
    }, (undoFn || altOption) ? 5500 : 2800);
  }

  function updateModeBadge() {
    const badge = document.getElementById('modeBadge');
    const pill = document.getElementById('settingsBtn');
    if (badge) badge.textContent = '設定';
    if (pill) {
      pill.classList.toggle('live', isLiveMode());
      pill.title = isLiveMode() ? '設定（連携中）' : '設定（デモ）';
    }
  }

  // ============================================================
  // 楽観的UIアクション
  // ============================================================
  function cloneObj(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function addTaskLocally(title, ingredient) {
    const base = stripTaskActionSuffix(title);
    const norm = normalizeText(base);
    const exists = state.tasks.some(t =>
      !t.completed && (
        (ingredient && t.ingredientId === ingredient.id) ||
        normalizeText(stripTaskActionSuffix(t.title)) === norm
      )
    );
    if (exists) return { added: false, duplicate: true };

    const tempTask = {
      id: 'tmp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      title: formatShoppingTaskTitle(ingredient ? ingredient.name : base),
      notes: '[PAIRCAL_SHOPPING:1]',
      completed: false,
      ingredientId: ingredient ? ingredient.id : null,
      standardName: ingredient ? ingredient.name : null,
      category: ingredient ? ingredient.category : null
    };
    state.tasks.unshift(tempTask);
    return { added: true, duplicate: false, task: tempTask };
  }

  async function removeTaskOnly(taskId, labelName) {
    if (!taskId) return;
    state.tasks = state.tasks.filter(t => t.id !== taskId);
    saveCache();
    renderAll();
    showToast(`「${labelName}」はなしのまま買い物から外しました`);

    if (!isLiveMode() || taskId.startsWith('tmp-')) return;
    try {
      await apiPost('deleteTask', { taskId });
    } catch (err) {
      showToast('買い物リストからの削除に失敗: ' + err.message);
    }
  }

  async function markOutOfStockWithAutoTask(ingredientId) {
    const target = state.inventory.find(i => i.id === ingredientId);
    if (!target || !target.inStock) return;

    const prevSnapshot = cloneObj({ inventory: state.inventory, tasks: state.tasks });

    // 1. 即画面反映（楽観的UI更新）
    target.inStock = false;
    target.status = 'なし';
    target.updatedAt = new Date().toISOString();
    const localTaskRes = addTaskLocally(target.name, target);
    const localTempTask = localTaskRes.task || null;
    let canceledBeforeSync = false;
    saveCache();
    renderAll();

    showToast(
      localTaskRes.added
        ? `「${target.name}」なし → 買い物リストに追加`
        : `「${target.name}」をなしに変更（買い物登録済み）`,
      () => {
        canceledBeforeSync = true;
        restoreStockAndRemoveTempTask(target.id, localTempTask?.id);
      },
      localTaskRes.added
        ? {
            label: '買わない',
            onClick: () => {
              canceledBeforeSync = true;
              removeTaskOnly(localTempTask?.id, target.name);
            }
          }
        : null
    );

    // 2. 裏側でGAS同期
    if (!isLiveMode()) return;
    setSyncState('syncing', '');
    try {
      const resp = await apiPost('setStock', {
        ingredientId: target.id,
        status: 'なし',
        addToTask: true
      });
      if (resp.taskResult && resp.taskResult.task && localTempTask) {
        const realTaskId = resp.taskResult.task.id;
        localTempTask.id = realTaskId;
        if (canceledBeforeSync && realTaskId) {
          // 通信完了前に「買わない」「元に戻す」が押されていた場合はサーバー側の新規タスクも確実に削除する
          apiPost('deleteTask', { taskId: realTaskId }).catch(() => {});
        }
        saveCache();
      }
      setSyncState('idle', '');
    } catch (err) {
      state.inventory = prevSnapshot.inventory;
      state.tasks = prevSnapshot.tasks;
      saveCache();
      renderAll();
      setSyncState('error', '更新失敗: ' + err.message);
      showToast('通信エラーのため元に戻しました');
    }
  }

  async function restoreStockAndRemoveTempTask(ingredientId, taskId) {
    const target = state.inventory.find(i => i.id === ingredientId);
    if (!target) return;
    target.inStock = true;
    target.status = 'あり';
    target.updatedAt = new Date().toISOString();
    if (taskId) {
      state.tasks = state.tasks.filter(t => t.id !== taskId);
    }
    saveCache();
    renderAll();

    if (!isLiveMode()) return;
    try {
      await apiPost('setStock', { ingredientId, status: 'あり', addToTask: false });
      if (taskId && !taskId.startsWith('tmp-')) {
        await apiPost('deleteTask', { taskId });
      }
    } catch (err) {
      showToast('取り消し同期に失敗: ' + err.message);
    }
  }

  function updateBatchStatusUi() {
    const el = document.getElementById('batchStatus');
    if (!el) return;
    const n = pendingStockUpdates.size;
    if (isFlushingBatch) {
      el.textContent = `⏳ まとめて保存中…（${n}件）`;
      el.hidden = false;
    } else if (n > 0) {
      el.textContent = `📝 連続入力をまとめて送信待機中（${n}件）`;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }

  function queueStockUpdate(ingredientId, status) {
    const now = new Date().toISOString();
    pendingStockUpdates.set(ingredientId, { ingredientId, status, updatedAt: now });
    updateBatchStatusUi();
    if (!isLiveMode()) {
      pendingStockUpdates.clear();
      updateBatchStatusUi();
      return;
    }
    clearTimeout(batchTimer);
    batchTimer = setTimeout(flushPendingStockUpdates, 650);
  }

  async function flushPendingStockUpdates() {
    if (isFlushingBatch || pendingStockUpdates.size === 0 || !isLiveMode()) return;
    isFlushingBatch = true;
    const entries = [...pendingStockUpdates.values()];
    updateBatchStatusUi();
    setSyncState('syncing', '');

    try {
      await apiPost('bulkSetStock', {
        items: entries.map(e => ({ ingredientId: e.ingredientId, status: e.status }))
      });
      // 送信完了した同一バージョンだけをキューから削除（送信中の追加タップを残す）
      entries.forEach(e => {
        const cur = pendingStockUpdates.get(e.ingredientId);
        if (cur && cur.updatedAt === e.updatedAt) {
          pendingStockUpdates.delete(e.ingredientId);
        }
      });
      setSyncState('idle', '');
    } catch (err) {
      setSyncState('error', '一括保存エラー: ' + err.message);
      showToast('一部の保存に失敗しました（↻で再試行）: ' + err.message);
    } finally {
      isFlushingBatch = false;
      updateBatchStatusUi();
      if (pendingStockUpdates.size > 0) {
        clearTimeout(batchTimer);
        batchTimer = setTimeout(flushPendingStockUpdates, 800);
      }
    }
  }

  async function toggleStockFromRestock(ingredientId) {
    const target = state.inventory.find(i => i.id === ingredientId);
    if (!target) return;
    const nextIn = !target.inStock;
    target.inStock = nextIn;
    target.status = nextIn ? 'あり' : 'なし';
    target.updatedAt = new Date().toISOString();
    saveCache();
    renderAll();
    // 連続タップ時は 0.65秒後に1回の bulkSetStock にまとめて送信（消失・タイムアウト防止）
    queueStockUpdate(ingredientId, target.status);
  }

  function isSeasoningItem(item) {
    return SEASONING_CATEGORIES.has(item.category);
  }

  function matchesFridgeKindFilter(item) {
    if (fridgeKindFilter === 'food') return !isSeasoningItem(item);
    if (fridgeKindFilter === 'seasoning') return isSeasoningItem(item);
    return true;
  }

  function splitVoiceItems(transcript) {
    const cleaned = String(transcript || '')
      .replace(/```[a-zA-Z]*\s*/g, '')
      .replace(/```/g, '')
      .replace(/[。．！!？?]/g, '')
      .trim();
    if (!cleaned) return [];

    // レシートスキル出力（読点・カンマ・改行・中黒区切り）の場合は「と」で分割しない（「さといも」「とまと」等の誤分割防止）
    const hasDelimiter = /[、,・\/\n\r]/.test(cleaned);
    const parts = hasDelimiter
      ? cleaned.split(/[、,・\/\n\r\u3000]+/)
      : cleaned.split(/[\s\u3000]+|と(?=(?:[^\s]|$))/g);

    return parts
      .map(s => stripTaskActionSuffix(s).trim())
      .filter(Boolean);
  }

  function startVoiceInput(buttonEl, onRecognized) {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      showToast('このブラウザは音声入力に未対応です（Android Chrome推奨）');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'ja-JP';
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    buttonEl.classList.add('listening');
    const origText = buttonEl.textContent;
    if (buttonEl.id === 'fridgeVoiceBtn') {
      buttonEl.textContent = '🎤 聴き取り中…（例：豚こまと卵としょうゆ）';
    }

    const cleanup = () => {
      buttonEl.classList.remove('listening');
      if (buttonEl.id === 'fridgeVoiceBtn') buttonEl.textContent = origText;
    };

    rec.onresult = (e) => {
      const transcript = (e.results && e.results[0] && e.results[0][0] && e.results[0][0].transcript) || '';
      cleanup();
      if (!transcript) {
        showToast('音声を認識できませんでした');
        return;
      }
      onRecognized(transcript);
    };
    rec.onerror = (e) => {
      cleanup();
      showToast('音声入力エラー: ' + (e.error || 'マイク権限を確認してください'));
    };
    rec.onend = cleanup;

    try {
      rec.start();
    } catch (err) {
      cleanup();
      showToast('音声入力を開始できませんでした');
    }
  }

  function guessIngredientCategory(name) {
    const s = String(name || '');
    if (/ソース|たれ|タレ|オイル|油|だし|ダシ|スープ|酢|ポン酢|つゆ|味噌|みそ|しょうゆ|醤油|みりん|酒|砂糖|塩|こしょう|胡椒|コショウ|ペッパー|マヨ|ケチャップ|ドレッシング|わさび|からし|マスタード|七味|スパイス|ハーブ|コンソメ|コチュジャン|豆板醤|チューブ/.test(s)) {
      return '調味料';
    }
    if (PROCESSED_FOOD_RE.test(s)) {
      return '加工品';
    }
    if (FISH_ITEM_RE.test(s)) {
      return '魚';
    }
    if (/肉|豚|鶏|牛|ささみ|ひき|挽き|ミンチ|レバー|手羽|ロース|バラ|もも|むね/.test(s)) {
      return '肉';
    }
    if (EGG_ITEM_RE.test(s)) {
      return '卵';
    }
    if (/牛乳|ミルク|チーズ|バター|ヨーグルト|クリーム|マーガリン/.test(s)) {
      return '乳製品';
    }
    if (DRY_ITEM_RE.test(s)) {
      return '乾物';
    }
    if (/米|パン|うどん|そば|パスタ|スパゲッティ|麺|ラーメン|餅|もち|お好み焼き粉|ホットケーキ/.test(s)) {
      return '主食';
    }
    return '野菜';
  }

  function handleFridgeVoiceResult(transcript, options = {}) {
    const autoCreateMaster = Boolean(options.autoCreateMaster);
    const parts = splitVoiceItems(transcript);
    const matchedIds = [];
    const matchedNames = [];
    const completedIds = new Set();
    const completedTaskNames = [];
    const unmatched = [];

    parts.forEach(p => {
      const m = matchIngredient(p);
      if (m) {
        if (!matchedIds.includes(m.id)) {
          matchedIds.push(m.id);
          matchedNames.push(m.name);
        }
        // 買い物リスト（未完了タスク）に同じ定番食材があれば自動で完了にする
        const normName = normalizeText(m.name);
        const matchingTask = state.tasks.find(t =>
          !t.completed && (
            t.ingredientId === m.id ||
            normalizeText(stripTaskActionSuffix(t.title)) === normName
          )
        );
        if (matchingTask) {
          completedIds.add(m.id);
          completedTaskNames.push(matchingTask.title);
          completeShoppingTask(matchingTask.id);
        }
      } else if (!unmatched.some(u => normalizeText(u) === normalizeText(p))) {
        unmatched.push(p);
      }
    });

    if (matchedIds.length === 0 && unmatched.length === 0) {
      showToast('食材を読み取れませんでした');
      return;
    }

    if (matchedIds.length > 0) {
      const now = new Date().toISOString();
      matchedIds.forEach(id => {
        const item = state.inventory.find(i => i.id === id);
        if (item) {
          item.inStock = true;
          item.status = 'あり';
          item.updatedAt = now;
          openFridgeCats.add(item.category);
          if (!completedIds.has(id)) {
            queueStockUpdate(item.id, 'あり');
          }
        }
      });
      saveCache();
      renderAll();
    }

    // レシート貼付時は、未登録の食材・調味料も一括でカテゴリ判定してマスタ作成＋「あり」登録（並列ロック競合を防止）
    if (autoCreateMaster && unmatched.length > 0) {
      // 未登録食材でも買い物リストに同名未完了タスクがあれば自動で完了にする
      unmatched.forEach(u => {
        const normU = normalizeText(u);
        const matchingTask = state.tasks.find(t =>
          !t.completed && normalizeText(stripTaskActionSuffix(t.title)) === normU
        );
        if (matchingTask) {
          completedTaskNames.push(matchingTask.title);
          completeShoppingTask(matchingTask.id);
        }
      });
      const bulkEntries = unmatched.map(u => ({ name: u, category: guessIngredientCategory(u) }));
      handleBulkAddMasterItems(bulkEntries);
      const doneText = completedTaskNames.length > 0 ? `（タスク完了: ${completedTaskNames.join('・')}）` : '';
      showToast(`登録完了: ${matchedNames.concat(unmatched).join('・')}${doneText}`);
      return;
    }

    const doneText = completedTaskNames.length > 0 ? `（タスク完了: ${completedTaskNames.join('・')}）` : '';
    if (matchedIds.length === 0 && unmatched.length > 0) {
      showToast(
        `未登録: 「${unmatched.join('・')}」`,
        null,
        {
          label: 'マスタに追加',
          onClick: () => {
            handleBulkAddMasterItems(unmatched.map(u => ({ name: u, category: guessIngredientCategory(u) })));
          }
        }
      );
    } else if (unmatched.length > 0) {
      showToast(
        `「${matchedNames.join('・')}」をありに登録${doneText}／未登録: ${unmatched.join('・')}`,
        null,
        {
          label: '未登録も追加',
          onClick: () => {
            handleBulkAddMasterItems(unmatched.map(u => ({ name: u, category: guessIngredientCategory(u) })));
          }
        }
      );
    } else {
      showToast(`「${matchedNames.join('・')}」を「あり」に登録${doneText}`);
    }
  }

  async function handleBulkAddMasterItems(rawEntries) {
    const entries = (Array.isArray(rawEntries) ? rawEntries : [])
      .map(e => ({
        name: String((e && e.name) || '').trim(),
        category: String((e && e.category) || '野菜').trim() || '野菜'
      }))
      .filter(e => e.name);
    if (entries.length === 0) return;

    const now = new Date().toISOString();
    const toCreate = [];
    const seenNorm = new Set();

    entries.forEach(entry => {
      const norm = normalizeText(entry.name);
      if (!norm || seenNorm.has(norm)) return;
      seenNorm.add(norm);

      const existing = state.inventory.find(i => normalizeText(i.name) === norm);
      if (existing) {
        if (!existing.inStock) {
          existing.inStock = true;
          existing.status = 'あり';
          existing.updatedAt = now;
          openFridgeCats.add(existing.category);
          queueStockUpdate(existing.id, 'あり');
        }
        return;
      }

      const tempId = 'TMP_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
      const newItem = {
        id: tempId,
        name: entry.name,
        category: entry.category,
        aliases: [],
        isPerishable: !SEASONING_CATEGORIES.has(entry.category) && entry.category !== '主食' && entry.category !== '乾物',
        status: 'あり',
        inStock: true,
        updatedAt: now
      };
      state.inventory.push(newItem);
      openFridgeCats.add(entry.category);
      openRestockCats.add(entry.category);
      toCreate.push({ tempId, newItem, name: entry.name, category: entry.category });
    });

    saveCache();
    renderAll();
    if (toCreate.length === 0) return;
    if (!isLiveMode()) return;

    try {
      const resp = await apiPost('bulkAddMasterItems', {
        items: toCreate.map(c => ({ name: c.name, category: c.category, inStock: true }))
      });
      const returnedItems = (resp && resp.result && Array.isArray(resp.result.items)) ? resp.result.items : [];
      const dupIdsToSetInStock = [];
      toCreate.forEach(c => {
        const matchedServer = returnedItems.find(it => normalizeText(it.name) === normalizeText(c.name));
        if (matchedServer) {
          const idx = state.inventory.findIndex(i => i.id === c.tempId);
          if (idx !== -1) {
            state.inventory[idx] = { ...c.newItem, ...matchedServer, inStock: true, status: 'あり' };
          }
          if (matchedServer.id && matchedServer.inStock === false) {
            dupIdsToSetInStock.push(matchedServer.id);
          }
        }
      });
      dupIdsToSetInStock.forEach(id => queueStockUpdate(id, 'あり'));
      saveCache();
      renderAll();
    } catch (bulkErr) {
      // 旧GAS（bulkAddMasterItems未対応）の場合は1件ずつ順番に保存してロック競合を完全回避！
      for (const c of toCreate) {
        try {
          const singleResp = await apiPost('addMasterItem', { name: c.name, category: c.category, inStock: true });
          if (singleResp.result && singleResp.result.item) {
            const srvItem = singleResp.result.item;
            const idx = state.inventory.findIndex(i => i.id === c.tempId);
            if (idx !== -1) {
              state.inventory[idx] = { ...c.newItem, ...srvItem, inStock: true, status: 'あり' };
            }
            // 旧GASでは重複マスタ時に在庫が「なし」のまま返るため、確実に「あり」更新も送る！
            if (singleResp.result.duplicate && srvItem.id) {
              queueStockUpdate(srvItem.id, 'あり');
            }
          }
        } catch (singleErr) {
          showToast(`「${c.name}」の保存に失敗: ${singleErr.message}`);
        }
      }
      saveCache();
      renderAll();
    }
  }

  async function handleAddMasterItem(name, category) {
    const cleanName = String(name || '').trim();
    if (!cleanName) return;

    const existing = state.inventory.find(i => normalizeText(i.name) === normalizeText(cleanName));
    if (existing) {
      if (!existing.inStock) {
        existing.inStock = true;
        existing.status = 'あり';
        existing.updatedAt = new Date().toISOString();
        openFridgeCats.add(existing.category);
        saveCache();
        renderAll();
        queueStockUpdate(existing.id, 'あり');
      }
      showToast(`「${existing.name}」は登録済みのため「あり」にしました`);
      return;
    }

    const tempId = 'TMP_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const now = new Date().toISOString();
    const newItem = {
      id: tempId,
      name: cleanName,
      category,
      aliases: [],
      isPerishable: !SEASONING_CATEGORIES.has(category) && category !== '主食' && category !== '乾物',
      status: 'あり',
      inStock: true,
      updatedAt: now
    };
    state.inventory.push(newItem);
    openFridgeCats.add(category);
    openRestockCats.add(category);
    saveCache();
    renderAll();
    showToast(`「${cleanName}」を定番マスタに追加して「あり」にしました`);

    if (!isLiveMode()) return;
    try {
      const resp = await apiPost('addMasterItem', { name: cleanName, category, inStock: true });
      if (resp.result && resp.result.item) {
        const srvItem = resp.result.item;
        const idx = state.inventory.findIndex(i => i.id === tempId);
        if (idx !== -1) {
          state.inventory[idx] = {
            ...newItem,
            ...srvItem,
            inStock: true,
            status: 'あり'
          };
          saveCache();
          renderAll();
        }
        // 旧GASでは重複マスタ時に在庫が「なし」のままになるため、確実に「あり」更新を送る！
        if (resp.result.duplicate && srvItem.id) {
          queueStockUpdate(srvItem.id, 'あり');
        }
      }
    } catch (err) {
      showToast('マスタ保存に失敗（GASを最新版に更新してください）: ' + err.message);
    }
  }

  async function quickAddMissingToShopping(ingredientName) {
    const matched = matchIngredient(ingredientName);
    const prevTasks = cloneObj(state.tasks);
    const res = addTaskLocally(ingredientName, matched);
    saveCache();
    renderAll();

    if (res.duplicate) {
      showToast(`「${matched ? matched.name : ingredientName}」はすでに買い物リストにあります`);
      return;
    }
    showToast(`「${matched ? matched.name : ingredientName}」を買い物リストに追加`);

    if (!isLiveMode()) return;
    try {
      const resp = await apiPost('addTask', {
        title: matched ? matched.name : ingredientName,
        notes: 'レシピ不足食材から追加'
      });
      if (resp.result && resp.result.task && res.task) {
        res.task.id = resp.result.task.id;
        saveCache();
      }
    } catch (err) {
      state.tasks = prevTasks;
      saveCache();
      renderAll();
      showToast('追加失敗: ' + err.message);
    }
  }

  const pendingCompleteTasks = new Map();
  let completeTasksFlushTimer = null;

  function scheduleFlushCompleteTasks() {
    clearTimeout(completeTasksFlushTimer);
    completeTasksFlushTimer = setTimeout(flushCompleteTasksQueue, 650);
  }

  async function flushCompleteTasksQueue() {
    if (pendingCompleteTasks.size === 0 || !isLiveMode()) return;
    const entries = [...pendingCompleteTasks.values()];
    pendingCompleteTasks.clear();
    setSyncState('syncing', `${entries.length}件の買い物完了を保存中…`);
    try {
      await apiPost('bulkCompleteTasks', {
        items: entries.map(e => ({ taskId: e.taskId, title: e.title }))
      });
      setSyncState('idle', '');
    } catch (err) {
      // 古いGASデプロイが残っている場合は従来の個別 completeTask に自動フォールバック
      if (/未対応の\s*POST\s*action/i.test(String(err && err.message || ''))) {
        try {
          for (const e of entries) {
            await apiPost('completeTask', { taskId: e.taskId, title: e.title });
          }
          setSyncState('idle', '');
          return;
        } catch (err2) {
          setSyncState('error', '買い物完了の保存エラー: ' + err2.message);
          showToast('一部の完了保存に失敗しました。GASを再デプロイしてください');
          return;
        }
      }
      setSyncState('error', '買い物完了の保存エラー: ' + err.message);
      showToast('一部の完了保存に失敗しました。更新ボタンで再同期してください');
    }
  }

  async function completeShoppingTask(taskId) {
    const task = state.tasks.find(t => t.id === taskId);
    if (!task) return;

    task.completed = true;
    task.completedAt = new Date().toISOString();

    let matchedItem = null;
    if (task.ingredientId) {
      matchedItem = state.inventory.find(i => i.id === task.ingredientId);
    } else {
      matchedItem = matchIngredient(task.title);
    }
    if (matchedItem) {
      matchedItem.inStock = true;
      matchedItem.status = 'あり';
      matchedItem.updatedAt = task.completedAt;
    }

    saveCache();
    renderAll();
    showToast(
      matchedItem
        ? `「${task.title}」完了 → 冷蔵庫を「あり」にしました`
        : `「${task.title}」を完了にしました`,
      () => reopenShoppingTask(task.id)
    );

    if (!isLiveMode() || taskId.startsWith('tmp-')) return;
    pendingCompleteTasks.set(task.id, {
      taskId: task.id,
      title: task.title,
      completedAt: task.completedAt
    });
    scheduleFlushCompleteTasks();
  }

  async function reopenShoppingTask(taskId) {
    const task = state.tasks.find(t => t.id === taskId);
    if (!task) return;
    pendingCompleteTasks.delete(taskId);
    task.completed = false;
    task.completedAt = '';
    saveCache();
    renderAll();

    if (!isLiveMode() || taskId.startsWith('tmp-')) return;
    try {
      await apiPost('reopenTask', { taskId: task.id });
    } catch (err) {
      showToast('復元に失敗しました: ' + err.message);
    }
  }

  async function submitRecipeCooked(recipe, usedIds, addToTask = true, extraTaskNames = []) {
    const cleanExtras = Array.isArray(extraTaskNames) ? extraTaskNames.filter(Boolean) : [];
    const totalCount = usedIds.length + cleanExtras.length;
    if (totalCount === 0) {
      closeRecipeSheet();
      showToast(`「${recipe.title}」お疲れさま！在庫変更なし`);
      return;
    }

    const prevSnapshot = cloneObj({ inventory: state.inventory, tasks: state.tasks });
    const now = new Date().toISOString();
    const addedTempTasks = [];
    usedIds.forEach(id => {
      const item = state.inventory.find(i => i.id === id);
      if (item) {
        item.inStock = false;
        item.status = 'なし';
        item.updatedAt = now;
        if (addToTask) {
          const r = addTaskLocally(item.name, item);
          if (r.added && r.task) addedTempTasks.push(r.task);
        }
      }
    });
    if (addToTask) {
      cleanExtras.forEach(name => {
        const r = addTaskLocally(name, null);
        if (r.added && r.task) addedTempTasks.push(r.task);
      });
    }
    saveCache();
    closeRecipeSheet();
    renderAll();
    showToast(
      addToTask
        ? `${totalCount}品を更新＆買い物リストに追加しました`
        : `${usedIds.length}品を「なし」にしました（買い物は追加なし）`
    );

    if (!isLiveMode()) return;
    try {
      const resp = await apiPost('recipeDone', {
        usedIds,
        extraTaskNames: cleanExtras,
        recipeTitle: recipe.title,
        addToTask
      });
      // サーバーで採番された本物のタスクIDを仮タスク(tmp-)へ書き戻す（直後の完了・削除操作を確実に同期させる）
      const srvResults = Array.isArray(resp && resp.taskResults) ? resp.taskResults : [];
      if (srvResults.length > 0 && addedTempTasks.length > 0) {
        srvResults.forEach(tr => {
          const srvTask = tr && tr.task;
          if (!srvTask || !srvTask.id) return;
          const srvNorm = normalizeText(stripTaskActionSuffix(srvTask.title));
          const temp = addedTempTasks.find(t =>
            String(t.id || '').startsWith('tmp-') && (
              (srvTask.ingredientId && t.ingredientId === srvTask.ingredientId) ||
              normalizeText(stripTaskActionSuffix(t.title)) === srvNorm
            )
          );
          if (temp) {
            temp.id = srvTask.id;
          }
        });
        saveCache();
      }
    } catch (err) {
      state.inventory = prevSnapshot.inventory;
      state.tasks = prevSnapshot.tasks;
      saveCache();
      renderAll();
      showToast('更新に失敗しました: ' + err.message);
    }
  }

  // ============================================================
  // レシピ照合ロジック（食材＋調味料すべてを正確に照合）
  // ============================================================
  function evaluateRecipe(recipe) {
    const rawIngs = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
    const matched = [];
    const allItems = [];
    const seenKeys = new Set();

    rawIngs.forEach(ing => {
      const rawName = (typeof ing === 'string' ? ing : (ing && ing.name) || '').trim();
      if (!rawName || isIgnoredWaterIngredient(rawName)) return;

      const cleanDisplay = rawName.replace(/^\s*(?:\[[A-Za-z0-9]\]|【[A-Za-z0-9]】)\s*/g, '').trim() || rawName;
      const m = matchIngredient(rawName);
      const key = m ? ('id:' + m.id) : ('raw:' + normalizeText(cleanDisplay));
      if (seenKeys.has(key)) return;
      seenKeys.add(key);

      if (m) matched.push(m);
      const isSeasoning = isSeasoningByName(rawName, m);
      allItems.push({
        id: m ? m.id : '',
        name: m ? m.name : cleanDisplay,
        rawName: cleanDisplay,
        matchedItem: m || null,
        inStock: Boolean(m && m.inStock),
        isSeasoning
      });
    });

    const foodItems = allItems.filter(it => !it.isSeasoning);
    const seasoningItems = allItems.filter(it => it.isSeasoning);
    const missingFood = foodItems.filter(it => !it.inStock);
    const missingSeasonings = seasoningItems.filter(it => !it.inStock);
    const missing = missingFood.concat(missingSeasonings);

    let bucket = 'other';
    if (foodItems.length > 0 && missingFood.length === 0 && missingSeasonings.length === 0) {
      bucket = 'ready';
    } else if (foodItems.length > 0 && missingFood.length === 0 && missingSeasonings.length > 0) {
      bucket = 'ready_noseason';
    } else if (missingFood.length === 1) {
      bucket = 'almost';
    } else if (foodItems.length === 0 && seasoningItems.length > 0 && missingSeasonings.length === 0) {
      bucket = 'ready';
    }

    return { recipe, matched, allItems, missingFood, missingSeasonings, missing, bucket };
  }

  // ============================================================
  // 描画
  // ============================================================
  function renderAll() {
    updateModeBadge();
    renderAiUsageStatus();
    renderNavCounts();
    renderRecipesTab();
    renderCatalogTab();
    renderFridgeTab();
    renderShoppingTab();
  }

  function renderNavCounts() {
    const inStockCount = state.inventory.filter(i => i.inStock).length;
    const activeTaskCount = state.tasks.filter(t => !t.completed).length;
    const catalogCount = state.recipes.length;
    const readyCount = state.recipes
      .map(evaluateRecipe)
      .filter(e => e.bucket === 'ready').length;

    const cBadge = document.getElementById('navCatalogCount');
    if (cBadge) {
      cBadge.textContent = String(catalogCount);
      cBadge.hidden = catalogCount === 0;
    }

    const rBadge = document.getElementById('navReadyCount');
    if (rBadge) {
      rBadge.textContent = String(readyCount);
      rBadge.hidden = readyCount === 0;
    }

    const fBadge = document.getElementById('navFridgeCount');
    if (fBadge) {
      fBadge.textContent = String(inStockCount);
      fBadge.hidden = inStockCount === 0;
    }

    const readyFridgeBadge = document.getElementById('readyFridgeBadge');
    if (readyFridgeBadge) readyFridgeBadge.textContent = String(inStockCount);

    const headerFridgeCount = document.getElementById('headerFridgeCount');
    if (headerFridgeCount) headerFridgeCount.textContent = String(inStockCount);

    const sBadge = document.getElementById('navShoppingCount');
    if (sBadge) {
      sBadge.textContent = String(activeTaskCount);
      sBadge.hidden = activeTaskCount === 0;
    }

    const segIn = document.getElementById('segInStockCount');
    if (segIn) segIn.textContent = String(inStockCount);
    const segAll = document.getElementById('segAllCount');
    if (segAll) segAll.textContent = String(state.inventory.length);
  }

  function createRecipeGridCardElement(entry) {
    const { recipe, missing, missingSeasonings, bucket } = entry;
    const kind = bucket === 'ready'
      ? 'ready'
      : bucket === 'ready_noseason'
        ? 'ready-noseason'
        : bucket === 'almost'
          ? 'almost'
          : 'other';
    const tagText = bucket === 'ready'
      ? '作れる'
      : bucket === 'ready_noseason'
        ? '作れる(調味なし)'
        : bucket === 'almost'
          ? (missingSeasonings.length > 0 ? 'あと1品(調味なし)' : 'あと1品')
          : (missing.length > 0 ? `不足${missing.length}品` : '');
    const stars = recipe.rating ? '★'.repeat(Math.min(5, Number(recipe.rating))) : '';
    const info = resolveRecipePhotoInfo(recipe);
    const emoji = escapeHtml(recipe.emoji || '🍳');

    const imgHtml = info.src
      ? `<img src="${escapeHtml(info.src)}" alt="${escapeHtml(recipe.title)}" loading="lazy" />`
      : info.gasFileId
        ? `<img data-gas-photo-id="${escapeHtml(info.gasFileId)}" data-emoji="${emoji}" alt="${escapeHtml(recipe.title)}" style="display:none;" /><span class="photo-fallback">${emoji}</span>`
        : `<span>${emoji}</span>`;

    const card = document.createElement('article');
    card.className = 'recipe-grid-card';
    card.addEventListener('click', () => openRecipeSheet(recipe));
    card.innerHTML = `
      <div class="grid-photo-wrap">
        ${imgHtml}
        ${tagText ? `<span class="grid-badge-overlay ${kind}">${tagText}</span>` : ''}
        <button type="button" class="grid-fav-overlay ${recipe.isFavorite ? 'active' : 'inactive'}" aria-label="お気に入り切替">${recipe.isFavorite ? '❤️' : '🤍'}</button>
      </div>
      <div class="grid-card-body">
        <h4 class="grid-card-title">${escapeHtml(recipe.title)}</h4>
        <div class="grid-card-sub">
          <span>${escapeHtml(recipe.cookTime || recipe.category || '')}</span>
          ${stars ? `<span class="recipe-stars">${stars}</span>` : ''}
        </div>
      </div>
    `;
    const favBtn = card.querySelector('.grid-fav-overlay');
    if (favBtn) {
      favBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        toggleRecipeFavorite(recipe);
      });
    }
    return card;
  }

  function createRecipeCardElement(entry, activeTaskNorms) {
    const { recipe, missing, missingFood, missingSeasonings, bucket } = entry;
    const kind = bucket === 'ready'
      ? 'ready'
      : bucket === 'ready_noseason'
        ? 'ready-noseason'
        : bucket === 'almost'
          ? 'almost'
          : 'other';
    const tagText = bucket === 'ready'
      ? '今すぐ作れる'
      : bucket === 'ready_noseason'
        ? `作れる（調味料なし${missingSeasonings.length}）`
        : bucket === 'almost'
          ? (missingSeasonings.length > 0 ? `あと1品（調味料なし${missingSeasonings.length}）` : 'あと1品')
          : `不足${missing.length}品`;
    const metaParts = [recipe.category, recipe.cookTime, recipe.servings].filter(Boolean);
    const stars = recipe.rating ? '★'.repeat(Math.min(5, Number(recipe.rating))) : '';
    const fav = recipe.isFavorite ? ' ❤️' : '';

    const card = document.createElement('article');
    card.className = 'recipe-card';
    card.addEventListener('click', () => openRecipeSheet(recipe));
    card.innerHTML = `
      <div class="recipe-card-inner">
        ${renderPhotoBoxHtml(recipe, 'recipe-thumb')}
        <div class="recipe-card-main">
          <div class="recipe-card-top">
            <h4 class="recipe-card-title">${escapeHtml(recipe.title)}${fav}</h4>
            <span class="status-tag ${kind}">${tagText}</span>
          </div>
          <div class="recipe-meta">${escapeHtml(metaParts.join(' ・ '))}</div>
          ${stars ? `<div class="recipe-stars">${stars}</div>` : ''}
        </div>
      </div>
    `;

    if (missing.length > 0) {
      const badgesWrap = document.createElement('div');
      badgesWrap.className = 'missing-badges';
      missing.forEach(m => {
        const isAdded = (m.id && activeTaskNorms.has(m.id)) || activeTaskNorms.has(normalizeText(m.name));
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'missing-badge' + (m.isSeasoning ? ' season' : '') + (isAdded ? ' added' : '');
        const prefix = m.isSeasoning ? '調味:' : '';
        btn.textContent = isAdded ? `✓ ${prefix}${m.name}` : `＋ ${prefix}${m.name}`;
        btn.title = '1タップで買い物リストに追加';
        btn.addEventListener('click', ev => {
          ev.stopPropagation();
          quickAddMissingToShopping(m.name);
        });
        badgesWrap.appendChild(btn);
      });
      card.appendChild(badgesWrap);
    }
    return card;
  }

  function getActiveTaskNorms() {
    return new Set(
      state.tasks.filter(t => !t.completed).map(t => t.ingredientId || normalizeText(t.title))
    );
  }

  function renderRecipesTab() {
    const catBar = document.getElementById('readyCategoryBar');
    const searchEl = document.getElementById('readySearchInput');
    const q = normalizeText(searchEl ? searchEl.value : '');

    const categories = ['すべて', '❤️ お気に入り', '主菜', '副菜', '汁物', 'ご飯・麺', 'スイーツ'];
    const extras = [...new Set(state.recipes.map(r => r.category).filter(c => c && !categories.includes(c)))];
    const allCats = categories.concat(extras);
    if (!allCats.includes(readyCategory)) readyCategory = 'すべて';

    if (catBar) {
      catBar.innerHTML = '';
      allCats.forEach(cat => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cat-filter-chip' + (cat === readyCategory ? ' active' : '');
        btn.textContent = cat;
        btn.addEventListener('click', () => {
          readyCategory = cat;
          renderRecipesTab();
        });
        catBar.appendChild(btn);
      });
    }

    const filteredRecipes = state.recipes.filter(r => {
      if (readyCategory === '❤️ お気に入り') {
        if (!r.isFavorite) return false;
      } else if (readyCategory !== 'すべて' && r.category !== readyCategory) {
        return false;
      }
      if (!q) return true;
      const inTitle = normalizeText(r.title).includes(q);
      const inTags = (r.tags || []).some(t => normalizeText(t).includes(q));
      const inIng = (r.ingredients || []).some(ing => {
        const name = typeof ing === 'string' ? ing : (ing && ing.name) || '';
        return normalizeText(name).includes(q);
      });
      return inTitle || inTags || inIng;
    });

    const evaluated = filteredRecipes.map(evaluateRecipe);
    const ready = evaluated.filter(e => e.bucket === 'ready');
    const readyNoSeason = evaluated.filter(e => e.bucket === 'ready_noseason');
    const almost = evaluated.filter(e => e.bucket === 'almost');

    const summaryEl = document.getElementById('recipeSummary');
    summaryEl.innerHTML = `
      <span class="summary-pill ready">今すぐ作れる ${ready.length}</span>
      ${readyNoSeason.length > 0 ? `<span class="summary-pill almost">調味料なし ${readyNoSeason.length}</span>` : ''}
      <span class="summary-pill almost">あと1品 ${almost.length}</span>
      <span class="summary-pill">対象 ${evaluated.length}品</span>
    `;

    const container = document.getElementById('recipeListContainer');
    container.innerHTML = '';

    if (state.recipes.length === 0) {
      container.innerHTML = `<div class="empty-state">レシピが見つかりません。⚙設定からGAS URLを連携してください。</div>`;
      return;
    }

    const activeTaskNorms = getActiveTaskNorms();
    const renderGroup = (title, list) => {
      if (list.length === 0) return;
      const heading = document.createElement('h3');
      heading.className = 'recipe-section-title';
      heading.textContent = `${title}（${list.length}）`;
      container.appendChild(heading);
      list.forEach(entry => container.appendChild(createRecipeCardElement(entry, activeTaskNorms)));
    };

    renderGroup('✅ 今すぐ作れるレシピ', ready);
    renderGroup('🧂 調味料があれば作れるレシピ', readyNoSeason);
    renderGroup('🛒 あと1品で買えるレシピ', almost);

    if (ready.length === 0 && readyNoSeason.length === 0 && almost.length === 0) {
      container.innerHTML = `<div class="empty-state">${(q || readyCategory !== 'すべて') ? '絞り込み条件に一致する作れるレシピはありません。' : '今すぐ作れる・あと1品のレシピはまだありません。'}<br>下の「レシピ一覧をすべて見る」から全レシピを確認できます。</div>`;
    }
    setTimeout(hydrateVisiblePhotos, 50);
  }

  function renderCatalogTab() {
    const catBar = document.getElementById('catalogCategoryBar');
    const container = document.getElementById('catalogListContainer');
    const metaEl = document.getElementById('catalogMeta');
    if (!catBar || !container || !metaEl) return;

    const categories = ['すべて', '❤️ お気に入り', '主菜', '副菜', '汁物', 'ご飯・麺', 'スイーツ'];
    const extras = [...new Set(state.recipes.map(r => r.category).filter(c => c && !categories.includes(c)))];
    const allCats = categories.concat(extras);
    if (!allCats.includes(catalogCategory)) catalogCategory = 'すべて';

    catBar.innerHTML = '';
    allCats.forEach(cat => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cat-filter-chip' + (cat === catalogCategory ? ' active' : '');
      btn.textContent = cat;
      btn.addEventListener('click', () => {
        catalogCategory = cat;
        renderCatalogTab();
      });
      catBar.appendChild(btn);
    });

    const q = normalizeText((document.getElementById('catalogSearchInput') || {}).value || '');
    const filtered = state.recipes.filter(r => {
      if (catalogCategory === '❤️ お気に入り') {
        if (!r.isFavorite) return false;
      } else if (catalogCategory !== 'すべて' && r.category !== catalogCategory) {
        return false;
      }
      if (!q) return true;
      const inTitle = normalizeText(r.title).includes(q);
      const inTags = (r.tags || []).some(t => normalizeText(t).includes(q));
      const inIng = (r.ingredients || []).some(ing => {
        const name = typeof ing === 'string' ? ing : (ing && ing.name) || '';
        return normalizeText(name).includes(q);
      });
      return inTitle || inTags || inIng;
    });

    metaEl.textContent = `表示中: ${filtered.length} / ${state.recipes.length}件（カテゴリ: ${catalogCategory}）`;
    container.innerHTML = '';

    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state">条件に一致するレシピはありません。</div>`;
      return;
    }

    filtered
      .map(evaluateRecipe)
      .forEach(entry => container.appendChild(createRecipeGridCardElement(entry)));
    setTimeout(hydrateVisiblePhotos, 50);
  }

  function renderFridgeTab() {
    document.querySelectorAll('#fridgeTypeFilter .kind-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.kind === fridgeKindFilter);
    });

    const searchEl = document.getElementById('fridgeSearchInput');
    const q = normalizeText(searchEl ? searchEl.value : '');
    renderFridgeInStockList(q);

    // 設定シート内の全品目編集リストも常に最新化
    if (!document.getElementById('settingsBackdrop').hidden) {
      renderRestockGrid();
    }
  }

  function jumpToRecipeSearchByIngredient(ingredientName) {
    const searchEl = document.getElementById('catalogSearchInput');
    if (searchEl) searchEl.value = ingredientName;
    catalogCategory = 'すべて';
    switchTab('catalog');
    renderCatalogTab();
    showToast(`「${ingredientName}」を使うレシピを表示中`);
  }

  function renderFridgeInStockList(q) {
    const container = document.getElementById('fridgeChipsContainer');
    const summaryBar = document.getElementById('fridgeCatSummaryBar');
    container.innerHTML = '';

    const allInStock = state.inventory.filter(i => i.inStock && matchesFridgeKindFilter(i));

    // カテゴリ別件数サマリーバー描画
    if (summaryBar) {
      const counts = new Map();
      allInStock.forEach(item => {
        const c = normalizeCategoryName(item.category, item.name);
        counts.set(c, (counts.get(c) || 0) + 1);
      });
      if (fridgeSelectedCategory !== 'すべて' && !counts.has(fridgeSelectedCategory)) {
        fridgeSelectedCategory = 'すべて';
      }
      summaryBar.innerHTML = '';
      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = 'fridge-cat-pill' + (fridgeSelectedCategory === 'すべて' ? ' active' : '');
      allBtn.innerHTML = `<span>すべて</span><span class="cat-cnt">${allInStock.length}</span>`;
      allBtn.addEventListener('click', () => {
        fridgeSelectedCategory = 'すべて';
        renderFridgeTab();
      });
      summaryBar.appendChild(allBtn);

      CATEGORY_ORDER.forEach(cat => {
        const cnt = counts.get(cat) || 0;
        if (cnt === 0) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'fridge-cat-pill' + (fridgeSelectedCategory === cat ? ' active' : '');
        btn.innerHTML = `<span>${CATEGORY_ICONS[cat] || '📦'} ${escapeHtml(cat)}</span><span class="cat-cnt">${cnt}</span>`;
        btn.addEventListener('click', () => {
          fridgeSelectedCategory = (fridgeSelectedCategory === cat) ? 'すべて' : cat;
          if (fridgeSelectedCategory !== 'すべて') openFridgeCats.add(cat);
          renderFridgeTab();
        });
        summaryBar.appendChild(btn);
      });
    }

    const inStockItems = allInStock.filter(i => {
      const cat = normalizeCategoryName(i.category, i.name);
      if (fridgeSelectedCategory !== 'すべて' && cat !== fridgeSelectedCategory) return false;
      if (!q) return true;
      return normalizeText(i.name).includes(q) || (i.aliases || []).some(a => normalizeText(a).includes(q));
    });

    if (inStockItems.length === 0) {
      const kindLabel = fridgeKindFilter === 'food' ? '食材' : fridgeKindFilter === 'seasoning' ? '調味料' : '定番食材・調味料';
      container.innerHTML = `<div class="empty-state">${q ? '検索条件に一致する「あり」食材はありません。' : `「あり」の${kindLabel}がありません。`}<br>上の「📷 レシート」や「🎤 音声登録」から追加できます。</div>`;
      return;
    }

    const grouped = new Map();
    inStockItems.forEach(item => {
      const cat = normalizeCategoryName(item.category, item.name);
      if (!grouped.has(cat)) grouped.set(cat, []);
      grouped.get(cat).push(item);
    });

    const cats = CATEGORY_ORDER.filter(c => grouped.has(c))
      .concat([...grouped.keys()].filter(c => !CATEGORY_ORDER.includes(c)));

    cats.forEach(cat => {
      const items = grouped.get(cat);
      const acc = document.createElement('details');
      const themeClass = CATEGORY_THEME[cat] || '';
      acc.className = 'fridge-accordion' + (themeClass ? ' ' + themeClass : '');
      acc.open = Boolean(q) || fridgeSelectedCategory !== 'すべて' || openFridgeCats.has(cat);
      acc.addEventListener('toggle', () => {
        if (!q && fridgeSelectedCategory === 'すべて') {
          if (acc.open) openFridgeCats.add(cat);
          else openFridgeCats.delete(cat);
        }
      });

      const icon = CATEGORY_ICONS[cat] || '📦';
      const summary = document.createElement('summary');
      summary.innerHTML = `
        <span class="acc-title-left"><span>${icon}</span><span>${escapeHtml(cat)}</span></span>
        <span class="acc-meta"><span class="acc-pill">${items.length}品</span><span class="acc-arrow">▾</span></span>
      `;
      acc.appendChild(summary);

      const grid = document.createElement('div');
      grid.className = 'chip-grid';
      items.forEach(item => {
        const chip = document.createElement('div');
        chip.className = 'fridge-chip split-chip';

        const nameBtn = document.createElement('button');
        nameBtn.type = 'button';
        nameBtn.className = 'chip-name-btn';
        nameBtn.textContent = item.name;
        nameBtn.title = `「${item.name}」を使うレシピを検索`;
        nameBtn.addEventListener('click', () => jumpToRecipeSearchByIngredient(item.name));

        const catEditBtn = document.createElement('button');
        catEditBtn.type = 'button';
        catEditBtn.className = 'chip-del-btn';
        catEditBtn.style.cssText = 'font-size:11px;opacity:0.75;padding:0 5px;';
        catEditBtn.textContent = '🏷️';
        catEditBtn.title = `「${item.name}」のカテゴリを変更`;
        catEditBtn.setAttribute('aria-label', `${item.name}のカテゴリを変更`);
        catEditBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          openCategoryPickerForItem(item);
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'chip-del-btn';
        delBtn.textContent = '✕';
        delBtn.title = `「${item.name}」をなしにして買い物リストへ追加`;
        delBtn.setAttribute('aria-label', `${item.name}をなしにする`);
        delBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          markOutOfStockWithAutoTask(item.id);
        });

        chip.appendChild(nameBtn);
        chip.appendChild(catEditBtn);
        chip.appendChild(delBtn);
        grid.appendChild(chip);
      });
      acc.appendChild(grid);
      container.appendChild(acc);
    });
  }

  function openCategoryPickerForItem(item) {
    let picker = document.getElementById('catEditPickerModal');
    if (!picker) {
      picker = document.createElement('div');
      picker.id = 'catEditPickerModal';
      picker.style.cssText = 'position:fixed;inset:0;z-index:110;background:rgba(15,23,42,0.55);display:flex;align-items:center;justify-content:center;padding:16px;';
      picker.addEventListener('click', (e) => {
        if (e.target === picker) picker.style.display = 'none';
      });
      document.body.appendChild(picker);
    }
    const curCat = normalizeCategoryName(item.category, item.name);
    const btnsHtml = CATEGORY_ORDER.map(c => {
      const isCur = c === curCat;
      return `<button type="button" data-pick-cat="${escapeHtml(c)}" style="padding:10px 8px;border-radius:10px;border:2px solid ${isCur ? '#2563EB' : '#E2E8F0'};background:${isCur ? '#EFF6FF' : '#fff'};font-size:13px;font-weight:800;cursor:pointer;color:#0F172A;">${CATEGORY_ICONS[c] || '📦'} ${escapeHtml(c)}</button>`;
    }).join('');

    picker.innerHTML = `
      <div style="background:#fff;border-radius:18px;padding:16px;width:100%;max-width:340px;box-shadow:0 18px 40px rgba(0,0,0,0.25);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <strong style="font-size:14px;">🏷️ 「${escapeHtml(item.name)}」のカテゴリ変更</strong>
          <button type="button" id="closeCatPickerBtn" style="border:none;background:#F1F5F9;border-radius:999px;width:30px;height:30px;font-weight:900;cursor:pointer;">✕</button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;">${btnsHtml}</div>
      </div>
    `;
    picker.style.display = 'flex';
    picker.querySelector('#closeCatPickerBtn').onclick = () => { picker.style.display = 'none'; };
    picker.querySelectorAll('[data-pick-cat]').forEach(btn => {
      btn.onclick = () => {
        const nextCat = btn.getAttribute('data-pick-cat');
        picker.style.display = 'none';
        if (nextCat && nextCat !== curCat) {
          changeMasterItemCategory(item.id, nextCat);
        }
      };
    });
  }

  async function changeMasterItemCategory(ingredientId, newCat) {
    const target = state.inventory.find(i => i.id === ingredientId);
    if (!target) return;
    const prevCat = target.category;
    target.category = newCat;
    target.isPerishable = !SEASONING_CATEGORIES.has(newCat) && newCat !== '主食' && newCat !== '乾物';
    openFridgeCats.add(newCat);
    saveCache();
    renderAll();
    showToast(`「${target.name}」を「${newCat}」へ移動しました`);

    if (!isLiveMode() || String(ingredientId).startsWith('TMP_')) return;
    try {
      await apiPost('updateMasterCategory', { ingredientId, category: newCat });
    } catch (err) {
      target.category = prevCat;
      saveCache();
      renderAll();
      showToast('カテゴリ変更の保存に失敗: ' + err.message);
    }
  }

  function renderRestockGrid() {
    const container = document.getElementById('restockGrid');
    if (!container) return;
    container.innerHTML = '';

    document.querySelectorAll('#settingsFridgeTypeFilter .kind-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.kind === settingsFridgeKindFilter);
    });

    const searchEl = document.getElementById('settingsFridgeSearchInput');
    const q = normalizeText(searchEl ? searchEl.value : '');

    const filtered = state.inventory.filter(i => {
      if (settingsFridgeKindFilter === 'food' && isSeasoningItem(i)) return false;
      if (settingsFridgeKindFilter === 'seasoning' && !isSeasoningItem(i)) return false;
      if (!q) return true;
      return normalizeText(i.name).includes(q) || (i.aliases || []).some(a => normalizeText(a).includes(q));
    });

    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state" style="padding:16px;">該当なし。下のフォームから新規追加できます。</div>`;
      return;
    }

    const grouped = new Map();
    filtered.forEach(item => {
      const cat = normalizeCategoryName(item.category, item.name);
      if (!grouped.has(cat)) grouped.set(cat, []);
      grouped.get(cat).push(item);
    });

    const cats = CATEGORY_ORDER.filter(c => grouped.has(c))
      .concat([...grouped.keys()].filter(c => !CATEGORY_ORDER.includes(c)));

    cats.forEach(cat => {
      const items = grouped.get(cat);
      const inCount = items.filter(i => i.inStock).length;
      const acc = document.createElement('details');
      acc.className = 'fridge-accordion';
      acc.open = Boolean(q) || openRestockCats.has(cat);
      acc.addEventListener('toggle', () => {
        if (!q) {
          if (acc.open) openRestockCats.add(cat);
          else openRestockCats.delete(cat);
        }
      });

      const icon = CATEGORY_ICONS[cat] || '📦';
      const summary = document.createElement('summary');
      summary.innerHTML = `
        <span class="acc-title-left"><span>${icon}</span><span>${escapeHtml(cat)}</span></span>
        <span class="acc-meta"><span class="acc-pill ${inCount === 0 ? 'muted' : ''}">あり ${inCount}/${items.length}</span><span class="acc-arrow">▾</span></span>
      `;
      acc.appendChild(summary);

      const grid = document.createElement('div');
      grid.className = 'restock-grid';
      items.forEach(item => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'restock-chip' + (item.inStock ? ' in-stock' : '');
        btn.textContent = (item.inStock ? '✓ ' : '＋ ') + item.name;
        btn.addEventListener('click', () => toggleStockFromRestock(item.id));
        grid.appendChild(btn);
      });
      acc.appendChild(grid);
      container.appendChild(acc);
    });
  }

  function renderShoppingTab() {
    const active = state.tasks.filter(t => !t.completed);
    const completed = state.tasks.filter(t => t.completed);

    document.getElementById('taskListMeta').textContent =
      `同期リスト: ${state.taskListTitle || '買い物リスト'}（未完了 ${active.length}件）`;

    const activeEl = document.getElementById('activeTaskList');
    activeEl.innerHTML = '';
    if (active.length === 0) {
      activeEl.innerHTML = `<li class="empty-state">買うものはありません 🎉</li>`;
    } else {
      active.forEach(t => activeEl.appendChild(createTaskRow(t, false)));
    }

    document.getElementById('completedSummary').textContent = `完了済み（${completed.length}）`;
    const completedEl = document.getElementById('completedTaskList');
    completedEl.innerHTML = '';
    completed.forEach(t => completedEl.appendChild(createTaskRow(t, true)));
  }

  function createTaskRow(task, isCompleted) {
    const li = document.createElement('li');
    li.className = 'task-item';

    const check = document.createElement('button');
    check.type = 'button';
    check.className = 'task-check';
    check.textContent = isCompleted ? '✓' : '';
    check.setAttribute('aria-label', isCompleted ? '未完了に戻す' : '完了にする');
    check.addEventListener('click', () => {
      if (isCompleted) reopenShoppingTask(task.id);
      else completeShoppingTask(task.id);
    });

    const body = document.createElement('div');
    body.className = 'task-body';
    body.innerHTML = `
      <div class="task-title">${escapeHtml(task.title)}</div>
      ${task.notes ? `<div class="task-sub">${escapeHtml(task.notes)}</div>` : ''}
    `;

    li.appendChild(check);
    li.appendChild(body);

    if (task.ingredientId) {
      const tag = document.createElement('span');
      tag.className = 'task-tag';
      tag.textContent = '定番';
      li.appendChild(tag);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'task-del-btn';
    delBtn.textContent = '✕';
    delBtn.title = 'リストから削除（冷蔵庫には入れない）';
    delBtn.setAttribute('aria-label', `${task.title}を削除`);
    delBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      deleteShoppingTask(task.id);
    });
    li.appendChild(delBtn);
    return li;
  }

  async function deleteShoppingTask(taskId) {
    const idx = state.tasks.findIndex(t => t.id === taskId);
    if (idx < 0) return;
    const removed = state.tasks[idx];
    if (!window.confirm(`「${removed.title}」を買い物リストから削除しますか？`)) {
      return;
    }
    pendingCompleteTasks.delete(taskId);
    state.tasks.splice(idx, 1);
    saveCache();
    renderAll();

    showToast(`「${removed.title}」を削除しました`, () => {
      quickAddMissingToShopping(removed.title);
    });

    if (!isLiveMode() || String(taskId).startsWith('tmp-')) return;
    try {
      await apiPost('deleteTask', { taskId });
    } catch (err) {
      state.tasks.splice(idx, 0, removed);
      saveCache();
      renderAll();
      showToast('削除に失敗しました: ' + err.message);
    }
  }

  // ============================================================
  // ボトムシート（レシピ詳細・設定・AIアレンジ）
  // ============================================================
  function openRecipeSheet(recipe) {
    // 常に最新の state.recipes から参照
    const currentRecipe = state.recipes.find(r => r.id === recipe.id) || recipe;
    activeRecipeId = currentRecipe.id;
    const { allItems, missingFood, missingSeasonings, missing } = evaluateRecipe(currentRecipe);
    document.getElementById('sheetRecipeTitle').textContent = `${currentRecipe.emoji || '🍳'} ${currentRecipe.title}`;

    const body = document.getElementById('sheetRecipeBody');
    const footer = document.getElementById('sheetRecipeFooter');

    const ingListHtml = (currentRecipe.ingredients || []).map((ing, idx) => {
      const name = typeof ing === 'string' ? ing : (ing && ing.name) || '';
      const amount = typeof ing === 'string' ? '' : (ing && ing.amount) || '';
      const cleanName = name.replace(/^\s*(?:\[[A-Za-z0-9]\]|【[A-Za-z0-9]】)\s*/g, '').trim() || name;
      const m = matchIngredient(name);
      const isWater = isIgnoredWaterIngredient(name);
      const isSeason = isSeasoningByName(name, m);
      const statusHtml = isWater
        ? ''
        : (m && m.inStock)
          ? `<span class="ing-status in">あり</span>`
          : isSeason
            ? `<button type="button" class="ing-status season-out" data-add-ing="${escapeHtml(m ? m.name : cleanName)}">調味＋</button>`
            : `<button type="button" class="ing-status out" data-add-ing="${escapeHtml(m ? m.name : cleanName)}">＋追加</button>`;
      return `
        <div class="cook-ing-row" data-ing-idx="${idx}">
          <div class="cook-ing-left">
            <span class="cook-ing-dot">✓</span>
            <span>${escapeHtml(name)}</span>
          </div>
          <div class="cook-ing-right">
            <span class="ing-amount">${escapeHtml(amount)}</span>
            ${statusHtml}
          </div>
        </div>
      `;
    }).join('');

    const stepsHtml = (currentRecipe.steps || []).length > 0
      ? `<h3 class="recipe-section-title">👩‍🍳 作り方（タップで進行チェック）</h3>
         <div class="cook-steps-list">
           ${currentRecipe.steps.map((s, idx) => `
             <div class="cook-step-card" data-step-idx="${idx}">
               <span class="cook-step-num">${idx + 1}</span>
               <div>${escapeHtml(s)}</div>
             </div>
           `).join('')}
         </div>`
      : '';

    const currentRating = Math.max(1, Math.min(5, Number(currentRecipe.rating || 5)));
    const starsButtonsHtml = [1, 2, 3, 4, 5].map(n => `
      <button type="button" class="rating-star-btn ${n <= currentRating ? 'active' : ''}" data-star="${n}" aria-label="評価${n}">★</button>
    `).join('');
    const memoHtml = currentRecipe.memo
      ? `<div class="recipe-memo-box">📝 ${escapeHtml(currentRecipe.memo)}</div>`
      : '';

    const activeNorms = getActiveTaskNorms();
    const missingSummaryHtml = missing.length > 0
      ? `
        <div class="recipe-missing-summary">
          <div class="recipe-missing-head">
            <span>🛒 足りないもの（食材 ${missingFood.length}・調味料 ${missingSeasonings.length}）</span>
          </div>
          <div class="missing-badges" style="margin-top:6px;">
            ${missing.map(m => {
              const isAdded = (m.id && activeNorms.has(m.id)) || activeNorms.has(normalizeText(m.name));
              const prefix = m.isSeasoning ? '調味:' : '';
              return `<button type="button" class="missing-badge${m.isSeasoning ? ' season' : ''}${isAdded ? ' added' : ''}" data-summary-add-ing="${escapeHtml(m.name)}">${isAdded ? '✓ ' : '＋ '}${prefix}${escapeHtml(m.name)}</button>`;
            }).join('')}
          </div>
          <button type="button" class="btn-secondary full" id="addAllMissingDetailBtn" style="margin-top:8px;min-height:34px;font-size:0.8rem;">
            🛒 足りない${missing.length}品をまとめて買い物リストに追加
          </button>
        </div>
      `
      : `<div class="recipe-ready-banner">✅ 必要な食材・調味料はすべて揃っています！</div>`;

    body.innerHTML = `
      ${renderPhotoBoxHtml(currentRecipe, 'recipe-hero')}
      <div class="recipe-meta" style="margin-bottom:6px">${escapeHtml([currentRecipe.category, currentRecipe.cookTime, currentRecipe.servings].filter(Boolean).join(' ・ '))}</div>
      <div class="recipe-detail-top-bar">
        <div class="rating-stars-bar" id="detailRatingBar" title="タップで★評価を変更">
          ${starsButtonsHtml}
        </div>
        <div class="recipe-detail-actions">
          <button type="button" class="detail-mini-btn ${currentRecipe.isFavorite ? 'fav-active' : ''}" id="detailFavBtn">
            ${currentRecipe.isFavorite ? '❤️ お気に入り' : '🤍 お気に入り'}
          </button>
          <button type="button" class="detail-mini-btn" id="detailEditRecipeBtn">✏️ 編集</button>
        </div>
      </div>
      ${memoHtml}
      ${missingSummaryHtml}
      <h3 class="recipe-section-title" style="margin-top:8px;">🧺 材料（タップで準備チェック）</h3>
      <div class="cook-ing-list">${ingListHtml}</div>
      ${stepsHtml}
    `;

    // 足りないものサマリーからの個別／一括追加
    body.querySelectorAll('[data-summary-add-ing]').forEach(btn => {
      btn.addEventListener('click', () => {
        const name = btn.getAttribute('data-summary-add-ing');
        if (!name) return;
        quickAddMissingToShopping(name);
        btn.classList.add('added');
        btn.textContent = btn.textContent.replace(/^＋ /, '✓ ');
      });
    });

    const addAllMissingBtn = document.getElementById('addAllMissingDetailBtn');
    if (addAllMissingBtn) {
      addAllMissingBtn.addEventListener('click', () => {
        missing.forEach(m => quickAddMissingToShopping(m.name));
        body.querySelectorAll('[data-summary-add-ing]').forEach(b => {
          b.classList.add('added');
          b.textContent = b.textContent.replace(/^＋ /, '✓ ');
        });
        addAllMissingBtn.textContent = '✓ すべて買い物リストへ追加しました';
        addAllMissingBtn.disabled = true;
      });
    }

    // ★評価 1タップ更新
    body.querySelectorAll('.rating-star-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const val = Number(btn.getAttribute('data-star') || 5);
        setRecipeRating(currentRecipe, val);
        body.querySelectorAll('.rating-star-btn').forEach(b => {
          b.classList.toggle('active', Number(b.getAttribute('data-star')) <= val);
        });
      });
    });

    // ❤️お気に入り切替
    const detailFavBtn = document.getElementById('detailFavBtn');
    if (detailFavBtn) {
      detailFavBtn.addEventListener('click', () => {
        toggleRecipeFavorite(currentRecipe);
        const updated = state.recipes.find(r => r.id === currentRecipe.id) || currentRecipe;
        detailFavBtn.classList.toggle('fav-active', Boolean(updated.isFavorite));
        detailFavBtn.textContent = updated.isFavorite ? '❤️ お気に入り' : '🤍 お気に入り';
      });
    }

    // ✏️レシピ編集を開く（history.back() の popstate 競合を避けるため直接切替）
    const detailEditBtn = document.getElementById('detailEditRecipeBtn');
    if (detailEditBtn) {
      detailEditBtn.addEventListener('click', () => {
        const latest = state.recipes.find(r => r.id === currentRecipe.id) || currentRecipe;
        document.getElementById('recipeSheetBackdrop').hidden = true;
        activeRecipeId = null;
        if (typeof window.__openEditRecipeModal === 'function') {
          window.__openEditRecipeModal(latest, false);
        }
      });
    }

    // 材料行タップで準備チェック／なしボタンは買い物リストへ即追加
    body.querySelectorAll('.cook-ing-row').forEach(row => {
      row.addEventListener('click', ev => {
        const addBtn = ev.target.closest('[data-add-ing]');
        if (addBtn) {
          ev.stopPropagation();
          quickAddMissingToShopping(addBtn.getAttribute('data-add-ing'));
          addBtn.textContent = '✓追加済';
          addBtn.className = 'ing-status in';
          return;
        }
        row.classList.toggle('checked');
      });
    });

    // 手順カードタップで完了チェック
    body.querySelectorAll('.cook-step-card').forEach(card => {
      card.addEventListener('click', () => card.classList.toggle('done'));
    });

    // 下部固定フッターに「作った」ボタンを配置
    footer.innerHTML = `
      <button type="button" class="btn-primary full" id="showCookedCheckBtn">🍳 作った（使い切った食材を更新）</button>
      <div id="cookedCheckContainer" hidden></div>
    `;

    document.getElementById('showCookedCheckBtn').addEventListener('click', () => {
      const wrap = document.getElementById('cookedCheckContainer');
      const btn = document.getElementById('showCookedCheckBtn');
      if (!wrap.hidden) {
        wrap.hidden = true;
        btn.textContent = '🍳 作った（使い切った食材を更新）';
        return;
      }
      wrap.hidden = false;
      btn.textContent = '▲ 使い切りチェックを閉じる';

      // 「あり」の食材を先頭に、レシピ内の全食材・調味料を表示（玉ねぎ・肉類・塩昆布なども確実に選択可能）
      const sortedCookItems = [...allItems].sort((a, b) => Number(b.inStock) - Number(a.inStock));
      if (sortedCookItems.length === 0) {
        wrap.innerHTML = `
          <div class="cooked-box">
            <div style="font-size:0.84rem;font-weight:700;">このレシピに材料が登録されていません。</div>
          </div>
        `;
        return;
      }
      wrap.innerHTML = `
        <div class="cooked-box">
          <div style="font-size:0.82rem;font-weight:800;">使い切った食材・調味料にチェック（→「なし」＆買い物へ）</div>
          <div class="cooked-check-list">
            ${sortedCookItems.map(it => `
              <label class="cooked-check-item">
                <input type="checkbox" data-ing-id="${escapeHtml(it.id)}" data-ing-name="${escapeHtml(it.name)}" />
                <span>${escapeHtml(it.name)}${it.inStock ? '' : ' <small style="color:#9a3412;">(未登録/なし)</small>'}</span>
              </label>
            `).join('')}
          </div>
          <label class="cooked-check-item" style="margin:4px 0 10px;padding-top:8px;border-top:1px dashed #fdba74;font-size:0.8rem;color:#9a3412;display:flex;">
            <input type="checkbox" id="cookedAddToTaskChk" checked />
            <span>🛒 買い物リストにも追加する</span>
          </label>
          <button type="button" class="btn-primary full" id="submitCookedBtn">チェックした食材を更新</button>
        </div>
      `;
      document.getElementById('submitCookedBtn').addEventListener('click', () => {
        const checked = [...wrap.querySelectorAll('.cooked-check-list input[type="checkbox"]:checked')];
        const usedIds = checked.map(el => el.getAttribute('data-ing-id')).filter(Boolean);
        const extraTaskNames = checked
          .filter(el => !el.getAttribute('data-ing-id'))
          .map(el => el.getAttribute('data-ing-name'))
          .filter(Boolean);
        const addChk = document.getElementById('cookedAddToTaskChk');
        const addToTask = addChk ? addChk.checked : true;
        submitRecipeCooked(currentRecipe, usedIds, addToTask, extraTaskNames);
      });
    });

    setTimeout(hydrateVisiblePhotos, 30);
    document.getElementById('recipeSheetBackdrop').hidden = false;
    updateBodyScrollLock();
    pushModalHistory('recipe');
  }

  function updateBodyScrollLock() {
    document.body.classList.toggle('modal-open', hasOpenModal());
  }

  function closeAllModalsInternal() {
    document.getElementById('recipeSheetBackdrop').hidden = true;
    document.getElementById('settingsBackdrop').hidden = true;
    document.getElementById('aiSheetBackdrop').hidden = true;
    const reg = document.getElementById('registerSheetBackdrop');
    if (reg) reg.hidden = true;
    activeRecipeId = null;
    updateBodyScrollLock();
  }

  function hasOpenModal() {
    return !document.getElementById('recipeSheetBackdrop').hidden ||
      !document.getElementById('settingsBackdrop').hidden ||
      !document.getElementById('aiSheetBackdrop').hidden ||
      !(document.getElementById('registerSheetBackdrop') || { hidden: true }).hidden;
  }

  function pushModalHistory(modalName) {
    try {
      history.pushState({ tab: currentTab, modal: modalName }, '');
    } catch {
      // ignore
    }
  }

  function closeModalWithHistory(backdropId) {
    const el = document.getElementById(backdropId);
    if (!el || el.hidden) return;
    el.hidden = true;
    if (backdropId === 'recipeSheetBackdrop') activeRecipeId = null;
    updateBodyScrollLock();
    if (history.state && history.state.modal) {
      try { history.back(); } catch {}
    }
  }

  function closeRecipeSheet() {
    closeModalWithHistory('recipeSheetBackdrop');
  }

  async function handleNaturalVoiceInput(transcript) {
    // AI有効時は自然文コマンド（購入＋消費＋買い物追加を同時処理）をGAS経由で実行
    if (isLiveMode() && state.aiUsage && state.aiUsage.enabled && state.aiUsage.remaining > 0) {
      setSyncState('syncing', '音声をAI解析中…');
      showToast(`「${transcript}」を解析しています…`);
      try {
        const resp = await apiPost('voiceCommand', { transcript });
        if (resp.aiUsage) state.aiUsage = resp.aiUsage;
        if (Array.isArray(resp.inventory)) state.inventory = resp.inventory;
        if (resp.tasks && Array.isArray(resp.tasks.items)) state.tasks = resp.tasks.items;
        saveCache();
        renderAll();
        setSyncState('idle', '');

        const msgs = [];
        if (resp.purchasedNames && resp.purchasedNames.length) msgs.push(`あり: ${resp.purchasedNames.join('・')}`);
        if (resp.consumedNames && resp.consumedNames.length) msgs.push(`なし: ${resp.consumedNames.join('・')}`);
        if (resp.completedTasks && resp.completedTasks.length) msgs.push(`完了: ${resp.completedTasks.join('・')}`);
        if (resp.addedTasks && resp.addedTasks.length) msgs.push(`買物追加: ${resp.addedTasks.join('・')}`);
        showToast(msgs.length ? msgs.join(' ／ ') : '音声を処理しました');
        return;
      } catch (err) {
        setSyncState('idle', '');
        // 上限超過や未対応時はローカル音声登録にフォールバック
      }
    }
    handleFridgeVoiceResult(transcript, { autoCreateMaster: false });
  }

  function openSettingsSheet() {
    document.getElementById('settingApiUrl').value = settings.apiUrl;
    document.getElementById('settingPasscode').value = settings.passcode;
    const skillEl = document.getElementById('geminiSkillPromptText');
    if (skillEl) skillEl.value = GEMINI_ARRANGE_SKILL_PROMPT;
    const recSkillEl = document.getElementById('receiptSkillPromptText');
    if (recSkillEl) recSkillEl.value = GEMINI_RECEIPT_SKILL_PROMPT;
    renderAiUsageStatus();
    renderRestockGrid();
    document.getElementById('settingsBackdrop').hidden = false;
    updateBodyScrollLock();
    pushModalHistory('settings');
  }

  function closeSettingsSheet() {
    closeModalWithHistory('settingsBackdrop');
  }

  function buildArrangePromptText(includeSeasonings, extraHint) {
    const targetItems = state.inventory.filter(i => i.inStock && (includeSeasonings || !isSeasoningItem(i)));
    const names = targetItems.map(i => i.name);
    if (names.length === 0) {
      return '冷蔵庫に「あり」の食材がまだ登録されていません。まずは冷蔵庫タブから食材を追加してください。';
    }
    return [
      `いま冷蔵庫にある食材（${names.join('、')}）だけを使って、買い足し不要ですぐ作れるレシピを3案提案してください。`,
      extraHint ? `希望・条件：${extraHint}` : '※15〜20分で作れる平日向けの時短メニューを優先してください。'
    ].join('\n');
  }

  function openAiArrangeSheet() {
    const titleEl = document.getElementById('aiSheetTitle');
    if (titleEl) titleEl.textContent = '余り食材でGeminiアレンジ';
    const foodCount = state.inventory.filter(i => i.inStock && !isSeasoningItem(i)).length;
    const allCount = state.inventory.filter(i => i.inStock).length;

    const bodyEl = document.getElementById('aiSheetBody');
    const aiEnabled = isLiveMode() && (!state.aiUsage || state.aiUsage.enabled !== false);
    bodyEl.innerHTML = `
      <p class="field-help" style="margin-bottom:8px;">
        いま冷蔵庫「あり」の食材（食材 <strong>${foodCount}品</strong> / 調味料込み <strong>${allCount}品</strong>）× 既存レシピ集の好みから、<strong>今晩のおすすめ3案（代用食材アイデア付き）</strong>を提案します。
      </p>
      <label class="field-label" style="margin-bottom:8px;">
        ひとこと希望（任意）
        <input type="text" id="aiHintInput" class="text-input" placeholder="例：さっぱり系、15分以内、子ども向け" />
      </label>
      ${aiEnabled && allCount > 0
        ? `<button type="button" class="btn-primary full" id="runTonightAiBtn" style="margin-bottom:10px;">✨ AIで今晩のおすすめ3案を即生成</button>`
        : ''}
      <div id="aiTonightResults"></div>
      <details style="margin-top:10px;border-top:1px dashed var(--border);padding-top:10px;">
        <summary style="font-size:0.8rem;font-weight:700;color:var(--text-muted);cursor:pointer;">📋 プロンプトをコピーして普段のGeminiアプリで開く（\$0）</summary>
        <label class="cooked-check-item" style="margin:8px 0;font-size:0.8rem;">
          <input type="checkbox" id="aiIncludeSeasoningsChk" />
          <span>調味料もプロンプトに含める</span>
        </label>
        <textarea class="ai-prompt-box" id="aiPromptText"></textarea>
        <div class="settings-actions">
          <button type="button" class="btn-secondary full" id="copyAndOpenGeminiBtn">📋 コピーしてGeminiを開く</button>
          <button type="button" class="btn-secondary full" id="copyAiPromptBtn">プロンプトだけコピー</button>
        </div>
      </details>
    `;

    const incChk = document.getElementById('aiIncludeSeasoningsChk');
    const hintInput = document.getElementById('aiHintInput');
    const promptTa = document.getElementById('aiPromptText');

    const refreshPrompt = () => {
      promptTa.value = buildArrangePromptText(incChk.checked, hintInput.value.trim());
    };
    refreshPrompt();
    incChk.addEventListener('change', refreshPrompt);
    hintInput.addEventListener('input', refreshPrompt);

    const runBtn = document.getElementById('runTonightAiBtn');
    if (runBtn) {
      runBtn.addEventListener('click', async () => {
        runBtn.disabled = true;
        runBtn.textContent = '✨ レシピ集と在庫から提案中…';
        const resEl = document.getElementById('aiTonightResults');
        resEl.innerHTML = '';
        try {
          const resp = await apiPost('suggestTonight', { hint: hintInput.value.trim() });
          if (resp.aiUsage) {
            state.aiUsage = resp.aiUsage;
            saveCache();
            renderAiUsageStatus();
          }
          const list = (resp.result && resp.result.suggestions) || [];
          if (list.length === 0) {
            resEl.innerHTML = `<div class="empty-state">提案が返りませんでした。もう一度お試しください。</div>`;
          } else {
            resEl.innerHTML = list.map((s, idx) => `
              <div class="recipe-card" style="cursor:default;margin-bottom:10px;">
                <div class="recipe-card-top">
                  <h4 class="recipe-card-title">✨ ${escapeHtml(s.title)}</h4>
                  <span class="status-tag ready">${escapeHtml(s.cookTime || '15分')}</span>
                </div>
                ${s.basedOnRecipe ? `<div class="recipe-meta">📖 ベース: ${escapeHtml(s.basedOnRecipe)}</div>` : ''}
                <div class="recipe-meta">🧺 使う食材: ${escapeHtml((s.usedIngredients || []).join('・'))}</div>
                ${s.substituteTip ? `<div style="margin-top:4px;font-size:0.78rem;color:#059669;font-weight:700;">🔄 ${escapeHtml(s.substituteTip)}</div>` : ''}
                <ol style="margin:6px 0 4px;padding-left:18px;font-size:0.82rem;">
                  ${(s.steps || []).map(st => `<li>${escapeHtml(st)}</li>`).join('')}
                </ol>
                ${s.point ? `<div style="font-size:0.78rem;color:#9a3412;margin-bottom:8px;">💡 ${escapeHtml(s.point)}</div>` : ''}
                <button type="button" class="btn-secondary full" data-register-ai-idx="${idx}" style="min-height:36px;font-size:0.82rem;">
                  ＋ このレシピをレシピ帳に登録
                </button>
              </div>
            `).join('');

            resEl.querySelectorAll('[data-register-ai-idx]').forEach(btn => {
              btn.addEventListener('click', () => {
                const idx = Number(btn.getAttribute('data-register-ai-idx'));
                const s = list[idx];
                if (!s) return;
                document.getElementById('aiSheetBackdrop').hidden = true;
                if (typeof window.__openRegisterWithPrefill === 'function') {
                  const memoParts = [];
                  if (s.basedOnRecipe) memoParts.push('ベース: ' + s.basedOnRecipe);
                  if (s.substituteTip) memoParts.push('代用: ' + s.substituteTip);
                  if (s.point) memoParts.push(s.point);
                  window.__openRegisterWithPrefill({
                    emoji: '✨',
                    title: s.title || '',
                    category: '主菜',
                    cookTime: s.cookTime || '15分',
                    servings: '2人分',
                    rating: 5,
                    isFavorite: false,
                    tags: ['AI提案'],
                    source: 'Gemini AI',
                    ingredients: (s.usedIngredients || []).map(n => ({ name: n, amount: '適量' })),
                    steps: s.steps || [],
                    memo: memoParts.join('\n')
                  }, false);
                }
              });
            });
          }
        } catch (err) {
          resEl.innerHTML = `<div class="empty-state" style="color:#dc2626;">生成エラー: ${escapeHtml(err.message)}</div>`;
        } finally {
          runBtn.disabled = false;
          runBtn.textContent = '✨ もう一度3案を生成';
        }
      });
    }

    const copyText = async (text) => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        promptTa.select();
        return document.execCommand('copy');
      }
    };

    document.getElementById('copyAndOpenGeminiBtn').addEventListener('click', async () => {
      await copyText(promptTa.value);
      showToast('コピーしました！Geminiを開きます');
      window.open('https://gemini.google.com/app', '_blank', 'noopener');
    });

    document.getElementById('copyAiPromptBtn').addEventListener('click', async () => {
      await copyText(promptTa.value);
      showToast('プロンプトをコピーしました');
    });

    document.getElementById('aiSheetBackdrop').hidden = false;
    updateBodyScrollLock();
    pushModalHistory('ai');
  }

  async function compressImageToBase64(file, maxWidth = 1280, quality = 0.8) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('画像の読み込みに失敗しました'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('画像のデコードに失敗しました'));
        img.onload = () => {
          const scale = img.width > maxWidth ? maxWidth / img.width : 1;
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve({
            base64: dataUrl.replace(/^data:image\/jpeg;base64,/, ''),
            mimeType: 'image/jpeg'
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function openReceiptReviewSheet(resp) {
    const titleEl = document.getElementById('aiSheetTitle');
    const bodyEl = document.getElementById('aiSheetBody');
    if (titleEl) titleEl.textContent = '🧾 レシート確認・編集して登録';

    const items = Array.isArray(resp.items) ? resp.items : [];
    const cats = CATEGORY_ORDER.slice();

    const renderRow = (it, idx) => {
      const normCat = normalizeCategoryName(it.category, it.name);
      return `
      <div class="receipt-review-row" data-row-idx="${idx}">
        <input type="checkbox" class="rv-chk" checked />
        <input type="text" class="text-input rv-name" value="${escapeHtml(it.name || '')}" placeholder="食材・調味料名" />
        <select class="text-input rv-cat">
          ${cats.map(c => `<option value="${c}"${c === normCat ? ' selected' : ''}>${c}</option>`).join('')}
        </select>
        <input type="hidden" class="rv-id" value="${escapeHtml(it.existingId || '')}" />
        <input type="hidden" class="rv-raw" value="${escapeHtml(it.receiptText || '')}" />
      </div>
    `;
    };

    bodyEl.innerHTML = `
      <p class="field-help" style="margin-bottom:8px;">
        ${resp.storeName ? `<strong>${escapeHtml(resp.storeName)}</strong> のレシートから ` : ''}
        <strong>${items.length}品</strong> を認識しました（不要品目 ${resp.excludedCount || 0}件を除外）。<br>
        変な項目はチェックを外すか名前を直して<strong>「この内容で登録」</strong>を押してください。
      </p>
      <div id="receiptReviewList" class="receipt-review-list">
        ${items.length > 0 ? items.map(renderRow).join('') : '<div class="empty-state">食材・調味料が見つかりませんでした。下から手動で追加できます。</div>'}
      </div>
      <button type="button" class="btn-secondary full" id="receiptAddRowBtn" style="margin:8px 0;min-height:36px;font-size:0.82rem;">＋ 品目を1行追加</button>
      <button type="button" class="btn-primary full" id="receiptConfirmSubmitBtn">✅ チェックした品目を冷蔵庫へ登録</button>
    `;

    const listEl = document.getElementById('receiptReviewList');
    document.getElementById('receiptAddRowBtn').addEventListener('click', () => {
      const empty = listEl.querySelector('.empty-state');
      if (empty) empty.remove();
      const idx = listEl.querySelectorAll('.receipt-review-row').length;
      listEl.insertAdjacentHTML('beforeend', renderRow({ name: '', category: '野菜', existingId: '', receiptText: '' }, idx));
    });

    const submitBtn = document.getElementById('receiptConfirmSubmitBtn');
    submitBtn.addEventListener('click', async () => {
      const rows = [...listEl.querySelectorAll('.receipt-review-row')];
      const selected = rows
        .filter(r => r.querySelector('.rv-chk').checked)
        .map(r => ({
          existingId: r.querySelector('.rv-id').value.trim(),
          name: r.querySelector('.rv-name').value.trim(),
          category: r.querySelector('.rv-cat').value,
          receiptText: r.querySelector('.rv-raw').value.trim()
        }))
        .filter(it => it.name);

      if (selected.length === 0) {
        showToast('登録する品目にチェックを入れてください');
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = `${selected.length}品を登録中…`;
      try {
        const res = await apiPost('confirmReceiptItems', {
          items: selected,
          storeName: resp.storeName || '',
          excludedCount: resp.excludedCount || 0
        });
        if (res.aiUsage) state.aiUsage = res.aiUsage;
        if (Array.isArray(res.inventory)) state.inventory = res.inventory;
        if (Array.isArray(res.completedTasks) && res.completedTasks.length > 0) {
          const doneNorms = new Set(res.completedTasks.map(t => normalizeText(stripTaskActionSuffix(t))));
          state.tasks.forEach(t => {
            if (!t.completed && doneNorms.has(normalizeText(stripTaskActionSuffix(t.title)))) {
              t.completed = true;
              t.completedAt = new Date().toISOString();
            }
          });
        }
        saveCache();
        renderAll();
        closeAiArrangeSheet();
        const doneInfo = (res.completedTasks && res.completedTasks.length) ? `／タスク完了:${res.completedTasks.length}件` : '';
        showToast(`${selected.length}品を冷蔵庫「あり」に登録しました${doneInfo}`);
      } catch (err) {
        submitBtn.disabled = false;
        submitBtn.textContent = '✅ チェックした品目を冷蔵庫へ登録';
        showToast('登録エラー: ' + err.message);
      }
    });

    document.getElementById('aiSheetBackdrop').hidden = false;
    updateBodyScrollLock();
    pushModalHistory('receiptReview');
  }

  async function handleReceiptFileSelected(file) {
    if (!isLiveMode()) {
      showToast('レシートAI解析は⚙設定でGAS URLとGEMINI_API_KEYを連携すると動作します');
      return;
    }

    setSyncState('syncing', 'レシート解析中（Gemini）…');
    showToast('レシートから定番食材を抽出しています…');
    try {
      const { base64, mimeType } = await compressImageToBase64(file);
      const resp = await apiPost('scanReceipt', { imageBase64: base64, mimeType, dryRun: true });
      if (resp.aiUsage) {
        state.aiUsage = resp.aiUsage;
        saveCache();
        renderAiUsageStatus();
      }
      setSyncState('idle', '');

      // 新GAS（dryRun対応）なら確認・編集画面を表示
      if (resp.dryRun || Array.isArray(resp.items)) {
        openReceiptReviewSheet(resp);
        return;
      }

      // 旧GAS互換フォールバック（再デプロイ前だった場合）
      if (Array.isArray(resp.inventory)) state.inventory = resp.inventory;
      saveCache();
      renderAll();
      const matched = resp.matchedItems || [];
      showToast(
        (matched.length ? `「${matched.map(m => m.name).join('・')}」を登録しました` : '食材は見つかりませんでした') +
        '（※確認画面を使うにはGASを新しいバージョンで再デプロイしてください）'
      );
    } catch (err) {
      setSyncState('error', 'レシート解析エラー: ' + err.message);
      showToast('レシート解析に失敗: ' + err.message);
    }
  }

  function closeAiArrangeSheet() {
    closeModalWithHistory('aiSheetBackdrop');
  }

  // ============================================================
  // タブ切り替え
  // ============================================================
  function switchTab(tabName, pushHistory = true) {
    if (pushHistory && tabName !== currentTab) {
      try {
        history.pushState({ tab: tabName, modal: null }, '');
      } catch {
        // ignore
      }
    }
    currentTab = tabName;
    document.querySelectorAll('.tab-panel').forEach(p => {
      p.classList.toggle('active', p.id === `tab-${tabName}`);
    });
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    const headerFridgeBtn = document.getElementById('headerFridgeBtn');
    if (headerFridgeBtn) headerFridgeBtn.classList.toggle('active', tabName === 'fridge');
    const titles = { catalog: 'レシピ一覧', recipes: '作れるレシピ', fridge: '在庫（冷蔵庫）', shopping: '買い物' };
    document.getElementById('headerTitle').textContent = titles[tabName] || 'レシピ一覧';
    if (tabName === 'catalog' || tabName === 'recipes') {
      setTimeout(hydrateVisiblePhotos, 30);
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ============================================================
  // イベント配線
  // ============================================================
  function bindEvents() {
    document.querySelectorAll('.nav-btn[data-tab]').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    const headerFridgeBtn = document.getElementById('headerFridgeBtn');
    if (headerFridgeBtn) {
      headerFridgeBtn.addEventListener('click', () => {
        switchTab(currentTab === 'fridge' ? 'catalog' : 'fridge');
      });
    }

    document.getElementById('syncBtn').addEventListener('click', () => syncAllFromServer({ fetchRecipes: true }));
    document.getElementById('settingsBtn').addEventListener('click', openSettingsSheet);
    document.getElementById('closeSettingsBtn').addEventListener('click', closeSettingsSheet);
    document.getElementById('settingsBackdrop').addEventListener('click', e => {
      if (e.target.id === 'settingsBackdrop') closeSettingsSheet();
    });

    document.getElementById('settingsForm').addEventListener('submit', e => {
      e.preventDefault();
      saveSettings({
        apiUrl: document.getElementById('settingApiUrl').value.trim(),
        passcode: document.getElementById('settingPasscode').value.trim() || 'fridge2026'
      });
      closeSettingsSheet();
      if (isLiveMode()) {
        syncAllFromServer({ fetchRecipes: true });
      } else {
        updateModeBadge();
        showToast('デモモードで動作中');
      }
    });

    document.getElementById('resetDemoBtn').addEventListener('click', () => {
      saveSettings({ apiUrl: '', passcode: 'fridge2026' });
      state = buildDemoState();
      saveCache();
      closeSettingsSheet();
      renderAll();
      showToast('デモデータに切り替えました');
    });

    const copyGeminiSkillBtn = document.getElementById('copyGeminiSkillBtn');
    if (copyGeminiSkillBtn) {
      copyGeminiSkillBtn.addEventListener('click', async () => {
        const ta = document.getElementById('geminiSkillPromptText');
        try {
          await navigator.clipboard.writeText(GEMINI_ARRANGE_SKILL_PROMPT);
          showToast('Gemini用アレンジスキルプロンプトをコピーしました');
        } catch {
          if (ta) {
            ta.select();
            document.execCommand('copy');
          }
          showToast('Gemini用アレンジスキルプロンプトをコピーしました');
        }
      });
    }

    document.getElementById('closeRecipeSheetBtn').addEventListener('click', closeRecipeSheet);
    document.getElementById('recipeSheetBackdrop').addEventListener('click', e => {
      if (e.target.id === 'recipeSheetBackdrop') closeRecipeSheet();
    });

    document.getElementById('aiArrangeTopBtn').addEventListener('click', openAiArrangeSheet);
    document.getElementById('closeAiSheetBtn').addEventListener('click', closeAiArrangeSheet);
    document.getElementById('aiSheetBackdrop').addEventListener('click', e => {
      if (e.target.id === 'aiSheetBackdrop') closeAiArrangeSheet();
    });

    document.getElementById('receiptBtn').addEventListener('click', () => {
      document.getElementById('receiptFileInput').click();
    });
    document.getElementById('receiptFileInput').addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      e.target.value = '';
      handleReceiptFileSelected(file);
    });

    const fridgeSearchInput = document.getElementById('fridgeSearchInput');
    if (fridgeSearchInput) fridgeSearchInput.addEventListener('input', renderFridgeTab);

    const settingsFridgeSearchInput = document.getElementById('settingsFridgeSearchInput');
    if (settingsFridgeSearchInput) settingsFridgeSearchInput.addEventListener('input', renderRestockGrid);

    document.querySelectorAll('#settingsFridgeTypeFilter .kind-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        settingsFridgeKindFilter = btn.dataset.kind || 'all';
        renderRestockGrid();
      });
    });

    const openFridgeFromReadyBtn = document.getElementById('openFridgeFromReadyBtn');
    if (openFridgeFromReadyBtn) {
      openFridgeFromReadyBtn.addEventListener('click', () => switchTab('fridge'));
    }

    const openFridgeInitFromPanelBtn = document.getElementById('openFridgeInitFromPanelBtn');
    if (openFridgeInitFromPanelBtn) {
      openFridgeInitFromPanelBtn.addEventListener('click', () => {
        openSettingsSheet();
        const r = document.getElementById('restockGrid');
        if (r) setTimeout(() => r.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
      });
    }

    document.querySelectorAll('#fridgeTypeFilter .kind-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        fridgeKindFilter = btn.dataset.kind || 'all';
        renderFridgeTab();
      });
    });

    const fridgeVoiceBtn = document.getElementById('fridgeVoiceBtn');
    if (fridgeVoiceBtn) {
      fridgeVoiceBtn.addEventListener('click', () => startVoiceInput(fridgeVoiceBtn, handleNaturalVoiceInput));
    }

    const shoppingVoiceBtn = document.getElementById('shoppingVoiceBtn');
    if (shoppingVoiceBtn) {
      shoppingVoiceBtn.addEventListener('click', () => {
        startVoiceInput(shoppingVoiceBtn, (transcript) => {
          const parts = splitVoiceItems(transcript);
          if (parts.length === 0) return;
          parts.forEach(p => quickAddMissingToShopping(p));
        });
      });
    }

    const addMasterForm = document.getElementById('addMasterForm');
    if (addMasterForm) {
      addMasterForm.addEventListener('submit', e => {
        e.preventDefault();
        const nameInput = document.getElementById('newMasterName');
        const catSelect = document.getElementById('newMasterCategory');
        const name = nameInput.value.trim();
        if (!name) return;
        nameInput.value = '';
        handleAddMasterItem(name, catSelect.value);
      });
    }
    const catalogSearch = document.getElementById('catalogSearchInput');
    if (catalogSearch) catalogSearch.addEventListener('input', renderCatalogTab);
    const readySearch = document.getElementById('readySearchInput');
    if (readySearch) readySearch.addEventListener('input', renderRecipesTab);
    const openCatalogBtn = document.getElementById('openCatalogBtn');
    if (openCatalogBtn) openCatalogBtn.addEventListener('click', () => switchTab('catalog'));

    const openRegisterBtn = document.getElementById('openRegisterBtn');
    const regBackdrop = document.getElementById('registerSheetBackdrop');
    const closeRegisterBtn = document.getElementById('closeRegisterSheetBtn');
    const regPhotoInput = document.getElementById('registerPhotoInput');
    const regForm = document.getElementById('registerRecipeForm');

    const regTabRecipeBtn = document.getElementById('regTabRecipeBtn');
    const regTabFoodBtn = document.getElementById('regTabFoodBtn');
    const regPanelRecipe = document.getElementById('regPanelRecipe');
    const regPanelFood = document.getElementById('regPanelFood');
    const switchRegisterTab = (tab) => {
      const isFood = tab === 'food';
      if (regTabRecipeBtn) regTabRecipeBtn.classList.toggle('active', !isFood);
      if (regTabFoodBtn) regTabFoodBtn.classList.toggle('active', isFood);
      if (regPanelRecipe) regPanelRecipe.hidden = isFood;
      if (regPanelFood) regPanelFood.hidden = !isFood;
    };
    if (regTabRecipeBtn) regTabRecipeBtn.addEventListener('click', () => switchRegisterTab('recipe'));
    if (regTabFoodBtn) regTabFoodBtn.addEventListener('click', () => switchRegisterTab('food'));

    const resetRegisterFormMode = () => {
      const editIdEl = document.getElementById('regEditingRecipeId');
      if (editIdEl) editIdEl.value = '';
      const titleEl = document.getElementById('registerSheetTitle');
      if (titleEl) titleEl.textContent = '＋ 登録（レシピ・食材）';
      const submitEl = document.getElementById('regSubmitBtn');
      if (submitEl) submitEl.textContent = 'この内容で登録';
    };

    if (openRegisterBtn && regBackdrop) {
      openRegisterBtn.addEventListener('click', () => {
        resetRegisterFormMode();
        if (regForm) regForm.reset();
        registerPhotoDataUrl = '';
        const wrap = document.getElementById('registerPhotoPreviewWrap');
        if (wrap) wrap.hidden = true;
        // 冷蔵庫・買い物タブから開いたら「食材登録」、レシピ系タブから開いたら「レシピ登録」を初期表示
        switchRegisterTab((currentTab === 'fridge' || currentTab === 'shopping') ? 'food' : 'recipe');
        regBackdrop.hidden = false;
        updateBodyScrollLock();
        pushModalHistory('register');
      });
    }

    const regCameraReceiptBtn = document.getElementById('regCameraReceiptBtn');
    if (regCameraReceiptBtn) {
      regCameraReceiptBtn.addEventListener('click', () => {
        if (regBackdrop) regBackdrop.hidden = true;
        updateBodyScrollLock();
        const fileEl = document.getElementById('receiptFileInput');
        if (fileEl) fileEl.click();
      });
    }

    const regPasteFoodBtn = document.getElementById('regPasteFoodBtn');
    if (regPasteFoodBtn) {
      regPasteFoodBtn.addEventListener('click', async () => {
        let text = '';
        try {
          text = await navigator.clipboard.readText();
        } catch {
          showToast('下の入力欄に長押しで貼り付けてください');
          return;
        }
        text = String(text || '').trim();
        if (!text) { showToast('クリップボードが空です'); return; }
        handleFridgeVoiceResult(text, { autoCreateMaster: true });
        closeModalWithHistory('registerSheetBackdrop');
      });
    }

    const regVoiceFoodBtn = document.getElementById('regVoiceFoodBtn');
    if (regVoiceFoodBtn) {
      regVoiceFoodBtn.addEventListener('click', () => {
        startVoiceInput(regVoiceFoodBtn, (transcript) => {
          handleNaturalVoiceInput(transcript);
        });
      });
    }

    const regManualFoodForm = document.getElementById('regManualFoodForm');
    if (regManualFoodForm) {
      regManualFoodForm.addEventListener('submit', e => {
        e.preventDefault();
        const input = document.getElementById('regManualFoodInput');
        const text = (input ? input.value : '').trim();
        if (!text) return;
        input.value = '';
        handleFridgeVoiceResult(text, { autoCreateMaster: true });
        closeModalWithHistory('registerSheetBackdrop');
      });
    }
    if (closeRegisterBtn && regBackdrop) {
      closeRegisterBtn.addEventListener('click', () => closeModalWithHistory('registerSheetBackdrop'));
    }
    if (regBackdrop) {
      regBackdrop.addEventListener('click', e => {
        if (e.target.id === 'registerSheetBackdrop') closeModalWithHistory('registerSheetBackdrop');
      });
    }
    if (regPhotoInput) {
      regPhotoInput.addEventListener('change', async e => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        try {
          const { base64, mimeType } = await compressImageToBase64(file, 900, 0.78);
          registerPhotoDataUrl = `data:${mimeType};base64,${base64}`;
          const wrap = document.getElementById('registerPhotoPreviewWrap');
          const img = document.getElementById('registerPhotoPreview');
          if (img && wrap) {
            img.src = registerPhotoDataUrl;
            wrap.hidden = false;
          }
        } catch (err) {
          showToast('写真の読み込みに失敗: ' + err.message);
        }
      });
    }
    const copyReceiptSkillBtn = document.getElementById('copyReceiptSkillBtn');
    if (copyReceiptSkillBtn) {
      copyReceiptSkillBtn.addEventListener('click', async () => {
        const ta = document.getElementById('receiptSkillPromptText');
        try {
          await navigator.clipboard.writeText(GEMINI_RECEIPT_SKILL_PROMPT);
          showToast('レシート読取スキルプロンプトをコピーしました');
        } catch {
          if (ta) { ta.select(); document.execCommand('copy'); }
          showToast('レシート読取スキルプロンプトをコピーしました');
        }
      });
    }

    const fridgePasteBtn = document.getElementById('fridgePasteBtn');
    if (fridgePasteBtn) {
      fridgePasteBtn.addEventListener('click', async () => {
        let text = '';
        try {
          text = await navigator.clipboard.readText();
        } catch {
          text = window.prompt('Geminiが出力した食材リストを貼り付けてください（例：豚こま肉、玉ねぎ、卵）') || '';
        }
        text = String(text || '').trim();
        if (!text) {
          showToast('クリップボードが空です');
          return;
        }
        handleFridgeVoiceResult(text, { autoCreateMaster: true });
      });
    }

    const openGeminiForRecipeBtn = document.getElementById('openGeminiForRecipeBtn');
    if (openGeminiForRecipeBtn) {
      openGeminiForRecipeBtn.addEventListener('click', () => {
        window.open('https://gemini.google.com/app', '_blank', 'noopener');
      });
    }

    function fillRegisterFormFromParsed(parsed) {
      if (!parsed) return;
      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
      setVal('regEmoji', parsed.emoji || '🍳');
      setVal('regTitle', parsed.title || '');
      setVal('regCategory', parsed.category || '主菜');
      setVal('regCookTime', parsed.cookTime || '');
      setVal('regServings', parsed.servings || '2人分');
      setVal('regRating', String(parsed.rating || 5));
      const favEl = document.getElementById('regFavorite');
      if (favEl) favEl.checked = Boolean(parsed.isFavorite);
      setVal('regTags', Array.isArray(parsed.tags) ? parsed.tags.join(', ') : '');
      setVal('regSource', parsed.source || 'Gemini');
      setVal('regMemo', parsed.memo || '');
      const ings = Array.isArray(parsed.ingredients)
        ? parsed.ingredients.map(i => (typeof i === 'string' ? i : `${i.name || ''} | ${i.amount || ''}`)).join('\n')
        : '';
      setVal('regIngredients', ings);
      const steps = Array.isArray(parsed.steps)
        ? parsed.steps.map((s, idx) => `${idx + 1}. ${s}`).join('\n')
        : '';
      setVal('regSteps', steps);
    }

    const pasteRecipeClipboardBtn = document.getElementById('pasteRecipeClipboardBtn');
    if (pasteRecipeClipboardBtn) {
      pasteRecipeClipboardBtn.addEventListener('click', async () => {
        try {
          const text = await navigator.clipboard.readText();
          if (text && text.trim()) {
            const parsed = parseRecipeInputText(text);
            fillRegisterFormFromParsed(parsed);
            showToast(`「${parsed.title}」をフォームへ自動入力しました`);
          } else {
            showToast('クリップボードが空です');
          }
        } catch {
          showToast('「手動で貼って読み込む」欄に貼り付けてください');
        }
      });
    }

    const parseManualTextBtn = document.getElementById('parseManualTextBtn');
    if (parseManualTextBtn) {
      parseManualTextBtn.addEventListener('click', () => {
        const raw = (document.getElementById('registerJsonInput') || {}).value || '';
        if (!raw.trim()) {
          showToast('テキストを貼り付けてください');
          return;
        }
        const parsed = parseRecipeInputText(raw);
        fillRegisterFormFromParsed(parsed);
        showToast(`「${parsed.title}」をフォームへ反映しました`);
      });
    }

    function parseRecipeInputText(raw) {
      const cleaned = String(raw || '')
        .replace(/^```(?:json|text|markdown)?\s*/i, '')
        .replace(/```\s*$/, '')
        .trim();

      // 1. JSON 形式
      if (cleaned.startsWith('{')) {
        try {
          return JSON.parse(cleaned);
        } catch {
          // fallback below
        }
      }

      // 2. 元の「おいしかったレシピ帳」公式テキスト形式 (# [レシピ帳] ...)
      if (cleaned.includes('[材料]') || cleaned.includes('[作り方]') || /^#\s*\[レシピ帳\]/m.test(cleaned)) {
        const lines = cleaned.split(/\r?\n/).map(l => l.trim());
        const out = { title: '無題のレシピ', emoji: '🍳', category: '主菜', cookTime: '', servings: '2人分', rating: 5, tags: [], source: 'Gemini', memo: '', ingredients: [], steps: [] };
        let section = 'meta';
        for (const line of lines) {
          if (!line) continue;
          if (/^#\s*\[レシピ帳\]\s*(.+)/.test(line)) {
            out.title = line.replace(/^#\s*\[レシピ帳\]\s*/, '').trim();
            continue;
          }
          if (line === '[材料]') { section = 'ing'; continue; }
          if (line === '[作り方]') { section = 'step'; continue; }

          if (section === 'meta') {
            const m = line.match(/^([^:：]+)[:：]\s*(.*)$/);
            if (m) {
              const k = m[1].trim();
              const v = m[2].trim();
              if (k === 'カテゴリ') out.category = v || out.category;
              else if (k === '調理時間') out.cookTime = v;
              else if (k === '人数') out.servings = v || out.servings;
              else if (k === '絵文字') out.emoji = v || out.emoji;
              else if (k === '評価') out.rating = Number(v) || 5;
              else if (k === 'タグ') out.tags = v ? v.split(/[,、]/).map(s => s.trim()).filter(Boolean) : [];
              else if (k === '出典') out.source = v || out.source;
              else if (k === 'メモ') out.memo = v;
            }
          } else if (section === 'ing') {
            const body = line.replace(/^[-・*]\s*/, '').trim();
            if (!body) continue;
            const parts = body.split('|').map(s => s.trim());
            out.ingredients.push({ name: parts[0] || body, amount: parts[1] || '' });
          } else if (section === 'step') {
            const step = line.replace(/^\d+[.)．]\s*/, '').trim();
            if (step) out.steps.push(step);
          }
        }
        return out;
      }

      // 3. タイトルのみフォールバック
      return { title: cleaned.slice(0, 60), category: '主菜', cookTime: '', ingredients: [], steps: [] };
    }

    window.__openEditRecipeModal = (recipe, shouldPushHistory = true) => {
      if (!recipe || !regBackdrop) return;
      fillRegisterFormFromParsed(recipe);
      const editIdEl = document.getElementById('regEditingRecipeId');
      if (editIdEl) editIdEl.value = recipe.id || '';
      const titleEl = document.getElementById('registerSheetTitle');
      if (titleEl) titleEl.textContent = '✏️ レシピを編集';
      const submitEl = document.getElementById('regSubmitBtn');
      if (submitEl) submitEl.textContent = 'この内容で保存';

      // 既存の料理写真があればプレビューに表示
      registerPhotoDataUrl = '';
      const wrap = document.getElementById('registerPhotoPreviewWrap');
      const img = document.getElementById('registerPhotoPreview');
      const info = resolveRecipePhotoInfo(recipe);
      if (wrap && img && info.src) {
        img.src = info.src;
        wrap.hidden = false;
      } else if (wrap) {
        wrap.hidden = true;
      }

      switchRegisterTab('recipe');
      regBackdrop.hidden = false;
      updateBodyScrollLock();
      if (shouldPushHistory) pushModalHistory('register');
    };

    window.__openRegisterWithPrefill = (prefill, shouldPushHistory = true) => {
      if (!prefill || !regBackdrop) return;
      resetRegisterFormMode();
      fillRegisterFormFromParsed(prefill);
      switchRegisterTab('recipe');
      regBackdrop.hidden = false;
      updateBodyScrollLock();
      if (shouldPushHistory) pushModalHistory('register');
    };

    if (regForm) {
      regForm.addEventListener('submit', e => {
        e.preventDefault();
        const title = (document.getElementById('regTitle').value || '').trim();
        if (!title) return;

        const editingId = (document.getElementById('regEditingRecipeId') && document.getElementById('regEditingRecipeId').value || '').trim();
        const ingLines = (document.getElementById('regIngredients').value || '')
          .split(/\r?\n/)
          .map(l => l.replace(/^[-・*]\s*/, '').trim())
          .filter(Boolean)
          .map(l => {
            const p = l.split('|').map(s => s.trim());
            return { name: p[0] || l, amount: p[1] || '' };
          });

        const stepLines = (document.getElementById('regSteps').value || '')
          .split(/\r?\n/)
          .map(l => l.replace(/^\d+[.)．]\s*/, '').trim())
          .filter(Boolean);

        const tagsRaw = (document.getElementById('regTags').value || '').trim();
        const existing = editingId ? state.recipes.find(r => r.id === editingId) : null;
        const recipeId = editingId || ('local-' + Date.now());
        const recipeData = {
          id: recipeId,
          title,
          emoji: (document.getElementById('regEmoji').value || '🍳').trim(),
          category: document.getElementById('regCategory').value || '主菜',
          cookTime: (document.getElementById('regCookTime').value || '').trim(),
          servings: (document.getElementById('regServings').value || '2人分').trim(),
          rating: Number(document.getElementById('regRating').value || 5),
          isFavorite: Boolean(document.getElementById('regFavorite').checked),
          tags: tagsRaw ? tagsRaw.split(/[,、]/).map(s => s.trim()).filter(Boolean) : [],
          source: (document.getElementById('regSource').value || 'Gemini').trim(),
          ingredients: ingLines,
          steps: stepLines,
          memo: (document.getElementById('regMemo').value || '').trim(),
          photoUrl: registerPhotoDataUrl || (existing ? existing.photoUrl : ''),
          photoFileId: existing ? (existing.photoFileId || '') : '',
          savedAt: existing ? (existing.savedAt || new Date().toISOString()) : new Date().toISOString()
        };

        const kind = (!editingId || String(recipeId).startsWith('local-')) ? 'custom' : 'override';
        persistRecipeExtension(
          recipeId,
          kind,
          recipeData,
          editingId ? `「${recipeData.title}」を更新しました` : `「${recipeData.title}」をレシピ帳に登録しました`
        );

        registerPhotoDataUrl = '';
        resetRegisterFormMode();
        regForm.reset();
        const wrap = document.getElementById('registerPhotoPreviewWrap');
        if (wrap) wrap.hidden = true;
        closeModalWithHistory('registerSheetBackdrop');
      });
    }

    // Android の「戻る」ボタン対応（モーダルを閉じる → 前のタブへ戻る）
    try {
      history.replaceState({ tab: currentTab, modal: null }, '');
    } catch {}
    window.addEventListener('popstate', (ev) => {
      if (hasOpenModal()) {
        closeAllModalsInternal();
        return;
      }
      const targetTab = (ev.state && ev.state.tab) ? ev.state.tab : 'catalog';
      if (targetTab !== currentTab) {
        switchTab(targetTab, false);
      }
    });

    document.getElementById('quickAddForm').addEventListener('submit', e => {
      e.preventDefault();
      const input = document.getElementById('quickAddInput');
      const val = input.value.trim();
      if (!val) return;
      input.value = '';
      quickAddMissingToShopping(val);
    });

    document.getElementById('toastUndoBtn').addEventListener('click', () => {
      const fn = toastUndoHandler;
      toastUndoHandler = null;
      toastAltHandler = null;
      document.getElementById('toast').hidden = true;
      if (fn) fn();
    });

    const toastAltBtn = document.getElementById('toastAltBtn');
    if (toastAltBtn) {
      toastAltBtn.addEventListener('click', () => {
        const fn = toastAltHandler;
        toastUndoHandler = null;
        toastAltHandler = null;
        document.getElementById('toast').hidden = true;
        if (fn) fn();
      });
    }
  }

  // 初期化（一部失敗してもUI操作を止めない）
  try {
    bindEvents();
  } catch (err) {
    setSyncState('error', '初期化エラー(bind): ' + err.message);
  }
  try {
    renderAll();
  } catch (err) {
    setSyncState('error', '初期化エラー(render): ' + err.message);
  }
  async function prefetchMissingRecipePhotos() {
    if (!isLiveMode() || isHydratingPhotos) return;
    const allIds = [...new Set(
      (state.recipes || [])
        .map(r => resolveRecipePhotoInfo(r).gasFileId)
        .filter(fid => fid && !photoCache[fid])
    )];
    if (allIds.length === 0) return;

    isHydratingPhotos = true;
    try {
      const chunks = [];
      for (let i = 0; i < allIds.length; i += 5) {
        chunks.push(allIds.slice(i, i + 5));
      }
      for (let i = 0; i < chunks.length; i += 3) {
        await Promise.all(chunks.slice(i, i + 3).map(async (chunk) => {
          try {
            const resp = await apiGet('photos', { ids: chunk.join(',') });
            const map = (resp && resp.photos) || {};
            chunk.forEach(fid => {
              if (map[fid]) applyPhotoDataToDom(fid, map[fid]);
            });
          } catch {
            // ignore background prefetch errors
          }
        }));
      }
    } finally {
      isHydratingPhotos = false;
    }
  }

  // IndexedDB から全写真をノータイム復元してから不足分だけサーバー取得
  loadAllPhotosFromIdb().then(() => {
    hydrateVisiblePhotos().then(() => {
      setTimeout(prefetchMissingRecipePhotos, 800);
    });
  });
  // 起動時の1回だけ自動同期（それ以降はユーザーが緑の「↻ 更新」ボタンで任意更新）
  if (isLiveMode()) {
    syncAllFromServer({ silent: true });
  }
})();
