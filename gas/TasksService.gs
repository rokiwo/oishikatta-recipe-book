/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ（テスト版）
 * ファイル: TasksService.gs
 * 役割: Google ToDoリスト（Tasks API v1）との双方向同期
 */

/**
 * ペアカレと同じデフォルトToDoリスト（@default）をメイン取得（なければ買い物リスト）
 */
function getOrCreateTaskList_() {
  try {
    const defList = Tasks.Tasklists.get('@default');
    if (defList && defList.id) {
      return defList;
    }
  } catch (err) {
    Logger.log('@default 取得フォールバック: ' + err.message);
  }

  const props = PropertiesService.getScriptProperties();
  const cfg = getConfig_();
  if (cfg.taskListId) {
    try {
      const existing = Tasks.Tasklists.get(cfg.taskListId);
      if (existing && existing.id) return existing;
    } catch (err) {}
  }

  const resp = Tasks.Tasklists.list({ maxResults: 100 });
  const lists = (resp && resp.items) ? resp.items : [];
  for (let i = 0; i < lists.length; i++) {
    if (String(lists[i].title || '').trim() === cfg.taskListTitle) {
      props.setProperty(PROP_KEYS.TASK_LIST_ID, lists[i].id);
      return lists[i];
    }
  }

  const created = Tasks.Tasklists.insert({ title: cfg.taskListTitle });
  props.setProperty(PROP_KEYS.TASK_LIST_ID, created.id);
  return created;
}

/**
 * ペアカレと完全同期するため、@default と 買い物リスト の両方を走査対象にする
 */
function getTargetTaskLists_() {
  const result = [];
  const seen = {};
  const addList = function (l) {
    if (l && l.id && !seen[l.id]) {
      seen[l.id] = true;
      result.push(l);
    }
  };

  addList(getOrCreateTaskList_());

  const cfg = getConfig_();
  if (cfg.taskListId && !seen[cfg.taskListId]) {
    try {
      addList(Tasks.Tasklists.get(cfg.taskListId));
    } catch (err) {}
  }
  try {
    const resp = Tasks.Tasklists.list({ maxResults: 100 });
    const all = (resp && resp.items) ? resp.items : [];
    for (let i = 0; i < all.length; i++) {
      if (String(all[i].title || '').trim() === cfg.taskListTitle) {
        addList(all[i]);
      }
    }
  } catch (err) {}
  return result;
}

const PAIRCAL_SHOPPING_TAG = '[PAIRCAL_SHOPPING:1]';

// レシピアプリ側で除外する日用品・非食品・個人用事ワード（ペアカレ側には残したままレシピ帳だけスッキリ表示）
const NON_FOOD_TASK_RE = /トイレットペーパー|ティッシュ|キッチンペーパー|ペーパータオル|ウェットティッシュ|おしりふき|除菌シート|洗剤|柔軟剤|漂白剤|ハイター|オキシクリーン|カビキラー|マジックリン|クイックル|フローリングシート|コロコロ|スポンジ|たわし|ブラシ|ゴミ袋|ごみ袋|水切りネット|排水口ネット|ラップ|サランラップ|クレラップ|アルミホイル|クッキングシート|ジップロック|フリーザーバッグ|アイラップ|ポリ袋|ビニール袋|レジ袋|割り箸|紙コップ|紙皿|爪楊枝|シャンプー|リンス|コンディショナー|トリートメント|ボディソープ|石鹸|ハンドソープ|洗顔|クレンジング|化粧水|乳液|美容液|クリーム|リップ|日焼け止め|制汗剤|入浴剤|歯磨き粉|歯みがき粉|歯ブラシ|フロス|マウスウォッシュ|綿棒|コットン|カミソリ|生理用品|ナプキン|オムツ|おむつ|マスク|絆創膏|バンドエイド|消毒液|湿布|目薬|風邪薬|頭痛薬|胃薬|薬|消臭剤|芳香剤|ファブリーズ|リセッシュ|防虫剤|除湿剤|虫除け|殺虫剤|カイロ|電池|乾電池|電球|ケーブル|猫砂|キャットフード|ドッグフード|ペット|コピー用紙|ノート|ボールペン|ペン|テープ|接着剤|封筒|切手|面接|面談|会議|打合せ|打ち合わせ|提出|申請|手続き|振込|振り込み|支払|引き落とし|予約|電話|連絡|メール|返信|掃除|片付け|洗濯|ゴミ出し|ごみ出し|病院|歯医者|美容院|役所|銀行|郵便局|車検|更新|解約|申込/;

