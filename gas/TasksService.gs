/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ（テスト版）
 * ファイル: TasksService.gs
 * 役割: Google ToDoリスト（Tasks API v1）との双方向同期
 */

/**
 * 対象のGoogle ToDoリストを取得（テスト時は未存在なら自動作成）
 * 本番切り替え時はスクリプトプロパティ TASK_LIST_ID または TASK_LIST_TITLE を変更するだけ
 */
function getOrCreateTaskList_() {
  const props = PropertiesService.getScriptProperties();
  const cfg = getConfig_();

  if (cfg.taskListId) {
    try {
      const existing = Tasks.Tasklists.get(cfg.taskListId);
      if (existing && existing.id) {
        return existing;
      }
    } catch (err) {
      Logger.log('指定TASK_LIST_IDを取得できないため名前で検索します: ' + err.message);
    }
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

const PAIRCAL_SHOPPING_TAG = '[PAIRCAL_SHOPPING:1]';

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
 */
function listTasks_(includeCompleted, masterItems, options) {
  const taskList = getOrCreateTaskList_();
  const masters = masterItems || getMasterItems_();
  const opts = options || {};
  const completedMinIso = (includeCompleted && !opts.allCompleted)
    ? (opts.completedMinIso || new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString())
    : null;

  const rawItems = [];
  let pageToken = null;
  for (let page = 0; page < 5; page++) {
    const reqOpts = {
      showCompleted: Boolean(includeCompleted),
      showHidden: Boolean(includeCompleted),
      maxResults: 100
    };
    if (completedMinIso) reqOpts.completedMin = completedMinIso;
    if (pageToken) reqOpts.pageToken = pageToken;
    const resp = Tasks.Tasks.list(taskList.id, reqOpts);
    if (resp && Array.isArray(resp.items)) {
      resp.items.forEach(function (it) { rawItems.push(it); });
    }
    pageToken = (resp && resp.nextPageToken) ? resp.nextPageToken : null;
    if (!pageToken) break;
  }
  const items = rawItems
    .filter(function (t) { return t && t.title && !t.deleted; })
    .map(function (t) {
      const cleanTitle = stripTaskActionSuffix_(t.title);
      const matched = matchIngredientByText_(cleanTitle, masters) || matchIngredientByText_(t.title, masters);
      return {
        id: t.id,
        title: String(t.title || '').trim(),
        notes: String(t.notes || '').trim(),
        status: t.status || 'needsAction',
        completed: t.status === 'completed',
        completedAt: t.completed || '',
        updatedAt: t.updated || '',
        ingredientId: matched ? matched.id : null,
        standardName: matched ? matched.name : null,
        category: matched ? matched.category : null
      };
    });

  return {
    taskListId: taskList.id,
    taskListTitle: taskList.title,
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
function deleteTask_(taskId) {
  if (!taskId) throw new Error('taskId が必要です。');
  const taskList = getOrCreateTaskList_();
  Tasks.Tasks.remove(taskList.id, taskId);
  return { deleted: true, taskId: taskId };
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
function completeTaskAndSyncStock_(taskId, fallbackTitle) {
  const taskList = getOrCreateTaskList_();
  let title = String(fallbackTitle || '').trim();
  let completedAt = nowIso_();

  if (taskId) {
    const current = Tasks.Tasks.get(taskList.id, taskId);
    title = String((current && current.title) || title).trim();
    const patched = Tasks.Tasks.patch(
      {
        status: 'completed',
        completed: completedAt
      },
      taskList.id,
      taskId
    );
    completedAt = (patched && patched.completed) ? patched.completed : completedAt;
  }

  const matched = matchIngredientByText_(stripTaskActionSuffix_(title)) || matchIngredientByText_(title);
  let stockResult = null;
  if (matched) {
    stockResult = bulkSetStockStatus_(
      [{ ingredientId: matched.id, status: STOCK_STATUS.IN_STOCK, updatedAt: completedAt }],
      completedAt
    );
  }

  return {
    taskId: taskId || null,
    title: title,
    completed: true,
    completedAt: completedAt,
    matchedIngredient: matched ? { id: matched.id, name: matched.name, category: matched.category } : null,
    stockUpdated: stockResult ? stockResult.updated : []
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
  const taskList = getOrCreateTaskList_();
  const masters = getMasterItems_();
  const now = nowIso_();
  const stockUpdates = [];
  const completedIds = [];

  list.forEach(function (entry) {
    const taskId = String((entry && entry.taskId) || '').trim();
    let title = String((entry && entry.title) || '').trim();
    if (taskId) {
      try {
        const patched = Tasks.Tasks.patch(
          { status: 'completed', completed: now },
          taskList.id,
          taskId
        );
        if (!title && patched && patched.title) title = patched.title;
        completedIds.push(taskId);
      } catch (err) {
        Logger.log('一括完了スキップ (' + taskId + '): ' + err.message);
      }
    }
    if (title) {
      const matched = matchIngredientByText_(stripTaskActionSuffix_(title), masters) || matchIngredientByText_(title, masters);
      if (matched) {
        stockUpdates.push({
          ingredientId: matched.id,
          status: STOCK_STATUS.IN_STOCK,
          updatedAt: now
        });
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
function reopenTask_(taskId) {
  if (!taskId) throw new Error('taskId が必要です。');
  const taskList = getOrCreateTaskList_();
  const patched = Tasks.Tasks.patch(
    {
      status: 'needsAction',
      completed: null
    },
    taskList.id,
    taskId
  );
  return {
    taskId: patched.id,
    title: patched.title,
    completed: false,
    status: patched.status
  };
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
        Tasks.Tasks.patch({ status: 'completed', completed: now }, taskData.taskListId, t.id);
        completedTitles.push(t.title);
      } catch (err) {
        Logger.log('タスク自動完了スキップ (' + t.title + '): ' + err.message);
      }
    }
  });
  return completedTitles;
}
