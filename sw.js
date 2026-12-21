// Android Chrome WebAPK での古いキャッシュ固着を防ぐため、既存キャッシュを全削除して素通しする
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

// fetch はインターセプトしない（常にブラウザが直接最新を取得）