/**
 * タスクがレシピアプリの買い物リストに表示・同期すべき食材・調味料関連かを判定する
 * ・@default（マイタスク）の一般個人タスクは完全除外
 * ・マスタ未一致の日用品・用事タスクも除外（未登録の食材は通す）
 */
function isRecipeRelevantTask_(rawTitle, rawNotes, matchedMaster, isDedicatedShoppingList) {
  if (matchedMaster) return true;
  const title = String(rawTitle || '').trim();
  const notes = String(rawNotes || '').trim();
  const hasShoppingMarker =
    notes.indexOf('[PAIRCAL_SHOPPING:') !== -1 ||
    /^(?:🛒|🛍️?)/.test(title) ||
    notes.indexOf('冷蔵庫') !== -1 ||
    notes.indexOf('レシピ') !== -1;

  // マイタスク（@default）由来のタスクは、買い物マーカーが一切なければ個人タスクとして完全除外
  if (!isDedicatedShoppingList && !hasShoppingMarker) {
    return false;
  }

  // 日用品・非食品・用事ワードに該当するものはレシピ帳には表示しない（ペアカレ側には残る）
  const clean = stripTaskActionSuffix_(title);
  if (clean && NON_FOOD_TASK_RE.test(clean)) {
    return false;
  }
  return true;
}

/**
 * 照合用にタスクタイトル先頭の買い物絵文字(🛒)や末尾の「買う」などを除去する
 */
function stripTaskActionSuffix_(rawTitle) {
  return String(rawTitle || '')
    .trim()
    .replace(/^(?:🛒|🛍️?|✅|☑️)[\s\u3000]*/g, '')
    .replace(/[\s　]*(?:を)?(?:買う|かう|購入|買ってきて|買った|かった|購入済み)$/i, '')
    .trim();
}

/**
 * ペアカレ同期用のタスクタイトル（スッキリ品目名のみ。ペアカレはメモの[PAIRCAL_SHOPPING:1]で認識）
 */
function formatShoppingTaskTitle_(rawTitle) {
  const base = stripTaskActionSuffix_(rawTitle);
  return base || String(rawTitle || '').trim();
}

/**
 * ペアカレ認識タグ（[PAIRCAL_SHOPPING:1]）をメモに付与する
 */
function buildShoppingTaskNotes_(rawNotes) {
  const n = String(rawNotes || '').trim();
  if (n.indexOf(PAIRCAL_SHOPPING_TAG) !== -1) return n;
  return n ? (n + '\n' + PAIRCAL_SHOPPING_TAG) : PAIRCAL_SHOPPING_TAG;
}

/**
 * ToDoタスク一覧を取得し、定番食材マスタと照合した情報を付与して返す
 * ※ペアカレ（@default）と「買い物リスト」の両方を統合取得し、タスク消失を防ぐ
 */
