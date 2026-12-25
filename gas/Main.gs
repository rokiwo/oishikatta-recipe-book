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
