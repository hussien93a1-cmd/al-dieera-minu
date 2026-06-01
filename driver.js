(() => {
  const app = document.getElementById("driverApp");
  if (!app) return;

  let initError = "";
  const K = window.KABAB || {
    fmt: value => `${Number(value || 0).toLocaleString("ar-IQ")} د.ع`
  };
  let services = null;
  try {
    services = typeof K.firebaseReady === "function" ? K.firebaseReady() : null;
  } catch (error) {
    initError = error.message || "تعذر تشغيل Firebase.";
  }
  const db = services && services.db;
  const read = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback)); } catch { return fallback; }
  };
  const write = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  };

  const state = {
    driverName: localStorage.getItem("kd_driver_name") || "",
    driverStatus: localStorage.getItem("kd_driver_status") || "متاح",
    orders: [],
    toast: "",
    loading: true,
    connectionError: "",
    canInstallApp: false,
    seenIds: read("kd_driver_seen_ids", []),
    popupOrderId: "",
    popupCount: 0,
    updatingIds: new Set()
  };
  let deferredInstallPrompt = null;
  let toastTimer = null;

  const doneStatuses = ["تم التسليم"];
  const failedStatuses = ["تعذر التسليم", "ملغي", "مرفوض"];
  const activeStatuses = ["جاهز", "جاهز للتسليم", "مع السائق", "استلم السائق الطلب", "بالطريق للزبون", "وصل السائق للزبون"];

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char]));
  }

  function orderStatus(order) {
    return order.deliveryStatus || order.status || "مع السائق";
  }

  function orderTime(order) {
    return new Date(order.driverAssignedAtMs || order.createdAtMs || order.createdAt?.toMillis?.() || Date.now());
  }

  function shortId(order) {
    return String(order.id || "").slice(0, 8);
  }

  function orderMapsUrl(order) {
    const customer = order.customer || {};
    if (customer.mapsUrl) return customer.mapsUrl;
    if (customer.lat && customer.lng) return `https://www.google.com/maps?q=${customer.lat},${customer.lng}`;
    return "";
  }

  function wazeUrl(order) {
    const customer = order.customer || {};
    if (customer.lat && customer.lng) return `https://waze.com/ul?ll=${customer.lat},${customer.lng}&navigate=yes`;
    return orderMapsUrl(order);
  }

  function phoneLink(phone, type = "tel") {
    const clean = String(phone || "").replace(/[^\d+]/g, "");
    if (!clean) return "";
    if (type === "wa") {
      const normalized = clean.startsWith("+") ? clean.slice(1) : clean.startsWith("0") ? `964${clean.slice(1)}` : clean;
      return `https://wa.me/${normalized}`;
    }
    return `tel:${clean}`;
  }

  function statusClass(status = "مع السائق") {
    if (status.includes("تعذر") || status.includes("ملغي") || status.includes("مرفوض")) return "failed";
    if (status.includes("تم التسليم")) return "done";
    if (status.includes("وصل")) return "arrived";
    if (status.includes("بالطريق")) return "onway";
    if (status.includes("استلم")) return "picked";
    if (status.includes("جاهز")) return "ready";
    return "driver";
  }

  function statusRank(order) {
    const status = orderStatus(order);
    if (!state.seenIds.includes(order.id)) return 0;
    if (activeStatuses.includes(status)) return 1;
    if (doneStatuses.includes(status)) return 3;
    if (failedStatuses.includes(status)) return 4;
    return 2;
  }

  function visibleOrders() {
    return state.orders
      .filter(order => order.driverDispatched === true)
      .filter(order => !state.driverName || String(order.driverName || order.captainName || "").trim() === state.driverName.trim())
      .sort((a, b) => {
        const rank = statusRank(a) - statusRank(b);
        if (rank) return rank;
        return Number(b.driverAssignedAtMs || b.updatedAtMs || b.createdAtMs || 0) - Number(a.driverAssignedAtMs || a.updatedAtMs || a.createdAtMs || 0);
      });
  }

  function driverStats(list = visibleOrders()) {
    const active = list.filter(order => activeStatuses.includes(orderStatus(order)));
    const done = list.filter(order => doneStatuses.includes(orderStatus(order)));
    const failed = list.filter(order => failedStatuses.includes(orderStatus(order)));
    const collected = done.reduce((sum, order) => sum + Number(order.total || 0), 0);
    return { active, done, failed, collected };
  }

  function showToast(message) {
    state.toast = message;
    render();
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      state.toast = "";
      render();
    }, 3000);
  }

  function playNewOrderSignal() {
    if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const gain = ctx.createGain();
      gain.gain.value = 0.08;
      gain.connect(ctx.destination);
      [0, 220, 440].forEach(delay => {
        const osc = ctx.createOscillator();
        osc.type = "square";
        osc.frequency.value = 880;
        osc.connect(gain);
        osc.start(ctx.currentTime + delay / 1000);
        osc.stop(ctx.currentTime + delay / 1000 + 0.16);
      });
      window.setTimeout(() => ctx.close(), 900);
    } catch {}
  }

  function renderSkeleton() {
    return `<div class="driver-skeleton-list">${Array.from({ length: 3 }).map(() => `<div class="driver-skeleton-card"><span></span><b></b><i></i><em></em></div>`).join("")}</div>`;
  }

  function renderEmpty(message, detail) {
    return `<div class="driver-empty">
      <strong>${esc(message)}</strong>
      <p>${esc(detail)}</p>
    </div>`;
  }

  function renderOrderItems(order) {
    const items = order.items || [];
    if (!items.length) return `<div class="notice">لا توجد أصناف داخل الطلب.</div>`;
    return `<div class="driver-items">${items.map(item => `<div>
      <strong>${esc(item.name)} × ${esc(item.quantity || 1)}</strong>
      <span>${esc(item.optionName || "")}</span>
      <b>${K.fmt(Number(item.price || 0) * Number(item.quantity || 1))}</b>
    </div>`).join("")}</div>`;
  }

  function canMoveTo(current, next) {
    if (next === "استلم السائق الطلب") return !["تم التسليم", "تعذر التسليم", "ملغي"].includes(current);
    if (next === "بالطريق للزبون") return ["استلم السائق الطلب"].includes(current);
    if (next === "وصل السائق للزبون") return ["بالطريق للزبون"].includes(current);
    if (next === "تم التسليم") return ["بالطريق للزبون", "وصل السائق للزبون"].includes(current);
    if (next === "تعذر التسليم") return !["تم التسليم", "تعذر التسليم", "ملغي"].includes(current);
    return true;
  }

  function renderStatusButtons(order) {
    const current = orderStatus(order);
    const buttons = [
      { status: "استلم السائق الطلب", label: "📦 استلمت الطلب", className: "picked" },
      { status: "بالطريق للزبون", label: "🛵 بالطريق", className: "onway" },
      { status: "وصل السائق للزبون", label: "📍 وصلت", className: "arrived" },
      { status: "تم التسليم", label: "✅ تم التسليم", className: "done" },
      { status: "تعذر التسليم", label: "⚠ تعذر التسليم", className: "failed" }
    ];
    return `<div class="driver-status-actions">${buttons.map(button => {
      const disabled = !canMoveTo(current, button.status) || current === button.status || state.updatingIds.has(order.id);
      return `<button class="driver-status-btn status-${button.className}" data-driver-status="${order.id}" data-next-status="${button.status}" ${disabled ? "disabled" : ""}>${state.updatingIds.has(order.id) ? "جاري..." : button.label}</button>`;
    }).join("")}</div>`;
  }

  function renderOrderCard(order) {
    const maps = orderMapsUrl(order);
    const phone = order.customer?.phone || "";
    const status = orderStatus(order);
    const address = order.customer?.address || "";
    const assignedAt = order.driverAssignedAtMs ? new Date(order.driverAssignedAtMs).toLocaleString("ar-IQ") : "غير محدد";
    return `<article id="driverOrder-${esc(order.id)}" class="driver-order-card status-${statusClass(status)}">
      <div class="driver-order-head">
        <div><strong>#${esc(shortId(order))}</strong><span>أرسل للسائق: ${esc(assignedAt)}</span></div>
        <span class="driver-status-badge status-${statusClass(status)}">${esc(status)}</span>
      </div>
      <div class="driver-customer">
        <h3>${esc(order.customer?.name || "زبون")}</h3>
        <p>📞 ${esc(phone || "لا يوجد رقم")}</p>
        <p>📍 ${esc(address || "هذا الطلب لا يحتوي على عنوان، يرجى الاتصال بالزبون.")}</p>
        ${order.driverAdminNote ? `<p class="driver-note">ملاحظة الإدارة: ${esc(order.driverAdminNote)}</p>` : ""}
        ${order.notes ? `<p class="driver-note">ملاحظة الزبون: ${esc(order.notes)}</p>` : ""}
      </div>
      ${renderOrderItems(order)}
      <div class="driver-money">
        <span>التوصيل: ${K.fmt(order.deliveryFee || 0)}</span>
        <strong>المطلوب استلامه: ${K.fmt(order.total || 0)}</strong>
        <span>${esc(order.paymentStatus || "دفع عند الاستلام")}</span>
      </div>
      <div class="driver-actions">
        ${phone ? `<a class="driver-btn call" href="${esc(phoneLink(phone))}">☎ اتصال</a><a class="driver-btn whatsapp" target="_blank" href="${esc(phoneLink(phone, "wa"))}">واتساب</a>` : ""}
        ${maps ? `<a class="driver-btn maps" target="_blank" href="${esc(maps)}">خرائط Google</a><a class="driver-btn waze" target="_blank" href="${esc(wazeUrl(order))}">Waze</a><button class="driver-btn copy" data-copy-map="${order.id}">نسخ الموقع</button>` : `<span class="driver-missing-map">لا يوجد موقع، يرجى الاتصال بالزبون.</span>`}
        ${address ? `<button class="driver-btn copy" data-copy-address="${order.id}">نسخ العنوان</button>` : ""}
      </div>
      ${renderStatusButtons(order)}
    </article>`;
  }

  function renderNewOrderPopup() {
    const order = state.orders.find(row => row.id === state.popupOrderId);
    if (!order) return "";
    return `<aside class="driver-new-popup">
      <button class="driver-popup-close" data-action="closePopup">×</button>
      <strong>طلب جديد وصل 🚗</strong>
      <p>#${esc(shortId(order))} - ${esc(order.customer?.name || "زبون")}</p>
      <small>${esc(order.customer?.address || "لا يوجد عنوان")}</small>
      <b>${K.fmt(order.total || 0)}</b>
      ${state.popupCount > 1 ? `<span>${state.popupCount} طلبات جديدة</span>` : ""}
      <div>
        <button class="driver-btn" data-action="viewPopupOrder" data-order-id="${esc(order.id)}">عرض الطلب</button>
        <button class="driver-btn primary" data-driver-status="${esc(order.id)}" data-next-status="استلم السائق الطلب">قبول / استلام</button>
      </div>
    </aside>`;
  }

  function render() {
    const list = visibleOrders();
    const stats = driverStats(list);
    const active = stats.active;
    const done = stats.done;
    const failed = stats.failed;
    const busy = active.length > 0 || state.driverStatus === "مشغول";
    app.innerHTML = `<header class="driver-header">
      <div>
        <h1>طلبات الدليفري</h1>
        <p>${state.driverName ? `السائق: ${esc(state.driverName)}` : "اكتب اسم السائق لفلترة الطلبات"}</p>
      </div>
      <div class="driver-header-actions">
        <span class="driver-availability ${busy ? "busy" : "available"}">${busy ? "مشغول" : "متاح"}</span>
        <button class="driver-header-refresh" data-action="refreshDriver">تحديث</button>
      </div>
    </header>
    <section class="driver-tools">
      <label>اسم السائق<input id="driverNameInput" value="${esc(state.driverName)}" placeholder="اكتب اسم السائق"></label>
      <button class="driver-btn primary" data-action="saveDriverName">حفظ</button>
      <button class="driver-btn" data-action="toggleDriverStatus">${state.driverStatus === "متاح" ? "جعله مشغول" : "جعله متاح"}</button>
      ${state.canInstallApp ? `<button class="driver-btn install-driver-btn" data-action="installDriverApp">تثبيت التطبيق</button>` : ""}
    </section>
    <section class="driver-stats">
      <div><strong>${active.length}</strong><span>حالية</span></div>
      <div><strong>${done.length}</strong><span>مكتملة</span></div>
      <div><strong>${K.fmt(stats.collected)}</strong><span>مستلم</span></div>
      <div><strong>${failed.length}</strong><span>متعثر</span></div>
    </section>
    ${state.toast ? `<div class="driver-toast">${esc(state.toast)}</div>` : ""}
    ${state.connectionError ? `<div class="driver-connection">الاتصال ضعيف، جاري إعادة المحاولة: ${esc(state.connectionError)}</div>` : ""}
    ${!db ? `<div class="driver-connection">لم يتم الاتصال بـ Firebase. تأكد من نشر الملفات الجديدة ومن قواعد Firestore. ${esc(initError)}</div>` : ""}
    ${state.loading ? renderSkeleton() : ""}
    ${renderNewOrderPopup()}
    <main class="driver-page">
      <section><h2>الطلبات الحالية</h2>${!state.loading && active.length ? active.map(renderOrderCard).join("") : !state.loading ? renderEmpty("لا توجد طلبات حاليًا", "راح تظهر هنا الطلبات المحولة لك من لوحة التحكم.") : ""}</section>
      <section><h2>مكتملة اليوم</h2>${done.length ? done.map(renderOrderCard).join("") : `<div class="notice">لا توجد طلبات مكتملة اليوم.</div>`}</section>
      <section><h2>متعذرة / ملغية</h2>${failed.length ? failed.map(renderOrderCard).join("") : `<div class="notice">لا توجد طلبات متعثرة.</div>`}</section>
    </main>`;
  }

  function failureReason() {
    const reason = window.prompt("سبب تعذر التسليم:\n1- الزبون لا يرد\n2- العنوان غير واضح\n3- الزبون ألغى الطلب\n4- سبب آخر", "الزبون لا يرد");
    return reason ? reason.trim() : "";
  }

  async function updateDriverStatus(orderId, nextStatus) {
    if (!db || state.updatingIds.has(orderId)) return;
    const order = state.orders.find(row => row.id === orderId);
    if (!order) return;
    const current = orderStatus(order);
    if (!canMoveTo(current, nextStatus)) {
      showToast("لا يمكن تغيير الحالة بهذا الترتيب.");
      return;
    }
    let reason = "";
    if (nextStatus === "تم التسليم" && !window.confirm("تأكيد إتمام وتسليم الطلب؟")) return;
    if (nextStatus === "تعذر التسليم") {
      reason = failureReason();
      if (!reason) return;
    }
    state.updatingIds.add(orderId);
    render();
    try {
      const now = Date.now();
      const entry = {
        status: nextStatus,
        atMs: now,
        by: order.driverName || state.driverName || "driver",
        driverName: order.driverName || state.driverName || "",
        reason
      };
      const patch = {
        status: nextStatus,
        deliveryStatus: nextStatus,
        driverLastActionAtMs: now,
        updatedAtMs: now,
        statusHistory: firebase.firestore.FieldValue.arrayUnion(entry)
      };
      if (reason) patch.deliveryFailureReason = reason;
      await db.collection("orders").doc(orderId).set(patch, { merge: true });
      await db.collection("public_order_status").doc(orderId).set({ status: nextStatus, deliveryStatus: nextStatus, updatedAtMs: now }, { merge: true });
      await db.collection("public_customer_orders").doc(orderId).set({ status: nextStatus, deliveryStatus: nextStatus, updatedAtMs: now }, { merge: true });
      if (state.popupOrderId === orderId && nextStatus === "استلم السائق الطلب") state.popupOrderId = "";
      showToast("تم تحديث حالة الطلب بنجاح ✅");
    } catch (error) {
      showToast(`تعذر تحديث الحالة: ${error.message}`);
    } finally {
      state.updatingIds.delete(orderId);
      render();
    }
  }

  app.addEventListener("click", async event => {
    const el = event.target.closest("[data-action],[data-driver-status],[data-copy-address],[data-copy-map]");
    if (!el) return;
    if (el.dataset.action === "saveDriverName") {
      state.driverName = document.getElementById("driverNameInput")?.value.trim() || "";
      localStorage.setItem("kd_driver_name", state.driverName);
      showToast("تم حفظ اسم السائق.");
      render();
    }
    if (el.dataset.action === "toggleDriverStatus") {
      state.driverStatus = state.driverStatus === "متاح" ? "مشغول" : "متاح";
      localStorage.setItem("kd_driver_status", state.driverStatus);
      render();
    }
    if (el.dataset.action === "installDriverApp") {
      if (!deferredInstallPrompt) {
        showToast("إذا لم يظهر التثبيت، افتح قائمة المتصفح واختر إضافة إلى الشاشة الرئيسية.");
        return;
      }
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice.catch(() => null);
      deferredInstallPrompt = null;
      state.canInstallApp = false;
      showToast(choice?.outcome === "accepted" ? "تم بدء تثبيت تطبيق السائق." : "يمكن تثبيت التطبيق لاحقًا من المتصفح.");
    }
    if (el.dataset.action === "refreshDriver") render();
    if (el.dataset.action === "closePopup") {
      state.popupOrderId = "";
      state.popupCount = 0;
      render();
    }
    if (el.dataset.action === "viewPopupOrder") {
      document.getElementById(`driverOrder-${el.dataset.orderId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      state.popupOrderId = "";
      render();
    }
    if (el.dataset.copyAddress) {
      const order = state.orders.find(row => row.id === el.dataset.copyAddress);
      await navigator.clipboard?.writeText(order?.customer?.address || "");
      showToast("تم نسخ العنوان.");
    }
    if (el.dataset.copyMap) {
      const order = state.orders.find(row => row.id === el.dataset.copyMap);
      await navigator.clipboard?.writeText(orderMapsUrl(order) || "");
      showToast("تم نسخ رابط الموقع.");
    }
    if (el.dataset.driverStatus) await updateDriverStatus(el.dataset.driverStatus, el.dataset.nextStatus);
  });

  function subscribe() {
    if (!db) {
      state.loading = false;
      render();
      return;
    }
    db.collection("orders").where("driverDispatched", "==", true).onSnapshot(snapshot => {
      const previous = new Set(state.seenIds || []);
      state.orders = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      state.loading = false;
      state.connectionError = "";
      const freshOrders = state.orders.filter(order =>
        !previous.has(order.id) &&
        Date.now() - Number(order.driverAssignedAtMs || order.updatedAtMs || 0) < 10 * 60 * 1000
      );
      state.seenIds = Array.from(new Set(state.orders.map(order => order.id))).slice(0, 100);
      write("kd_driver_seen_ids", state.seenIds);
      if (freshOrders.length) {
        const newest = freshOrders.sort((a, b) => Number(b.driverAssignedAtMs || 0) - Number(a.driverAssignedAtMs || 0))[0];
        state.popupOrderId = newest.id;
        state.popupCount = freshOrders.length;
      }
      render();
      if (freshOrders.length) {
        showToast("وصل طلب دليفري جديد");
        playNewOrderSignal();
      }
    }, error => {
      state.loading = false;
      state.connectionError = error.message || "تعذر تحميل الطلبات.";
      render();
    });
  }

  render();
  subscribe();

  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    deferredInstallPrompt = event;
    state.canInstallApp = true;
    render();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    state.canInstallApp = false;
    showToast("تم تثبيت تطبيق السائق بنجاح.");
  });
})();
