/**
 * OpenLeaf — Universal Document Reader & PDF Converter
 * Main Application Logic
 */

// ========== PDF.js Worker Setup ==========
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

// ========== IndexedDB File Storage ==========
const FileDB = {
    DB_NAME: 'openleaf_files',
    STORE_NAME: 'files',
    DB_VERSION: 1,

    async open() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.DB_NAME, this.DB_VERSION);
            request.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(this.STORE_NAME)) {
                    db.createObjectStore(this.STORE_NAME, { keyPath: 'name' });
                }
            };
            request.onsuccess = (e) => resolve(e.target.result);
            request.onerror = (e) => reject(e.target.error);
        });
    },

    async saveFile(name, arrayBuffer, mimeType) {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_NAME, 'readwrite');
            const store = tx.objectStore(this.STORE_NAME);
            store.put({ name, data: arrayBuffer, mimeType });
            tx.oncomplete = () => resolve();
            tx.onerror = (e) => reject(e.target.error);
        });
    },

    async getFile(name) {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_NAME, 'readonly');
            const store = tx.objectStore(this.STORE_NAME);
            const request = store.get(name);
            request.onsuccess = (e) => resolve(e.target.result || null);
            request.onerror = (e) => reject(e.target.error);
        });
    },

    async deleteFile(name) {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_NAME, 'readwrite');
            const store = tx.objectStore(this.STORE_NAME);
            store.delete(name);
            tx.oncomplete = () => resolve();
            tx.onerror = (e) => reject(e.target.error);
        });
    },

    async getAllFiles() {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_NAME, 'readonly');
            const store = tx.objectStore(this.STORE_NAME);
            const request = store.getAll();
            request.onsuccess = (e) => resolve(e.target.result);
            request.onerror = (e) => reject(e.target.error);
        });
    },

    async clearAll() {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_NAME, 'readwrite');
            const store = tx.objectStore(this.STORE_NAME);
            store.clear();
            tx.oncomplete = () => resolve();
            tx.onerror = (e) => reject(e.target.error);
        });
    }
};

// ========== State ==========
const state = {
    currentFile: null,
    currentFileType: null,
    currentFileName: '',
    currentFileSize: 0,
    pdfDoc: null,
    currentPage: 1,
    totalPages: 0,
    zoomLevel: 1.0,
    recentFiles: JSON.parse(localStorage.getItem('openleaf_recent') || '[]'),
    renderTask: null,
    viewMode: 'page', // 'page' or 'scroll'
    scrollRenderTasks: [],
    // Search state
    searchMatches: [],
    searchCurrentIndex: -1,
    searchOriginalHTML: '',
    pdfTextContent: [], // cached text per page
    // Highlight state
    highlightMode: false,
    // Password state
    passwordResolve: null,
};

// ========== DOM Elements ==========
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const dom = {
    uploadSection: $('#upload-section'),
    viewerSection: $('#viewer-section'),
    dropZone: $('#drop-zone'),
    fileInput: $('#file-input'),
    fileName: $('#file-name'),
    fileMeta: $('#file-meta'),
    pdfControls: $('#pdf-controls'),
    pdfViewer: $('#pdf-viewer'),
    pdfCanvas: $('#pdf-canvas'),
    pdfScrollViewer: $('#pdf-scroll-viewer'),
    textViewer: $('#text-viewer'),
    textContent: $('#text-content'),
    imageViewer: $('#image-viewer'),
    imageDisplay: $('#image-display'),
    tableViewer: $('#table-viewer'),
    tableContent: $('#table-content'),
    loading: $('#loading-overlay'),
    pageInput: $('#page-input'),
    totalPages: $('#total-pages'),
    zoomLevel: $('#zoom-level'),
    toastContainer: $('#toast-container'),
    sidebar: $('#sidebar'),
    sidebarOverlay: $('#sidebar-overlay'),
    sidebarList: $('#sidebar-list'),
    pageNavControls: $('#page-nav-controls'),
    scrollPageIndicator: $('#scroll-page-indicator'),
    scrollCurrentPage: $('#scroll-current-page'),
    scrollTotalPages: $('#scroll-total-pages'),
    viewerContainer: $('#viewer-container'),
    pdfPageWrapper: $('#pdf-page-wrapper'),
    pdfHighlightLayer: $('#pdf-highlight-layer'),
    // Search
    searchBar: $('#search-bar'),
    searchInput: $('#search-input'),
    searchCount: $('#search-count'),
    // Highlight
    highlightPopup: $('#highlight-popup'),
    // Password
    passwordModal: $('#password-modal'),
    passwordInput: $('#password-input'),
    passwordError: $('#password-error'),
    // Print
    printContainer: $('#print-container'),
};

// ========== File Type Detection ==========
function getFileType(file) {
    const ext = file.name.split('.').pop().toLowerCase();
    const imageExts = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'];
    const tableExts = ['xlsx', 'xls', 'csv'];

    if (ext === 'pdf') return 'pdf';
    if (ext === 'docx' || ext === 'doc') return 'docx';
    if (ext === 'txt' || ext === 'rtf') return 'text';
    if (ext === 'md') return 'markdown';
    if (ext === 'html' || ext === 'htm') return 'html';
    if (ext === 'xml') return 'xml';
    if (ext === 'json') return 'json';
    if (imageExts.includes(ext)) return 'image';
    if (tableExts.includes(ext)) return 'table';
    return 'text'; // fallback
}

function getFileExtension(name) {
    return name.split('.').pop().toLowerCase();
}

function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function getTypeLabel(type) {
    const map = {
        pdf: 'PDF', docx: 'DOCX', text: 'Text', markdown: 'Markdown',
        html: 'HTML', xml: 'XML', json: 'JSON', image: 'Image', table: 'Spreadsheet'
    };
    return map[type] || 'Document';
}

// ========== Toast Notifications ==========
function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    dom.toastContainer.appendChild(toast);

    setTimeout(() => {
        toast.classList.add('toast-out');
        toast.addEventListener('animationend', () => toast.remove());
    }, 3500);
}

// ========== Navigation ==========
function showUpload() {
    dom.uploadSection.style.display = 'flex';
    dom.viewerSection.style.display = 'none';
    document.body.classList.remove('viewer-active');
    
    // Reset inputs
    dom.fileInput.value = '';
    
    // Reset document state
    state.currentFile = null;
    state.currentFileName = '';
    state.currentFileType = '';
    state.pdfDoc = null;
    state.zoomLevel = 1.0;
    resetViewers();
}

function showViewer() {
    dom.uploadSection.style.display = 'none';
    dom.viewerSection.style.display = '';
    document.body.classList.add('viewer-active');
}

function openSidebar() {
    dom.sidebar.classList.add('active');
    dom.sidebarOverlay.classList.add('active');
}

function closeSidebar() {
    dom.sidebar.classList.remove('active');
    dom.sidebarOverlay.classList.remove('active');
}

function resetViewers() {
    dom.pdfViewer.style.display = 'none';
    dom.pdfScrollViewer.style.display = 'none';
    dom.textViewer.style.display = 'none';
    dom.imageViewer.style.display = 'none';
    dom.tableViewer.style.display = 'none';
    dom.pdfControls.style.display = 'none';
    dom.loading.style.display = 'none';

    // Clean up PDF
    if (state.pdfDoc) {
        state.pdfDoc.destroy();
        state.pdfDoc = null;
    }
    if (state.renderTask) {
        state.renderTask.cancel();
        state.renderTask = null;
    }
    // Cancel any scroll render tasks
    state.scrollRenderTasks.forEach(t => { try { t.cancel(); } catch(e) {} });
    state.scrollRenderTasks = [];

    // Clear scroll viewer content
    dom.pdfScrollViewer.innerHTML = '';

    state.currentFile = null;
    state.currentFileType = null;
    state.currentPage = 1;
    state.totalPages = 0;
    state.zoomLevel = 1.0;
    dom.zoomLevel.textContent = '100%';

    // Reset search state
    state.searchMatches = [];
    state.searchCurrentIndex = -1;
    state.searchOriginalHTML = '';
    state.pdfTextContent = [];
    dom.searchBar.style.display = 'none';
    dom.searchInput.value = '';
    dom.searchCount.textContent = '';

    // Reset highlight
    state.highlightMode = false;
    dom.highlightPopup.style.display = 'none';
    const highlightBtn = $('#btn-highlight-toggle');
    if (highlightBtn) highlightBtn.classList.remove('active-tool');
    const searchBtn = $('#btn-search-toggle');
    if (searchBtn) searchBtn.classList.remove('active-tool');
}

function showLoading(show = true) {
    dom.loading.style.display = show ? '' : 'none';
}

// ========== File Processing ==========
async function processFile(file) {
    resetViewers();
    showViewer();
    document.body.classList.add('viewer-active');
    showLoading(true);

    state.currentFile = file;
    state.currentFileName = file.name;
    state.currentFileSize = file.size;
    state.currentFileType = getFileType(file);

    dom.fileName.textContent = file.name;
    dom.fileMeta.textContent = `${getTypeLabel(state.currentFileType)} • ${formatFileSize(file.size)}`;

    addToRecent(file.name, state.currentFileType, file.size, file);

    try {
        switch (state.currentFileType) {
            case 'pdf':
                await renderPDF(file);
                break;
            case 'docx':
                await renderDOCX(file);
                break;
            case 'text':
                await renderText(file);
                break;
            case 'markdown':
                await renderMarkdown(file);
                break;
            case 'html':
                await renderHTML(file);
                break;
            case 'xml':
                await renderXML(file);
                break;
            case 'json':
                await renderJSON(file);
                break;
            case 'image':
                await renderImage(file);
                break;
            case 'table':
                await renderTable(file);
                break;
            default:
                await renderText(file);
        }
        
        updateToolbarVisibility(state.currentFileType);
        showToast(`Opened "${file.name}" successfully`, 'success');
    } catch (err) {
        console.error('Error processing file:', err);
        showToast(`Failed to open file: ${err.message}`, 'error');
        showUpload();
    } finally {
        showLoading(false);
    }
}

