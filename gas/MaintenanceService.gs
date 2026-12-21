/**
 * 冷蔵庫管理・レシピ・買い物リスト統合連携アプリ（テスト版）
 * ファイル: MaintenanceService.gs
 * 役割: 裏側の自動メンテナンス
 *   1. Google ToDoリスト完了済みタスクの定期同期（→ 在庫「あり」）
 *   2. 生鮮カテゴリで7日以上未更新の「あり」食材を自動で「なし」へリセット
 */

const STALE_RESET_DAYS = 7;

/**
 * 生鮮カテゴリで指定日数以上更新されていない「あり」食材を「なし」に戻す
 */
function resetStalePerishables_(days) {
  const limitDays = (typeof days === 'number' && days > 0) ? days : STALE_RESET_DAYS;
  const thresholdMs = Date.now() - limitDays * 24 * 60 * 60 * 1000;

  const joined = getInventoryJoined_();
  const staleUpdates = [];

  joined.forEach(function (item) {
    if (!item.inStock || !item.isPerishable) return;
    const updatedMs = item.updatedAt ? Date.parse(item.updatedAt) : 0;
    if (!updatedMs || isNaN(updatedMs) || updatedMs <= thresholdMs) {
      staleUpdates.push({
        ingredientId: item.id,
        status: STOCK_STATUS.OUT_OF_STOCK
      });
    }
  });

  const res = staleUpdates.length > 0
    ? bulkSetStockStatus_(staleUpdates)
    : { updated: [], skipped: [] };

  return {
    checkedAt: nowIso_(),
    limitDays: limitDays,
    resetCount: res.updated.length,
    resetItems: res.updated.map(function (u) { return { id: u.ingredientId, name: u.name, category: u.category }; })
  };
}

/**
 * 【定期トリガー用】1時間ごとに実行：完了済みToDoタスクを在庫「あり」に自動反映
 */
function runHourlyTaskSync() {
  const res = syncCompletedTasksToInventory_();
  Logger.log('[runHourlyTaskSync] updated=' + res.updatedCount + ' / at=' + res.syncedAt);
  return res;
}

/**
 * 【定期トリガー用】毎日早朝に実行：7日間未更新の生鮮食材を自動リセット
 */
function runDailyStaleReset() {
  const res = resetStalePerishables_(STALE_RESET_DAYS);
  Logger.log('[runDailyStaleReset] reset=' + res.resetCount + ' / at=' + res.checkedAt);
  return res;
}

/**
 * 【初回1回だけ手動実行】自動メンテナンス用の時間主導トリガーを重複なく登録する
 */
function installMaintenanceTriggers() {
  const targets = ['runHourlyTaskSync', 'runDailyStaleReset'];
  const existing = ScriptApp.getProjectTriggers();
  existing.forEach(function (t) {
    if (targets.indexOf(t.getHandlerFunction()) !== -1) {
      ScriptApp.deleteTrigger(t);
    }
  });

  ScriptApp.newTrigger('runHourlyTaskSync')
    .timeBased()
    .everyHours(1)
    .create();

  ScriptApp.newTrigger('runDailyStaleReset')
    .timeBased()
    .everyDays(1)
    .atHour(4)
    .create();

  Logger.log('自動メンテナンストリガーを登録しました: runHourlyTaskSync（1時間毎）, runDailyStaleReset（毎日4時台）');
}

/**
 * 手動確認用：メンテナンス2種を今すぐ1回実行してログ出力
 */
function runPhase3MaintenanceTest() {
  const syncRes = runHourlyTaskSync();
  const resetRes = runDailyStaleReset();
  Logger.log('=== Phase 3 メンテナンス実行結果 ===');
  Logger.log(JSON.stringify({ syncRes: syncRes, resetRes: resetRes }, null, 2));
}
