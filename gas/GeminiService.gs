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
