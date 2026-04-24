/**
 * OpenLeaf Service Worker v2
 * Full offline support — caches app shell, CDN libraries, fonts, and user documents.
 * Uses Stale-While-Revalidate for CDN assets and Cache-First for app shell.
 */

const CACHE_VERSION = 2;
const CACHE_STATIC = `openleaf-static-v${CACHE_VERSION}`;
const CACHE_CDN = `openleaf-cdn-v${CACHE_VERSION}`;
const CACHE_FONTS = `openleaf-fonts-v${CACHE_VERSION}`;
const CACHE_RUNTIME = `openleaf-runtime-v${CACHE_VERSION}`;

const ALL_CACHES = [CACHE_STATIC, CACHE_CDN, CACHE_FONTS, CACHE_RUNTIME];

// ========== App Shell (local files) ==========
const APP_SHELL = [
    '/',
    '/index.html',
    '/style.css',
    '/app.js',
    '/favicon.svg',
    '/icon-512.png',
    '/manifest.json',
];

// ========== CDN Libraries ==========
const CDN_LIBS = [
    // PDF.js core
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
    // PDF.js viewer (TextLayer support)
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf_viewer.min.css',
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf_viewer.min.js',
    // Mammoth.js for DOCX
    'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js',
    // jsPDF for PDF generation
    'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
    // html2canvas for capturing rendered content
    'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
    // SheetJS for Excel
    'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
    // Marked.js for Markdown
    'https://cdnjs.cloudflare.com/ajax/libs/marked/9.1.6/marked.min.js',
];

// ========== Google Fonts ==========
const FONT_CSS_URLS = [
    'https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&display=swap',
];

// ========== INSTALL ==========
self.addEventListener('install', (event) => {
    event.waitUntil(
        Promise.all([
            // Cache local app shell
            caches.open(CACHE_STATIC).then(cache => cache.addAll(APP_SHELL)),

            // Cache CDN libraries individually (one failure shouldn't block the rest)
            caches.open(CACHE_CDN).then(async cache => {
                for (const url of CDN_LIBS) {
                    try {
                        const response = await fetch(url, { mode: 'cors' });
                        if (response.ok) {
                            await cache.put(url, response);
                        }
                    } catch (e) {
                        console.warn('[SW] Failed to cache CDN:', url, e.message);
                    }
                }
            }),

            // Cache Google Fonts CSS + follow through to cache actual .woff2 font files
            caches.open(CACHE_FONTS).then(async cache => {
                for (const cssUrl of FONT_CSS_URLS) {
                    try {
                        const cssResponse = await fetch(cssUrl);
                        const cssText = await cssResponse.clone().text();
                        await cache.put(cssUrl, cssResponse);

                        // Extract .woff2 URLs from the CSS and pre-cache them
                        const fontFileUrls = cssText.match(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g);
                        if (fontFileUrls) {
                            for (const match of fontFileUrls) {
                                const fontUrl = match.replace(/^url\(/, '').replace(/\)$/, '');
                                try {
                                    const fontResponse = await fetch(fontUrl);
                                    if (fontResponse.ok) {
                                        await cache.put(fontUrl, fontResponse);
                                    }
                                } catch (e) {
                                    console.warn('[SW] Failed to cache font file:', fontUrl);
                                }
                            }
                        }
                    } catch (e) {
                        console.warn('[SW] Failed to cache font CSS:', cssUrl, e.message);
                    }
                }
            }),
        ]).then(() => self.skipWaiting())
    );
});

// ========== ACTIVATE ==========
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then(cacheNames => {
            return Promise.all(
                cacheNames
                    .filter(name => !ALL_CACHES.includes(name))
                    .map(name => {
                        console.log('[SW] Deleting old cache:', name);
                        return caches.delete(name);
                    })
            );
        }).then(() => {
            // Notify all open tabs that a new version is active
            self.clients.matchAll({ type: 'window' }).then(clients => {
                clients.forEach(client => client.postMessage({ type: 'SW_UPDATED' }));
            });
            return self.clients.claim();
        })
    );
});

// ========== FETCH STRATEGIES ==========
self.addEventListener('fetch', (event) => {
    const { request } = event;

    // Skip non-GET
    if (request.method !== 'GET') return;

    const url = new URL(request.url);

    // --- Strategy 1: Navigation → Always serve cached index.html (SPA) ---
    if (request.mode === 'navigate') {
        event.respondWith(
            caches.match('/index.html').then(cached => cached || fetch(request))
                .catch(() => caches.match('/index.html'))
        );
        return;
    }

    // --- Strategy 2: App shell files → Cache First ---
    if (url.origin === self.location.origin) {
        event.respondWith(
            caches.match(request).then(cached => {
                // Return cached immediately, but also revalidate in background
                const fetchPromise = fetch(request).then(networkResponse => {
                    if (networkResponse.ok) {
                        caches.open(CACHE_STATIC).then(cache => {
                            cache.put(request, networkResponse.clone());
                        });
                    }
                    return networkResponse;
                }).catch(() => null);

                return cached || fetchPromise;
            })
        );
        return;
    }

    // --- Strategy 3: CDN/Fonts → Stale-While-Revalidate ---
    if (url.hostname.includes('cdnjs.cloudflare.com') ||
        url.hostname.includes('fonts.googleapis.com') ||
        url.hostname.includes('fonts.gstatic.com')) {
        event.respondWith(
            caches.match(request).then(cached => {
                const fetchPromise = fetch(request).then(networkResponse => {
                    if (networkResponse.ok) {
                        const targetCache = url.hostname.includes('fonts') ? CACHE_FONTS : CACHE_CDN;
                        caches.open(targetCache).then(cache => {
                            cache.put(request, networkResponse.clone());
                        });
                    }
                    return networkResponse;
                }).catch(() => null);

                // Return cached immediately if available, update in background
                return cached || fetchPromise;
            })
        );
        return;
    }

    // --- Strategy 4: Everything else → Network first, cache fallback ---
    event.respondWith(
        fetch(request).then(response => {
            if (response.ok) {
                const responseClone = response.clone();
                caches.open(CACHE_RUNTIME).then(cache => cache.put(request, responseClone));
            }
            return response;
        }).catch(() => {
            return caches.match(request).then(cached => {
                return cached || new Response('Offline', {
                    status: 503,
                    statusText: 'Service Unavailable',
                    headers: { 'Content-Type': 'text/plain' }
                });
            });
        })
    );
});

// ========== MESSAGE HANDLER ==========
self.addEventListener('message', (event) => {
    if (event.data === 'SKIP_WAITING') {
        self.skipWaiting();
    }
});