function updateToolbarVisibility(fileType) {
    if (!fileType) {
        dom.pdfControls.style.display = 'none';
        return;
    }
    
    const isPDF = (fileType === 'pdf');
    
    // Always show the center toolbar container if a file is open to allow zooming
    dom.pdfControls.style.display = '';
    
    // Hide PDF-only tools
    const viewToggle = document.getElementById('view-toggle');
    if (viewToggle) viewToggle.style.display = isPDF ? '' : 'none';
    
    const navControls = document.getElementById('page-nav-controls');
    if (navControls) navControls.style.display = isPDF ? '' : 'none';
    
    // Toggle the convert button (hide on PDF, show on Text/Docx)
    const btnConvert = document.getElementById('btn-convert-pdf');
    if (btnConvert) {
        btnConvert.style.display = isPDF ? 'none' : 'flex';
    }
}

// ========== PDF Renderer ==========
async function renderPDF(file) {
    const arrayBuffer = await file.arrayBuffer();

    // Load PDF with mobile-ready standard fonts to prevent character overlapping
    const loadingTask = pdfjsLib.getDocument({ 
        data: arrayBuffer,
        cMapUrl: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/standard_fonts/',
        fontExtraProperties: true
    });

    loadingTask.onPassword = (updatePassword, reason) => {
        // Show password modal
        const isRetry = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD;
        showPasswordModal(isRetry).then(password => {
            if (password === null) {
                loadingTask.destroy();
                showUpload();
                return;
            }
            updatePassword(password);
        });
    };

    let pdf;
    try {
        pdf = await loadingTask.promise;
    } catch (err) {
        if (err.name === 'PasswordException') {
            showUpload();
            return;
        }
        throw err;
    }

    state.pdfDoc = pdf;
    state.totalPages = pdf.numPages;
    state.currentPage = 1;

    dom.totalPages.textContent = pdf.numPages;
    dom.scrollTotalPages.textContent = pdf.numPages;
    dom.pageInput.value = 1;
    dom.pageInput.max = pdf.numPages;
    
    // Auto-fit initial zoom for mobile/small screens (Premium Full-Width Edge Mapping)
    try {
        const firstPage = await pdf.getPage(1);
        const baseViewport = firstPage.getViewport({ scale: 1.5 }); // Base scale 1.0 translates to 1.5 internally
        
        const isMobileBounds = window.innerWidth <= 768;
        const availableWidth = isMobileBounds ? window.innerWidth : (window.innerWidth - 48); // Full edge-to-edge on phones
        
        const fitRatio = availableWidth / baseViewport.width;
        
        // Force clamp to exact width on mobiles, bounded zoom on desktop
        if (isMobileBounds || baseViewport.width > availableWidth) {
            state.zoomLevel = fitRatio; // Exact continuous pixel width scale
            dom.zoomLevel.textContent = Math.round(state.zoomLevel * 100) + '%';
        } else {
            state.zoomLevel = 1.0;
            dom.zoomLevel.textContent = '100%';
        }
    } catch (e) {
        console.warn('Could not auto-fit initial PDF zoom', e);
    }

    // Apply current view mode
    applyViewMode();

    if (state.viewMode === 'page') {
        dom.pdfViewer.style.display = '';
        await renderPDFPage(1);
    } else {
        dom.pdfScrollViewer.style.display = '';
        await renderAllPDFPages();
    }
}

function applyViewMode() {
    const isPage = state.viewMode === 'page';

    // Toggle viewer visibility
    dom.pdfViewer.style.display = isPage ? '' : 'none';
    dom.pdfScrollViewer.style.display = isPage ? 'none' : '';

    // Toggle page navigation vs scroll indicator
    dom.pageNavControls.style.display = isPage ? '' : 'none';
    dom.scrollPageIndicator.style.display = isPage ? 'none' : '';

    // Toggle button active states
    $('#btn-page-mode').classList.toggle('active', isPage);
    $('#btn-scroll-mode').classList.toggle('active', !isPage);
}

async function switchViewMode(mode) {
    if (state.viewMode === mode) return;
    if (!state.pdfDoc) return;

    state.viewMode = mode;
    applyViewMode();
    showLoading(true);

    try {
        if (mode === 'page') {
            // Cancel scroll render tasks
            state.scrollRenderTasks.forEach(t => { try { t.cancel(); } catch(e) {} });
            state.scrollRenderTasks = [];
            dom.pdfScrollViewer.innerHTML = '';

            await renderPDFPage(state.currentPage);
        } else {
            // Cancel single page render
            if (state.renderTask) {
                try { state.renderTask.cancel(); } catch(e) {}
                state.renderTask = null;
            }

            await renderAllPDFPages();
        }
    } catch (err) {
        console.error('Error switching view mode:', err);
    } finally {
        showLoading(false);
    }
}

async function renderPDFPage(pageNumber) {
    if (!state.pdfDoc) return;
    if (pageNumber < 1 || pageNumber > state.totalPages) return;

    // Cancel any ongoing render
    if (state.renderTask) {
        try { state.renderTask.cancel(); } catch (e) {}
        state.renderTask = null;
    }

    state.currentPage = pageNumber;
    dom.pageInput.value = pageNumber;

    const page = await state.pdfDoc.getPage(pageNumber);
    const vpScale = window.visualViewport ? window.visualViewport.scale : 1;
    
    // Google Drive crispy rendering: aggressively upsample resolution for mobile displays
    const isMobile = window.innerWidth <= 768;
    const renderMultiplier = isMobile ? 2.0 : 1.0; 
    const dpr = (window.devicePixelRatio || 1) * Math.max(1, vpScale) * renderMultiplier;
    
    const cssScale = state.zoomLevel * 1.5;
    const renderScale = cssScale * dpr;
    const viewport = page.getViewport({ scale: cssScale });
    const renderViewport = page.getViewport({ scale: renderScale });

    const canvas = dom.pdfCanvas;
    const ctx = canvas.getContext('2d');

    // Render at high res, display at CSS size
    canvas.width = renderViewport.width;
    canvas.height = renderViewport.height;
    canvas.style.width = viewport.width + 'px';
    canvas.style.height = viewport.height + 'px';
    canvas.style.imageRendering = 'high-quality'; // Anti-aliasing text lock

    const renderContext = {
        canvasContext: ctx,
        viewport: renderViewport,
    };

    state.renderTask = page.render(renderContext);
    try {
        await state.renderTask.promise;
    } catch (e) {
        if (e.name !== 'RenderingCancelledException') throw e;
    }
    state.renderTask = null;

    // Create and render TextLayer for copying
    const textLayerDiv = document.createElement('div');
    textLayerDiv.className = 'textLayer';
    textLayerDiv.style.width = viewport.width + 'px';
    textLayerDiv.style.height = viewport.height + 'px';
    textLayerDiv.style.setProperty('--scale-factor', viewport.scale);

    // Remove any existing text layers from single page view
    dom.pdfPageWrapper.querySelectorAll('.textLayer').forEach(el => el.remove());
    dom.pdfPageWrapper.appendChild(textLayerDiv);

    try {
        const textContent = await page.getTextContent();
        await pdfjsLib.renderTextLayer({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport: viewport,
            textDivs: []
        }).promise;
    } catch (e) {
        console.warn('TextLayer generation error:', e);
    }

    // Highlight search results on this page
    highlightPDFPage(page, viewport, dom.pdfHighlightLayer, pageNumber);
}

async function renderAllPDFPages() {
    if (!state.pdfDoc) return;

    if (state.scrollObserver) {
        state.scrollObserver.disconnect();
        state.scrollObserver = null;
    }

    state.scrollRenderTasks.forEach(t => { try { t.cancel(); } catch(e) {} });
    state.scrollRenderTasks = [];
    dom.pdfScrollViewer.innerHTML = '';

    const vpScale = window.visualViewport ? window.visualViewport.scale : 1;
    const isMobile = window.innerWidth <= 768;
    const renderMultiplier = isMobile ? 2.0 : 1.0; 
    const dpr = (window.devicePixelRatio || 1) * Math.max(1, vpScale) * renderMultiplier;
    const cssScale = state.zoomLevel * 1.5;
    const renderScale = cssScale * dpr;

    // Fast-path: Create standard structural boxes for IntersectionObserver to hook into instantly
    for (let i = 1; i <= state.totalPages; i++) {
        const pageWrapper = document.createElement('div');
        pageWrapper.className = 'pdf-scroll-page';
        pageWrapper.dataset.pageNum = i;
        pageWrapper.dataset.rendered = 'false';

        // Precalculate actual screen boundaries so scroll container bounds populate native heights
        const page = await state.pdfDoc.getPage(i);
        const viewport = page.getViewport({ scale: cssScale });
        
        pageWrapper.dataset.baseWidth = viewport.width / cssScale;
        pageWrapper.dataset.baseHeight = viewport.height / cssScale;
        pageWrapper.style.width = viewport.width + 'px';
        pageWrapper.style.height = viewport.height + 'px';
        pageWrapper.style.position = 'relative';
        pageWrapper.style.margin = '0 auto';

        const highlightLayer = document.createElement('div');
        highlightLayer.className = 'pdf-highlight-layer';
        pageWrapper.appendChild(highlightLayer);

        dom.pdfScrollViewer.appendChild(pageWrapper);

        if (i < state.totalPages) {
            const separator = document.createElement('div');
            separator.className = 'pdf-page-separator';
            separator.style.height = '12px';
            separator.style.background = 'transparent'; // Clean gap between pages
            dom.pdfScrollViewer.appendChild(separator);
        }
    }

    // Lazy load architecture - draws page canvases only when scrolling reaches them
    state.scrollObserver = new IntersectionObserver((entries) => {
        const vpScale = window.visualViewport ? window.visualViewport.scale : 1;
        const dpr = window.devicePixelRatio || 1;
        
        const currentCssScale = state.zoomLevel * 1.5;
        // Hard-clamp the geometry render multiplier. Mobile browsers instantly crash or black-screen canvases wider than 4096px.
        const currentRenderScale = Math.min(currentCssScale * dpr, 5.0);

        entries.forEach(entry => {
            if (entry.isIntersecting) {
                lazyRenderPDFPageBounds(entry.target, currentCssScale, currentRenderScale);
            }
        });
    }, {
        root: dom.viewerContainer,
        rootMargin: '120% 0px', // Preload buffer buffer zones
        threshold: 0
    });

    dom.pdfScrollViewer.querySelectorAll('.pdf-scroll-page').forEach(page => {
        state.scrollObserver.observe(page);
    });
}

