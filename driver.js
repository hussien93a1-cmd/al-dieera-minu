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
  const state = {
    driverName: localStorage.getItem("kd_driver_name") || "",
    orders: [],
    toast: "",
    loading: true,
    canInstallApp: false,
    soundReady: false,
    seenIds: read("kd_driver_seen_ids", [])
  };
  let deferredInstallPrompt = null;

  const deliveryStatuses = [
    "جاهز للتسليم",
    "مع السائق",
    "استلم السائق الطلب",
    "بالطريق للزبون",
    "وصل السائق للزبون",
    "تم التسليم",
    "تعذر التسليم"
  ];
  const activeStatuses = ["جاهز", "جاهز للتسليم", "مع السائق", "استلم السائق الطلب", "بالطريق للزبون", "وصل السائق للزبون"];

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char]));
  }

  function orderTime(order) {
    return new Date(order.createdAtMs || order.createdAt?.toMillis?.() || Date.now());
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
    if (status.includes("تعذر")) return "canceled";
    if (status.includes("تم التسليم")) return "done";
    if (status.includes("وصل")) return "ready";
    if (status.includes("بالطريق")) return "driver";
    if (status.includes("استلم")) return "accepted";
    if (status.includes("جاهز")) return "ready";
    return "driver";
  }

  function showToast(message) {
    state.toast = message;
    render();
    window.setTimeout(() => {
      state.toast = "";
      render();
    }, 2800);
  }

  function playNewOrderSignal() {
    if (navigator.vibrate) navigator.vibrate([180, 80, 180]);
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = "square";
      oscillator.frequency.value = 880;
      gain.gain.value = 0.08;
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start();
      window.setTimeout(() => {
        oscillator.stop();
        ctx.close();
      }, 650);
    } catch {}
  }

  function visibleOrders() {
    return state.orders
      .filter(order => order.driverDispatched === true)
      .filter(order => !state.driverName || String(order.driverName || order.captainName || "").trim() === state.driverName.trim())
      .sort((a, b) => Number(b.driverAssignedAtMs || b.updatedAtMs || b.createdAtMs || 0) - Number(a.driverAssignedAtMs || a.updatedAtMs || a.createdAtMs || 0));
  }

  function orderTotalToCollect(order) {
    return Number(order.total || 0);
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

  function renderOrderCard(order) {
    const maps = orderMapsUrl(order);
    const phone = order.customer?.phone || "";
    const status = order.deliveryStatus || order.status || "مع السائق";
    const address = order.customer?.address || "";
    const completeButton = ["تم التسليم", "تعذر التسليم"].includes(status) ? "" : `<button class="driver-complete-btn" data-driver-status="${order.id}" data-next-status="تم التسليم">إتمام الطلب</button>`;
    return `<article class="driver-order-card status-${statusClass(status)}">
      <div class="driver-order-head">
        <div><strong>#${esc(order.id.slice(0, 8))}</strong><span>${orderTime(order).toLocaleString("ar-IQ")}</span></div>
        <span class="status-chip status-${statusClass(status)}">${esc(status)}</span>
      </div>
      <div class="driver-customer">
        <h3>${esc(order.customer?.name || "زبون")}</h3>
        <p>${esc(phone || "لا يوجد رقم")}</p>
        <p>${esc(address || "هذا الطلب لا يحتوي على عنوان، يرجى الاتصال بالزبون.")}</p>
        ${order.driverAdminNote ? `<p class="driver-note">ملاحظة الإدارة: ${esc(order.driverAdminNote)}</p>` : ""}
        ${order.notes ? `<p class="driver-note">ملاحظة الزبون: ${esc(order.notes)}</p>` : ""}
      </div>
      ${renderOrderItems(order)}
      <div class="driver-money">
        <span>التوصيل: ${K.fmt(order.deliveryFee || 0)}</span>
        <strong>المبلغ المطلوب: ${K.fmt(orderTotalToCollect(order))}</strong>
        <span>${esc(order.paymentStatus || "دفع عند الاستلام")}</span>
      </div>
      ${completeButton}
      <div class="driver-actions">
        ${phone ? `<a class="driver-btn" href="${esc(phoneLink(phone))}">اتصال</a><a class="driver-btn green" target="_blank" href="${esc(phoneLink(phone, "wa"))}">واتساب</a>` : ""}
        ${maps ? `<a class="driver-btn" target="_blank" href="${esc(maps)}">Google Maps</a><a class="driver-btn" target="_blank" href="${esc(wazeUrl(order))}">Waze</a><button class="driver-btn" data-copy-map="${order.id}">نسخ الموقع</button>` : `<span class="driver-missing-map">لا يوجد موقع، يرجى الاتصال بالزبون.</span>`}
        ${address ? `<button class="driver-btn" data-copy-address="${order.id}">نسخ العنوان</button>` : ""}
      </div>
      <div class="driver-status-actions">
        ${deliveryStatuses.map(next => `<button class="driver-status-btn status-${statusClass(next)}" data-driver-status="${order.id}" data-next-status="${esc(next)}" ${next === status ? "disabled" : ""}>${esc(next)}</button>`).join("")}
      </div>
    </article>`;
  }

  function render() {
    const list = visibleOrders();
    const active = list.filter(order => activeStatuses.includes(order.deliveryStatus || order.status));
    const done = list.filter(order => ["تم التسليم", "تعذر التسليم"].includes(order.deliveryStatus || order.status));
    app.innerHTML = `<header class="driver-header">
      <div>
        <h1>طلبات الدليفري</h1>
        <p>${state.driverName ? `السائق: ${esc(state.driverName)}` : "كل الطلبات المحولة للسائقين"}</p>
      </div>
      <span>${active.length} طلب حالي</span>
    </header>
    <section class="driver-tools">
      <label>اسم السائق<input id="driverNameInput" value="${esc(state.driverName)}" placeholder="اكتب اسم السائق"></label>
      <button class="driver-btn primary" data-action="saveDriverName">حفظ الاسم</button>
      ${state.canInstallApp ? `<button class="driver-btn install-driver-btn" data-action="installDriverApp">تثبيت تطبيق السائق</button>` : ""}
      <button class="driver-btn" data-action="refreshDriver">تحديث</button>
      <a class="driver-btn" href="index.html">رجوع</a>
    </section>
    ${state.toast ? `<div class="driver-toast">${esc(state.toast)}</div>` : ""}
    ${!db ? `<div class="error-notice">لم يتم الاتصال بـ Firebase. تأكد من نشر الملفات الجديدة ومن قواعد Firestore. ${esc(initError)}</div>` : ""}
    ${state.loading ? `<div class="driver-loading">جاري تحميل الطلبات...</div>` : ""}
    <main class="driver-page">
      <section><h2>الطلبات الحالية</h2>${active.length ? active.map(renderOrderCard).join("") : `<div class="notice">لا توجد طلبات حالية.</div>`}</section>
      <section><h2>مكتملة اليوم / تعذر التسليم</h2>${done.length ? done.map(renderOrderCard).join("") : `<div class="notice">لا توجد طلبات مكتملة اليوم.</div>`}</section>
    </main>`;
  }

  async function updateDriverStatus(orderId, nextStatus) {
    if (!db) return;
    const order = state.orders.find(row => row.id === orderId);
    if (!order) return;
    const now = Date.now();
    const entry = {
      status: nextStatus,
      atMs: now,
      by: order.driverName || state.driverName || "driver",
      driverName: order.driverName || state.driverName || ""
    };
    const patch = {
      status: nextStatus === "تعذر التسليم" ? "تعذر التسليم" : nextStatus === "تم التسليم" ? "تم التسليم" : nextStatus,
      deliveryStatus: nextStatus,
      driverLastActionAtMs: now,
      updatedAtMs: now,
      statusHistory: firebase.firestore.FieldValue.arrayUnion(entry)
    };
    await db.collection("orders").doc(orderId).set(patch, { merge: true });
    await db.collection("public_order_status").doc(orderId).set({ status: patch.status, deliveryStatus: nextStatus, updatedAtMs: now }, { merge: true });
    await db.collection("public_customer_orders").doc(orderId).set({ status: patch.status, deliveryStatus: nextStatus, updatedAtMs: now }, { merge: true });
    showToast(`تم تحديث الحالة إلى: ${nextStatus}`);
  }

  app.addEventListener("click", async event => {
    const el = event.target.closest("[data-action],[data-driver-status],[data-copy-address],[data-copy-map]");
    if (!el) return;
    if (el.dataset.action === "saveDriverName") {
      state.driverName = document.getElementById("driverNameInput")?.value.trim() || "";
      localStorage.setItem("kd_driver_name", state.driverName);
      showToast("تم حفظ اسم السائق.");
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
      const fresh = state.orders.find(order => !previous.has(order.id) && Date.now() - Number(order.driverAssignedAtMs || order.updatedAtMs || 0) < 10 * 60 * 1000);
      state.seenIds = Array.from(new Set(state.orders.map(order => order.id))).slice(0, 80);
      localStorage.setItem("kd_driver_seen_ids", JSON.stringify(state.seenIds));
      render();
      if (fresh) {
        showToast(`وصل طلب جديد للسائق #${fresh.id.slice(0, 8)}`);
        playNewOrderSignal();
      }
    }, error => {
      state.loading = false;
      showToast(`تعذر تحميل طلبات السائق: ${error.message}`);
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