function listTasks_(includeCompleted, masterItems, options) {
  const targetLists = getTargetTaskLists_();
  const primaryList = targetLists[0] || getOrCreateTaskList_();
  const masters = masterItems || getMasterItems_();
  const opts = options || {};
  const completedCutoffMs = (includeCompleted && !opts.allCompleted)
    ? (Date.now() - 7 * 24 * 60 * 60 * 1000)
    : 0;

  const rawItems = [];
  const seenTaskIds = {};

  targetLists.forEach(function (tl) {
    const tlTitle = String(tl.title || '').trim();
    const isDedicatedShoppingList = tlTitle === getConfig_().taskListTitle || /買い物|買う|ショッピング/i.test(tlTitle);
    let pageToken = null;
    for (let page = 0; page < 5; page++) {
      const reqOpts = {
        showCompleted: Boolean(includeCompleted),
        showHidden: Boolean(includeCompleted),
        maxResults: 100
      };
      // ※completedMin を API へ渡すと未完了タスクが落ちるケースがあるためJS側でフィルタする
      if (pageToken) reqOpts.pageToken = pageToken;
      try {
        const resp = Tasks.Tasks.list(tl.id, reqOpts);
        if (resp && Array.isArray(resp.items)) {
          resp.items.forEach(function (it) {
            if (!it || !it.id || !it.title || it.deleted || seenTaskIds[it.id]) return;
            if (it.status === 'completed' && completedCutoffMs) {
              const compMs = it.completed ? Date.parse(it.completed) : 0;
              if (compMs && compMs < completedCutoffMs) return;
            }
            seenTaskIds[it.id] = true;
            it._listId = tl.id;
            it._isDedicatedShoppingList = isDedicatedShoppingList;
            rawItems.push(it);
          });
        }
        pageToken = (resp && resp.nextPageToken) ? resp.nextPageToken : null;
        if (!pageToken) break;
      } catch (err) {
        Logger.log('タスク取得スキップ (' + tl.id + '): ' + err.message);
        break;
      }
    }
  });

  const items = [];
  rawItems.forEach(function (t) {
    const cleanTitle = stripTaskActionSuffix_(t.title);
    const matched = matchIngredientByText_(cleanTitle, masters) || matchIngredientByText_(t.title, masters);
    if (!opts.includeAllRawTasks && !isRecipeRelevantTask_(t.title, t.notes, matched, Boolean(t._isDedicatedShoppingList))) {
      return;
    }
    items.push({
      id: t.id,
      listId: t._listId || primaryList.id,
      title: String(t.title || '').trim(),
      notes: String(t.notes || '').trim(),
      status: t.status || 'needsAction',
      completed: t.status === 'completed',
      completedAt: t.completed || '',
      updatedAt: t.updated || '',
      ingredientId: matched ? matched.id : null,
      standardName: matched ? matched.name : null,
      category: matched ? matched.category : null
    });
  });

  return {
    taskListId: primaryList.id,
    taskListTitle: primaryList.title || '買い物リスト',
    items: items
  };
}

/**
 * 重複チェック付きでToDoリストへ買い物項目を追加（「〇〇買う」＋ペアカレ認識タグ付き）
 */
function addTaskIfNotExists_(title, notes) {
  const cleanInput = stripTaskActionSuffix_(title);
  if (!cleanInput) {
    throw new Error('追加する商品名が空です。');
  }

  const masters = getMasterItems_();
  const matchedInput = matchIngredientByText_(cleanInput, masters);
  const taskData = listTasks_(false, masters);
  const normInput = normalizeText_(cleanInput);

  for (let i = 0; i < taskData.items.length; i++) {
    const existing = taskData.items[i];
    const sameId = matchedInput && existing.ingredientId && matchedInput.id === existing.ingredientId;
    const sameTitle = normalizeText_(stripTaskActionSuffix_(existing.title)) === normInput;
    if (sameId || sameTitle) {
      return {
        added: false,
        duplicate: true,
        task: existing,
        taskListTitle: taskData.taskListTitle
      };
    }
  }

  const finalTitle = formatShoppingTaskTitle_(matchedInput ? matchedInput.name : cleanInput);
  const finalNotes = buildShoppingTaskNotes_(notes);

  const inserted = Tasks.Tasks.insert(
    {
      title: finalTitle,
      notes: finalNotes
    },
    taskData.taskListId
  );

  return {
    added: true,
    duplicate: false,
    taskListTitle: taskData.taskListTitle,
    task: {
      id: inserted.id,
      title: inserted.title,
      notes: inserted.notes || '',
      status: inserted.status || 'needsAction',
      completed: false,
      ingredientId: matchedInput ? matchedInput.id : null,
      standardName: matchedInput ? matchedInput.name : null,
      category: matchedInput ? matchedInput.category : null
    }
  };
}

/**
 * タスクを削除する（「もう買わない」操作用）
 */
function deleteTask_(taskId, listId) {
  if (!taskId) throw new Error('taskId が必要です。');
  const lists = listId ? [{ id: listId }] : getTargetTaskLists_();
  for (let i = 0; i < lists.length; i++) {
    try {
      Tasks.Tasks.remove(lists[i].id, taskId);
      return { deleted: true, taskId: taskId, listId: lists[i].id };
    } catch (err) {
      // 次のリストを試す
    }
  }
  throw new Error('指定タスクが見つかりませんでした: ' + taskId);
}