async function lazyRenderPDFPageBounds(wrapper, cssScale, renderScale) {
    if (wrapper.dataset.rendered === 'true' || wrapper.dataset.rendered === 'processing' || !state.pdfDoc) return;
    wrapper.dataset.rendered = 'processing';
    const pageNum = parseInt(wrapper.dataset.pageNum);

    try {
        const page = await state.pdfDoc.getPage(pageNum);
        const viewport = page.getViewport({ scale: cssScale });
        const renderViewport = page.getViewport({ scale: renderScale });

        const existingCanvas = wrapper.querySelector('canvas');
        const existingTextLayer = wrapper.querySelector('.textLayer');

        const canvas = document.createElement('canvas');
        canvas.style.position = 'absolute';
        canvas.style.top = '0';
        canvas.style.left = '0';
        canvas.style.opacity = '0'; // Smooth transition setup
        canvas.style.transition = 'opacity 0.2s ease-in-out';
        
        // Stack new canvas on top of old ones to prevent flicker
        wrapper.insertBefore(canvas, wrapper.querySelector('.pdf-highlight-layer'));

        const textLayerDiv = document.createElement('div');
        textLayerDiv.className = 'textLayer';
        wrapper.insertBefore(textLayerDiv, wrapper.querySelector('.pdf-highlight-layer'));

        canvas.width = renderViewport.width;
        canvas.height = renderViewport.height;
        canvas.style.width = viewport.width + 'px';
        canvas.style.height = viewport.height + 'px';
        canvas.style.imageRendering = 'high-quality'; // Anti-aliasing text lock

        const ctx = canvas.getContext('2d');
        const renderTask = page.render({
            canvasContext: ctx,
            viewport: renderViewport,
        });
        
        state.scrollRenderTasks.push(renderTask);
        await renderTask.promise;

        canvas.style.opacity = '1';
        wrapper.dataset.rendered = 'true';

        // GC the old stretched canvases so they don't visually overlap and destroy RAM
        setTimeout(() => {
            if (existingCanvas) existingCanvas.remove();
            if (existingTextLayer) existingTextLayer.remove();
        }, 220); // Sync to opacity transition speed

        textLayerDiv.style.width = viewport.width + 'px';
        textLayerDiv.style.height = viewport.height + 'px';
        textLayerDiv.style.setProperty('--scale-factor', viewport.scale);
        
        const textContent = await page.getTextContent();
        await pdfjsLib.renderTextLayer({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport: viewport,
            textDivs: []
        }).promise;

        const hl = wrapper.querySelector('.pdf-highlight-layer');
        if (hl) highlightPDFPage(page, viewport, hl, pageNum);

    } catch (e) {
        if (e.name !== 'RenderingCancelledException') {
            console.warn('Lazy Render Error:', e);
            wrapper.dataset.rendered = 'false';
        }
    }


    // Start tracking scroll position for current page indicator
    dom.scrollCurrentPage.textContent = '1';
    
    // Attempt to restore scroll position to the current page after a full re-render
    if (state.currentPage > 1) {
        const pages = dom.pdfScrollViewer.querySelectorAll('.pdf-scroll-page');
        const targetPageInfo = Array.from(pages).find(p => parseInt(p.dataset.pageNum) === state.currentPage);
        if (targetPageInfo) {
            targetPageInfo.scrollIntoView({ behavior: 'instant', block: 'start' });
        }
    }
}

// Highlight search matches on a rendered PDF page
async function highlightPDFPage(page, viewport, highlightLayer, pageNum) {
    highlightLayer.innerHTML = '';

    // Only highlight if there's an active search
    const query = dom.searchInput.value;
    if (!query || query.length < 1) return;

    const textContent = await page.getTextContent();
    const lowerQuery = query.toLowerCase();

    textContent.items.forEach(item => {
        const text = item.str;
        const lowerText = text.toLowerCase();
        if (!lowerText.includes(lowerQuery)) return;

        // Get text item position using transform
        // transform: [scaleX, skewX, skewY, scaleY, translateX, translateY]
        const tx = item.transform;
        const fontSize = Math.sqrt(tx[0] * tx[0] + tx[1] * tx[1]);

        // Convert PDF coordinates to viewport coordinates
        const [x, y] = viewport.convertToViewportPoint(tx[4], tx[5]);

        // Approximate width based on text length and font size
        const itemWidth = item.width * viewport.scale;
        const itemHeight = fontSize * viewport.scale;

        // Find all match positions within this text item
        let idx = lowerText.indexOf(lowerQuery);
        while (idx !== -1) {
            const charRatio = text.length > 0 ? itemWidth / text.length : 0;
            const matchLeft = x + (idx * charRatio);
            const matchWidth = query.length * charRatio;

            const rect = document.createElement('div');
            rect.className = 'pdf-search-rect';

            // Check if this is the current match
            if (state.searchCurrentIndex >= 0 && state.searchMatches[state.searchCurrentIndex]) {
                const currentMatch = state.searchMatches[state.searchCurrentIndex];
                if (currentMatch.pageNum === pageNum) {
                    // Simple heuristic: check if text positions roughly match
                    const cachedText = state.pdfTextContent.find(p => p.pageNum === pageNum);
                    if (cachedText) {
                        const matchInFullText = cachedText.text.toLowerCase().indexOf(lowerQuery, currentMatch.index);
                        if (matchInFullText === currentMatch.index) {
                            // Could be the current match
                        }
                    }
                }
            }

            rect.style.left = matchLeft + 'px';
            rect.style.top = (y - itemHeight) + 'px';
            rect.style.width = Math.max(matchWidth, 8) + 'px';
            rect.style.height = (itemHeight + 2) + 'px';

            highlightLayer.appendChild(rect);
            idx = lowerText.indexOf(lowerQuery, idx + 1);
        }
    });
}

// ========== DOCX Renderer ==========
async function renderDOCX(file) {
    const arrayBuffer = await file.arrayBuffer();
    const result = await mammoth.convertToHtml({ arrayBuffer });

    dom.textContent.innerHTML = result.value;
    dom.textViewer.style.display = '';

    if (result.messages.length > 0) {
        console.warn('Mammoth warnings:', result.messages);
    }
}

// ========== Text Renderer ==========
async function renderText(file) {
    const text = await file.text();
    dom.textContent.innerHTML = '';

    const pre = document.createElement('pre');
    pre.style.whiteSpace = 'pre-wrap';
    pre.style.wordWrap = 'break-word';
    pre.style.fontFamily = "'SF Mono', 'Fira Code', 'Consolas', monospace";
    pre.style.fontSize = '0.9rem';
    pre.style.lineHeight = '1.7';
    pre.textContent = text;
    dom.textContent.appendChild(pre);
    dom.textViewer.style.display = '';
}

// ========== Markdown Renderer ==========
async function renderMarkdown(file) {
    const text = await file.text();
    dom.textContent.innerHTML = marked.parse(text);
    dom.textViewer.style.display = '';
}

// ========== HTML Renderer ==========
async function renderHTML(file) {
    const text = await file.text();
    const sanitizedHTML = text
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
        .replace(/<link[^>]*>/gi, '');
    dom.textContent.innerHTML = sanitizedHTML;
    dom.textViewer.style.display = '';
}

// ========== XML Renderer ==========
async function renderXML(file) {
    const text = await file.text();
    dom.textContent.innerHTML = '';
    const pre = document.createElement('pre');
    pre.style.whiteSpace = 'pre-wrap';
    pre.style.fontFamily = "'SF Mono', 'Fira Code', 'Consolas', monospace";
    pre.style.fontSize = '0.85rem';
    pre.style.lineHeight = '1.6';

    // Simple syntax coloring
    const highlighted = text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/(&lt;\/?[\w:.-]+)/g, '<span style="color:#8B5CF6">$1</span>')
        .replace(/([\w:.-]+)=/g, '<span style="color:#06B6D4">$1</span>=')
        .replace(/"([^"]*)"/g, '"<span style="color:#10B981">$1</span>"');
    pre.innerHTML = highlighted;
    dom.textContent.appendChild(pre);
    dom.textViewer.style.display = '';
}

// ========== JSON Renderer ==========
async function renderJSON(file) {
    const text = await file.text();
    let formatted;
    try {
        formatted = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        formatted = text;
    }

    dom.textContent.innerHTML = '';
    const pre = document.createElement('pre');
    pre.style.whiteSpace = 'pre-wrap';
    pre.style.fontFamily = "'SF Mono', 'Fira Code', 'Consolas', monospace";
    pre.style.fontSize = '0.85rem';
    pre.style.lineHeight = '1.6';

    // Simple JSON syntax coloring
    const highlighted = formatted
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"([^"]+)":/g, '"<span style="color:#8B5CF6">$1</span>":')
        .replace(/: "([^"]*)"/g, ': "<span style="color:#10B981">$1</span>"')
        .replace(/: (\d+\.?\d*)/g, ': <span style="color:#06B6D4">$1</span>')
        .replace(/: (true|false|null)/g, ': <span style="color:#EC4899">$1</span>');
    pre.innerHTML = highlighted;
    dom.textContent.appendChild(pre);
    dom.textViewer.style.display = '';
}

// ========== Image Renderer ==========
async function renderImage(file) {
    const url = URL.createObjectURL(file);
    dom.imageDisplay.src = url;
    dom.imageViewer.style.display = '';
}

// ========== Table Renderer (Excel/CSV) ==========
async function renderTable(file) {
    const arrayBuffer = await file.arrayBuffer();
    const workbook = XLSX.read(arrayBuffer, { type: 'array' });

    const container = dom.tableContent;
    container.innerHTML = '';

    // Create sheet tabs if multiple sheets
    if (workbook.SheetNames.length > 1) {
        const tabs = document.createElement('div');
        tabs.className = 'sheet-tabs';
        workbook.SheetNames.forEach((name, idx) => {
            const tab = document.createElement('button');
            tab.className = 'sheet-tab' + (idx === 0 ? ' active' : '');
            tab.textContent = name;
            tab.onclick = () => {
                tabs.querySelectorAll('.sheet-tab').forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                renderSheet(workbook, name, tableDiv);
            };
            tabs.appendChild(tab);
        });
        container.appendChild(tabs);
    }

    const tableDiv = document.createElement('div');
    container.appendChild(tableDiv);
    renderSheet(workbook, workbook.SheetNames[0], tableDiv);

    dom.tableViewer.style.display = '';
}

