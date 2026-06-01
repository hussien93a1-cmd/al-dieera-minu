const CACHE_NAME = "kabab-aldeera-v63";
const ASSETS = [
  "./",
  "./index.html",
  "./admin.html",
  "./driver.html",
  "./login.html",
  "./style.css",
  "./customer.js",
  "./admin.js",
  "./driver.js",
  "./firebase-config.js",
  "./manifest.json",
  "./manifest-driver.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
  "./icons/favicon-32.png",
  "./icons/favicon-16.png",
  "./icons/driver-icon-192.png",
  "./icons/driver-icon-512.png",
  "./icons/driver-apple-touch-icon.png",
  "./icons/driver-favicon-32.png",
  "./icons/driver-favicon-16.png"
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    fetch(event.request).then(response => {
      const copy = response.clone();
      caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy)).catch(() => {});
      return response;
    }).catch(() => caches.match(event.request).then(cached => cached || caches.match("./index.html")))
  );
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || "./admin.html", self.location.origin).href;
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then(windowClients => {
      const existing = windowClients.find(client => client.url.includes("admin.html") || client.url.includes("login.html"));
      if (existing) return existing.focus();
      return clients.openWindow(targetUrl);
    })
  );
});