/**
 * 複数食材を重複チェック付きでToDoリストへ一括追加（マスタ＆ToDo取得を1回に集約して高速化）
 */
function addMultipleTasksIfNotExists_(titles, notes) {
  const results = [];
  if (!Array.isArray(titles) || titles.length === 0) return results;

  const masters = getMasterItems_();
  const taskData = listTasks_(false, masters);
  const existingItems = taskData.items.slice();
  const finalNotes = buildShoppingTaskNotes_(notes || '');

  titles.forEach(function (t) {
    const rawName = String(t || '').trim();
    const cleanInput = stripTaskActionSuffix_(rawName);
    if (!cleanInput) return;

    const matchedInput = matchIngredientByText_(cleanInput, masters);
    const normInput = normalizeText_(cleanInput);

    for (let i = 0; i < existingItems.length; i++) {
      const existing = existingItems[i];
      const sameId = matchedInput && existing.ingredientId && matchedInput.id === existing.ingredientId;
      const sameTitle = normalizeText_(stripTaskActionSuffix_(existing.title)) === normInput;
      if (sameId || sameTitle) {
        results.push({
          added: false,
          duplicate: true,
          task: existing,
          taskListTitle: taskData.taskListTitle
        });
        return;
      }
    }

    const finalTitle = formatShoppingTaskTitle_(matchedInput ? matchedInput.name : cleanInput);
    const inserted = Tasks.Tasks.insert(
      {
        title: finalTitle,
        notes: finalNotes
      },
      taskData.taskListId
    );
    const newTaskObj = {
      id: inserted.id,
      title: inserted.title,
      notes: inserted.notes || '',
      status: inserted.status || 'needsAction',
      completed: false,
      ingredientId: matchedInput ? matchedInput.id : null,
      standardName: matchedInput ? matchedInput.name : null,
      category: matchedInput ? matchedInput.category : null
    };
    existingItems.push(newTaskObj);
    results.push({
      added: true,
      duplicate: false,
      taskListTitle: taskData.taskListTitle,
      task: newTaskObj
    });
  });

  return results;
}

/**
 * 指定タスクを完了にし、定番食材なら冷蔵庫在庫を自動で「あり」にする
 */
function completeTaskAndSyncStock_(taskId, fallbackTitle, listId) {
  const lists = listId ? [{ id: listId }] : getTargetTaskLists_();
  let title = String(fallbackTitle || '').trim();
  let completedAt = nowIso_();

  if (taskId) {
    for (let i = 0; i < lists.length; i++) {
      try {
        const current = Tasks.Tasks.get(lists[i].id, taskId);
        title = String((current && current.title) || title).trim();
        const patched = Tasks.Tasks.patch(
          { status: 'completed', completed: completedAt },
          lists[i].id,
          taskId
        );
        completedAt = (patched && patched.completed) ? patched.completed : completedAt;
        break;
      } catch (err) {
        // 次のリストを試す
      }
    }
  }

  const cleanTitle = stripTaskActionSuffix_(title);
  const matched = matchIngredientByText_(cleanTitle) || matchIngredientByText_(title);
  let stockResult = null;
  let autoCreatedItem = null;
  if (matched) {
    stockResult = bulkSetStockStatus_(
      [{ ingredientId: matched.id, status: STOCK_STATUS.IN_STOCK, updatedAt: completedAt }],
      completedAt
    );
  } else if (cleanTitle && !NON_FOOD_TASK_RE.test(cleanTitle)) {
    const addedRes = addMasterItem_(cleanTitle, normalizeMasterCategory_('', cleanTitle), '', true);
    if (addedRes && addedRes.item) {
      autoCreatedItem = addedRes.item;
      stockResult = { updated: [addedRes.item] };
    }
  }

  return {
    taskId: taskId || null,
    title: title,
    completed: true,
    completedAt: completedAt,
    matchedIngredient: matched
      ? { id: matched.id, name: matched.name, category: matched.category }
      : (autoCreatedItem ? { id: autoCreatedItem.id, name: autoCreatedItem.name, category: autoCreatedItem.category, autoCreated: true } : null),
    stockUpdated: stockResult ? stockResult.updated : []
  };
}