function renderSheet(workbook, sheetName, container) {
    const sheet = workbook.Sheets[sheetName];
    const html = XLSX.utils.sheet_to_html(sheet, { editable: false });
    container.innerHTML = html;

    // Style the generated table
    const table = container.querySelector('table');
    if (table) {
        table.style.width = '100%';
        table.style.borderCollapse = 'collapse';
    }
}

// ========== PDF Conversion ==========
async function convertToPDF() {
    if (!state.currentFile) return;

    const btn = $('#btn-convert-pdf');
    const originalHTML = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<div class="loader-ring" style="width:18px;height:18px;border-width:2px;"></div><span>Converting...</span>`;

    try {
        const { jsPDF } = window.jspdf;

        if (state.currentFileType === 'pdf') {
            // Already PDF - just download
            const blob = new Blob([await state.currentFile.arrayBuffer()], { type: 'application/pdf' });
            downloadBlob(blob, state.currentFileName);
            showToast('PDF downloaded successfully', 'success');
        } else if (state.currentFileType === 'image') {
            // Image to PDF
            const doc = new jsPDF();
            const img = dom.imageDisplay;

            // Wait for image to load
            await new Promise(resolve => {
                if (img.complete) resolve();
                else img.onload = resolve;
            });

            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);

            const imgData = canvas.toDataURL('image/jpeg', 0.95);
            const pageWidth = doc.internal.pageSize.getWidth();
            const pageHeight = doc.internal.pageSize.getHeight();

            const ratio = Math.min(
                (pageWidth - 20) / img.naturalWidth,
                (pageHeight - 20) / img.naturalHeight
            );
            const w = img.naturalWidth * ratio;
            const h = img.naturalHeight * ratio;
            const x = (pageWidth - w) / 2;
            const y = (pageHeight - h) / 2;

            doc.addImage(imgData, 'JPEG', x, y, w, h);
            doc.save(state.currentFileName.replace(/\.[^/.]+$/, '') + '.pdf');
            showToast('Image converted to PDF!', 'success');

        } else if (state.currentFileType === 'table') {
            // Table to PDF using html2canvas
            const tableEl = dom.tableContent.querySelector('table');
            if (tableEl) {
                await tableToPDF(tableEl);
            }
            showToast('Spreadsheet converted to PDF!', 'success');

        } else {
            // Text/HTML/DOCX/Markdown/etc. to PDF
            const contentEl = dom.textContent;

            // Create a temporary styled clone for capture
            const clone = contentEl.cloneNode(true);
            clone.style.width = '700px';
            clone.style.padding = '40px';
            clone.style.background = '#ffffff';
            clone.style.color = '#1a1a1a';
            clone.style.position = 'absolute';
            clone.style.left = '-9999px';
            clone.style.top = '0';
            clone.style.fontFamily = "'Inter', sans-serif";
            clone.style.fontSize = '14px';
            clone.style.lineHeight = '1.7';

            // Fix pre/code colors for print
            clone.querySelectorAll('pre, code').forEach(el => {
                el.style.background = '#f3f4f6';
                el.style.color = '#1a1a1a';
            });
            clone.querySelectorAll('span').forEach(el => {
                if (el.style.color) el.style.color = '#1a1a1a';
            });
            clone.querySelectorAll('a').forEach(el => {
                el.style.color = '#2563eb';
            });
            clone.querySelectorAll('table, th, td').forEach(el => {
                el.style.border = '1px solid #d1d5db';
                el.style.borderCollapse = 'collapse';
            });
            clone.querySelectorAll('th').forEach(el => {
                el.style.background = '#f3f4f6';
            });

            document.body.appendChild(clone);

            const canvas = await html2canvas(clone, {
                scale: 2,
                useCORS: true,
                backgroundColor: '#ffffff',
                logging: false,
            });

            document.body.removeChild(clone);

            const imgData = canvas.toDataURL('image/jpeg', 0.95);
            const doc = new jsPDF('p', 'mm', 'a4');
            const pageWidth = doc.internal.pageSize.getWidth();
            const pageHeight = doc.internal.pageSize.getHeight();
            const margin = 10;
            const availWidth = pageWidth - margin * 2;
            const ratio = availWidth / canvas.width;
            const totalImgHeight = canvas.height * ratio;

            let yOffset = 0;
            let pageNum = 0;

            while (yOffset < totalImgHeight) {
                if (pageNum > 0) doc.addPage();

                const sourceY = (yOffset / ratio);
                const sourceHeight = Math.min((pageHeight - margin * 2) / ratio, canvas.height - sourceY);
                const destHeight = sourceHeight * ratio;

                // Create page slice
                const sliceCanvas = document.createElement('canvas');
                sliceCanvas.width = canvas.width;
                sliceCanvas.height = sourceHeight;
                const sliceCtx = sliceCanvas.getContext('2d');
                sliceCtx.drawImage(canvas, 0, sourceY, canvas.width, sourceHeight, 0, 0, canvas.width, sourceHeight);

                const sliceData = sliceCanvas.toDataURL('image/jpeg', 0.95);
                doc.addImage(sliceData, 'JPEG', margin, margin, availWidth, destHeight);

                yOffset += pageHeight - margin * 2;
                pageNum++;

                // Safety limit
                if (pageNum > 100) break;
            }

            doc.save(state.currentFileName.replace(/\.[^/.]+$/, '') + '.pdf');
            showToast('Document converted to PDF!', 'success');
        }
    } catch (err) {
        console.error('Conversion error:', err);
        showToast(`Conversion failed: ${err.message}`, 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalHTML;
    }
}

async function tableToPDF(tableEl) {
    // Clone and style for capture
    const clone = tableEl.cloneNode(true);
    const wrapper = document.createElement('div');
    wrapper.style.width = '750px';
    wrapper.style.padding = '20px';
    wrapper.style.background = '#ffffff';
    wrapper.style.position = 'absolute';
    wrapper.style.left = '-9999px';
    wrapper.style.top = '0';
    wrapper.style.fontFamily = "'Inter', sans-serif";
    wrapper.style.fontSize = '12px';

    clone.style.width = '100%';
    clone.style.borderCollapse = 'collapse';
    clone.querySelectorAll('th, td').forEach(el => {
        el.style.border = '1px solid #d1d5db';
        el.style.padding = '8px 12px';
        el.style.color = '#1a1a1a';
    });
    clone.querySelectorAll('th').forEach(el => {
        el.style.background = '#f3f4f6';
        el.style.fontWeight = '600';
    });

    wrapper.appendChild(clone);
    document.body.appendChild(wrapper);

    const canvas = await html2canvas(wrapper, {
        scale: 2,
        backgroundColor: '#ffffff',
        logging: false,
    });
    document.body.removeChild(wrapper);

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF('l', 'mm', 'a4'); // landscape for tables
    const pageWidth = doc.internal.pageSize.getWidth();
    const margin = 10;
    const availWidth = pageWidth - margin * 2;
    const ratio = availWidth / canvas.width;
    const h = canvas.height * ratio;

    doc.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', margin, margin, availWidth, h);
    doc.save(state.currentFileName.replace(/\.[^/.]+$/, '') + '.pdf');
}

function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

// ========== Recent Files ==========
async function addToRecent(name, type, size, file) {
    const existing = state.recentFiles.findIndex(f => f.name === name);
    if (existing !== -1) state.recentFiles.splice(existing, 1);

    state.recentFiles.unshift({
        name,
        type,
        size,
        date: new Date().toISOString(),
    });

    // Keep max 20, remove old files from IndexedDB
    while (state.recentFiles.length > 20) {
        const removed = state.recentFiles.pop();
        try { await FileDB.deleteFile(removed.name); } catch(e) {}
    }

    // Save file data to IndexedDB
    try {
        const arrayBuffer = await file.arrayBuffer();
        await FileDB.saveFile(name, arrayBuffer, file.type);
    } catch(e) {
        console.warn('Could not save file to IndexedDB:', e);
    }

    localStorage.setItem('openleaf_recent', JSON.stringify(state.recentFiles));
    renderRecentFiles();
}

async function openRecentFile(name) {
    try {
        const stored = await FileDB.getFile(name);
        if (!stored) {
            showToast('File no longer available in storage', 'error');
            // Remove from recent list
            state.recentFiles = state.recentFiles.filter(f => f.name !== name);
            localStorage.setItem('openleaf_recent', JSON.stringify(state.recentFiles));
            renderRecentFiles();
            return;
        }

        const blob = new Blob([stored.data], { type: stored.mimeType || 'application/octet-stream' });
        const file = new File([blob], name, { type: stored.mimeType || 'application/octet-stream' });

        closeSidebar();
        await processFile(file);
    } catch(e) {
        console.error('Error opening recent file:', e);
        showToast('Failed to open file from history', 'error');
    }
}

async function removeRecentFile(name, event) {
    event.stopPropagation();
    state.recentFiles = state.recentFiles.filter(f => f.name !== name);
    localStorage.setItem('openleaf_recent', JSON.stringify(state.recentFiles));
    try { await FileDB.deleteFile(name); } catch(e) {}
    renderRecentFiles();
    showToast('Removed from history', 'info');
}

function renderRecentFiles() {
    if (state.recentFiles.length === 0) {
        dom.sidebarList.innerHTML = '<p class="sidebar-empty">No recent files yet</p>';
        return;
    }

    dom.sidebarList.innerHTML = state.recentFiles.map(f => {
        const ext = getFileExtension(f.name);
        const iconClass = getIconClass(f.type);
        const dateStr = formatDate(f.date);
        const escapedName = f.name.replace(/'/g, "\\'").replace(/"/g, '&quot;');

        return `
            <div class="recent-file-item" title="Click to open ${f.name}" onclick="openRecentFile('${escapedName}')">
                <div class="recent-file-icon ${iconClass}">${ext.toUpperCase()}</div>
                <div class="recent-file-details">
                    <div class="recent-file-name">${f.name}</div>
                    <div class="recent-file-date">${dateStr} • ${formatFileSize(f.size)}</div>
                </div>
                <button class="btn-remove-recent" onclick="removeRecentFile('${escapedName}', event)" title="Remove from history">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
            </div>
        `;
    }).join('');
}

function getIconClass(type) {
    const map = {
        pdf: 'pdf', docx: 'docx', text: 'txt', markdown: 'md',
        html: 'other', xml: 'other', json: 'other',
        image: 'img', table: 'xlsx',
    };
    return map[type] || 'other';
}

function formatDate(isoStr) {
    const d = new Date(isoStr);
    const now = new Date();
    const diff = now - d;

    if (diff < 60000) return 'Just now';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    if (diff < 604800000) return Math.floor(diff / 86400000) + 'd ago';

    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// ========== Sidebar ==========
function openSidebar() {
    renderRecentFiles();
    dom.sidebar.classList.add('active');
    dom.sidebarOverlay.classList.add('active');
}

function closeSidebar() {
    dom.sidebar.classList.remove('active');
    dom.sidebarOverlay.classList.remove('active');
}

// ========== Event Listeners ==========
function initEventListeners() {
    // App-level Pinch-to-Zoom Gesture
    let pinchInitialDist = 0;
    let pinchInitialZoom = 1;
    let isPinching = false;
    let pinchRAF = null;

    // Desktop Trackpad Auto-Pinch Handling
    let trackpadDebounce = null;
    let trackpadBaseZoom = 1;
    let isTrackpadPinching = false;

    dom.viewerContainer.addEventListener('wheel', (e) => {
        if (e.ctrlKey && state.currentFileType === 'pdf') {
            e.preventDefault(); // Stop native browser UI scaling
            
            if (!isTrackpadPinching) {
                isTrackpadPinching = true;
                trackpadBaseZoom = state.zoomLevel;
            }
            
            // Calculate direction of trackpad pinch
            const zoomChange = e.deltaY < 0 ? 0.02 : -0.02;
            state.zoomLevel += zoomChange;
            state.zoomLevel = Math.max(0.1, Math.min(state.zoomLevel, 5.0));
            dom.zoomLevel.textContent = Math.round(state.zoomLevel * 100) + '%';
            
            // Fast optical scaling for immediate responsiveness
            const target = state.viewMode === 'page' ? dom.pdfViewer : dom.pdfScrollViewer;
            const scaleDelta = state.zoomLevel / trackpadBaseZoom;
            
            target.style.transform = `scale(${scaleDelta}) translateZ(0)`;
            target.style.transformOrigin = state.viewMode === 'page' ? 'center center' : 'top left';
            target.style.willChange = 'transform';
            
            // Wait for pinch to cleanly conclude then redraw HD canvases
            clearTimeout(trackpadDebounce);
            trackpadDebounce = setTimeout(() => {
                isTrackpadPinching = false;
                if (state.viewMode === 'page') {
                    target.style.transform = 'none';
                    target.style.willChange = 'auto';
                    renderPDFPage(state.currentPage);
                } else {
                    seamlessZoomUpdate(target);
                }
            }, 250);
        }
    }, { passive: false });

    dom.viewerContainer.addEventListener('touchstart', (e) => {
        if (e.touches.length === 2 && state.currentFileType === 'pdf') {
            isPinching = true;
            const t1 = e.touches[0];
            const t2 = e.touches[1];
            pinchInitialDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
            pinchInitialZoom = state.zoomLevel;

            const cX = (t1.clientX + t2.clientX) / 2;
            const cY = (t1.clientY + t2.clientY) / 2;
            
            const target = state.viewMode === 'page' ? dom.pdfViewer : dom.pdfScrollViewer;
            const rect = target.getBoundingClientRect();
            target.style.transformOrigin = `${cX - rect.left}px ${cY - rect.top}px`;
        }
    }, { passive: false });

    dom.viewerContainer.addEventListener('touchmove', (e) => {
        if (isPinching && e.touches.length === 2) {
            e.preventDefault(); // Stop native browser scroll
            
            if (pinchRAF) cancelAnimationFrame(pinchRAF);
            
            pinchRAF = requestAnimationFrame(() => {
                const t1 = e.touches[0];
                const t2 = e.touches[1];
                const currentDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
                const scaleDelta = currentDist / pinchInitialDist;
                
                // Hardware accelerated 3D transform identically to Google Drive physics
                const transformStr = `scale(${scaleDelta}) translateZ(0)`;
                
                if (state.viewMode === 'page') {
                    dom.pdfViewer.style.transform = transformStr;
                    dom.pdfViewer.style.willChange = 'transform';
                } else {
                    dom.pdfScrollViewer.style.transform = transformStr;
                    dom.pdfScrollViewer.style.willChange = 'transform';
                }
            });
        }
    }, { passive: false });

    dom.viewerContainer.addEventListener('touchend', (e) => {
        if (isPinching && e.touches.length < 2) {
            isPinching = false;
            if (pinchRAF) cancelAnimationFrame(pinchRAF);
            
            let currentScaleDelta = 1;
            const target = state.viewMode === 'page' ? dom.pdfViewer : dom.pdfScrollViewer;
            const currentTransform = target.style.transform || '';
            
            const match = currentTransform.match(/scale\(([^)]+)\)/);
            if (match && match[1]) currentScaleDelta = parseFloat(match[1]);
            
            if (currentScaleDelta !== 1) {
                let newZoom = pinchInitialZoom * currentScaleDelta;
                newZoom = Math.max(0.1, Math.min(newZoom, 5.0));

                if (Math.abs(newZoom - pinchInitialZoom) > 0.02) {
                    state.zoomLevel = newZoom; // Keep EXACT continuous pixel zoom for smooth release
                    
                    // Delay the heavy CPU redraw so the UI instantly updates without a stutter freeze
                    setTimeout(() => {
                        updateZoomUI(target);
                    }, 10);
                } else {
                    target.style.transform = 'none';
                    target.style.willChange = 'auto';
                }
            } else {
                target.style.transform = 'none';
                target.style.willChange = 'auto';
            }
        }
    });

    // Drop zone
    const dropZone = dom.dropZone;
    const dropInner = dropZone.querySelector('.drop-zone-inner');

    dropInner.addEventListener('click', () => dom.fileInput.click());

    dom.fileInput.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            processFile(e.target.files[0]);
        }
    });

    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('drag-over');
    });

    dropZone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        dropZone.classList.remove('drag-over');
    });

    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.classList.remove('drag-over');
        if (e.dataTransfer.files.length > 0) {
            processFile(e.dataTransfer.files[0]);
        }
    });

    // Navigation
    $('#btn-back').addEventListener('click', showUpload);
    $('#btn-home').addEventListener('click', showUpload);
    $('#logo').addEventListener('click', showUpload);

    // Sidebar
    $('#btn-history').addEventListener('click', openSidebar);
    $('#btn-close-sidebar').addEventListener('click', closeSidebar);
    dom.sidebarOverlay.addEventListener('click', closeSidebar);
    $('#btn-clear-history').addEventListener('click', async () => {
        state.recentFiles = [];
        localStorage.removeItem('openleaf_recent');
        try { await FileDB.clearAll(); } catch(e) {}
        renderRecentFiles();
        showToast('History cleared', 'info');
    });

    // PDF controls
    $('#btn-prev-page').addEventListener('click', () => {
        if (state.currentPage > 1) {
            renderPDFPage(state.currentPage - 1);
        }
    });

    $('#btn-next-page').addEventListener('click', () => {
        if (state.currentPage < state.totalPages) {
            renderPDFPage(state.currentPage + 1);
        }
    });

    dom.pageInput.addEventListener('change', () => {
        const page = parseInt(dom.pageInput.value);
        if (page >= 1 && page <= state.totalPages) {
            renderPDFPage(page);
        } else {
            dom.pageInput.value = state.currentPage;
        }
    });

    dom.pageInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            dom.pageInput.blur();
        }
    });

    // View mode toggle
    $('#btn-page-mode').addEventListener('click', () => switchViewMode('page'));
    $('#btn-scroll-mode').addEventListener('click', () => switchViewMode('scroll'));

    // Scroll position tracking for page indicator
    dom.viewerContainer.addEventListener('scroll', () => {
        if (state.viewMode !== 'scroll' || state.currentFileType !== 'pdf') return;

        const pages = dom.pdfScrollViewer.querySelectorAll('.pdf-scroll-page');
        if (pages.length === 0) return;

        const containerRect = dom.viewerContainer.getBoundingClientRect();
        const containerMid = containerRect.top + containerRect.height / 3;

        let currentPage = 1;
        for (const page of pages) {
            const pageRect = page.getBoundingClientRect();
            if (pageRect.top <= containerMid && pageRect.bottom > containerRect.top) {
                currentPage = parseInt(page.dataset.pageNum);
            }
        }

        state.currentPage = currentPage;
        dom.scrollCurrentPage.textContent = currentPage;
    });

    // Zoom controls
    $('#btn-zoom-in').addEventListener('click', async () => {
        if (state.zoomLevel < 3.0) {
            state.zoomLevel = Math.min(3.0, state.zoomLevel + 0.10);
            updateZoomUI();
        }
    });

    $('#btn-zoom-out').addEventListener('click', async () => {
        if (state.zoomLevel > 0.10) {
            state.zoomLevel = Math.max(0.10, state.zoomLevel - 0.10);
            updateZoomUI();
        }
    });

    // Premium Immersive Full-Screen Tap (Google Drive UX)
    dom.viewerContainer.addEventListener('click', (e) => {
        // Prevent toggle if clicking on interactive buttons or text-layers
        if (e.target.closest('.textLayer') || e.target.closest('button')) return;
        
        // Hide/Show toolbars seamlessly
        document.body.classList.toggle('viewer-idle');
    });

    async function updateZoomUI(target = null) {
        dom.zoomLevel.textContent = Math.round(state.zoomLevel * 100) + '%';
        if (state.currentFileType === 'pdf') {
            if (state.viewMode === 'scroll') {
                seamlessZoomUpdate(target);
            } else {
                if (target) {
                    target.style.transform = 'none';
                    target.style.willChange = 'auto';
                }
                renderPDFPage(state.currentPage);
            }
        } else {
            if (target) {
                target.style.transform = 'none';
                target.style.willChange = 'auto';
            }
            applyZoomToContent();
        }
    }

    function seamlessZoomUpdate(target = null) {
        // Prevent scroll position from flying wildly during document resizing
        const container = dom.viewerContainer;
        const scrollProportion = container.scrollTop / container.scrollHeight;

        // Fast CSS resize of all pages synchronously without promises to prevent visual bouncing!
        const cssScale = state.zoomLevel * 1.5;

        const wrappers = dom.pdfScrollViewer.querySelectorAll('.pdf-scroll-page');
        wrappers.forEach(wrapper => {
            const baseW = parseFloat(wrapper.dataset.baseWidth);
            const baseH = parseFloat(wrapper.dataset.baseHeight);
            if (!baseW || !baseH) return;

            const newWidth = baseW * cssScale;
            const newHeight = baseH * cssScale;
            
            wrapper.style.width = newWidth + 'px';
            wrapper.style.height = newHeight + 'px';

            const canvases = wrapper.querySelectorAll('canvas');
            canvases.forEach(canvas => {
                // Instantly scale all existing or rendering pictures mathematically like an image
                canvas.style.width = newWidth + 'px';
                canvas.style.height = newHeight + 'px';
            });
            
            // Trigger IntersectionObserver to rebuild HD canvas asynchronously
            if (canvases.length > 0) {
                wrapper.dataset.rendered = 'false';
                if (state.scrollObserver) {
                    state.scrollObserver.unobserve(wrapper);
                    state.scrollObserver.observe(wrapper);
                }
            }

            const textLayers = wrapper.querySelectorAll('.textLayer');
            textLayers.forEach(textLayer => {
                textLayer.style.width = newWidth + 'px';
                textLayer.style.height = newHeight + 'px';
                textLayer.style.setProperty('--scale-factor', cssScale);
            });
        });

        if (target) {
            target.style.transform = 'none';
            target.style.willChange = 'auto';
        }

        // Lock scroll frame
        container.scrollTop = container.scrollHeight * scrollProportion;
    }

    function applyZoomToContent() {
        if (state.currentFileType === 'image') {
            const img = dom.imageContent ? dom.imageContent.querySelector('img') : dom.imageDisplay.querySelector('img');
            if (img) img.style.transform = `scale(${state.zoomLevel})`;
        } else {
            // Apply scale via fontSize for responsive reflowing of text documents
            const textContainers = [dom.textContent, dom.docReader, document.getElementById('docx-content'), dom.tableContent];
            textContainers.forEach(el => {
                if (el) el.style.fontSize = `${state.zoomLevel}em`;
            });
        }
    }

    // Convert to PDF
    $('#btn-convert-pdf').addEventListener('click', convertToPDF);

    // ===== SEARCH =====
    $('#btn-search-toggle').addEventListener('click', toggleSearch);
    $('#btn-search-close').addEventListener('click', closeSearch);
    $('#btn-search-prev').addEventListener('click', () => navigateSearchMatch(-1));
    $('#btn-search-next').addEventListener('click', () => navigateSearchMatch(1));

    dom.searchInput.addEventListener('input', debounce(() => {
        performSearch(dom.searchInput.value);
    }, 250));

    dom.searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            navigateSearchMatch(e.shiftKey ? -1 : 1);
        }
        if (e.key === 'Escape') {
            closeSearch();
        }
    });

    // ===== HIGHLIGHT =====
    $('#btn-highlight-toggle').addEventListener('click', toggleHighlightMode);

    // Highlight color buttons
    $$('.highlight-color').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const color = btn.dataset.color;
            applyHighlight(color);
            dom.highlightPopup.style.display = 'none';
        });
    });

    // Text selection handler for highlight popup
    document.addEventListener('mouseup', handleTextSelection);
    document.addEventListener('mousedown', (e) => {
        if (!dom.highlightPopup.contains(e.target)) {
            dom.highlightPopup.style.display = 'none';
        }
    });

    // ===== PRINT =====
    $('#btn-print').addEventListener('click', printDocument);

    // ===== PASSWORD MODAL =====
    $('#btn-password-submit').addEventListener('click', submitPassword);
    $('#btn-password-cancel').addEventListener('click', cancelPassword);
    dom.passwordInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitPassword();
        if (e.key === 'Escape') cancelPassword();
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
        // Ctrl+F for search
        if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
            if (dom.viewerSection.style.display !== 'none') {
                e.preventDefault();
                toggleSearch();
            }
        }

        // Ctrl+P for print
        if ((e.ctrlKey || e.metaKey) && e.key === 'p') {
            if (dom.viewerSection.style.display !== 'none') {
                e.preventDefault();
                printDocument();
            }
        }

        // Escape to close search
        if (e.key === 'Escape') {
            if (dom.searchBar.style.display !== 'none') {
                closeSearch();
            }
        }

        // PDF navigation
        if (state.currentFileType !== 'pdf') return;
        if (document.activeElement === dom.pageInput || document.activeElement === dom.searchInput) return;

        if (state.viewMode === 'page') {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (state.currentPage > 1) renderPDFPage(state.currentPage - 1);
            }
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                e.preventDefault();
                if (state.currentPage < state.totalPages) renderPDFPage(state.currentPage + 1);
            }
        }
        if (e.key === '+' || e.key === '=') {
            e.preventDefault();
            $('#btn-zoom-in').click();
        }
        if (e.key === '-') {
            e.preventDefault();
            $('#btn-zoom-out').click();
        }
    });

    // Prevent default drag on body
    document.body.addEventListener('dragover', (e) => e.preventDefault());
    document.body.addEventListener('drop', (e) => {
        e.preventDefault();
        // Handle drop on body when in upload view
        if (dom.uploadSection.style.display !== 'none') {
            if (e.dataTransfer.files.length > 0) {
                processFile(e.dataTransfer.files[0]);
            }
        }
    });

    // Modals (Shortcuts, About, Privacy)
    const setupModal = (modalId, btnOpenId, btnCloseId) => {
        const modal = $(modalId);
        if (!modal) return;
        
        // Open button
        if (btnOpenId) {
            const btnOpen = $(btnOpenId);
            if (btnOpen) {
                btnOpen.addEventListener('click', (e) => {
                    e.preventDefault();
                    modal.style.display = 'flex';
                });
            }
        }
        
        // Close button
        if (btnCloseId) {
            const btnClose = $(btnCloseId);
            if (btnClose) {
                btnClose.addEventListener('click', (e) => {
                    e.preventDefault();
                    modal.style.display = 'none';
                });
            }
        }
        
        // Overlay click
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                modal.style.display = 'none';
            }
        });
    };

    // Main shortcut button
    const btnShortcuts = $('#btn-shortcuts');
    if (btnShortcuts) {
        btnShortcuts.addEventListener('click', () => {
            $('#shortcuts-modal').style.display = 'flex';
        });
    }

    setupModal('#shortcuts-modal', '#link-shortcuts-footer', '#btn-close-shortcuts');
    setupModal('#about-modal', '#link-about', '#btn-close-about');
    setupModal('#privacy-modal', '#link-privacy', '#btn-close-privacy');
}

// ========== SEARCH FUNCTIONALITY ==========
function debounce(fn, delay) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), delay);
    };
}

function toggleSearch() {
    const isVisible = dom.searchBar.style.display !== 'none';
    if (isVisible) {
        closeSearch();
    } else {
        dom.searchBar.style.display = '';
        dom.searchInput.focus();
        $('#btn-search-toggle').classList.add('active-tool');
    }
}

function closeSearch() {
    dom.searchBar.style.display = 'none';
    dom.searchInput.value = '';
    dom.searchCount.textContent = '';
    $('#btn-search-toggle').classList.remove('active-tool');
    clearSearchHighlights();
}

function performSearch(query) {
    clearSearchHighlights();

    if (!query || query.length < 1) {
        dom.searchCount.textContent = '';
        state.searchMatches = [];
        state.searchCurrentIndex = -1;
        return;
    }

    if (state.currentFileType === 'pdf') {
        performPDFSearch(query);
    } else {
        performDOMSearch(query);
    }
}

function performDOMSearch(query) {
    const content = dom.textContent;
    if (!content) return;

    // Save original HTML for restoration
    if (!state.searchOriginalHTML) {
        state.searchOriginalHTML = content.innerHTML;
    } else {
        content.innerHTML = state.searchOriginalHTML;
    }

    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, null, false);
    const textNodes = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode);

    const lowerQuery = query.toLowerCase();
    state.searchMatches = [];

    textNodes.forEach(node => {
        const text = node.textContent;
        const lowerText = text.toLowerCase();
        let idx = lowerText.indexOf(lowerQuery);
        if (idx === -1) return;

        const fragment = document.createDocumentFragment();
        let lastIdx = 0;

        while (idx !== -1) {
            // Text before match
            if (idx > lastIdx) {
                fragment.appendChild(document.createTextNode(text.slice(lastIdx, idx)));
            }

            // The match
            const mark = document.createElement('mark');
            mark.className = 'search-highlight';
            mark.textContent = text.slice(idx, idx + query.length);
            fragment.appendChild(mark);
            state.searchMatches.push(mark);

            lastIdx = idx + query.length;
            idx = lowerText.indexOf(lowerQuery, lastIdx);
        }

        // Remaining text
        if (lastIdx < text.length) {
            fragment.appendChild(document.createTextNode(text.slice(lastIdx)));
        }

        node.parentNode.replaceChild(fragment, node);
    });

    const count = state.searchMatches.length;
    dom.searchCount.textContent = count > 0 ? `${count} found` : 'No results';
    state.searchCurrentIndex = count > 0 ? 0 : -1;

    if (count > 0) {
        highlightCurrentMatch();
    }
}

async function performPDFSearch(query) {
    if (!state.pdfDoc) return;

    // Extract text from all pages if not cached
    if (state.pdfTextContent.length === 0) {
        for (let i = 1; i <= state.totalPages; i++) {
            const page = await state.pdfDoc.getPage(i);
            const textContent = await page.getTextContent();
            const text = textContent.items.map(item => item.str).join(' ');
            state.pdfTextContent.push({ pageNum: i, text });
        }
    }

    // Find matches
    const lowerQuery = query.toLowerCase();
    state.searchMatches = [];

    state.pdfTextContent.forEach(({ pageNum, text }) => {
        const lowerText = text.toLowerCase();
        let idx = lowerText.indexOf(lowerQuery);
        while (idx !== -1) {
            state.searchMatches.push({ pageNum, index: idx });
            idx = lowerText.indexOf(lowerQuery, idx + 1);
        }
    });

    const count = state.searchMatches.length;
    dom.searchCount.textContent = count > 0 ? `${count} found` : 'No results';
    state.searchCurrentIndex = count > 0 ? 0 : -1;

    if (count > 0) {
        highlightCurrentMatch();
    }
}

function navigateSearchMatch(direction) {
    if (state.searchMatches.length === 0) return;

    state.searchCurrentIndex += direction;
    if (state.searchCurrentIndex >= state.searchMatches.length) state.searchCurrentIndex = 0;
    if (state.searchCurrentIndex < 0) state.searchCurrentIndex = state.searchMatches.length - 1;

    highlightCurrentMatch();
}

function highlightCurrentMatch() {
    if (state.searchCurrentIndex < 0) return;

    dom.searchCount.textContent = `${state.searchCurrentIndex + 1} / ${state.searchMatches.length}`;

    if (state.currentFileType === 'pdf') {
        const match = state.searchMatches[state.searchCurrentIndex];
        if (match && state.viewMode === 'page') {
            if (match.pageNum !== state.currentPage) {
                // Different page — re-render (which also draws highlights)
                renderPDFPage(match.pageNum);
                showToast(`Match on page ${match.pageNum}`, 'info');
            } else {
                // Same page — just update the highlight overlay, no canvas re-render
                updatePDFSearchHighlights(match.pageNum);
            }
        } else if (match && state.viewMode === 'scroll') {
            const pageEl = dom.pdfScrollViewer.querySelector(`[data-page-num="${match.pageNum}"]`);
            if (pageEl) {
                pageEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }
    } else {
        // DOM-based: highlight current match
        $$('.search-highlight.current').forEach(el => el.classList.remove('current'));
        const mark = state.searchMatches[state.searchCurrentIndex];
        if (mark) {
            mark.classList.add('current');
            mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }
}

// Lightweight: only update the highlight overlay, skip canvas re-render
async function updatePDFSearchHighlights(pageNum) {
    if (!state.pdfDoc) return;
    const page = await state.pdfDoc.getPage(pageNum);
    const cssScale = state.zoomLevel * 1.5;
    const viewport = page.getViewport({ scale: cssScale });

    if (state.viewMode === 'page') {
        highlightPDFPage(page, viewport, dom.pdfHighlightLayer, pageNum);
    } else {
        // In scroll mode, find the specific page's highlight layer
        const pageEl = dom.pdfScrollViewer.querySelector(`[data-page-num="${pageNum}"]`);
        if (pageEl) {
            const layer = pageEl.querySelector('.pdf-highlight-layer');
            if (layer) highlightPDFPage(page, viewport, layer, pageNum);
        }
    }
}

function clearSearchHighlights() {
    if (state.currentFileType !== 'pdf' && state.searchOriginalHTML) {
        dom.textContent.innerHTML = state.searchOriginalHTML;
        state.searchOriginalHTML = '';
    }
    // Clear PDF highlight layers
    if (dom.pdfHighlightLayer) dom.pdfHighlightLayer.innerHTML = '';
    dom.pdfScrollViewer.querySelectorAll('.pdf-highlight-layer').forEach(l => l.innerHTML = '');

    state.searchMatches = [];
    state.searchCurrentIndex = -1;
}

// ========== HIGHLIGHT / ANNOTATION ==========
function toggleHighlightMode() {
    state.highlightMode = !state.highlightMode;
    const btn = $('#btn-highlight-toggle');
    btn.classList.toggle('active-tool', state.highlightMode);

    if (state.highlightMode) {
        showToast('Highlight mode ON — select text to highlight', 'info');
    }
}

function handleTextSelection(e) {
    // Only show popup for text-based viewers when highlight mode is on
    if (!state.highlightMode) return;
    if (state.currentFileType === 'pdf' || state.currentFileType === 'image') return;

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);

    // Check if selection is within text-content
    const textContent = dom.textContent;
    if (!textContent.contains(range.commonAncestorContainer)) return;

    // Position the popup near the selection
    const rect = range.getBoundingClientRect();
    const popup = dom.highlightPopup;

    popup.style.display = 'flex';
    popup.style.left = Math.min(rect.left + rect.width / 2 - 80, window.innerWidth - 180) + 'px';
    popup.style.top = (rect.top - 44) + 'px';

    // If popup goes above viewport, show below
    if (rect.top - 44 < 0) {
        popup.style.top = (rect.bottom + 8) + 'px';
    }
}

function applyHighlight(color) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);

    if (color === 'remove') {
        // Remove highlight: unwrap any mark elements in range
        const marks = dom.textContent.querySelectorAll('mark.user-highlight');
        marks.forEach(mark => {
            if (selection.containsNode(mark, true)) {
                const parent = mark.parentNode;
                while (mark.firstChild) {
                    parent.insertBefore(mark.firstChild, mark);
                }
                parent.removeChild(mark);
                parent.normalize();
            }
        });
    } else {
        // Apply highlight
        try {
            const mark = document.createElement('mark');
            mark.className = 'user-highlight';
            mark.style.backgroundColor = color;
            range.surroundContents(mark);
        } catch (e) {
            // surroundContents fails on partial selections across elements
            // Use extractContents as fallback
            try {
                const mark = document.createElement('mark');
                mark.className = 'user-highlight';
                mark.style.backgroundColor = color;
                mark.appendChild(range.extractContents());
                range.insertNode(mark);
            } catch (e2) {
                showToast('Cannot highlight across different elements', 'error');
            }
        }
    }

    // Clear search original HTML since DOM changed
    state.searchOriginalHTML = '';
    selection.removeAllRanges();
}

// ========== PRINT ==========
async function printDocument() {
    const printContainer = dom.printContainer;
    printContainer.innerHTML = '';

    showToast('Preparing to print...', 'info');

    try {
        if (state.currentFileType === 'pdf') {
            // Render all PDF pages into canvases for printing
            for (let i = 1; i <= state.totalPages; i++) {
                const page = await state.pdfDoc.getPage(i);
                const viewport = page.getViewport({ scale: 2 });

                const canvas = document.createElement('canvas');
                canvas.width = viewport.width;
                canvas.height = viewport.height;
                const ctx = canvas.getContext('2d');

                await page.render({
                    canvasContext: ctx,
                    viewport: viewport,
                }).promise;

                printContainer.appendChild(canvas);
            }
        } else if (state.currentFileType === 'image') {
            const img = document.createElement('img');
            img.src = dom.imageDisplay.src;
            printContainer.appendChild(img);
        } else if (state.currentFileType === 'table') {
            const wrapper = document.createElement('div');
            wrapper.className = 'print-text-content';
            wrapper.innerHTML = dom.tableContent.innerHTML;
            printContainer.appendChild(wrapper);
        } else {
            // Text-based content
            const wrapper = document.createElement('div');
            wrapper.className = 'print-text-content';
            wrapper.innerHTML = dom.textContent.innerHTML;
            printContainer.appendChild(wrapper);
        }

        // Trigger print
        setTimeout(() => {
            window.print();
            // Clean up after print dialog closes
            setTimeout(() => {
                printContainer.innerHTML = '';
            }, 1000);
        }, 300);
    } catch (err) {
        console.error('Print error:', err);
        showToast('Failed to prepare print', 'error');
    }
}

// ========== PASSWORD MODAL ==========
function showPasswordModal(isRetry = false) {
    return new Promise((resolve) => {
        state.passwordResolve = resolve;
        dom.passwordInput.value = '';
        dom.passwordError.style.display = isRetry ? '' : 'none';
        dom.passwordModal.style.display = '';
        showLoading(false);

        setTimeout(() => dom.passwordInput.focus(), 100);
    });
}

function submitPassword() {
    const password = dom.passwordInput.value;
    dom.passwordModal.style.display = 'none';
    if (state.passwordResolve) {
        state.passwordResolve(password);
        state.passwordResolve = null;
    }
}

function cancelPassword() {
    dom.passwordModal.style.display = 'none';
    if (state.passwordResolve) {
        state.passwordResolve(null);
        state.passwordResolve = null;
    }
}

// ========== IMMERSIVE READING MODE ==========
function initIdleTimer() {
    let idleTimeout;
    const idleDelay = 3500; // 3.5 seconds

    const resetIdleTimer = () => {
        document.body.classList.remove('viewer-idle');
        clearTimeout(idleTimeout);
        
        // Only engage idle mode if viewer is active and search is not open
        if (dom.viewerSection.style.display !== 'none' && dom.searchBar.style.display === 'none') {
            idleTimeout = setTimeout(() => {
                document.body.classList.add('viewer-idle');
            }, idleDelay);
        }
    };

    // Listeners to wake up the UI
    ['mousemove', 'mousedown', 'touchstart', 'scroll', 'keydown', 'wheel'].forEach(evt => {
        window.addEventListener(evt, resetIdleTimer, { passive: true });
    });
}

// ========== SERVICE WORKER & OFFLINE SUPPORT ==========
async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;

    try {
        const registration = await navigator.serviceWorker.register('/service-worker.js');
        console.log('Service Worker registered:', registration.scope);

        // Listen for new versions waiting to activate
        registration.addEventListener('updatefound', () => {
            const newWorker = registration.installing;
            if (!newWorker) return;

            newWorker.addEventListener('statechange', () => {
                if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                    // A new version is ready — show update prompt
                    showUpdateToast(newWorker);
                }
            });
        });

        // Listen for messages from the service worker
        navigator.serviceWorker.addEventListener('message', (event) => {
            if (event.data && event.data.type === 'SW_UPDATED') {
                showToast('App updated! Refreshing...', 'success');
                setTimeout(() => window.location.reload(), 1500);
            }
        });

        // Check for updates every 30 minutes
        setInterval(() => registration.update(), 30 * 60 * 1000);

    } catch (err) {
        console.warn('Service Worker registration failed:', err);
    }
}

function showUpdateToast(worker) {
    const toast = document.createElement('div');
    toast.className = 'toast toast-info';
    toast.innerHTML = `
        <span>🆕 A new version is available!</span>
        <button id="btn-sw-update" style="
            margin-left: 12px;
            padding: 4px 14px;
            border-radius: 6px;
            border: none;
            background: var(--accent-purple);
            color: white;
            font-weight: 600;
            cursor: pointer;
            font-size: 0.85em;
        ">Update</button>
    `;
    dom.toastContainer.appendChild(toast);

    toast.querySelector('#btn-sw-update').addEventListener('click', () => {
        worker.postMessage('SKIP_WAITING');
        toast.remove();
    });

    // Auto-dismiss after 15 seconds
    setTimeout(() => {
        if (toast.parentNode) {
            toast.classList.add('toast-out');
            toast.addEventListener('animationend', () => toast.remove());
        }
    }, 15000);
}

// ========== OFFLINE / ONLINE STATUS ==========
function initConnectivityListeners() {
    let offlineBanner = null;

    window.addEventListener('offline', () => {
        showToast('You are offline — OpenLeaf still works!', 'info');
        
        // Show persistent offline indicator
        if (!offlineBanner) {
            offlineBanner = document.createElement('div');
            offlineBanner.id = 'offline-banner';
            offlineBanner.innerHTML = '⚡ Offline Mode';
            document.body.appendChild(offlineBanner);
        }
    });

    window.addEventListener('online', () => {
        showToast('Back online!', 'success');
        
        // Remove offline indicator
        if (offlineBanner) {
            offlineBanner.remove();
            offlineBanner = null;
        }
    });

    // Show banner on load if already offline
    if (!navigator.onLine) {
        offlineBanner = document.createElement('div');
        offlineBanner.id = 'offline-banner';
        offlineBanner.innerHTML = '⚡ Offline Mode';
        document.body.appendChild(offlineBanner);
    }
}

// ========== RECENT FILES DASHBOARD ==========
async function addToRecent(name, type, size, file) {
    let mimeType = file.type;
    if (!mimeType) {
        if (type === 'pdf') mimeType = 'application/pdf';
        else if (type === 'docx') mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        else if (type === 'image') mimeType = 'image/png';
        else mimeType = 'text/plain';
    }

    try {
        // Attempt Primary Fast Storage System
        await FileDB.saveFile(name, file, mimeType);
    } catch (e) {
        console.warn('Primary DB Blocked (Tracking Prevention). Activating Deep LocalStorage Fallback...', e);
        
        // Browsers like Edge/Brave actively block IndexedDB if shields are strictly raised.
        // We bypass this entirely by heavily compressing the file into Base64 DOM String storage.
        try {
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = () => {
                const b64Data = reader.result; // data:application/pdf;base64,JVBERi0...
                
                let fallbackCache = [];
                try { fallbackCache = JSON.parse(localStorage.getItem('openleaf_fallback_db')) || []; } catch(err){}
                
                // Overwrite if exists, otherwise add to front
                fallbackCache = fallbackCache.filter(f => f.name !== name);
                fallbackCache.unshift({ name, mimeType: mimeType || 'application/pdf', data: b64Data });
                
                // Hard 5MB LocalStorage Limit Cap (keep math safe)
                if (fallbackCache.length > 3) fallbackCache.pop();
                
                localStorage.setItem('openleaf_fallback_db', JSON.stringify(fallbackCache));
            };
        } catch (fallbackError) {
            console.warn('File too large for emergency buffer allocation.');
        }
    }
    
    // Always render UI afterward to update arrays
    setTimeout(renderRecentFiles, 500);
}

async function renderRecentFiles() {
    try {
        let files = [];
        
        // 1. Try Primary IndexedDB
        try { files = await FileDB.getAllFiles(); } catch (e) {
            console.warn('IndexedDB blocked by browser shields. Accessing local fallback...');
        }
        
        // 2. Aggregate Base64 Fallback Cache (for heavily restricted browsers)
        try {
            const fallbackCache = JSON.parse(localStorage.getItem('openleaf_fallback_db')) || [];
            files = [...files, ...fallbackCache];
        } catch (e) {}

        const container = document.getElementById('recent-files-container');
        const grid = document.getElementById('recent-files-grid');
        
        // Deduplicate by name
        files = files.filter((v, i, a) => a.findIndex(t => (t.name === v.name)) === i);
        
        // Make available globally for sidebar handlers
        state._lastRecoveredFiles = files;
        
        // Populate "Resume Reading" (Home Page Grid) - Limited to 4
        const homepageFiles = [...files].reverse().slice(0, 4);

        if (homepageFiles.length === 0) {
            container.style.display = 'none';
        } else {
            container.style.display = 'block';
            grid.innerHTML = '';
            
            homepageFiles.forEach(fileRecord => {
                const card = document.createElement('div');
                card.className = 'recent-file-card';
                // Re-hydrate dynamically: handle raw native File objects, old ArrayBuffers, and Deep Base64 strings
                let fileObj = fileRecord.data;
                if (typeof fileObj === 'string' && fileObj.startsWith('data:')) {
                    const arr = fileObj.split(',');
                    const mime = arr[0].match(/:(.*?);/)[1];
                    const bstr = atob(arr[1]);
                    let n = bstr.length;
                    const u8arr = new Uint8Array(n);
                    while(n--){ u8arr[n] = bstr.charCodeAt(n); }
                    const blob = new Blob([u8arr], { type: mime });
                    fileObj = new File([blob], fileRecord.name, { type: mime });
                } else if (!(fileObj instanceof File) && !(fileObj instanceof Blob)) {
                    const blob = new Blob([fileRecord.data], { type: fileRecord.mimeType });
                    fileObj = new File([blob], fileRecord.name, { type: fileRecord.mimeType });
                }
                const fileType = getFileType(fileObj);

                card.innerHTML = `
                    <div class="rf-icon">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                            <polyline points="14 2 14 8 20 8"></polyline>
                            <line x1="16" y1="13" x2="8" y2="13"></line>
                            <line x1="16" y1="17" x2="8" y2="17"></line>
                            <polyline points="10 9 9 9 8 9"></polyline>
                        </svg>
                    </div>
                    <div class="rf-info">
                        <span class="rf-name">${fileRecord.name}</span>
                        <span class="rf-meta">${getTypeLabel(fileType)}</span>
                    </div>
                `;

                card.addEventListener('click', () => {
                    dom.fileInput.value = '';
                    processFile(fileObj);
                });

                grid.appendChild(card);
            });
        }
        
        // Also populate the global Sidebar History List (All files)
        const sidebarList = document.getElementById('sidebar-list');
        if (sidebarList) {
            sidebarList.innerHTML = '';
            if (files.length === 0) {
                sidebarList.innerHTML = '<p class="sidebar-empty">No recent files yet</p>';
            } else {
                [...files].reverse().forEach(fileRecord => {
                    const sbCard = document.createElement('div');
                    sbCard.className = 'sidebar-item';
                    sbCard.style.cssText = 'padding: 12px; margin-bottom: 8px; background: var(--bg-card); border-radius: 8px; cursor: pointer; display: flex; gap: 12px; align-items: center; border: 1px solid var(--border-subtle);';
                    
                    let fileObj = fileRecord.data;
                    if (typeof fileObj === 'string' && fileObj.startsWith('data:')) {
                        const arr = fileObj.split(',');
                        const mime = arr[0].match(/:(.*?);/)[1];
                        const bstr = atob(arr[1]);
                        let n = bstr.length;
                        const u8arr = new Uint8Array(n);
                        while(n--){ u8arr[n] = bstr.charCodeAt(n); }
                        const blob = new Blob([u8arr], { type: mime });
                        fileObj = new File([blob], fileRecord.name, { type: mime });
                    } else if (!(fileObj instanceof File) && !(fileObj instanceof Blob)) {
                        const blob = new Blob([fileRecord.data], { type: fileRecord.mimeType });
                        fileObj = new File([blob], fileRecord.name, { type: fileRecord.mimeType });
                    }
                    
                    sbCard.innerHTML = `
                         <div style="flex-shrink:0; color:var(--accent-purple); display:flex; align-items:center;">
                             <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                 <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                                 <polyline points="14 2 14 8 20 8"></polyline>
                             </svg>
                         </div>
                         <div style="overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-size:0.9rem;">
                             ${fileRecord.name}
                         </div>
                    `;
                    
                    sbCard.addEventListener('click', () => {
                        dom.fileInput.value = '';
                        closeSidebar();
                        processFile(fileObj);
                    });
                    
                    sidebarList.appendChild(sbCard);
                });
            }
        }
        
    } catch (e) {
        console.warn('Failed to load recent files:', e);
    }
}

// ========== Initialize ==========
function initApp() {
    initEventListeners();
    renderRecentFiles();
    registerServiceWorker();
    initIdleTimer();
    initConnectivityListeners();
    initPWAInstallPrompt();
}

let deferredPrompt;
function initPWAInstallPrompt() {
    window.addEventListener('beforeinstallprompt', (e) => {
        // Prevent default prompt
        e.preventDefault();
        deferredPrompt = e;
        showInstallPromotion();
    });

    window.addEventListener('appinstalled', (evt) => {
        const btn = document.getElementById('pwa-install-btn');
        if (btn) btn.style.display = 'none';
        console.log('PWA installed.', evt);
    });
}

function showInstallPromotion() {
    if (document.getElementById('pwa-install-btn')) return;

    const installBtn = document.createElement('button');
    installBtn.id = 'pwa-install-btn';
    installBtn.innerHTML = '⚡ Install App';
    
    installBtn.style.cssText = `
        background: linear-gradient(135deg, var(--accent-purple), var(--accent-blue));
        color: white;
        border: none;
        padding: 6px 14px;
        border-radius: 8px;
        font-weight: 600;
        font-size: 0.85rem;
        cursor: pointer;
        margin-right: 12px;
        box-shadow: 0 4px 12px rgba(139, 92, 246, 0.3);
        transition: transform 0.2s ease;
    `;
    
    installBtn.onmouseover = () => installBtn.style.transform = 'translateY(-2px)';
    installBtn.onmouseout = () => installBtn.style.transform = 'translateY(0)';

    const nav = document.querySelector('header nav');
    if (nav) nav.insertBefore(installBtn, nav.firstChild);

    installBtn.addEventListener('click', async () => {
        if (!deferredPrompt) {
            showToast('To install manually: Open your browser menu (⋮ or ☰) and select "Install App", "Add to Home Screen", or "Install OpenLeaf".', 'info');
            return;
        }
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        if (outcome === 'accepted') {
            installBtn.style.display = 'none';
        }
        deferredPrompt = null;
    });
}

setTimeout(showInstallPromotion, 800);

document.addEventListener('DOMContentLoaded', initApp);

