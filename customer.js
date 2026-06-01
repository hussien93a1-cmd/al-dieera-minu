(() => {
  const app = document.getElementById("customerApp");
  if (!app) return;

  const K = window.KABAB;
  const services = K.firebaseReady();
  const db = services && services.db;
  let deferredInstallPrompt = null;
  const state = {
    categories: read("kd_cached_categories", []),
    items: read("kd_cached_items", []),
    settings: read("kd_cached_settings", K.settingsSeed),
    cart: read("kd_customer_cart", []),
    customer: { name: "", phone: "", address: "", notes: "", lat: "", lng: "", mapsUrl: "", ...read("kd_customer_data", {}) },
    orderType: localStorage.getItem("kd_order_type") || "takeaway",
    screen: "orderType",
    tableNumber: localStorage.getItem("kd_table_number") || "",
    view: "categories",
    selectedCategory: "",
    selectedItem: null,
    lastOrderId: localStorage.getItem("kd_last_order_id") || "",
    lastOrder: null,
    restaurantInfoOpen: false,
    trackMessage: "",
    message: "",
    firebaseError: "",
    isSending: false,
    popularSales: read("kd_popular_sales", []),
    previousOrder: read("kd_previous_order", null),
    customerOrders: read("kd_customer_order_archive", []),
    customerOrderIds: read("kd_customer_order_ids", []),
    customerOrderUnsubs: [],
    selectedCustomerOrderId: "",
    remoteCategoryCount: 0,
    remoteItemCount: 0,
    route: read("kd_customer_route", null),
    routeLoading: false,
    routeError: "",
    routeTimer: null,
    canInstallApp: false,
    menuOpen: false,
    assistantOpen: false,
    assistantTyping: false,
    assistantMessages: read("kd_assistant_chat", [
      { from: "bot", text: "هلا حبيبي 🌹 آني مساعد كباب الديرة. اسألني عن الأسعار، الأصناف، العروض، الدليفري، الدوام أو العنوان." }
    ]),
    errors: {}
  };
  let assistantSearchCacheKey = "";
  let assistantSearchCache = null;

  const urlParams = new URLSearchParams(window.location.search);
  const qrTable = urlParams.get("table") || urlParams.get("tableNumber") || urlParams.get("t");
  if (qrTable) {
    state.orderType = "dinein";
    state.tableNumber = qrTable;
    state.screen = "menu";
    state.view = "categories";
  }

  function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
  }
  function save() {
    localStorage.setItem("kd_customer_cart", JSON.stringify(state.cart));
    localStorage.setItem("kd_customer_data", JSON.stringify(state.customer));
    if (state.route) localStorage.setItem("kd_customer_route", JSON.stringify(state.route));
    localStorage.setItem("kd_order_type", state.orderType);
    localStorage.setItem("kd_table_number", state.tableNumber);
    localStorage.setItem("kd_assistant_chat", JSON.stringify(state.assistantMessages.slice(-30)));
  }
  function categoryVisibility(category) {
    const saved = category.orderVisibility || {};
    const fallback = {
      dinein: category.id === "weight" ? false : true,
      takeaway: true,
      delivery: true
    };
    return {
      dinein: saved.dinein !== undefined ? saved.dinein !== false : fallback.dinein,
      takeaway: saved.takeaway !== undefined ? saved.takeaway !== false : fallback.takeaway,
      delivery: saved.delivery !== undefined ? saved.delivery !== false : fallback.delivery
    };
  }
  function categoryAllowedForOrder(category, type = state.orderType) {
    return categoryVisibility(category)[type] !== false;
  }
  function categoryById(id) {
    return state.categories.find(category => category.id === id);
  }
  function disallowedCartItems() {
    return state.cart.filter(line => {
      const category = categoryById(line.categoryId);
      return !category || !categoryAllowedForOrder(category);
    });
  }
  function removeDisallowedCartItems() {
    const blocked = new Set(disallowedCartItems().map(line => line.cartId));
    state.cart = state.cart.filter(line => !blocked.has(line.cartId));
    save();
    setMessage("تم حذف الأصناف غير المتاحة لهذا النوع من الطلبات.", "success-notice");
  }
  function activeCategories() {
    return K.sortByOrder(state.categories.filter(c => c.deleted !== true && c.active !== false && c.hidden !== true && categoryAllowedForOrder(c)));
  }
  function activeItems(categoryId) {
    const category = categoryById(categoryId);
    if (!category || !categoryAllowedForOrder(category)) return [];
    return K.sortByOrder(state.items.filter(i => i.deleted !== true && i.categoryId === categoryId && i.visible !== false));
  }
  function hasAvailableOption(item) {
    const options = item.options || [];
    return options.length === 0 || options.some(o => o.available !== false);
  }
  function itemPrice(item) {
    const option = (item.options || []).find(o => o.available !== false) || (item.options || [])[0] || {};
    return Number(option.price || 0);
  }
  function isItemOrderable(item) {
    return item.available !== false && hasAvailableOption(item);
  }
  function cleanIraqiPhone(raw) {
    let value = String(raw || "").trim().replace(/[^\d+]/g, "");
    if (value.startsWith("+")) value = value.slice(1);
    if (value.startsWith("00")) value = value.slice(2);
    if (value.startsWith("964")) return value;
    if (value.startsWith("07")) return `964${value.slice(1)}`;
    return value;
  }
  function isValidIraqiPhone(raw) {
    return /^9647\d{9}$/.test(cleanIraqiPhone(raw));
  }
  function customerField(name, label, type = "text", extra = "") {
    const error = state.errors[name];
    return `<label class="${error ? "field-error" : ""}">${label}<input ${type ? `type="${type}"` : ""} data-customer="${name}" value="${escapeHtml(state.customer[name] || "")}" ${extra}>${error ? `<small class="input-error">${escapeHtml(error)}</small>` : ""}</label>`;
  }
  function customerTextarea(name, label, extra = "") {
    const error = state.errors[name];
    return `<label class="${error ? "field-error" : ""}">${label}<textarea data-customer="${name}" ${extra}>${escapeHtml(state.customer[name] || "")}</textarea>${error ? `<small class="input-error">${escapeHtml(error)}</small>` : ""}</label>`;
  }
  function totals() {
    const subtotal = state.cart.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 1), 0);
    const distance = Number(state.route?.distanceKm || 0);
    let deliveryFee = 0;
    let rawDeliveryFee = 0;
    let roundedDeliveryFee = 0;
    let roundingMethod = state.settings.deliveryRounding || "nearest_250_up";
    if (state.orderType === "delivery") {
      if (state.settings.deliveryRouteEnabled !== false && distance) {
        const fee = K.deliveryFeeBreakdown(distance, state.settings);
        rawDeliveryFee = fee.rawDeliveryFee;
        roundedDeliveryFee = fee.roundedDeliveryFee;
        roundingMethod = fee.roundingMethod;
        deliveryFee = roundedDeliveryFee;
      } else {
        deliveryFee = Number(state.settings.deliveryFee || 0);
        rawDeliveryFee = deliveryFee;
        roundedDeliveryFee = deliveryFee;
      }
    }
    return {
      subtotal,
      deliveryFee,
      rawDeliveryFee,
      roundedDeliveryFee,
      roundingMethod,
      total: subtotal + deliveryFee,
      distance,
      durationMin: Number(state.route?.durationMin || 0)
    };
  }
  function timeToMinutes(value) {
    const [h, m] = String(value || "00:00").split(":").map(Number);
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  }
  function restaurantOpenInfo(now = new Date()) {
    if (state.settings.isOpen === false) return { open: false, minutesToOpen: null };
    const open = timeToMinutes(state.settings.openTime || "00:00");
    const close = timeToMinutes(state.settings.closeTime || "23:59");
    const current = now.getHours() * 60 + now.getMinutes();
    if (open === close) return { open: true, minutesToOpen: 0 };
    const isOpen = close > open ? current >= open && current < close : current >= open || current < close;
    let minutesToOpen = 0;
    if (!isOpen) {
      minutesToOpen = current < open ? open - current : (24 * 60 - current) + open;
    }
    return { open: isOpen, minutesToOpen };
  }
  function formatMinutes(minutes) {
    if (minutes == null) return "";
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return h ? `${h} ساعة${m ? ` و ${m} دقيقة` : ""}` : `${m} دقيقة`;
  }
  function routeKey() {
    return [
      state.settings.restaurantLat,
      state.settings.restaurantLng,
      state.customer.lat,
      state.customer.lng,
      state.settings.mapProvider,
      state.settings.mapApiKey
    ].join("|");
  }
  function validCoords(lat, lng) {
    const a = Number(lat);
    const b = Number(lng);
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180;
  }
  function parseMapsLink(value) {
    const text = String(value || "");
    const atMatch = text.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
    const qMatch = text.match(/[?&](?:q|query|destination)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
    const rawMatch = text.match(/(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
    const match = atMatch || qMatch || rawMatch;
    if (!match) return null;
    return { lat: match[1], lng: match[2] };
  }
  async function requestRoute() {
    if (state.orderType !== "delivery" || state.settings.deliveryRouteEnabled === false) return;
    const start = { lat: Number(state.settings.restaurantLat), lng: Number(state.settings.restaurantLng) };
    const end = { lat: Number(state.customer.lat), lng: Number(state.customer.lng) };
    if (!validCoords(start.lat, start.lng) || !validCoords(end.lat, end.lng)) {
      state.route = null;
      state.routeError = "";
      render();
      return;
    }
    const key = routeKey();
    if (state.route?.key === key) return;
    state.routeLoading = true;
    state.routeError = "";
    render();
    try {
      const route = await fetchRouteDistance(start, end);
      const fee = K.deliveryFeeBreakdown(route.distanceKm, state.settings);
      state.route = { ...route, ...fee, deliveryFee: fee.roundedDeliveryFee, calculatedAtMs: Date.now() };
      state.routeError = "";
      save();
    } catch (error) {
      console.error("Route distance failed", error);
      state.route = null;
      state.routeError = error.message || "تعذر حساب مسافة الطريق.";
    } finally {
      state.routeLoading = false;
      render();
    }
  }
  async function fetchRouteDistance(start, end) {
    const provider = state.settings.mapProvider || "osrm";
    const apiKey = state.settings.mapApiKey || "";
    if (provider === "openrouteservice") {
      if (!apiKey) throw new Error("أضف مفتاح OpenRouteService من لوحة التحكم.");
      const url = `https://api.openrouteservice.org/v2/directions/driving-car?api_key=${encodeURIComponent(apiKey)}&start=${start.lng},${start.lat}&end=${end.lng},${end.lat}`;
      const data = await fetchJson(url);
      const summary = data.features?.[0]?.properties?.summary;
      if (!summary) throw new Error("لم يتم العثور على مسار توصيل.");
      return { provider, distanceKm: summary.distance / 1000, durationMin: Math.round(summary.duration / 60), routeGeometry: data.features?.[0]?.geometry || null };
    }
    if (provider === "mapbox") {
      if (!apiKey) throw new Error("أضف مفتاح Mapbox من لوحة التحكم.");
      const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${start.lng},${start.lat};${end.lng},${end.lat}?geometries=geojson&overview=full&access_token=${encodeURIComponent(apiKey)}`;
      const data = await fetchJson(url);
      const route = data.routes?.[0];
      if (!route) throw new Error("لم يتم العثور على مسار توصيل.");
      return { provider, distanceKm: route.distance / 1000, durationMin: Math.round(route.duration / 60), routeGeometry: route.geometry || null };
    }
    if (provider === "google") {
      if (!apiKey) throw new Error("أضف مفتاح Google Directions API من لوحة التحكم.");
      const url = `https://maps.googleapis.com/maps/api/directions/json?origin=${start.lat},${start.lng}&destination=${end.lat},${end.lng}&mode=driving&key=${encodeURIComponent(apiKey)}`;
      const data = await fetchJson(url);
      const leg = data.routes?.[0]?.legs?.[0];
      if (!leg) throw new Error("لم يتم العثور على مسار توصيل أو أن Google Directions محجوب من المتصفح.");
      return { provider, distanceKm: leg.distance.value / 1000, durationMin: Math.round(leg.duration.value / 60), routeGeometry: data.routes?.[0]?.overview_polyline?.points || "" };
    }
    const url = `https://router.project-osrm.org/route/v1/driving/${start.lng},${start.lat};${end.lng},${end.lat}?overview=full&geometries=geojson`;
    const data = await fetchJson(url);
    const route = data.routes?.[0];
    if (!route) throw new Error("لم يتم العثور على مسار توصيل.");
    return { provider: "osrm", distanceKm: route.distance / 1000, durationMin: Math.round(route.duration / 60), routeGeometry: route.geometry || null };
  }
  async function fetchJson(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`فشل الاتصال بمزود الخرائط (${response.status}).`);
    return response.json();
  }
  function scheduleRouteCalculation() {
    clearTimeout(state.routeTimer);
    state.routeTimer = setTimeout(requestRoute, 650);
  }
  function routeGeometryForStorage() {
    if (!state.route?.routeGeometry) return "";
    try {
      return JSON.stringify(state.route.routeGeometry);
    } catch (error) {
      console.warn("Route geometry stringify failed", error);
      return "";
    }
  }
  function setMessage(text, type = "notice") {
    state.message = text ? `<div class="${type}">${text}</div>` : "";
    render();
  }
  function applyMenuPayload(payload) {
    if (!payload) return;
    if (Array.isArray(payload.categories)) {
      state.categories = payload.categories;
      localStorage.setItem("kd_cached_categories", JSON.stringify(state.categories));
    }
    if (Array.isArray(payload.items)) {
      state.items = payload.items;
      localStorage.setItem("kd_cached_items", JSON.stringify(state.items));
    }
    if (payload.settings) {
      state.settings = { ...K.settingsSeed, ...payload.settings };
      localStorage.setItem("kd_cached_settings", JSON.stringify(state.settings));
    }
    render();
  }
  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[m]));
  }
  function cssUrl(value) {
    return String(value || "").replace(/['")\\]/g, "");
  }

  function safeColor(value, fallback) {
    const color = String(value || "").trim();
    return /^#[0-9a-f]{6}$/i.test(color) ? color : fallback;
  }

  function customerThemeTokens(settings = state.settings) {
    const presets = {
      orange: {
        primary: "#ea580c",
        secondary: "#f59e0b",
        light: "#fff7ed",
        background: "#fffbeb",
        text: "#1c1917",
        muted: "#78716c",
        accent: "#fed7aa",
        hover: "#c2410c",
        line: "#eadfd2",
        card: "#ffffff"
      },
      sky: {
        primary: "#38BDF8",
        secondary: "#0EA5E9",
        light: "#E0F7FF",
        background: "#F8FCFF",
        text: "#0F172A",
        muted: "#475569",
        accent: "#7DD3FC",
        hover: "#0284C7",
        line: "#BAE6FD",
        card: "#FFFFFF"
      },
      dark: {
        primary: "#38BDF8",
        secondary: "#0EA5E9",
        light: "#172033",
        background: "#07111F",
        text: "#F8FAFC",
        muted: "#CBD5E1",
        accent: "#7DD3FC",
        hover: "#0284C7",
        line: "#1E3A5F",
        card: "#0F172A"
      }
    };
    if (settings.customerTheme === "custom") {
      const custom = settings.themeCustom || {};
      return {
        primary: safeColor(custom.primary, "#38BDF8"),
        secondary: safeColor(custom.secondary, "#0EA5E9"),
        light: safeColor(custom.light, "#E0F7FF"),
        background: safeColor(custom.background, "#F8FCFF"),
        text: safeColor(custom.text, "#0F172A"),
        muted: "#475569",
        accent: safeColor(custom.accent, "#7DD3FC"),
        hover: safeColor(custom.hover, "#0284C7"),
        line: safeColor(custom.accent, "#7DD3FC"),
        card: "#FFFFFF"
      };
    }
    return presets[settings.customerTheme] || presets.orange;
  }

  function customerThemeClass(settings = state.settings) {
    return `customer-theme-${settings.customerTheme || "orange"}`;
  }

  function itemCardStyleClass(settings = state.settings) {
    return `item-card-style-${settings.itemCardStyle || "image"}`;
  }

  function itemCardTheme(settings = state.settings) {
    const base = K.settingsSeed.itemCardTheme || {};
    return { ...base, ...(settings.itemCardTheme || {}) };
  }

  function hexToRgbParts(hex, fallback = "15,23,42") {
    const clean = String(hex || "").replace("#", "").trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
    const value = parseInt(clean, 16);
    return `${(value >> 16) & 255},${(value >> 8) & 255},${value & 255}`;
  }

  function isStandaloneApp() {
    return window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator.standalone === true;
  }

  function renderInstallButton(extraClass = "") {
    if (!state.canInstallApp || isStandaloneApp()) return "";
    return `<button class="install-app-btn ${extraClass}" data-action="installApp">تثبيت التطبيق</button>`;
  }

  function applyCustomerTheme(settings = state.settings) {
    const t = customerThemeTokens(settings);
    app.style.setProperty("--amber", t.secondary);
    app.style.setProperty("--orange", t.primary);
    app.style.setProperty("--red", t.hover);
    app.style.setProperty("--ink", t.text);
    app.style.setProperty("--muted", t.muted);
    app.style.setProperty("--line", t.line);
    app.style.setProperty("--paper", t.light);
    app.style.setProperty("--white", t.card);
    app.style.setProperty("--theme-bg", t.background);
    app.style.setProperty("--theme-primary", t.primary);
    app.style.setProperty("--theme-secondary", t.secondary);
    app.style.setProperty("--theme-light", t.light);
    app.style.setProperty("--theme-text", t.text);
    app.style.setProperty("--theme-accent", t.accent);
    app.style.setProperty("--theme-hover", t.hover);
    const cardTheme = itemCardTheme(settings);
    const shadowStrength = Math.max(0, Math.min(100, Number(cardTheme.shadowStrength ?? 24))) / 100;
    app.style.setProperty("--item-card-bg", safeColor(cardTheme.background, "#111827"));
    app.style.setProperty("--item-card-bg-rgb", hexToRgbParts(cardTheme.background, "17,24,39"));
    app.style.setProperty("--item-card-text", safeColor(cardTheme.text, "#fff7ed"));
    app.style.setProperty("--item-card-desc", safeColor(cardTheme.description, "#ffedd5"));
    app.style.setProperty("--item-card-price", safeColor(cardTheme.price, "#fbbf24"));
    app.style.setProperty("--item-card-badge-bg", safeColor(cardTheme.badgeBg, "#f97316"));
    app.style.setProperty("--item-card-badge-text", safeColor(cardTheme.badgeText, "#ffffff"));
    app.style.setProperty("--item-card-button-bg", safeColor(cardTheme.buttonBg, "#f97316"));
    app.style.setProperty("--item-card-button-text", safeColor(cardTheme.buttonText, "#ffffff"));
    app.style.setProperty("--item-card-border", safeColor(cardTheme.border, "#fbbf24"));
    app.style.setProperty("--item-card-border-width", cardTheme.borderEnabled === false ? "0px" : `${Math.max(0, Number(cardTheme.borderWidth || 1))}px`);
    app.style.setProperty("--item-card-radius", `${Math.max(0, Number(cardTheme.radius || 26))}px`);
    app.style.setProperty("--item-card-shadow-color-rgb", hexToRgbParts(cardTheme.shadowColor, "15,23,42"));
    app.style.setProperty("--item-card-shadow-blur", `${Math.max(0, Number(cardTheme.shadowBlur || 42))}px`);
    app.style.setProperty("--item-card-shadow-y", `${Number(cardTheme.shadowY || 18)}px`);
    app.style.setProperty("--item-card-shadow-alpha", cardTheme.shadowEnabled === false ? "0" : String(shadowStrength));
    app.style.setProperty("--item-card-glow-mix", cardTheme.glow === false ? "0%" : "28%");
    app.style.setProperty("--item-card-hover-scale", cardTheme.hoverScale === false ? "1" : "1.012");
    app.style.setProperty("--item-card-gradient-mix", cardTheme.gradient === false ? "0%" : "32%");
    app.style.setProperty("--item-card-border-glow-mix", cardTheme.borderGlow === false ? "0%" : "42%");
    app.style.setProperty("--item-card-glass-alpha", cardTheme.glass === false ? ".02" : ".1");
    document.body.style.backgroundColor = t.background;
  }

  function render() {
    save();
    const t = totals();
    const settings = state.settings;
    applyCustomerTheme(settings);
    const themeClass = `${customerThemeClass(settings)} ${itemCardStyleClass(settings)}`;
    if (state.screen === "welcome") {
      app.className = `customer-shell intro-shell ${themeClass}`;
      app.innerHTML = WelcomeScreen(settings);
      return;
    }
    if (state.screen === "orderType") {
      app.className = `customer-shell intro-shell ${themeClass}`;
      app.innerHTML = OrderTypeSelector(settings);
      return;
    }
    app.className = `customer-shell ${themeClass}`;
    app.innerHTML = `
      <header class="customer-header">
        <div class="header-inner">
          <div class="brand">
            ${settings.logoUrl ? `<img class="logo" src="${escapeHtml(settings.logoUrl)}" alt="">` : `<div class="logo">ك</div>`}
            <div><h1>${escapeHtml(settings.restaurantName || "كباب الديرة")}</h1><p>${restaurantOpenInfo().open ? "مفتوح الآن 🔥" : "مغلق حالياً"} · ${escapeHtml(settings.address || "")}</p></div>
          </div>
          <div class="header-actions">
            <div class="customer-menu-wrap">
              <button class="hamburger-btn" data-action="toggleMenu" aria-label="القائمة">☰</button>
            </div>
            ${renderInstallButton("header-install")}
            <button class="ghost-btn" data-action="chooseType">نوع الطلب</button>
          </div>
        </div>
      </header>
      ${state.menuOpen ? `<button class="menu-backdrop" data-action="closeMenu" aria-label="إغلاق القائمة"></button>` : ""}
      ${state.menuOpen ? `<div class="customer-menu-dropdown" role="menu" aria-label="قائمة الزبون">
        <button data-action="back" role="menuitem"><span>‹</span><strong>رجوع</strong></button>
        <button data-action="track" role="menuitem"><span>⌁</span><strong>تتبع الطلب</strong></button>
        <button data-action="profile" role="menuitem"><span>☻</span><strong>الملف الشخصي</strong></button>
        <button data-action="orders" role="menuitem"><span>▤</span><strong>طلباتك</strong></button>
      </div>` : ""}
      ${renderAnnouncement(settings)}
      <section class="page">
        ${state.firebaseError ? `<div class="notice error-notice">${escapeHtml(state.firebaseError)}</div>` : ""}
        ${renderInstallButton("page-install")}
        ${renderClosedNotice(settings)}
        ${renderCartAvailabilityNotice()}
        ${state.message}
        ${state.view === "items" ? renderItems() : state.view === "checkout" ? renderCheckout(t) : state.view === "track" ? renderTrack() : state.view === "orders" ? renderCustomerOrdersArchive() : state.view === "profile" ? renderCustomerProfile() : renderCategories()}
      </section>
      ${state.cart.length ? `<div class="cart-bar"><div class="cart-bar-inner"><button class="cart-button" data-action="checkout"><span class="cart-count">${state.cart.reduce((a,b)=>a+b.quantity,0)}</span><span>السلة</span><strong>${K.fmt(t.total)}</strong></button></div></div>` : ""}
      ${renderCustomerOrderDetailsModal()}
      ${renderItemDrawer()}
      ${renderAssistant()}
    `;
    scrollAssistantToBottom();
  }

  function scrollAssistantToBottom() {
    if (!state.assistantOpen) return;
    window.setTimeout(() => {
      const chatBody = document.querySelector(".assistant-messages");
      if (chatBody) chatBody.scrollTop = chatBody.scrollHeight;
    }, 50);
  }

  function orderTypeLabel(type) {
    return { delivery: "دليفري", dinein: "داخل المطعم", takeaway: "سفري" }[type] || "سفري";
  }

  function renderAnnouncement(settings) {
    if (!settings.announcementEnabled || (!settings.announcementText && !settings.announcementImageUrl)) return "";
    return `<section class="announcement-banner">
      <div class="announcement-inner">
        ${settings.announcementImageUrl ? `<img src="${escapeHtml(settings.announcementImageUrl)}" alt="">` : `<div class="announcement-icon">✨</div>`}
        <div>
          ${settings.announcementTitle ? `<strong>${escapeHtml(settings.announcementTitle)}</strong>` : ""}
          ${settings.announcementText ? `<p>${escapeHtml(settings.announcementText)}</p>` : ""}
        </div>
      </div>
    </section>`;
  }

  function renderClosedNotice(settings) {
    const info = restaurantOpenInfo();
    if (info.open) return "";
    const wait = formatMinutes(info.minutesToOpen);
    return `<section class="closed-notice">
      <strong>المطعم مغلق حاليًا</strong>
      <p>${escapeHtml(settings.closedMessage || "نستقبل طلباتكم قريبًا.")}</p>
      <span>أوقات الدوام: ${escapeHtml(settings.workingHours || `${settings.openTime || ""} - ${settings.closeTime || ""}`)}</span>
      ${wait ? `<small>يفتح بعد ${escapeHtml(wait)}</small>` : ""}
    </section>`;
  }

  function renderCartAvailabilityNotice() {
    const blocked = disallowedCartItems();
    if (!blocked.length) return "";
    return `<section class="notice warning-notice cart-availability-notice">
      <strong>بعض الأصناف غير متاحة لهذا النوع من الطلبات.</strong>
      <p>${blocked.map(item => escapeHtml(item.name)).join("، ")}</p>
      <div class="row-actions">
        <button class="warning-btn" data-action="removeUnavailableCart">حذف الأصناف غير المتاحة تلقائيًا</button>
        <button class="ghost-btn" data-action="reviewCart">مراجعة السلة يدويًا</button>
      </div>
    </section>`;
  }

  function orderTypeCards() {
    return [
      { key: "takeaway", icon: "🚗", title: "سفري", desc: "اطلب وخذ طلبك بأسرع وقت" },
      { key: "dinein", icon: "🍽️", title: "تناول داخل المطعم", desc: "استمتع بأجواء الديرة والمشاوي الطازجة" },
      { key: "delivery", icon: "🛵", title: "دليفري", desc: "يوصلك لباب البيت بسرعة" }
    ];
  }

  function categoryIcon(category) {
    const icons = {
      offers: "🔥",
      nafarat: "🔥",
      weight: "📦",
      sandwiches: "🥙",
      drinks: "☕",
      extras: "➕"
    };
    return icons[category.id] || (category.isOffers ? "🔥" : "🍢");
  }

  function categoryDescription(category) {
    const fallback = {
      weight: "كباب بالوزن وتحضير طازج حسب طلبك",
      nafarat: "نفرات مشوية على الفحم بطعم عراقي أصيل",
      cold: "مشويات باردة ومقبلات تكمل سفرتك",
      sandwiches: "لفات سريعة ومشبعة بنكهة الديرة",
      extras: "إضافات ومقبلات ومشروبات للطلب"
    };
    return category.details || fallback[category.id] || (category.isOffers ? "عروض مختارة لفترة محدودة" : "أصناف مختارة من منيو كباب الديرة");
  }

  function categoryItemCount(categoryId) {
    return activeItems(categoryId).length;
  }

  function categoryItemsPreview(categoryId) {
    const names = activeItems(categoryId).slice(0, 4).map(item => item.name).filter(Boolean);
    return names.length ? names.join(" • ") : categoryDescription(categoryById(categoryId) || {});
  }

  function renderInlineOrderTypeCards(settings) {
    return `<section class="order-mode-section">
      <div class="section-title">
        <div><h2>اختر طريقة الطلب</h2><p>دليفري، صالة، أو سفري بخطوة واحدة.</p></div>
        <span>${Number(settings.deliveryRadiusKm || 7)} كم</span>
      </div>
      <div class="order-mode-grid">
        ${orderTypeCards().map(card => `<button class="order-mode-card ${state.orderType === card.key ? "active" : ""}" data-type="${card.key}">
          <span>${card.icon}</span>
          <strong>${card.title}</strong>
          <small>${card.desc}</small>
        </button>`).join("")}
      </div>
    </section>`;
  }

  function WelcomeScreen(settings) {
    const phones = (settings.phones || []).filter(Boolean).join(" - ");
    return `<main class="welcome-screen">
      <div class="cinema-bg" aria-hidden="true">
        <div class="grill-fire"></div>
        <div class="smoke smoke-one"></div>
        <div class="smoke smoke-two"></div>
        <div class="ember-field"></div>
      </div>
      <section class="welcome-content">
        <div class="welcome-logo">
          ${settings.logoUrl ? `<img src="${escapeHtml(settings.logoUrl)}" alt="">` : `<span>ك</span>`}
        </div>
        <p class="welcome-eyebrow">${settings.isOpen ? "مفتوح الآن 🔥" : "مغلق حالياً"}</p>
        <h1>${escapeHtml(settings.restaurantName || "كباب الديرة")}</h1>
        <h2>أطيب المشاوي العراقية 🔥</h2>
        <p class="welcome-subtitle">اطلب وإنت مرتاح وين ما تكون ❤️</p>
        <button class="start-order-btn" data-action="startOrder"><span>ابدأ الطلب</span></button>
      </section>
      <footer class="welcome-footer">
        <span>${escapeHtml(phones || settings.whatsappNumber || "")}</span>
        <div class="social-dots" aria-label="روابط التواصل">
          <a href="${restaurantWhatsappUrl() || "#"}" target="_blank">واتساب</a>
          <a href="#" aria-disabled="true">فيسبوك</a>
          <a href="#" aria-disabled="true">إنستغرام</a>
        </div>
      </footer>
    </main>`;
  }

  function OrderTypeSelector(settings) {
    const cards = orderTypeCards();
    return `<main class="order-type-screen old-order-screen">
      <section class="order-type-hero">
        <div class="old-order-panel">
          <div class="old-logo">${settings.logoUrl ? `<img src="${escapeHtml(settings.logoUrl)}" alt="">` : "🔥"}</div>
          <h1>كباب الديرة</h1>
          <p>اختر طريقة الطلب للمتابعة</p>
          <div class="order-type-cards">
            ${cards.map((card, index) => `<button class="order-type-card order-type-${card.key} ${state.orderType === card.key ? "selected" : ""}" data-type="${card.key}" style="--delay:${index * 70}ms">
              <span class="type-icon">${card.icon}</span>
              <span class="type-copy"><strong>${card.title}</strong><small>${card.desc}</small></span>
              <span class="type-arrow">‹</span>
            </button>`).join("")}
          </div>
        </div>
      </section>
    </main>`;
  }

  function renderCategories() {
    const categories = activeCategories();
    return `<div class="category-note-bar">${escapeHtml(state.settings.customerHeroText || "اختر القسم واطلب أشهى مشويات كباب الديرة")}</div>
      ${renderReorderButton()}
      <div class="toolbar"><h2>اختر القسم</h2><span class="muted">التحديثات تظهر مباشرة</span></div>
      <div class="category-grid">${renderPopularCategoryCard()}${categories.length ? categories.map(c => `
        <button class="category-card luxury-category-card ${c.isOffers ? "offer" : ""}" data-category="${c.id}">
          <span class="category-image" ${c.imageUrl ? `style="background-image:url('${cssUrl(c.imageUrl)}')"` : ""}></span>
          <span class="category-content">
            <span class="category-icon">${categoryIcon(c)}</span>
            <strong>${c.isOffers ? "🔥 " : ""}${escapeHtml(c.name)}</strong>
            <small>${escapeHtml(categoryItemsPreview(c.id))}</small>
            <span class="category-badge">${categoryItemCount(c.id)} صنف</span>
          </span>
          <span class="category-arrow">‹</span>
        </button>`).join("") : `<div class="notice">لا توجد فئات ظاهرة. تأكد من لوحة التحكم أن الفئة مفعلة وغير مخفية، أو ارفع البيانات الأولية من تبويب النسخ الاحتياطي.</div>`}</div>`;
  }

  function popularItems() {
    if (state.settings.popularEnabled === false) return [];
    const counts = new Map(state.popularSales.map(row => [row.id, Number(row.quantity || row.count || 0)]));
    const soldItems = state.items
      .filter(item => {
        const category = categoryById(item.categoryId);
        return item.deleted !== true && item.visible !== false && counts.has(item.id) && category && categoryAllowedForOrder(category);
      })
      .sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0))
      .slice(0, 6);
    if (soldItems.length) return soldItems;
    const manual = state.items
      .filter(item => {
        const category = categoryById(item.categoryId);
        return item.deleted !== true && item.visible !== false && category && categoryAllowedForOrder(category) && (item.isPopular || item.featured || item.isFeatured || item.isOffer);
      })
      .sort((a, b) => Number(a.order || 0) - Number(b.order || 0))
      .slice(0, 6);
    if (manual.length) return manual;
    return activeCategories().flatMap(category => activeItems(category.id)).filter(isItemOrderable).slice(0, 6);
  }

  function renderPopularCategoryCard() {
    const list = popularItems();
    if (!list.length || state.settings.popularEnabled === false) return "";
    return `<button class="category-card popular-category-card" data-category="__popular">
      <span class="popular-category-glow"></span>
      <span class="popular-category-content">
        <span class="popular-hot-badge">Hot</span>
        <strong>🔥 الأكثر طلبًا</strong>
        <small>الأصناف الأعلى طلبًا من الزبائن</small>
        <span class="category-badge">${list.length} أصناف</span>
      </span>
      <span class="category-arrow">‹</span>
    </button>`;
  }

  function renderPopularSection() {
    const list = popularItems();
    if (!list.length) return "";
    return `<section class="popular-section">
      <div class="toolbar"><h2>الأكثر طلبًا</h2><span class="muted">حسب الطلبات الحقيقية</span></div>
      <div class="popular-grid">${list.map(item => `<button class="popular-card ${isItemOrderable(item) ? "" : "unavailable"}" data-item="${item.id}" ${isItemOrderable(item) ? "" : "disabled"}>
        <strong>${escapeHtml(item.name)}</strong>
        <span>${K.fmt(itemPrice(item))}</span>
        ${isItemOrderable(item) ? `<small>اختيار</small>` : `<small>غير متوفر حاليًا</small>`}
      </button>`).join("")}</div>
    </section>`;
  }

  function renderReorderButton() {
    if (!state.previousOrder?.items?.length) return "";
    return `<button class="reorder-btn" data-action="reorderLast">اطلب نفس الطلب مرة ثانية</button>`;
  }

  function isPopularItem(item) {
    return state.popularSales.some(row => row.id === item.id || row.itemId === item.id);
  }

  function renderItems() {
    const isPopularView = state.selectedCategory === "__popular";
    const category = isPopularView ? { name: "🔥 الأكثر طلبًا" } : (state.categories.find(c => c.id === state.selectedCategory) || {});
    const items = isPopularView ? popularItems() : activeItems(state.selectedCategory);
    return `<div class="toolbar">
        <button class="ghost-btn" data-action="back">رجوع</button>
        <h2>${escapeHtml(category.name || "الأصناف")}</h2>
      </div>
      <div class="item-list">${items.length ? items.map((item, index) => {
        const price = itemPrice(item);
        const off = K.percentOff(Number(item.oldPrice || 0), price);
        const orderable = isItemOrderable(item);
        const imageStyle = item.imageUrl ? `style="--item-image:url('${cssUrl(item.imageUrl)}')"` : "";
        const cardNumber = String(item.order || index + 1).padStart(2, "0");
        const premiumBits = `<span class="item-card-number">${escapeHtml(cardNumber)}</span><span class="item-popular-badge">🔥 ${isPopularItem(item) ? "الأكثر طلباً" : "اختيار مميز"}</span><span class="item-deco-icon">♨</span><span class="item-curve-line" aria-hidden="true"></span>`;
        return item.isOffer ? `<article class="item-card offer-card deera-offer-card full-image-item-card premium-no-image-item ${orderable ? "" : "unavailable"}" ${imageStyle}>
          ${premiumBits}
          <div>
            <span class="offer-pill">🔥 خصم ${off}%</span>
            <h3>${escapeHtml(item.name)}</h3>
            <p>${escapeHtml(item.description || "عرض خاص ومميز من كباب الديرة")}</p>
            <div class="offer-line"><span>السعر القديم</span><strong class="strike">${K.fmt(item.oldPrice || 0)}</strong></div>
            <div class="offer-line"><span>السعر الجديد</span><strong>${K.fmt(price)}</strong></div>
          </div>
          <button class="warning-btn offer-btn" data-item="${item.id}" ${orderable ? "" : "disabled"}>${orderable ? "إضافة العرض إلى السلة" : "غير متوفر حاليًا"}</button>
        </article>` : `<article class="item-card full-image-item-card premium-no-image-item ${orderable ? "" : "unavailable"}" ${imageStyle}>
          ${premiumBits}
          <div class="item-main">
            <h3>${escapeHtml(item.name)}</h3>
            <p class="muted">${escapeHtml(item.description || "اختر الحجم أو الخيار المناسب")}</p>
          </div>
          <div class="item-price-block">
            <span class="muted">يبدأ من</span>
            <strong class="price">${K.fmt(price)}</strong>
          </div>
          ${orderable ? "" : `<span class="unavailable-badge">غير متوفر حاليًا</span>`}
          <button class="item-select-btn ${orderable ? "" : "disabled"}" data-item="${item.id}" ${orderable ? "" : "disabled"}>${orderable ? "➕ إضافة" : "غير متوفر"}</button>
        </article>`;
      }).join("") : `<div class="notice">لا توجد أصناف متاحة في هذا القسم حاليًا.</div>`}</div>`;
  }

  function renderCheckout(t) {
    return `<div class="toolbar"><button class="ghost-btn" data-action="back">رجوع</button><h2>تأكيد الطلب</h2></div>
      <div class="split">
        <section class="panel stack">
          <h3>معلومات الزبون</h3>
          <div class="form-grid">
            ${customerField("name", "اسم الزبون")}
            ${customerField("phone", "رقم الهاتف", "tel", `placeholder="07XXXXXXXXX"`)}
          </div>
          ${customerTextarea("address", state.orderType === "delivery" ? "العنوان" : "العنوان (اختياري)")}
          ${customerTextarea("notes", "ملاحظات اختيارية", `placeholder="أي ملاحظة على الطلب"`)}
          ${state.orderType === "dinein" ? `<label>رقم الطاولة<input data-table value="${escapeHtml(state.tableNumber)}"></label>` : ""}
          ${state.orderType === "delivery" ? `
            <div class="form-grid">
              <label>خط العرض<input data-customer="lat" value="${escapeHtml(state.customer.lat)}" placeholder="مثال 33.355"></label>
              <label>خط الطول<input data-customer="lng" value="${escapeHtml(state.customer.lng)}" placeholder="مثال 44.336"></label>
            </div>
            <label>رابط Google Maps<input data-customer="mapsUrl" value="${escapeHtml(state.customer.mapsUrl)}" placeholder="الصق رابط الموقع وسيتم استخراج الإحداثيات"></label>
            <div class="row-actions">
              <button class="ghost-btn" data-action="geo">حدد موقعي من الخريطة</button>
              <button class="ghost-btn" data-action="calculateRoute">حساب أجرة التوصيل</button>
            </div>
            ${state.routeLoading ? `<div class="notice">جاري حساب المسافة الفعلية عبر الطرق...</div>` : ""}
            ${state.routeError ? `<div class="error-notice">${escapeHtml(state.routeError)}</div>` : ""}
            ${t.distance ? `<div class="delivery-route-card">
              <strong>المسافة الفعلية عبر الطرق: ${t.distance.toFixed(2)} كم</strong>
              <span>مدة التوصيل التقريبية: ${t.durationMin || "-"} دقيقة</span>
              <span>أجور التوصيل: ${K.fmt(t.deliveryFee)}</span>
              ${t.rawDeliveryFee && t.rawDeliveryFee !== t.roundedDeliveryFee ? `<span>قبل التقريب: ${K.fmt(t.rawDeliveryFee)}</span>` : ""}
            </div>` : ""}
          ` : ""}
          <button class="primary-btn" data-action="sendOrder" ${state.isSending ? "disabled" : ""}>${state.isSending ? "جاري إرسال الطلب..." : "إرسال الطلب"}</button>
        </section>
        <section class="panel stack">
          <h3>السلة</h3>
          <button class="cart-order-type-btn" data-action="chooseType">
            <span>نوع الطلب الحالي</span>
            <strong>${escapeHtml(orderTypeLabel(state.orderType))}</strong>
            <em>تغيير</em>
          </button>
          ${state.cart.map(line => `<div class="cart-line">
            <div><strong>${escapeHtml(line.name)}</strong><p class="muted">${escapeHtml(line.optionName)} - ${K.fmt(line.price)}</p></div>
            <div class="qty"><button data-dec="${line.cartId}">-</button><strong>${line.quantity}</strong><button data-inc="${line.cartId}">+</button></div>
          </div>`).join("") || `<div class="notice">السلة فارغة.</div>`}
          <div class="option-row"><strong>المجموع</strong><strong>${K.fmt(t.subtotal)}</strong></div>
          ${state.orderType === "delivery" ? `<div class="option-row"><strong>التوصيل</strong><strong>${K.fmt(t.deliveryFee)}</strong></div>` : ""}
          <div class="option-row"><strong>الإجمالي</strong><strong>${K.fmt(t.total)}</strong></div>
        </section>
      </div>`;
  }

  function renderTrack() {
    const order = state.lastOrder;
    const status = order?.status || "جديد";
    const stages = ["جديد", "مقبول", "قيد التحضير", "جاهز", "مع السائق", "مكتمل"];
    const normalized = status === "تم التسليم" ? "مكتمل" : status;
    const currentIndex = stages.indexOf(normalized);
    return `<div class="toolbar"><button class="ghost-btn" data-action="home">رجوع إلى المنيو</button><h2>متابعة الطلب</h2></div>
      <section class="track-panel">
        ${order ? `
          <div class="track-head">
            <div><span class="muted">رقم الطلب</span><h3>#${escapeHtml(order.id.slice(0, 8))}</h3></div>
            <span class="track-status status-${normalized === "ملغي" || normalized === "مرفوض" ? "canceled" : "new"}">${escapeHtml(status)}</span>
          </div>
          <div class="track-customer">
            <span>${escapeHtml(order.customerName || state.customer.name || "زبون")}</span>
            <span>${escapeHtml(order.customerPhone || state.customer.phone || "")}</span>
            <span>${escapeHtml(orderTypeLabel(order.orderType || state.orderType))}</span>
          </div>
          ${normalized === "ملغي" || normalized === "مرفوض" ? `<div class="error-notice">تم إلغاء الطلب</div>` : ""}
          ${normalized === "مكتمل" ? `<div class="success-notice">شكرًا لاختياركم كباب الديرة</div>` : ""}
          <div class="track-steps">${stages.map((stage, index) => {
            const done = currentIndex >= 0 && index < currentIndex;
            const active = currentIndex === index;
            return `<div class="track-step ${done ? "done" : ""} ${active ? "active" : ""}">
              <span>${["🧾","✅","🔥","🍢","🛵","🏁"][index]}</span>
              <strong>${stage}</strong>
            </div>`;
          }).join("")}</div>
          <p class="muted">آخر تحديث: ${order.updatedAtMs ? new Date(order.updatedAtMs).toLocaleString("ar-IQ") : "بانتظار التحديث"}</p>
          ${state.trackMessage ? `<div class="notice">${escapeHtml(state.trackMessage)}</div>` : ""}
          <div class="row-actions">
            <button class="ghost-btn" data-action="refreshTrack">تحديث الحالة</button>
            <button class="primary-btn" data-action="restaurantInfo">معلومات المطعم</button>
            ${shouldShowCaptainButton(order) ? `<button class="warning-btn" data-action="callCaptain">استدعاء الكابتن</button>` : ""}
          </div>
          ${shouldShowCaptainButton(order) && !order.driverPhone ? `<div class="notice">لم يتم تعيين كابتن لهذا الطلب بعد</div>` : ""}
          ${shouldShowCaptainButton(order) && order.driverPhone ? `<a class="success-btn" href="tel:${escapeHtml(order.driverPhone)}">اتصال بالكابتن</a>` : ""}
        ` : `<div class="notice">لم يتم العثور على الطلب</div><button class="primary-btn" data-action="restaurantInfo">معلومات المطعم</button>`}
      </section>
      ${state.restaurantInfoOpen ? renderRestaurantInfoModal() : ""}`;
  }

  function customerOrderSummary(orderId, payload) {
    return {
      id: orderId,
      customerName: payload.customer?.name || "",
      customerPhone: payload.customer?.phone || "",
      orderType: payload.orderType || "takeaway",
      tableNumber: payload.tableNumber || "",
      status: payload.status || "جديد",
      paymentStatus: payload.paymentStatus || "دفع عند الاستلام",
      items: payload.items || [],
      subtotal: Number(payload.subtotal || 0),
      deliveryFee: Number(payload.deliveryFee || 0),
      total: Number(payload.total || 0),
      createdAtMs: Number(payload.createdAtMs || Date.now()),
      updatedAtMs: Number(payload.updatedAtMs || payload.createdAtMs || Date.now())
    };
  }

  function rememberCustomerOrder(order) {
    if (!order?.id) return;
    const map = new Map(customerOrders().map(row => [row.id, row]));
    map.set(order.id, { ...(map.get(order.id) || {}), ...order });
    state.customerOrders = [...map.values()].sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0)).slice(0, 40);
    state.customerOrderIds = Array.from(new Set([order.id, ...state.customerOrderIds])).slice(0, 40);
    localStorage.setItem("kd_customer_order_archive", JSON.stringify(state.customerOrders));
    localStorage.setItem("kd_customer_order_ids", JSON.stringify(state.customerOrderIds));
  }

  async function saveCustomerOrderArchive(orderId, payload) {
    const summary = customerOrderSummary(orderId, payload);
    rememberCustomerOrder(summary);
    if (!db) return;
    try {
      await db.collection("public_customer_orders").doc(orderId).set({
        ...summary,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
    } catch (error) {
      console.warn("Customer order archive write failed", error);
    }
  }

  function customerOrders() {
    const map = new Map();
    [...(state.customerOrders || []), ...(state.previousOrder?.items?.length ? [{
      id: state.lastOrderId || "last-local",
      orderType: state.previousOrder.orderType || state.orderType,
      tableNumber: state.previousOrder.tableNumber || "",
      status: state.lastOrder?.status || "محفوظ محليًا",
      paymentStatus: "غير محدد",
      items: state.previousOrder.items || [],
      total: (state.previousOrder.items || []).reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 1), 0),
      createdAtMs: state.previousOrder.savedAtMs || Date.now(),
      updatedAtMs: state.previousOrder.savedAtMs || Date.now()
    }] : [])].forEach(order => {
      if (order?.id) map.set(order.id, { ...(map.get(order.id) || {}), ...order });
    });
    return [...map.values()].sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));
  }

  function customerStatusClass(status = "جديد") {
    const normalized = status === "تم التسليم" ? "مكتمل" : status;
    if (normalized === "جديد") return "new";
    if (normalized === "مقبول") return "accepted";
    if (normalized === "قيد التحضير") return "preparing";
    if (normalized === "جاهز") return "ready";
    if (normalized === "مع السائق") return "driver";
    if (normalized === "مكتمل") return "done";
    if (normalized === "ملغي" || normalized === "مرفوض") return "canceled";
    return "neutral";
  }

  function orderItemSummary(order) {
    return (order.items || []).slice(0, 4).map(item => `${escapeHtml(item.name || "")} × ${escapeHtml(item.quantity || 1)}`).join("، ");
  }

  function renderCustomerOrdersArchive() {
    const orders = customerOrders();
    return `<div class="toolbar"><button class="ghost-btn" data-action="home">رجوع إلى المنيو</button><h2>طلباتك السابقة</h2><button class="primary-btn" data-action="profile">ملفي الشخصي</button></div>
      <section class="customer-orders-archive">
        <div class="archive-head">
          <div><strong>أرشيف الطلبات</strong><p class="muted">يعرض الطلبات المحفوظة على هذا الجهاز والمرتبطة برقم هاتفك عند توفرها.</p></div>
          <button class="ghost-btn" data-action="refreshCustomerOrders">تحديث</button>
        </div>
        ${orders.length ? `<div class="customer-order-grid">${orders.map(order => {
          const active = !["مكتمل", "تم التسليم", "ملغي", "مرفوض"].includes(order.status || "");
          return `<article class="customer-order-card">
            <div class="customer-order-top">
              <div><span class="muted">رقم الطلب</span><strong>#${escapeHtml(String(order.id || "").slice(0, 8))}</strong></div>
              <span class="customer-status-badge status-${customerStatusClass(order.status)}">${escapeHtml(order.status || "جديد")}</span>
            </div>
            <div class="customer-order-meta">
              <span>${new Date(Number(order.createdAtMs || Date.now())).toLocaleString("ar-IQ")}</span>
              <span>${escapeHtml(orderTypeLabel(order.orderType))}${order.tableNumber ? ` - طاولة ${escapeHtml(order.tableNumber)}` : ""}</span>
              <span>${escapeHtml(order.paymentStatus || "غير محدد")}</span>
            </div>
            <p class="customer-order-items">${orderItemSummary(order) || "لا توجد أصناف محفوظة"}</p>
            <div class="customer-order-total"><span>${(order.items || []).length} صنف</span><strong>${K.fmt(order.total || 0)}</strong></div>
            <div class="row-actions">
              <button class="ghost-btn" data-action="archiveDetails" data-order-id="${escapeHtml(order.id)}">عرض التفاصيل</button>
              <button class="warning-btn" data-action="reorderArchive" data-order-id="${escapeHtml(order.id)}">إعادة الطلب</button>
              ${active ? `<button class="primary-btn" data-action="trackArchive" data-order-id="${escapeHtml(order.id)}">تتبع الطلب</button>` : ""}
            </div>
          </article>`;
        }).join("")}</div>` : `<div class="empty-orders"><strong>📭 لا توجد طلبات حالياً</strong><p>بعد إرسال أول طلب سيظهر هنا تلقائيًا.</p><button class="primary-btn" data-action="home">ابدأ الطلب الآن</button></div>`}
      </section>`;
  }

  function renderCustomerProfile() {
    const orderCount = customerOrders().length;
    const lastOrder = customerOrders()[0];
    return `<div class="toolbar"><button class="ghost-btn" data-action="home">رجوع إلى المنيو</button><h2>ملفي الشخصي</h2><button class="primary-btn" data-action="orders">طلباتك السابقة</button></div>
      <section class="customer-profile-panel">
        <div class="profile-hero-card">
          <div class="profile-avatar">${escapeHtml((state.customer.name || "ز").trim().charAt(0) || "ز")}</div>
          <div>
            <strong>${escapeHtml(state.customer.name || "زبون كباب الديرة")}</strong>
            <p>${escapeHtml(state.customer.phone || "أضف رقم هاتفك حتى تظهر طلباتك السابقة")}</p>
          </div>
        </div>
        <div class="profile-stats">
          <div><span>عدد الطلبات</span><strong>${orderCount}</strong></div>
          <div><span>آخر طلب</span><strong>${lastOrder ? `#${escapeHtml(String(lastOrder.id || "").slice(0, 8))}` : "لا يوجد"}</strong></div>
          <div><span>نوع الطلب الحالي</span><strong>${escapeHtml(orderTypeLabel(state.orderType))}</strong></div>
        </div>
        <div class="panel stack profile-form-card">
          <h3>معلومات الزبون</h3>
          <div class="form-grid">
            <label>اسم الزبون<input data-customer="name" value="${escapeHtml(state.customer.name || "")}" placeholder="اكتب اسمك"></label>
            <label>رقم الهاتف<input data-customer="phone" value="${escapeHtml(state.customer.phone || "")}" placeholder="07XXXXXXXXX"></label>
          </div>
          <label>العنوان<input data-customer="address" value="${escapeHtml(state.customer.address || "")}" placeholder="المنطقة، الشارع، أقرب نقطة دالة"></label>
          <label>ملاحظات ثابتة<textarea data-customer="notes" placeholder="مثال: لا تدق الجرس، اتصل عند الوصول">${escapeHtml(state.customer.notes || "")}</textarea></label>
          <div class="form-grid">
            <label>رابط الموقع<input data-customer="mapsUrl" value="${escapeHtml(state.customer.mapsUrl || "")}" placeholder="Google Maps link"></label>
            <label>الإحداثيات<input value="${escapeHtml([state.customer.lat, state.customer.lng].filter(Boolean).join(", "))}" readonly></label>
          </div>
          <div class="row-actions">
            <button class="ghost-btn" data-action="geo">تحديد موقعي</button>
            <button class="primary-btn" data-action="saveProfile">حفظ الملف الشخصي</button>
          </div>
        </div>
      </section>`;
  }

  function renderCustomerOrderDetailsModal() {
    const order = customerOrders().find(row => row.id === state.selectedCustomerOrderId);
    if (!order) return "";
    return `<div class="modal open"><section class="modal-card customer-order-detail-modal">
      <div class="panel-head"><div><h2>تفاصيل الطلب #${escapeHtml(String(order.id).slice(0, 8))}</h2><p class="muted">${new Date(Number(order.createdAtMs || Date.now())).toLocaleString("ar-IQ")}</p></div><button class="ghost-btn" data-action="closeArchiveDetails">إغلاق</button></div>
      <div class="order-lines order-lines-large">${(order.items || []).map(item => `<div class="order-line order-line-summary">
        <div><strong>${escapeHtml(item.name || "")}</strong><p class="muted">${escapeHtml(item.optionName || "")}${item.addons ? ` - إضافات: ${escapeHtml(item.addons)}` : ""}</p>${item.notes ? `<p class="muted">ملاحظة: ${escapeHtml(item.notes)}</p>` : ""}</div>
        <span>Ã—${escapeHtml(item.quantity || 1)}</span>
        <span>${K.fmt(item.price || 0)}</span>
        <strong>${K.fmt(Number(item.price || 0) * Number(item.quantity || 1))}</strong>
      </div>`).join("") || `<div class="notice">لا توجد أصناف محفوظة.</div>`}</div>
      <div class="customer-order-detail-total">
        <span class="customer-status-badge status-${customerStatusClass(order.status)}">${escapeHtml(order.status || "جديد")}</span>
        <strong>${K.fmt(order.total || 0)}</strong>
      </div>
      <div class="row-actions">
        <button class="warning-btn" data-action="reorderArchive" data-order-id="${escapeHtml(order.id)}">إعادة الطلب</button>
        <button class="primary-btn" data-action="trackArchive" data-order-id="${escapeHtml(order.id)}">تتبع الطلب</button>
      </div>
    </section></div>`;
  }

  function shouldShowCaptainButton(order) {
    const status = order?.status || "";
    return (order?.orderType || state.orderType) === "delivery" && status === "مع السائق";
  }

  function captainCallKey(orderId = state.lastOrderId) {
    return `kd_captain_call_${orderId}`;
  }

  function captainCallWaitMs(orderId = state.lastOrderId) {
    const last = Number(localStorage.getItem(captainCallKey(orderId)) || 0);
    return Math.max(0, (3 * 60 * 1000) - (Date.now() - last));
  }

  async function callCaptain() {
    const order = state.lastOrder;
    if (!db || !order?.id) return setMessage("تعذر إرسال الاستدعاء الآن.", "error-notice");
    if (!shouldShowCaptainButton(order)) return;
    const wait = captainCallWaitMs(order.id);
    if (wait > 0) {
      state.trackMessage = `تم إرسال استدعاء قبل قليل. يمكنك إعادة المحاولة بعد ${Math.ceil(wait / 60000)} دقيقة.`;
      render();
      return;
    }
    if (!confirm("هل تريد استدعاء الكابتن؟")) return;
    try {
      const now = Date.now();
      await db.collection("captain_calls").add({
        orderId: order.id,
        orderShortId: order.id.slice(0, 8),
        customerName: order.customerName || state.customer.name || "",
        customerPhone: order.customerPhone || state.customer.phone || "",
        orderType: order.orderType || state.orderType,
        driverName: order.driverName || "",
        driverPhone: order.driverPhone || "",
        handled: false,
        createdAtMs: now,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      localStorage.setItem(captainCallKey(order.id), String(now));
      state.trackMessage = "تم إرسال طلب استدعاء الكابتن إلى المطعم.";
      render();
    } catch (error) {
      console.error("Captain call failed", error);
      state.trackMessage = "تعذر إرسال استدعاء الكابتن. تحقق من قواعد Firebase.";
      render();
    }
  }

  function renderRestaurantInfoModal() {
    const s = state.settings;
    const phones = (s.phones || []).filter(Boolean);
    const maps = validCoords(s.restaurantLat, s.restaurantLng) ? `https://www.google.com/maps?q=${s.restaurantLat},${s.restaurantLng}` : "";
    return `<div class="modal open"><section class="modal-card restaurant-info-card">
      <div class="panel-head"><h2>معلومات المطعم</h2><button class="ghost-btn" data-action="closeRestaurantInfo">إغلاق</button></div>
      <h3>${escapeHtml(s.restaurantName || "كباب الديرة")}</h3>
      <p><strong>الهاتف:</strong> ${escapeHtml(phones.join(" - ") || "07735311855 - 07838468817")}</p>
      <p><strong>العنوان:</strong> ${escapeHtml(s.address || "الحرية - شارع الدور - مجاور الحوزة")}</p>
      <p><strong>الدوام:</strong> ${escapeHtml(s.workingHours || "")}</p>
      <div class="row-actions">
        ${phones[0] ? `<a class="success-btn" href="tel:${escapeHtml(phones[0])}">اتصال مباشر</a>` : ""}
        <a class="primary-btn" href="${restaurantWhatsappUrl() || "#"}" target="_blank">واتساب</a>
        ${maps ? `<a class="ghost-btn" href="${escapeHtml(maps)}" target="_blank">فتح الموقع</a>` : ""}
      </div>
    </section></div>`;
  }

  function normalizeArabic(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[ًٌٍَُِّْـ]/g, "")
      .replace(/[أإآا]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي")
      .replace(/ؤ/g, "و")
      .replace(/ئ/g, "ي")
      .replace(/دلفري/g, "دليفري")
      .replace(/تكة/g, "تكه")
      .replace(/اللحم/g, "لحم")
      .replace(/[^\u0600-\u06FFa-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function assistantItems() {
    return state.items.filter(item => item.deleted !== true && item.visible !== false);
  }

  function itemSearchText(item) {
    const category = categoryById(item.categoryId);
    return normalizeArabic([item.name, item.description, category?.name, ...(item.options || []).map(o => o.name)].filter(Boolean).join(" "));
  }

  function findAssistantItem(message) {
    const query = normalizeArabic(message);
    const words = query.split(" ").filter(word => word.length > 1 && !["عندكم", "شنو", "شكد", "سعر", "اريد", "اريدك", "اكو", "يوجد", "متوفر", "حبيبي"].includes(word));
    const items = assistantItems();
    return items.find(item => query.includes(normalizeArabic(item.name))) ||
      items.find(item => words.length && words.every(word => itemSearchText(item).includes(word))) ||
      items.find(item => words.some(word => normalizeArabic(item.name).includes(word)) && words.some(word => itemSearchText(item).includes(word)));
  }

  function findAssistantCategory(message) {
    const query = normalizeArabic(message);
    return activeCategories().find(category => query.includes(normalizeArabic(category.name))) ||
      activeCategories().find(category => normalizeArabic(category.name).split(" ").some(word => word.length > 2 && query.includes(word)));
  }

  function firstAvailableOption(item) {
    return (item.options || []).find(option => option.available !== false) || (item.options || [])[0] || { id: "default", name: "عادي", price: itemPrice(item) };
  }

  function assistantAvailabilityText(item) {
    const price = itemPrice(item);
    if (!isItemOrderable(item)) {
      return `عذرًا حبيبي، ${item.name} هسه مو متوفر ❌\nتكدر تختار صنف ثاني من المنيو.`;
    }
    return `إي حبيبي متوفر ${item.name} ✅\nالسعر يبدأ من: ${K.fmt(price)}\nتحب أضيفه للسلة؟`;
  }

  function assistantOffersText() {
    const offers = assistantItems().filter(item => item.isOffer && item.available !== false);
    if (!offers.length) return "حبيبي هسه ماكو عروض مفعلة، بس المنيو كله يمك وتشوف الأسعار مباشرة 🌹";
    return `عندنا هاي العروض 🔥\n${offers.slice(0, 5).map(item => {
      const oldPrice = Number(item.oldPrice || 0);
      return `• ${item.name}: ${K.fmt(itemPrice(item))}${oldPrice ? ` بدل ${K.fmt(oldPrice)}` : ""}`;
    }).join("\n")}`;
  }

  function assistantCategoriesText() {
    const categories = activeCategories();
    if (!categories.length) return "حبيبي المنيو بعده ما محمل عندي. جرب بعد لحظات.";
    return `هلا حبيبي 🌹 عدنا هاي الفئات:\n${categories.map(category => `• ${category.name}`).join("\n")}\nتحب أعرضلك أصناف أي فئة؟`;
  }

  function assistantCategoryItemsText(category) {
    const items = activeItems(category.id).slice(0, 8);
    if (!items.length) return `حبيبي فئة ${category.name} ما بيها أصناف متاحة هسه.`;
    return `هاي أصناف ${category.name}:\n${items.map(item => `• ${item.name} - ${isItemOrderable(item) ? K.fmt(itemPrice(item)) : "غير متوفر"}`).join("\n")}`;
  }

  function assistantRecommendation() {
    const popular = state.popularSales.map(row => assistantItems().find(item => item.id === row.id || item.id === row.itemId)).filter(Boolean).filter(isItemOrderable);
    const fallback = assistantItems().filter(isItemOrderable).slice(0, 3);
    const list = (popular.length ? popular : fallback).slice(0, 3);
    if (!list.length) return "حبيبي هسه ما عندي اقتراح واضح، شوف الفئات واختار اللي يعجبك 🌹";
    return `إذا تريد نصيحتي 🔥 جرّب:\n${list.map(item => `• ${item.name} - ${K.fmt(itemPrice(item))}`).join("\n")}`;
  }

  function assistantRestaurantInfo(query) {
    const s = state.settings;
    if (query.includes("رقم") || query.includes("هاتف") || query.includes("اتصال")) {
      const phones = (s.phones || []).filter(Boolean);
      return `تدلل حبيبي، تكدر تتواصل ويانه على:\n${phones.join("\n") || s.whatsappNumber || "ماكو رقم محفوظ حاليًا"}`;
    }
    if (query.includes("وين") || query.includes("مكان") || query.includes("عنوان")) {
      return `مكانا: ${s.address || "العنوان غير محفوظ حاليًا"} 📍`;
    }
    if (query.includes("دوام") || query.includes("مفتوح") || query.includes("مغلق") || query.includes("وقت")) {
      const info = restaurantOpenInfo();
      return `${info.open ? "إي حبيبي مفتوحين هسه 🔥" : "حاليًا مغلقين"}\nالدوام: ${s.workingHours || `${s.openTime || ""} - ${s.closeTime || ""}`}`;
    }
    if (query.includes("دليفري") || query.includes("توصيل")) {
      return s.deliveryEnabled ? `إي حبيبي عدنا دليفري 🚗\nنطاق التوصيل تقريبًا ${s.deliveryRadiusKm || 7} كم، وأقل أجور تبدأ من ${K.fmt(s.deliveryFirstKmFee || s.deliveryFee || 1000)}.` : "حبيبي الدليفري غير مفعل حاليًا.";
    }
    return "";
  }

  function assistantReply(message) {
    const query = normalizeArabic(message);
    const info = assistantRestaurantInfo(query);
    if (info) return { text: info };
    if (query.includes("شلون") || query.includes("اطلب") || query.includes("طلب")) {
      return { text: "تدلل 🌹 اختار الأصناف من المنيو، ضيفها للسلة، بعدها اختار نوع الطلب: صالة، سفري، أو دليفري، واضغط إرسال الطلب." };
    }
    if (query.includes("عرض") || query.includes("عروض")) return { text: assistantOffersText() };
    if (query.includes("شنو تنصح") || query.includes("اقترح") || query.includes("ما اعرف")) return { text: assistantRecommendation() };
    if (query.includes("شنو موجود") || query.includes("شنو عندكم") || query.includes("الفئات") || query === "شنو") return { text: assistantCategoriesText() };
    const category = findAssistantCategory(message);
    if (category && !findAssistantItem(message)) return { text: assistantCategoryItemsText(category) };
    const item = findAssistantItem(message);
    if (item) return { text: assistantAvailabilityText(item), itemId: isItemOrderable(item) ? item.id : "" };
    return { text: "أعتذر حبيبي، هذا الصنف غير متوفر حاليًا ❌" };
  }

  function sendAssistantMessage(text) {
    const message = String(text || "").trim();
    if (!message) return;
    state.assistantMessages.push({ from: "user", text: message });
    state.assistantMessages.push({ from: "bot", ...assistantReply(message) });
    state.assistantMessages = state.assistantMessages.slice(-30);
    save();
    render();
  }

  function addItemOptionToCart(item, option = firstAvailableOption(item)) {
    const cartId = `${item.id}_${option.id || "default"}`;
    const found = state.cart.find(line => line.cartId === cartId);
    if (found) found.quantity += 1;
    else state.cart.push({ cartId, itemId: item.id, optionId: option.id || "default", categoryId: item.categoryId, name: item.name, optionName: option.name || "عادي", price: Number(option.price || itemPrice(item) || 0), quantity: 1 });
    save();
  }

  function renderAssistant() {
    return `<button class="assistant-fab" data-action="assistantToggle">💬 اسأل كباب الديرة</button>
      <div class="assistant-widget ${state.assistantOpen ? "open" : ""}">
        <section class="assistant-panel">
          <div class="assistant-head">
            <div><strong>مساعد كباب الديرة</strong><span>أسعار، توفر، عروض، دليفري</span></div>
            <button class="ghost-btn" data-action="assistantClose">إغلاق</button>
          </div>
          <div class="assistant-quick">
            ${["شنو عندكم؟", "شنو العروض؟", "شكد سعر كباب لحم؟", "وين مكانكم؟", "شلون أطلب؟", "عندكم دليفري؟", "شنو تنصحني؟"].map(q => `<button data-quick="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join("")}
          </div>
          <div class="assistant-messages">
            ${state.assistantMessages.map(msg => `<div class="assistant-msg ${msg.from === "user" ? "user" : "bot"}"><p>${escapeHtml(msg.text).replace(/\n/g, "<br>")}</p>${msg.itemId ? `<button class="assistant-add-btn" data-chat-add="${escapeHtml(msg.itemId)}">أضف للسلة</button>` : ""}${(msg.variants || []).length ? `<div class="assistant-variant-actions">${msg.variants.map(variant => `<button class="assistant-variant-btn" data-chat-add="${escapeHtml(variant.itemId)}" data-chat-option="${escapeHtml(variant.optionId || "default")}" ${variant.available ? "" : "disabled"}>${escapeHtml(variant.label)} <span>${variant.available ? `${K.fmt(variant.price)} | إضافة` : "غير متوفر"}</span></button>`).join("")}</div>` : ""}</div>`).join("")}
          </div>
          <div class="assistant-input">
            <input id="assistantInput" placeholder="اكتب: عندكم كباب لحم؟">
            <button class="primary-btn" data-action="assistantSend">إرسال</button>
          </div>
          <button class="assistant-clear" data-action="assistantClear">مسح المحادثة</button>
        </section>
      </div>`;
  }

  function normalizeArabic(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[ًٌٍَُِّْـ]/g, "")
      .replace(/[أإآا]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي")
      .replace(/ؤ/g, "و")
      .replace(/ئ/g, "ي")
      .replace(/گ/g, "ك")
      .replace(/چ/g, "ج")
      .replace(/دلفري|دلفرى|دليفري|دليفري/g, "دليفري")
      .replace(/تكة|تكه/g, "تكه")
      .replace(/ببسي|بيبسى/g, "بيبسي")
      .replace(/معلاك|معلاق/g, "معلاق")
      .replace(/اللحمه|اللحم/g, "لحم")
      .replace(/عندكم/g, "عدكم")
      .replace(/[^\u0600-\u06FFa-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function assistantItems() {
    return state.items.filter(item => item.deleted !== true && item.visible !== false);
  }

  function assistantTokenize(text) {
    const stop = new Set(["شنو", "شكد", "كم", "سعر", "بكم", "اريد", "اريدك", "عدكم", "عندكم", "اكو", "يوجد", "متوفر", "موجود", "حبيبي", "هذا", "هاي", "هسه", "من", "عن", "الي", "على", "ال", "هلو", "هلا", "مرحبا", "الو", "اي", "لا", "تمام", "زين"]);
    return normalizeArabic(text).split(" ").filter(word => word.length > 1 && !stop.has(word));
  }

  function assistantPhraseMatch(query, phrases) {
    const q = normalizeArabic(query);
    return phrases.some(phrase => {
      const normalized = normalizeArabic(phrase);
      return q === normalized || q.includes(normalized);
    });
  }

  function levenshteinDistance(a, b) {
    a = normalizeArabic(a);
    b = normalizeArabic(b);
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    const current = new Array(b.length + 1);
    for (let i = 1; i <= a.length; i++) {
      current[0] = i;
      for (let j = 1; j <= b.length; j++) {
        current[j] = Math.min(
          current[j - 1] + 1,
          previous[j] + 1,
          previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
      for (let j = 0; j <= b.length; j++) previous[j] = current[j];
    }
    return previous[b.length];
  }

  function similarityRatio(a, b) {
    a = normalizeArabic(a);
    b = normalizeArabic(b);
    const maxLength = Math.max(a.length, b.length);
    if (!maxLength) return 1;
    return 1 - (levenshteinDistance(a, b) / maxLength);
  }

  function itemSearchText(item) {
    const category = categoryById(item.categoryId);
    return normalizeArabic([item.name, item.description, category?.name, ...(item.options || []).map(o => o.name)].filter(Boolean).join(" "));
  }

  function assistantIndex() {
    const key = JSON.stringify({
      categories: state.categories.map(category => [category.id, category.name, category.active, category.hidden, category.deleted, category.orderVisibility]),
      items: state.items.map(item => [item.id, item.name, item.categoryId, item.available, item.visible, item.deleted, itemPrice(item), (item.options || []).map(option => [option.id, option.name, option.price, option.available])]),
      offers: state.items.map(item => [item.id, item.isOffer, item.oldPrice]),
      settings: [state.settings.restaurantName, state.settings.address, state.settings.workingHours, state.settings.deliveryEnabled, state.settings.deliveryRadiusKm]
    });
    if (assistantSearchCache && assistantSearchCacheKey === key) return assistantSearchCache;
    const items = assistantItems().map(item => ({
      item,
      name: normalizeArabic(item.name),
      text: itemSearchText(item),
      tokens: assistantTokenize([item.name, item.description, ...(item.options || []).map(option => option.name)].filter(Boolean).join(" "))
    }));
    const categories = activeCategories().map(category => ({
      category,
      name: normalizeArabic(category.name),
      tokens: assistantTokenize(category.name)
    }));
    assistantSearchCacheKey = key;
    assistantSearchCache = { items, categories };
    return assistantSearchCache;
  }

  function assistantIntent(query) {
    const q = normalizeArabic(query);
    if (assistantPhraseMatch(q, ["هلو", "هلا", "السلام عليكم", "مرحبا", "صباح الخير", "مساء الخير", "شلونكم", "ها حبيبي", "الو"])) return "greeting";
    if (assistantPhraseMatch(q, ["شكرا", "مشكور", "تسلم", "عاشت ايدكم", "تمام", "زين"])) return "thanks";
    if (assistantPhraseMatch(q, ["مع السلامه", "مع السلامة", "باي", "نشوفكم", "خوش"])) return "goodbye";
    if (/(شكوى|مشكله|تاخير|متاخر|غلط|بارد|مو زين|سيء|سيئ)/.test(q)) return "complaint";
    if (/(عرض|عروض|خصم|تخفيض)/.test(q)) return "offers";
    if (/(وين|مكان|عنوان|لوكيشن|موقع)/.test(q)) return "address";
    if (/(رقم|هاتف|موبايل|اتصال|تليفون|واتساب)/.test(q)) return "phone";
    if (/(دوام|مفتوح|مغلق|وقت|اوقات)/.test(q)) return "working_hours";
    if (/(دليفري|توصيل|يوصل|اجور|توصيل)/.test(q)) return "delivery";
    if (/(شلون|كيف|اطلب|طلب)/.test(q)) return "order_help";
    if (/(تنصح|اقترح|اختار|ما اعرف|شنو اكل)/.test(q)) return "recommendation";
    if (/(فئه|قسم|اقسام|شنو موجود|شنو عدكم|شنو عندكم)/.test(q) || q === "شنو") return "categories";
    if (/(سعر|شكد|بكم|كم|اسعار)/.test(q)) return "price";
    if (/(متوفر|موجود|عدكم|عندكم|اكو|يوجد)/.test(q)) return "availability";
    if (assistantTokenize(q).length) return "product_search";
    return "unknown";
  }

  function scoreAssistantEntry(query, entry) {
    const q = normalizeArabic(query);
    const words = assistantTokenize(q);
    if (!words.length && q.length < 4) return 0;
    let score = 0;
    if (entry.name && q.includes(entry.name)) score += 80;
    if (entry.name && entry.name.includes(q) && q.length > 2) score += 45;
    if (entry.name && q.length >= 3) {
      const ratio = similarityRatio(q, entry.name);
      if (ratio >= .7) score += Math.round(ratio * 70);
    }
    words.forEach(word => {
      if (entry.name.includes(word)) score += 14;
      if (entry.text?.includes(word)) score += 7;
      if (entry.tokens?.includes(word)) score += 5;
      if (word.length >= 3 && entry.tokens?.some(token => similarityRatio(word, token) >= .7)) score += 12;
    });
    if (words.length > 1 && words.every(word => entry.text?.includes(word) || entry.name.includes(word))) score += 24;
    return score;
  }

  function findAssistantItem(message) {
    const intent = assistantIntent(message);
    if (["greeting", "thanks", "goodbye", "complaint", "delivery", "address", "phone", "working_hours", "order_help", "offers", "recommendation", "categories"].includes(intent)) return null;
    if (normalizeArabic(message).length < 3) return null;
    const matches = assistantIndex().items
      .map(entry => ({ ...entry, score: scoreAssistantEntry(message, entry) }))
      .sort((a, b) => b.score - a.score);
    return matches[0]?.score >= 45 ? matches[0].item : null;
  }

  function findAssistantCategory(message) {
    const query = normalizeArabic(message);
    const aliases = [
      { words: ["لفه", "لفات", "ساندويش", "ساندويشات"], hint: "ساندويش" },
      { words: ["مشروب", "مشروبات", "بيبسي", "ماء"], hint: "مشروب" },
      { words: ["اضافه", "اضافات"], hint: "اضاف" },
      { words: ["نفر", "نفرات"], hint: "نفر" },
      { words: ["كباب وزن", "وزن"], hint: "وزن" }
    ];
    const alias = aliases.find(row => row.words.some(word => query.includes(normalizeArabic(word))));
    const categories = assistantIndex().categories.map(entry => {
      let score = scoreAssistantEntry(message, { ...entry, text: entry.name });
      if (alias && entry.name.includes(normalizeArabic(alias.hint))) score += 40;
      return { ...entry, score };
    }).sort((a, b) => b.score - a.score);
    return categories[0]?.score >= 16 ? categories[0].category : null;
  }

  function assistantVariantRank(label, item) {
    const text = normalizeArabic([label, item?.name, categoryById(item?.categoryId)?.name].filter(Boolean).join(" "));
    const order = [
      "شيش",
      "لفه",
      "نص نفر",
      "نفر",
      "ربع كيلو",
      "نصف كيلو",
      "3 4 كيلو",
      "ثلاثه ارباع كيلو",
      "كيلو",
      "عرض"
    ];
    const found = order.findIndex(key => text.includes(normalizeArabic(key)));
    return found >= 0 ? found : 50;
  }

  function assistantHasSpecificVariant(message) {
    const q = normalizeArabic(message);
    return /(شيش|لفه|نص نفر|نفر|ربع كيلو|نصف كيلو|3 4|ثلاثه ارباع|كيلو|دبل|عرض)/.test(q);
  }

  function assistantBaseTokens(message) {
    const variantWords = new Set(["شيش", "لفه", "نص", "نفر", "ربع", "نصف", "كيلو", "دبل", "عادي", "عرض", "واحد", "1", "3", "4"]);
    return assistantTokenize(message).filter(word => !variantWords.has(word));
  }

  function assistantVariantLabel(item, option) {
    const optionName = option?.name || "";
    const generic = ["", "عادي", "default"].includes(normalizeArabic(optionName));
    if (generic) return item.name;
    if (normalizeArabic(optionName).includes(normalizeArabic(item.name))) return optionName;
    if (assistantHasSpecificVariant(optionName)) return `${optionName} ${item.name}`.trim();
    return `${item.name} ${optionName}`.trim();
  }

  function assistantItemVariants(item) {
    const options = (item.options || []).length ? item.options : [{ id: "default", name: "عادي", price: itemPrice(item), available: true }];
    const itemAlreadyVariant = assistantHasSpecificVariant(item.name);
    const selectedOptions = itemAlreadyVariant ? [options.find(option => option.available !== false) || options[0]].filter(Boolean) : options;
    return selectedOptions.map(option => {
      const label = assistantVariantLabel(item, option);
      return {
        itemId: item.id,
        optionId: option.id || "default",
        item,
        label,
        price: Number(option.price || itemPrice(item) || 0),
        available: isItemOrderable(item) && option.available !== false,
        rank: assistantVariantRank(label, item)
      };
    });
  }

  function findRelatedAssistantVariants(message) {
    const baseTokens = assistantBaseTokens(message);
    if (!baseTokens.length) return [];
    const variants = assistantItems().flatMap(item => assistantItemVariants(item));
    const scored = variants.map(variant => {
      const text = normalizeArabic([variant.label, variant.item.name, itemSearchText(variant.item), categoryById(variant.item.categoryId)?.name].filter(Boolean).join(" "));
      let score = 0;
      baseTokens.forEach(word => {
        if (text.includes(word)) score += 22;
        if (word.length >= 3 && text.split(" ").some(token => similarityRatio(word, token) >= .7)) score += 18;
      });
      if (baseTokens.every(word => text.includes(word) || text.split(" ").some(token => similarityRatio(word, token) >= .7))) score += 36;
      return { ...variant, score };
    }).filter(variant => variant.score >= 36);
    const unique = new Map();
    scored.forEach(variant => {
      const key = `${variant.itemId}_${variant.optionId}`;
      const previous = unique.get(key);
      if (!previous || variant.score > previous.score) unique.set(key, variant);
    });
    return Array.from(unique.values()).sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.price - b.price;
    }).slice(0, 10);
  }

  function findAssistantVariant(message) {
    const variants = findRelatedAssistantVariants(message);
    if (!variants.length) return null;
    const q = normalizeArabic(message);
    return variants.map(variant => {
      const label = normalizeArabic(variant.label);
      let score = 0;
      if (q.includes(label) || label.includes(q)) score += 80;
      assistantTokenize(q).forEach(word => {
        if (label.includes(word)) score += 14;
        if (word.length >= 3 && label.split(" ").some(token => similarityRatio(word, token) >= .7)) score += 12;
      });
      return { ...variant, score };
    }).sort((a, b) => b.score - a.score)[0];
  }

  function assistantVariantGroupText(baseName, variants) {
    const available = variants.filter(variant => variant.available);
    const title = available.length ? `إي حبيبي عدنا ${baseName} ✅` : `عدنا ${baseName} بس هسه مو متوفر ❌`;
    return `${title}\nاختار النوع اللي تريده:\n\n${variants.map(variant => `• ${variant.label} — ${variant.available ? K.fmt(variant.price) : "غير متوفر ❌"}`).join("\n")}\n\nتحب أضيفلك أي واحد للسلة؟`;
  }

  function firstAvailableOption(item) {
    return (item.options || []).find(option => option.available !== false) || (item.options || [])[0] || { id: "default", name: "عادي", price: itemPrice(item) };
  }

  function assistantUnavailableText(item) {
    const alternatives = activeItems(item.categoryId).filter(row => row.id !== item.id && isItemOrderable(row)).slice(0, 2);
    const suggestion = alternatives.length ? `\nبس أكدر أقترحلك: ${alternatives.map(row => row.name).join(" أو ")}.` : "";
    return `حبيبي ${item.name} هسه غير متوفر ❌${suggestion}`;
  }

  function assistantAvailabilityText(item, intent = "availability") {
    if (!isItemOrderable(item)) return assistantUnavailableText(item);
    const price = K.fmt(itemPrice(item));
    if (intent === "price") return `${item.name} متوفر ✅\nالسعر: ${price}`;
    return `إي حبيبي ${item.name} متوفر ✅\nالسعر: ${price}\nتحب أضيفه للسلة؟`;
  }

  function assistantOffersText() {
    const offers = assistantItems().filter(item => item.isOffer && item.available !== false).slice(0, 5);
    if (!offers.length) return "هسه ماكو عروض مفعّلة بالنظام حبيبي.";
    return `إي حبيبي 🔥\n${offers.map(item => {
      const oldPrice = Number(item.oldPrice || 0);
      return `${item.name}: ${K.fmt(itemPrice(item))}${oldPrice ? ` بدل ${K.fmt(oldPrice)}` : ""}`;
    }).join("\n")}`;
  }

  function assistantCategoriesText() {
    const categories = activeCategories();
    if (!categories.length) return "هالمعلومة مو مضافة بالنظام حبيبي.";
    return `هلا حبيبي 🌹 عدنا هاي الفئات:\n${categories.map(category => `• ${category.name}`).join("\n")}\nتحب أعرضلك أصناف أي فئة؟`;
  }

  function assistantCategoryItemsText(category) {
    const items = activeItems(category.id).slice(0, 8);
    if (!items.length) return `حبيبي فئة ${category.name} ما بيها أصناف متاحة هسه.`;
    return `عدنا ${category.name}:\n${items.map(item => `• ${item.name} — ${isItemOrderable(item) ? K.fmt(itemPrice(item)) : "غير متوفر"}`).join("\n")}`;
  }

  function assistantPriceOverview() {
    const items = activeCategories().flatMap(category => activeItems(category.id)).filter(isItemOrderable).slice(0, 8);
    if (!items.length) return "هالمعلومة مو مضافة بالنظام حبيبي.";
    return `هاي بعض الأسعار المتوفرة:\n${items.map(item => `• ${item.name} — ${K.fmt(itemPrice(item))}`).join("\n")}\nاكتب اسم الصنف إذا تريد سعر محدد.`;
  }

  function assistantRecommendation() {
    const popular = state.popularSales.map(row => assistantItems().find(item => item.id === row.id || item.id === row.itemId)).filter(Boolean).filter(isItemOrderable);
    const fallback = assistantItems().filter(isItemOrderable).slice(0, 3);
    const list = (popular.length ? popular : fallback).slice(0, 3);
    if (!list.length) return "هالمعلومة مو مضافة بالنظام حبيبي.";
    return `إذا تريد نصيحتي 🔥 جرّب:\n${list.map(item => `• ${item.name} — ${K.fmt(itemPrice(item))}`).join("\n")}`;
  }

  function assistantRestaurantInfo(query, intent = assistantIntent(query)) {
    const s = state.settings;
    if (intent === "phone") {
      const phones = (s.phones || []).filter(Boolean);
      return `تدلل حبيبي، تكدر تتواصل ويانه على:\n${phones.join("\n") || s.whatsappNumber || "هالمعلومة مو مضافة بالنظام حبيبي."}`;
    }
    if (intent === "address") return `مكانا: ${s.address || "هالمعلومة مو مضافة بالنظام حبيبي."} 📍`;
    if (intent === "working_hours") {
      const info = restaurantOpenInfo();
      return `${info.open ? "إي حبيبي مفتوحين هسه 🔥" : "حاليًا مغلقين"}\nالدوام: ${s.workingHours || `${s.openTime || ""} - ${s.closeTime || ""}` || "هالمعلومة مو مضافة بالنظام حبيبي."}`;
    }
    if (intent === "delivery") {
      return s.deliveryEnabled ? `إي حبيبي عدنا دليفري 🚗\nنطاق التوصيل تقريبًا ${s.deliveryRadiusKm || 7} كم، وأقل أجور تبدأ من ${K.fmt(s.deliveryFirstKmFee || s.deliveryFee || 1000)}.` : "حبيبي الدليفري غير مفعل حاليًا.";
    }
    return "";
  }

  function assistantLooksLikeItemQuestion(query) {
    const q = normalizeArabic(query);
    const intent = assistantIntent(q);
    if (["greeting", "thanks", "goodbye", "complaint", "unknown"].includes(intent)) return false;
    return /(سعر|شكد|بكم|متوفر|موجود|عدكم|عندكم|اكو)/.test(q) && assistantTokenize(q).length > 0;
  }

  function assistantFallbackText(query) {
    const q = normalizeArabic(query);
    if (!q) return "حبيبي اكتبلي شنو تريد تعرف عن المنيو 🌹";
    if (/(سياسه|رياضه|اخبار|برمجه|دراسه|طقس|اغنيه|فلم|فيلم)/.test(q)) {
      return "آني أگدر أساعدك فقط بأمور كباب الديرة والمنيو والطلبات حبيبي 🌹";
    }
    return "ما فهمت عليك بالضبط حبيبي 🌹\nتكدر تسألني عن:\nالأسعار، الأصناف، العروض، الدليفري، العنوان، أو طريقة الطلب.";
  }

  function assistantReply(message) {
    const query = normalizeArabic(message);
    const intent = assistantIntent(query);
    if (intent === "greeting") return { text: "هلا وغلا حبيبي 🌹\nآني مساعد كباب الديرة، أگدر أساعدك بالأسعار، التوفر، العروض، الدليفري، والفئات.\nشنو تحب تعرف؟" };
    if (intent === "thanks") return { text: "تدلل حبيبي 🌹\nأي شي تحتاجه عن المنيو آني حاضر." };
    if (intent === "goodbye") return { text: "نورتنا حبيبي 🌹\nبانتظار طلبك بأي وقت." };
    if (intent === "complaint") return { text: "آسفين حبيبي 🌹 اكتبلي تفاصيل المشكلة أو اتصل بالمطعم حتى نتابعها وياك." };
    const relatedVariants = findRelatedAssistantVariants(message);
    if (relatedVariants.length && ["price", "availability", "product_search"].includes(intent)) {
      const requestedVariant = assistantHasSpecificVariant(message) ? findAssistantVariant(message) : null;
      if (requestedVariant && requestedVariant.score >= 50) {
        const text = requestedVariant.available
          ? `${requestedVariant.label} متوفر ✅\nالسعر: ${K.fmt(requestedVariant.price)}\nتحب أضيفه للسلة؟`
          : `${requestedVariant.label} حاليًا مو متوفر ❌`;
        return { text, variants: [requestedVariant] };
      }
      if (relatedVariants.length > 1 || !assistantHasSpecificVariant(message)) {
        const baseName = assistantBaseTokens(message).join(" ") || "هذا الصنف";
        return { text: assistantVariantGroupText(baseName, relatedVariants), variants: relatedVariants };
      }
    }
    const item = findAssistantItem(message);
    if (item && (intent === "price" || intent === "availability" || intent === "product_search")) {
      return { text: assistantAvailabilityText(item, intent), itemId: isItemOrderable(item) ? item.id : "" };
    }
    const category = findAssistantCategory(message);
    if (category && (intent === "category" || intent === "categories" || intent === "product_search")) return { text: assistantCategoryItemsText(category) };
    const info = assistantRestaurantInfo(query, intent);
    if (info) return { text: info };
    if (intent === "order_help") return { text: "تدلل 🌹 اختار الأصناف من المنيو، ضيفها للسلة، بعدها اختار نوع الطلب: صالة، سفري، أو دليفري، واضغط إرسال الطلب." };
    if (intent === "offers") return { text: assistantOffersText() };
    if (intent === "recommendation") return { text: assistantRecommendation() };
    if (intent === "categories") return { text: assistantCategoriesText() };
    if (intent === "price") return { text: assistantPriceOverview() };
    if (assistantLooksLikeItemQuestion(query)) return { text: "ما لكيت هذا الصنف بالمنيو حبيبي.\nجرّب تكتب الاسم بشكل ثاني أو اختار من الفئات." };
    return { text: assistantFallbackText(query) };
  }

  function sendAssistantMessage(text) {
    const message = String(text || "").trim();
    if (!message) return;
    state.assistantMessages.push({ from: "user", text: message });
    state.assistantTyping = true;
    state.assistantMessages = state.assistantMessages.slice(-30);
    save();
    render();
    window.setTimeout(() => {
      state.assistantMessages.push({ from: "bot", ...assistantReply(message) });
      state.assistantMessages = state.assistantMessages.slice(-30);
      state.assistantTyping = false;
      save();
      render();
    }, 260);
  }

  function renderAssistant() {
    const quickQuestions = ["شنو عندكم؟", "شنو العروض؟", "شكد الأسعار؟", "وين مكانكم؟", "عندكم دليفري؟", "شنو تنصحني؟"];
    return `<button class="assistant-fab" data-action="assistantToggle">💬 اسألني عن المنيو</button>
      <div class="assistant-widget ${state.assistantOpen ? "open" : ""}">
        <section class="assistant-panel">
          <div class="assistant-head">
            <div><strong>مساعد كباب الديرة</strong><span>أسعار، توفر، عروض، دليفري</span></div>
            <button class="ghost-btn" data-action="assistantClose">إغلاق</button>
          </div>
          <div class="assistant-quick">
            ${quickQuestions.map(q => `<button data-quick="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join("")}
          </div>
          <div class="assistant-messages">
            ${state.assistantMessages.map(msg => `<div class="assistant-msg ${msg.from === "user" ? "user" : "bot"}"><p>${escapeHtml(msg.text).replace(/\n/g, "<br>")}</p>${msg.itemId ? `<button class="assistant-add-btn" data-chat-add="${escapeHtml(msg.itemId)}">أضف للسلة</button>` : ""}${(msg.variants || []).length ? `<div class="assistant-variant-actions">${msg.variants.map(variant => `<button class="assistant-variant-btn" data-chat-add="${escapeHtml(variant.itemId)}" data-chat-option="${escapeHtml(variant.optionId || "default")}" ${variant.available ? "" : "disabled"}>${escapeHtml(variant.label)} <span>${variant.available ? K.fmt(variant.price) : "غير متوفر"}</span></button>`).join("")}</div>` : ""}</div>`).join("")}
            ${state.assistantTyping ? `<div class="assistant-msg bot"><p>دا أفتشلك...</p><span class="assistant-typing"><i></i><i></i><i></i></span></div>` : ""}
          </div>
          <div class="assistant-input">
            <input id="assistantInput" placeholder="اسأل عن صنف أو سعر...">
            <button class="primary-btn" data-action="assistantSend">إرسال</button>
          </div>
          <button class="assistant-clear" data-action="assistantClear">مسح المحادثة</button>
        </section>
      </div>`;
  }

  function renderItemDrawer() {
    const item = state.selectedItem;
    if (!item) return `<div class="drawer"></div>`;
    return `<div class="drawer open"><div class="drawer-panel stack">
      <div class="toolbar"><h2>${escapeHtml(item.name)}</h2><button class="ghost-btn" data-action="closeItem">إغلاق</button></div>
      <p class="muted">${escapeHtml(item.description || "اختر أحد الخيارات")}</p>
      ${((item.options || []).length ? item.options : [{ id: "default", name: "عادي", price: 0, available: true }]).filter(o => o.available !== false).map(option => `
        <button class="option-row" data-add="${item.id}" data-option="${option.id}">
          <strong>${escapeHtml(option.name)}</strong><span class="price">${K.fmt(option.price)}</span>
        </button>`).join("")}
    </div></div>`;
  }

  async function sendOrder() {
    const t = totals();
    state.errors = {};
    state.customer.phone = cleanIraqiPhone(state.customer.phone);
    if (!state.cart.length) state.errors.cart = "السلة فارغة.";
    if (!restaurantOpenInfo().open) state.errors.general = state.settings.closedMessage || "المطعم مغلق حاليًا.";
    if (!state.customer.name.trim()) state.errors.name = "أدخل اسم الزبون.";
    if (!isValidIraqiPhone(state.customer.phone)) state.errors.phone = "الرجاء إدخال رقم هاتف عراقي صحيح يبدأ بـ 07 أو +9647";
    if (state.orderType === "dinein" && !state.tableNumber.trim()) state.errors.general = "أدخل رقم الطاولة.";
    if (state.orderType === "delivery" && !state.customer.address.trim()) state.errors.address = "أدخل عنوان التوصيل.";
    if (disallowedCartItems().length) state.errors.general = "بعض الأصناف غير متاحة لهذا النوع من الطلبات. احذفها من السلة أو غيّر نوع الطلب.";
    if (Object.keys(state.errors).length) {
      save();
      const firstError = state.errors.general || state.errors.cart || state.errors.name || state.errors.phone || state.errors.address || "تحقق من معلومات الطلب.";
      render();
      return setMessage(firstError, "error-notice");
    }
    if (state.orderType === "delivery") {
      if (!state.settings.deliveryEnabled) return setMessage("الدليفري غير متاح حاليًا.", "error-notice");
      if (!validCoords(state.customer.lat, state.customer.lng)) return setMessage("حدد موقعك على الخريطة أو أدخل الإحداثيات قبل إرسال الطلب.", "error-notice");
      if (!state.route?.distanceKm) {
        await requestRoute();
        const updated = totals();
        if (!updated.distance) return setMessage("تعذر حساب مسافة الطريق. تحقق من إعدادات الخرائط أو الموقع.", "error-notice");
      }
      const checkedTotals = totals();
      if (checkedTotals.distance > Number(state.settings.deliveryRadiusKm || 7)) return setMessage("عذرًا، موقعك خارج نطاق التوصيل المتاح.", "error-notice");
    }
    if (!db) return setMessage("أضف إعدادات Firebase حتى يتم حفظ الطلب في Firestore.", "error-notice");

    const pendingWhatsappWindow = whatsappPhone(state.settings.whatsappNumber) ? window.open("about:blank", "_blank") : null;
    state.isSending = true;
    state.message = `<div class="notice">جاري إرسال الطلب إلى المطعم...</div>`;
    render();
    try {
      const finalTotals = totals();
      const payload = {
        customer: { ...state.customer, phone: cleanIraqiPhone(state.customer.phone) },
        orderType: state.orderType,
        tableNumber: state.orderType === "dinein" ? state.tableNumber : "",
        items: state.cart,
        subtotal: finalTotals.subtotal,
        deliveryFee: finalTotals.deliveryFee,
        rawDeliveryFee: finalTotals.rawDeliveryFee,
        roundedDeliveryFee: finalTotals.roundedDeliveryFee,
        roundingMethod: finalTotals.roundingMethod,
        total: finalTotals.total,
        distanceKm: finalTotals.distance || 0,
        routeDurationMin: finalTotals.durationMin || 0,
        routeProvider: state.route?.provider || "",
        routeGeometryJson: routeGeometryForStorage(),
        status: "جديد",
        source: window.matchMedia("(display-mode: standalone)").matches ? "APK / PWA" : "صفحة الزبون",
        paymentStatus: "دفع عند الاستلام",
        priority: "عادي",
        notes: state.customer.notes || "",
        statusHistory: [{ status: "جديد", atMs: Date.now(), by: "customer" }],
        archived: false,
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        createdAtMs: Date.now()
      };
      const doc = await db.collection("orders").add(payload);
      savePreviousOrder(payload);
      await saveCustomerOrderArchive(doc.id, payload);
      updatePopularItems(payload).catch(error => console.warn("Popular items update failed", error));
      try {
        await db.collection("public_order_status").doc(doc.id).set({
        status: "جديد",
        total: finalTotals.total,
        orderType: state.orderType,
        customerName: payload.customer.name || "",
        customerPhone: payload.customer.phone || "",
        customerAddress: payload.customer.address || payload.tableNumber || "",
        driverName: "",
        driverPhone: "",
        createdAtMs: payload.createdAtMs,
        updatedAtMs: Date.now()
        });
      } catch (statusError) {
        console.warn("Order status tracking write failed", statusError);
      }
      const whatsappUrl = orderWhatsappUrl(doc.id, payload);
      state.lastOrderId = doc.id;
      localStorage.setItem("kd_last_order_id", doc.id);
      state.cart = [];
      state.message = `<div class="success-notice">تم إرسال طلبك بنجاح. يمكنك تتبع حالته من زر تتبع الطلب.</div>`;
      state.view = "track";
      subscribeLastOrder();
      if (whatsappUrl && pendingWhatsappWindow) pendingWhatsappWindow.location.href = whatsappUrl;
      else if (whatsappUrl) window.open(whatsappUrl, "_blank");
    } catch (error) {
      if (pendingWhatsappWindow) pendingWhatsappWindow.close();
      const details = error && error.code ? ` (${error.code})` : "";
      const message = error?.message ? ` - ${escapeHtml(error.message)}` : "";
      state.message = `<div class="error-notice">تعذر إرسال الطلب${details}${message}. تأكد من نشر Firestore Rules الموجودة في ملف firestore-rules.txt.</div>`;
      console.error("Order submit failed", error);
    } finally {
      state.isSending = false;
      render();
    }
  }

  function savePreviousOrder(payload) {
    state.previousOrder = {
      items: payload.items,
      orderType: payload.orderType,
      tableNumber: payload.tableNumber || "",
      savedAtMs: Date.now()
    };
    localStorage.setItem("kd_previous_order", JSON.stringify(state.previousOrder));
  }

  async function updatePopularItems(payload) {
    if (!db) return;
    const batch = db.batch();
    (payload.items || []).forEach(item => {
      const ref = db.collection("public_popular_items").doc(item.itemId || item.id);
      batch.set(ref, {
        itemId: item.itemId || item.id,
        name: item.name || "",
        categoryId: item.categoryId || "",
        quantity: firebase.firestore.FieldValue.increment(Number(item.quantity || 1)),
        count: firebase.firestore.FieldValue.increment(1),
        updatedAtMs: Date.now()
      }, { merge: true });
    });
    await batch.commit();
  }

  function whatsappPhone(raw) {
    let digits = String(raw || "").replace(/\D/g, "");
    if (digits.startsWith("00")) digits = digits.slice(2);
    if (digits.startsWith("0")) digits = `964${digits.slice(1)}`;
    if (!digits.startsWith("964") && digits.length === 10) digits = `964${digits}`;
    return digits;
  }

  function restaurantWhatsappNumber() {
    return whatsappPhone(state.settings.whatsappNumber || "07838468817");
  }

  function restaurantWhatsappUrl(text = "") {
    const phone = restaurantWhatsappNumber();
    if (!phone) return "";
    return `https://wa.me/${phone}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
  }

  function restaurantWhatsappAppUrl(text = "") {
    const phone = restaurantWhatsappNumber();
    if (!phone) return "";
    return `whatsapp://send?phone=${phone}${text ? `&text=${encodeURIComponent(text)}` : ""}`;
  }

  function orderTypeLabel(type) {
    return { delivery: "دليفري", takeaway: "سفري", dinein: "صالة" }[type] || type || "غير محدد";
  }

  function customerLocationUrl(customer = state.customer) {
    if (customer.lat && customer.lng) return `https://www.google.com/maps?q=${customer.lat},${customer.lng}`;
    return customer.mapsUrl || "";
  }

  function whatsappText(orderId, payload) {
    const location = customerLocationUrl(payload.customer || {});
    const lines = [
      `طلب جديد من كباب الديرة`,
      `رقم الطلب: ${orderId}`,
      `الاسم: ${payload.customer?.name || ""}`,
      `الهاتف: ${payload.customer?.phone || ""}`,
      `نوع الطلب: ${orderTypeLabel(payload.orderType)}`,
      `العنوان: ${payload.customer?.address || payload.tableNumber || ""}`,
      location ? `موقع الزبون: ${location}` : "موقع الزبون: غير محدد",
      "",
      "الأصناف:"
    ];
    (payload.items || []).forEach(item => {
      lines.push(`- ${item.name || ""}${item.optionName ? ` / ${item.optionName}` : ""} Ã— ${item.quantity || 1} = ${K.fmt(Number(item.price || 0) * Number(item.quantity || 1))}`);
      if (item.addons) lines.push(`  الإضافات: ${item.addons}`);
      if (item.notes) lines.push(`  ملاحظة: ${item.notes}`);
    });
    if (payload.notes) lines.push("", `ملاحظات: ${payload.notes}`);
    lines.push("");
    lines.push(`أجور التوصيل: ${K.fmt(payload.deliveryFee || 0)}`);
    lines.push(`الإجمالي النهائي: ${K.fmt(payload.total || 0)}`);
    return lines.join("\n");
  }

  function orderWhatsappUrl(orderId, payload) {
    return restaurantWhatsappAppUrl(whatsappText(orderId, payload));
  }

  function subscribe() {
    applyMenuPayload(K.localSync.read());
    K.localSync.subscribe(applyMenuPayload);
    render();
    if (!db) {
      return;
    }
    db.collection("categories").onSnapshot(s => {
      const categories = s.docs.map(d => ({ id: d.id, ...d.data() }));
      state.remoteCategoryCount = categories.length;
      state.categories = categories.filter(category => category.deleted !== true);
      localStorage.setItem("kd_cached_categories", JSON.stringify(state.categories));
      state.firebaseError = "";
      render();
    }, () => {
      state.firebaseError = "تعذر قراءة الفئات من Firebase. غالبًا تحتاج تحديث Firestore Rules للسماح بقراءة المنيو.";
      render();
    });
    db.collection("items").onSnapshot(s => {
      const items = s.docs.map(d => ({ id: d.id, ...d.data() }));
      state.remoteItemCount = items.length;
      state.items = items.filter(item => item.deleted !== true);
      localStorage.setItem("kd_cached_items", JSON.stringify(state.items));
      state.firebaseError = "";
      render();
    }, () => {
      state.firebaseError = "تعذر قراءة الأصناف من Firebase. راجع Firestore Rules في ملف README.";
      render();
    });
    db.collection("settings").doc("main").onSnapshot(d => {
      state.settings = { ...K.settingsSeed, ...(d.exists ? d.data() : {}) };
      localStorage.setItem("kd_cached_settings", JSON.stringify(state.settings));
      render();
      if (state.orderType === "delivery") scheduleRouteCalculation();
    }, () => {
      state.firebaseError = "تعذر قراءة إعدادات المطعم من Firebase. راجع Firestore Rules في ملف README.";
      render();
    });
    db.collection("public_popular_items").onSnapshot(s => {
      state.popularSales = s.docs.map(d => ({ id: d.id, ...d.data() }));
      localStorage.setItem("kd_popular_sales", JSON.stringify(state.popularSales));
      render();
    }, () => {});
    subscribeLastOrder();
    subscribeCustomerOrders();
  }

  function subscribeLastOrder() {
    if (!db || !state.lastOrderId) return;
    db.collection("public_order_status").doc(state.lastOrderId).onSnapshot(d => {
      state.lastOrder = d.exists ? { id: d.id, ...d.data() } : null;
      if (state.view === "track") render();
    });
  }

  function subscribeCustomerOrders() {
    state.customerOrderUnsubs.forEach(unsub => { try { unsub(); } catch {} });
    state.customerOrderUnsubs = [];
    if (!db) return;
    const ids = Array.from(new Set(state.customerOrderIds || [])).slice(0, 20);
    ids.forEach(id => {
      const unsub = db.collection("public_customer_orders").doc(id).onSnapshot(doc => {
        if (doc.exists) rememberCustomerOrder({ id: doc.id, ...doc.data() });
        if (state.view === "orders") render();
      }, () => {});
      state.customerOrderUnsubs.push(unsub);
    });
    const phone = cleanIraqiPhone(state.customer.phone);
    if (/^9647\d{9}$/.test(phone)) {
      const unsub = db.collection("public_customer_orders").where("customerPhone", "==", phone).limit(30).onSnapshot(snapshot => {
        snapshot.docs.forEach(doc => rememberCustomerOrder({ id: doc.id, ...doc.data() }));
        if (state.view === "orders") render();
      }, () => {});
      state.customerOrderUnsubs.push(unsub);
    }
  }

  app.addEventListener("click", async event => {
    const el = event.target.closest("[data-action],[data-type],[data-category],[data-item],[data-add],[data-chat-add],[data-quick],[data-inc],[data-dec]");
    if (!el) return;
    if (el.dataset.action === "toggleMenu") {
      state.menuOpen = !state.menuOpen;
      render();
      return;
    }
    if (el.dataset.action === "closeMenu") {
      state.menuOpen = false;
      render();
      return;
    }
    if (state.menuOpen && ["back", "track", "orders", "profile", "chooseType", "checkout"].includes(el.dataset.action || "")) {
      state.menuOpen = false;
    }
    if (el.dataset.action === "startOrder") {
      state.screen = "orderType";
      render();
      return;
    }
    if (el.dataset.action === "backWelcome") {
      state.screen = "welcome";
      render();
      return;
    }
    if (el.dataset.action === "chooseType") {
      state.screen = "orderType";
      render();
      return;
    }
    if (el.dataset.action === "installApp") {
      if (!deferredInstallPrompt) {
        setMessage("إذا لم يظهر زر التثبيت، افتح قائمة المتصفح واختر: إضافة إلى الشاشة الرئيسية.", "notice");
        return;
      }
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice.catch(() => null);
      deferredInstallPrompt = null;
      state.canInstallApp = false;
      setMessage(choice?.outcome === "accepted" ? "تم بدء تثبيت التطبيق." : "يمكنك تثبيت التطبيق لاحقًا من المتصفح.", choice?.outcome === "accepted" ? "success-notice" : "notice");
      render();
      return;
    }
    if (el.dataset.type) {
      state.orderType = el.dataset.type;
      if (state.selectedCategory && !activeCategories().some(category => category.id === state.selectedCategory)) {
        state.selectedCategory = "";
        state.view = "categories";
      }
      state.screen = "menu";
      state.view = "categories";
      render();
      if (state.orderType === "delivery") scheduleRouteCalculation();
    }
    if (el.dataset.action === "reorderLast") {
      if (!state.previousOrder?.items?.length) return setMessage("لا يوجد طلب سابق محفوظ", "error-notice");
      state.cart = state.previousOrder.items.map(item => ({ ...item, cartId: item.cartId || `${item.itemId || item.id}_${item.optionId || Date.now()}` }));
      state.orderType = state.previousOrder.orderType || state.orderType;
      state.tableNumber = state.previousOrder.tableNumber || state.tableNumber;
      state.view = "checkout";
      setMessage("تمت إضافة آخر طلب إلى السلة. يمكنك تعديله قبل الإرسال.", "success-notice");
      return;
    }
    if (el.dataset.category) { state.selectedCategory = el.dataset.category; state.view = "items"; render(); }
    if (el.dataset.item) {
      const item = state.items.find(i => i.id === el.dataset.item);
      const category = item ? categoryById(item.categoryId) : null;
      if (category && !categoryAllowedForOrder(category)) return setMessage("هذا الصنف غير متاح لهذا النوع من الطلبات.", "error-notice");
      if (!item || !isItemOrderable(item)) return setMessage("هذا الصنف غير متوفر حاليًا.", "error-notice");
      state.selectedItem = item;
      render();
    }
    if (el.dataset.add) {
      const item = state.items.find(i => i.id === el.dataset.add);
      const category = item ? categoryById(item.categoryId) : null;
      if (!item || !category || !categoryAllowedForOrder(category)) return setMessage("هذا الصنف غير متاح لهذا النوع من الطلبات.", "error-notice");
      const option = (item.options || []).find(o => o.id === el.dataset.option) || { id: "default", name: "عادي", price: 0 };
      addItemOptionToCart(item, option);
      state.selectedItem = null;
      render();
    }
    if (el.dataset.chatAdd) {
      const item = state.items.find(i => i.id === el.dataset.chatAdd);
      if (!item || !isItemOrderable(item)) return;
      const option = (item.options || []).find(row => (row.id || "default") === (el.dataset.chatOption || "default")) || firstAvailableOption(item);
      if (option.available === false) return;
      addItemOptionToCart(item, option);
      const label = assistantVariantLabel(item, option);
      state.assistantMessages.push({ from: "bot", text: `تمت إضافة ${label} للسلة ✅` });
      save();
      render();
    }
    if (el.dataset.inc || el.dataset.dec) {
      const cartId = el.dataset.inc || el.dataset.dec;
      const line = state.cart.find(i => i.cartId === cartId);
      if (line) line.quantity += el.dataset.inc ? 1 : -1;
      state.cart = state.cart.filter(i => i.quantity > 0);
      render();
    }
    if (el.dataset.action === "back") { state.view = state.selectedCategory ? "categories" : "categories"; state.selectedCategory = ""; render(); }
    if (el.dataset.action === "home") { state.view = "categories"; state.selectedCategory = ""; render(); }
    if (el.dataset.action === "checkout") { state.view = "checkout"; render(); }
    if (el.dataset.action === "reviewCart") { state.view = "checkout"; render(); }
    if (el.dataset.action === "removeUnavailableCart") { removeDisallowedCartItems(); }
    if (el.dataset.action === "orders") { subscribeCustomerOrders(); state.view = "orders"; render(); }
    if (el.dataset.action === "profile") { subscribeCustomerOrders(); state.view = "profile"; render(); }
    if (el.dataset.action === "saveProfile") {
      save();
      subscribeCustomerOrders();
      setMessage("تم حفظ ملفك الشخصي بنجاح.", "success-notice");
      state.view = "profile";
      render();
    }
    if (el.dataset.action === "refreshCustomerOrders") { subscribeCustomerOrders(); setMessage("تم تحديث أرشيف الطلبات.", "success-notice"); }
    if (el.dataset.action === "archiveDetails") { state.selectedCustomerOrderId = el.dataset.orderId || ""; render(); }
    if (el.dataset.action === "closeArchiveDetails") { state.selectedCustomerOrderId = ""; render(); }
    if (el.dataset.action === "reorderArchive") {
      const order = customerOrders().find(row => row.id === el.dataset.orderId);
      if (!order?.items?.length) return setMessage("لا توجد أصناف محفوظة داخل هذا الطلب.", "error-notice");
      state.cart = order.items.map(item => ({ ...item, cartId: item.cartId || `${item.itemId || item.id}_${item.optionId || Date.now()}_${Math.random().toString(16).slice(2)}` }));
      state.orderType = order.orderType || state.orderType;
      state.tableNumber = order.tableNumber || state.tableNumber;
      state.selectedCustomerOrderId = "";
      state.view = "checkout";
      setMessage("تمت إضافة الطلب السابق إلى السلة. يمكنك تعديله قبل الإرسال.", "success-notice");
      return;
    }
    if (el.dataset.action === "trackArchive") {
      state.lastOrderId = el.dataset.orderId || state.lastOrderId;
      localStorage.setItem("kd_last_order_id", state.lastOrderId);
      state.selectedCustomerOrderId = "";
      state.view = "track";
      subscribeLastOrder();
      render();
    }
    if (el.dataset.action === "track") { state.view = "track"; render(); }
    if (el.dataset.action === "refreshTrack") {
      subscribeLastOrder();
      state.trackMessage = "تم تحديث حالة الطلب.";
      render();
    }
    if (el.dataset.action === "restaurantInfo") {
      state.restaurantInfoOpen = true;
      render();
    }
    if (el.dataset.action === "closeRestaurantInfo") {
      state.restaurantInfoOpen = false;
      render();
    }
    if (el.dataset.action === "callCaptain") {
      await callCaptain();
    }
    if (el.dataset.action === "closeItem") { state.selectedItem = null; render(); }
    if (el.dataset.action === "sendOrder") {
      try {
        await sendOrder();
      } catch (error) {
        console.error("Unexpected order error", error);
        setMessage("حدث خطأ غير متوقع أثناء إرسال الطلب.", "error-notice");
      }
    }
    if (el.dataset.action === "geo") navigator.geolocation.getCurrentPosition(pos => {
      state.customer.lat = pos.coords.latitude.toFixed(6);
      state.customer.lng = pos.coords.longitude.toFixed(6);
      state.customer.mapsUrl = `https://maps.google.com/?q=${state.customer.lat},${state.customer.lng}`;
      render();
      scheduleRouteCalculation();
    }, () => setMessage("لم نتمكن من قراءة الموقع. يمكنك إدخال الإحداثيات يدويًا.", "error-notice"));
    if (el.dataset.action === "calculateRoute") requestRoute();
    if (el.dataset.action === "assistantToggle") { state.assistantOpen = !state.assistantOpen; render(); }
    if (el.dataset.action === "assistantClose") { state.assistantOpen = false; render(); }
    if (el.dataset.action === "assistantClear") {
      state.assistantMessages = [{ from: "bot", text: "تم مسح المحادثة 🌹 اسألني عن أي صنف أو سعر أو عرض." }];
      save();
      render();
    }
    if (el.dataset.quick) sendAssistantMessage(el.dataset.quick);
    if (el.dataset.action === "assistantSend") sendAssistantMessage(document.getElementById("assistantInput")?.value || "");
  });

  app.addEventListener("input", event => {
    if (event.target.dataset.customer) {
      state.customer[event.target.dataset.customer] = event.target.value;
      delete state.errors[event.target.dataset.customer];
      delete state.errors.general;
      if (event.target.dataset.customer === "mapsUrl") {
        const coords = parseMapsLink(event.target.value);
        if (coords) {
          state.customer.lat = coords.lat;
          state.customer.lng = coords.lng;
        }
      }
      if (["lat", "lng", "mapsUrl"].includes(event.target.dataset.customer)) {
        state.route = null;
        scheduleRouteCalculation();
      }
      save();
      if (event.target.dataset.customer === "phone") subscribeCustomerOrders();
    }
    if ("table" in event.target.dataset) {
      state.tableNumber = event.target.value;
      delete state.errors.general;
      save();
    }
  });

  app.addEventListener("keydown", event => {
    if (event.target.id === "assistantInput" && event.key === "Enter") {
      event.preventDefault();
      sendAssistantMessage(event.target.value);
    }
  });

  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    deferredInstallPrompt = event;
    state.canInstallApp = true;
    render();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    state.canInstallApp = false;
    setMessage("تم تثبيت تطبيق كباب الديرة بنجاح.", "success-notice");
  });

  subscribe();
})();