/**
 * ペアカレ／統合アプリ側で買い物タスクを完了した際に、冷蔵庫在庫へ即時反映する
 * ・マスタ一致 → 在庫「あり」
 * ・マスタ未登録かつ日用品ではない食品・調味料 → 正しい9カテゴリで自動マスタ登録＋在庫「あり」
 * ・Google Tasks上の同一タスクがあればあわせて完了
 */
function syncShoppingTaskCompleted_(rawTitle, taskId, listId) {
  const cleanTitle = stripTaskActionSuffix_(rawTitle);
  if (!cleanTitle) {
    return { synced: false, skippedReason: 'empty_title' };
  }
  if (NON_FOOD_TASK_RE.test(cleanTitle)) {
    return { synced: false, skippedReason: 'non_food', title: cleanTitle };
  }

  const now = nowIso_();
  const masters = getMasterItems_();
  const matched = matchIngredientByText_(cleanTitle, masters) || matchIngredientByText_(rawTitle, masters);
  let targetItem = null;
  let autoCreated = false;

  if (matched) {
    bulkSetStockStatus_([{ ingredientId: matched.id, status: STOCK_STATUS.IN_STOCK, updatedAt: now }], now);
    targetItem = { id: matched.id, name: matched.name, category: matched.category };
  } else {
    const inferredCat = normalizeMasterCategory_('', cleanTitle);
    const addedRes = addMasterItem_(cleanTitle, inferredCat, '', true);
    if (addedRes && addedRes.item) {
      targetItem = { id: addedRes.item.id, name: addedRes.item.name, category: addedRes.item.category };
      autoCreated = Boolean(addedRes.added);
    }
  }

  // Google Tasks側にも未完了の同一タスクがあれば完了させる（失敗しても在庫反映は成功扱い）
  let taskCompleted = false;
  try {
    if (taskId) {
      const lists = listId ? [{ id: listId }].concat(getTargetTaskLists_()) : getTargetTaskLists_();
      for (let i = 0; i < lists.length; i++) {
        try {
          Tasks.Tasks.patch({ status: 'completed', completed: now }, lists[i].id, taskId);
          taskCompleted = true;
          break;
        } catch (err) {}
      }
    }
    if (!taskCompleted && targetItem) {
      const compRes = completeMatchingTasks_([targetItem.id], [targetItem.name, cleanTitle]);
      taskCompleted = Array.isArray(compRes) && compRes.length > 0;
    }
  } catch (ignore) {}

  return {
    synced: Boolean(targetItem),
    autoCreated: autoCreated,
    taskCompleted: taskCompleted,
    item: targetItem
  };
}

/**
 * 複数タスクを1回のAPI呼び出しで一括完了＋冷蔵庫「あり」一括反映（連続チェック高速化＆取りこぼし防止）
 */
function bulkCompleteTasksAndSyncStock_(items) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) {
    return { completedCount: 0, stockUpdated: [] };
  }
  const targetLists = getTargetTaskLists_();
  const masters = getMasterItems_();
  const now = nowIso_();
  const stockUpdates = [];
  const completedIds = [];

  list.forEach(function (entry) {
    const taskId = String((entry && entry.taskId) || '').trim();
    const entryListId = String((entry && entry.listId) || '').trim();
    let title = String((entry && entry.title) || '').trim();
    if (taskId) {
      const tryLists = entryListId ? [{ id: entryListId }].concat(targetLists) : targetLists;
      for (let i = 0; i < tryLists.length; i++) {
        try {
          const patched = Tasks.Tasks.patch(
            { status: 'completed', completed: now },
            tryLists[i].id,
            taskId
          );
          if (!title && patched && patched.title) title = patched.title;
          completedIds.push(taskId);
          break;
        } catch (err) {
          // 次のリストを試す
        }
      }
    }
    if (title) {
      const cleanT = stripTaskActionSuffix_(title);
      const matched = matchIngredientByText_(cleanT, masters) || matchIngredientByText_(title, masters);
      if (matched) {
        stockUpdates.push({
          ingredientId: matched.id,
          status: STOCK_STATUS.IN_STOCK,
          updatedAt: now
        });
      } else if (cleanT && !NON_FOOD_TASK_RE.test(cleanT)) {
        const addedRes = addMasterItem_(cleanT, normalizeMasterCategory_('', cleanT), '', true);
        if (addedRes && addedRes.item && !addedRes.added) {
          stockUpdates.push({
            ingredientId: addedRes.item.id,
            status: STOCK_STATUS.IN_STOCK,
            updatedAt: now
          });
        }
      }
    }
  });

  const stockResult = stockUpdates.length > 0 ? bulkSetStockStatus_(stockUpdates, now) : { updated: [] };
  return {
    completedCount: completedIds.length,
    completedIds: completedIds,
    stockUpdated: stockResult.updated
  };
}

/**
 * 完了済みタスクを未完了に戻す（誤タップ取り消し用）
 */
function reopenTask_(taskId, listId) {
  if (!taskId) throw new Error('taskId が必要です。');
  const lists = listId ? [{ id: listId }] : getTargetTaskLists_();
  for (let i = 0; i < lists.length; i++) {
    try {
      const patched = Tasks.Tasks.patch(
        { status: 'needsAction', completed: null },
        lists[i].id,
        taskId
      );
      return {
        taskId: patched.id,
        listId: lists[i].id,
        title: patched.title,
        completed: false,
        status: patched.status
      };
    } catch (err) {}
  }
  throw new Error('指定タスクが見つかりませんでした: ' + taskId);
}

/**
 * 完了済みToDoタスクを走査し、冷蔵庫在庫を自動で「あり」へ同期する
 *
 * 【機能】
 * 1. マスタ一致タスク → 在庫「あり」更新（買い足し時も最終更新日時を最新化）
 * 2. マスタ未一致タスク → GEMINI_API_KEY がある場合、まとめて1回AI判定し
 *    ・日用品/総菜/菓子/飲料は自動除外
 *    ・食材/調味料は自動マスタ作成（または既存マスタへ表記ゆれ学習）＋在庫「あり」登録
 */
function syncCompletedTasksToInventory_() {
  const props = PropertiesService.getScriptProperties();
  const cfg = getConfig_();
  const lastSyncMs = cfg.lastTaskSyncAt ? Date.parse(cfg.lastTaskSyncAt) : 0;

  const masters = getMasterItems_();
  const invMap = getInventoryMap_();
  const threeDaysAgoMs = Date.now() - 3 * 24 * 60 * 60 * 1000;
  const completedMinMs = (lastSyncMs && lastSyncMs > threeDaysAgoMs)
    ? Math.max(threeDaysAgoMs, lastSyncMs - 60 * 1000)
    : threeDaysAgoMs;
  const taskData = listTasks_(true, masters, {
    completedMinIso: new Date(completedMinMs).toISOString()
  });

  const syncStartedAt = nowIso_();
  const updatesById = {};
  const unknownCompleted = [];

  taskData.items.forEach(function (t) {
    if (!t.completed) return;
    const completedMs = t.completedAt ? Date.parse(t.completedAt) : 0;
    const updatedMs = t.updatedAt ? Date.parse(t.updatedAt) : 0;
    if (!completedMs || isNaN(completedMs)) return;

    // ペアカレ等の遅延同期では completed が過去時刻・updated が同期時刻になるため、
    // 両方の新しい方（effectiveMs）で前回同期以降の更新かを判定して取りこぼしを防止する
    const effectiveMs = (updatedMs && !isNaN(updatedMs)) ? Math.max(completedMs, updatedMs) : completedMs;
    if (lastSyncMs && effectiveMs <= lastSyncMs) return;

    if (t.ingredientId) {
      const inv = invMap[t.ingredientId];
      const invUpdatedMs = (inv && inv.updatedAt) ? Date.parse(inv.updatedAt) : 0;
      if (invUpdatedMs && completedMs <= invUpdatedMs) return;

      const prev = updatesById[t.ingredientId];
      if (!prev || completedMs > Date.parse(prev.updatedAt)) {
        updatesById[t.ingredientId] = {
          ingredientId: t.ingredientId,
          status: STOCK_STATUS.IN_STOCK,
          updatedAt: t.completedAt
        };
      }
    } else {
      const clean = stripTaskActionSuffix_(t.title);
      if (clean) {
        unknownCompleted.push({ cleanTitle: clean, completedAt: t.completedAt });
      }
    }
  });

  // マスタ未一致の完了タスクを AI でまとめて1回判定（自動マスタ育成＆表記ゆれ学習）
  const autoCreated = [];
  let aiClassificationFailed = false;
  if (unknownCompleted.length > 0 && hasGeminiApiKey_()) {
    try {
      const uniqueTitles = [];
      const completedAtByTitle = {};
      unknownCompleted.forEach(function (u) {
        if (!completedAtByTitle[u.cleanTitle]) {
          uniqueTitles.push(u.cleanTitle);
          completedAtByTitle[u.cleanTitle] = u.completedAt;
        }
      });

      const judged = classifyCompletedTasksWithGemini_(uniqueTitles, masters);
      const byId = {};
      masters.forEach(function (m) { byId[m.id] = m; });

      judged.forEach(function (res) {
        if (!res || !res.isFoodOrSeasoning) return;
        const ts = completedAtByTitle[res.rawTitle] || syncStartedAt;
        if (res.existingId && byId[res.existingId]) {
          // 既存マスタの表記ゆれとして学習＆在庫「あり」
          appendAliasIfNeeded_(res.existingId, res.rawTitle);
          updatesById[res.existingId] = {
            ingredientId: res.existingId,
            status: STOCK_STATUS.IN_STOCK,
            updatedAt: ts
          };
        } else if (res.standardName) {
          const alias = (normalizeText_(res.rawTitle) !== normalizeText_(res.standardName)) ? res.rawTitle : '';
          const addedRes = addMasterItem_(res.standardName, res.category || '野菜', alias, true);
          if (addedRes && addedRes.item) {
            autoCreated.push(addedRes.item.name);
            if (!addedRes.added) {
              updatesById[addedRes.item.id] = {
                ingredientId: addedRes.item.id,
                status: STOCK_STATUS.IN_STOCK,
                updatedAt: ts
              };
            }
          }
        }
      });
    } catch (err) {
      aiClassificationFailed = true;
      Logger.log('完了タスクAI判定スキップ: ' + err.message);
    }
  }

  const updates = Object.keys(updatesById).map(function (k) { return updatesById[k]; });
  const stockResult = updates.length > 0 ? bulkSetStockStatus_(updates) : { updated: [], skipped: [] };

  // AI判定が一時失敗した場合は LAST_TASK_SYNC_AT を進めず、次回同期で未登録食材の再判定を行えるようにする
  if (!aiClassificationFailed) {
    props.setProperty(PROP_KEYS.LAST_TASK_SYNC_AT, syncStartedAt);
  }

  return {
    syncedAt: syncStartedAt,
    previousSyncAt: cfg.lastTaskSyncAt || null,
    taskListTitle: taskData.taskListTitle,
    updatedCount: stockResult.updated.length + autoCreated.length,
    autoCreated: autoCreated,
    updated: stockResult.updated,
    _taskData: taskData
  };
}

/**
 * 購入された食材リストに一致する未完了ToDoタスクを自動で完了にする（レシート・音声購入用）
 */
function completeMatchingTasks_(ingredientIds, names) {
  const idSet = {};
  (ingredientIds || []).forEach(function (id) { if (id) idSet[id] = true; });
  const nameNormSet = {};
  (names || []).forEach(function (n) {
    const k = normalizeText_(stripTaskActionSuffix_(n));
    if (k) nameNormSet[k] = true;
  });

  const taskData = listTasks_(false);
  const completedTitles = [];
  const now = nowIso_();

  taskData.items.forEach(function (t) {
    if (t.completed) return;
    const hitById = t.ingredientId && idSet[t.ingredientId];
    const hitByName = nameNormSet[normalizeText_(stripTaskActionSuffix_(t.title))];
    if (hitById || hitByName) {
      try {
        Tasks.Tasks.patch({ status: 'completed', completed: now }, t.listId || taskData.taskListId, t.id);
        completedTitles.push(t.title);
      } catch (err) {
        Logger.log('タスク自動完了スキップ (' + t.title + '): ' + err.message);
      }
    }
  });
  return completedTitles;
}
