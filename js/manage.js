(() => {
  const API = ["localhost:5173", "127.0.0.1:5173"].includes(location.host)
      ? "http://127.0.0.1:3000/api"
      : "/api",
    $ = (s, p = document) => p.querySelector(s),
    $$ = (s, p = document) => [...p.querySelectorAll(s)],
    app = $("#app"),
    dlg = $("#login");
  const lockScreen = () => document.body.classList.add("login-required");
  const unlockScreen = () => {
    document.body.classList.remove("login-required");
    document.documentElement.classList.remove("auth-pending");
  };
  let token = localStorage.getItem("bn_access"),
    me = null,
    refreshInFlight = null,
    realtimeSocket = null,
    realtimeLoader = null,
    realtimeRefreshTimer = null,
    userRows = [],
    branchRows = null,
    menuRows = [],
    categoryRows = [];
  const responseCache = new Map(),
    CACHE_MS = 15000;
  const roleNames = {
    MANAGER: "Quản lý nhà hàng",
    SENIOR_WAITER: "Trưởng ca",
    WAITER: "Phục vụ",
    KITCHEN: "Nhân viên bếp",
  };
  const isWaiter = () => (me?.role?.code || me?.roleCode) === "WAITER";
  const roleHome = {
    ADMIN: "dashboard",
    MANAGER: "dashboard",
    SENIOR_WAITER: "table-map",
    WAITER: "table-map",
    KITCHEN: "kitchen",
  };
  const pagePermissions = {
    "table-map": ["table.view"],
    reservations: ["reservation.view"],
    orders: ["order.view"],
    payments: ["bill.manage"],
    kitchen: ["kitchen.view"],
    menu: ["menu.manage", "menu.stock"],
    customers: ["user.manage"],
    settings: ["settings.manage"],
  };
  const statusNames = {
    PENDING: "Chờ xác nhận",
    CONFIRMED: "Đã xác nhận",
    CHECKED_IN: "Đã nhận khách",
    COMPLETED: "Hoàn tất",
    CANCELLED: "Đã hủy",
    REJECTED: "Đã từ chối",
    NO_SHOW: "Khách không đến",
    PENDING_CONFIRM: "Chờ nhân viên",
    SENT_TO_KITCHEN: "Đã gửi bếp",
    PREPARING: "Đang chế biến",
    READY: "Sẵn sàng",
    SERVED: "Đã phục vụ",
    OPEN: "Chờ thanh toán",
    PAID: "Đã thanh toán",
    SPLIT: "Đã tách",
  };
  const esc = (s) =>
    String(s ?? "—").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const money = (n) => `${Number(n || 0).toLocaleString("vi-VN")} ₫`;
  const statusName = (s) => statusNames[s] || s || "—";
  const can = (permission) => {
    const permissions = me?.role?.permissions || [];
    return permissions.includes("*") || permissions.includes(permission);
  };
  const canAny = (permissions) => permissions.some(can);
  const closeSessionButton = (id, style = "action danger") => can("table.operate")
    ? `<button class="${style}" data-session-close="${Number(id)}">Đóng phiên</button>`
    : "";
  const toast = (s) => {
    const t = $("#toast");
    t.textContent = s;
    t.classList.add("show");
    setTimeout(() => t.classList.remove("show"), 2600);
  };
  function connectRealtime() {
    if (!token) return;
    const connect = () => {
      if (!window.io) return;
      realtimeSocket?.disconnect();
      realtimeSocket = window.io(API.slice(0, -4), { auth: { token } });
      const refreshReservations = () => {
        if (["#table-map", "#reservations"].includes(location.hash)) {
          responseCache.clear();
          load();
        }
      };
      realtimeSocket.on("connect", refreshReservations);
      realtimeSocket.on("reservation.created", refreshReservations);
      realtimeSocket.on("reservation.updated", refreshReservations);
      const refreshOrders = () => {
        if (!["#kitchen", "#orders", "#table-map"].includes(location.hash)) return;
        clearTimeout(realtimeRefreshTimer);
        realtimeRefreshTimer = setTimeout(() => {
          responseCache.clear();
          load();
        }, 100);
      };
      ["kitchen.order-received", "order.created", "order-item.updated"].forEach((event) =>
        realtimeSocket.on(event, (data) => {
          const ready = event === "order-item.updated" && data?.status === "READY";
          if (isWaiter() && (event === "order.created" || event === "kitchen.order-received" || ready))
            toast(ready ? `Món đã sẵn sàng · Bàn ${data?.tableCode || data?.table?.code || ""}` : `Có đơn mới · Bàn ${data?.table?.code || ""}`);
          refreshOrders();
        }),
      );
      realtimeSocket.on("service-request.created", (data) => {
        if (isWaiter()) toast(`Yêu cầu phục vụ · Bàn ${data?.table?.code || data?.session?.table?.code || ""}`);
        refreshOrders();
      });
      realtimeSocket.on("connect", refreshOrders);
      realtimeSocket.on("bill.updated", () => {
        if (location.hash === "#payments") {
          responseCache.clear();
          load();
        }
      });
      ["table.updated", "floor.updated", "session.opened"].forEach((event) => realtimeSocket.on(event, () => {
        if (["#table-map", "#payments"].includes(location.hash)) {
          responseCache.clear();
          load();
        }
      }));
    };
    if (window.io) return connect();
    if (!realtimeLoader) {
      realtimeLoader = document.createElement("script");
      realtimeLoader.src = API.slice(0, -4) + "/socket.io/socket.io.js";
      realtimeLoader.onload = connect;
      document.head.appendChild(realtimeLoader);
    }
  }
  async function refreshAccessToken() {
    if (refreshInFlight) return refreshInFlight;
    const refreshToken = localStorage.getItem("bn_refresh");
    if (!refreshToken) return false;
    refreshInFlight = (async () => {
      const refresh = async (value) => {
        const response = await fetch(`${API}/auth/refresh`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken: value }),
        });
        if (!response.ok) return null;
        return response.json();
      };
      try {
        let data = await refresh(refreshToken);
        // Another open tab may have rotated the shared refresh token first.
        const latestRefresh = localStorage.getItem("bn_refresh");
        if (!data && latestRefresh && latestRefresh !== refreshToken) data = await refresh(latestRefresh);
        if (!data?.accessToken || !data?.refreshToken) return false;
        token = data.accessToken;
        localStorage.setItem("bn_access", data.accessToken);
        localStorage.setItem("bn_refresh", data.refreshToken);
        if (data.user) me = data.user;
        realtimeSocket?.disconnect();
        realtimeSocket = null;
        connectRealtime();
        return true;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
    return refreshInFlight;
  }
  async function api(path, options = {}) {
    const method = (options.method || "GET").toUpperCase(),
      key = `${method}:${path}`;
    const cacheable = method === "GET" && options.cache !== "no-store";
    if (cacheable) {
      const cached = responseCache.get(key);
      if (cached && Date.now() - cached.at < CACHE_MS) return cached.body;
    }
    const request = {
      ...options,
      headers: {
        ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
    };
    let res, lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      const controller = new AbortController(),
        timer = setTimeout(() => controller.abort(), 10000);
      try {
        res = await fetch(API + path, {
          ...request,
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (![502, 503, 504].includes(res.status) || attempt === 2) break;
      } catch (error) {
        clearTimeout(timer);
        lastError = error;
        if (attempt === 2)
          throw Error("Không thể kết nối máy chủ. Vui lòng thử lại sau.");
      }
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
    if (!res) {
      throw (
        lastError || Error("Không thể kết nối máy chủ. Vui lòng thử lại sau.")
      );
    }
    if (res.status === 401 && path !== "/auth/refresh" && await refreshAccessToken()) {
      request.headers.Authorization = `Bearer ${token}`;
      res = await fetch(API + path, request);
    }
    const body = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 401) {
        token = null;
        responseCache.clear();
        localStorage.removeItem("bn_access");
        localStorage.removeItem("bn_refresh");
        dlg.showModal();
      }
      throw Error(
        res.status >= 502
          ? "Máy chủ đang khởi động hoặc tạm thời quá tải. Vui lòng bấm Làm mới sau ít giây."
          : res.status === 413
            ? "Ảnh tải lên vượt quá giới hạn máy chủ. Hãy chọn ảnh nhỏ hơn 5 MB."
          : res.status === 403
            ? "Truy cập bị từ chối"
            : body?.message || `Yêu cầu API thất bại (${res.status})`,
      );
    }
    if (cacheable) responseCache.set(key, { body, at: Date.now() });
    else if (method !== "GET") responseCache.clear();
    return body;
  }
  const query = (obj = {}) => {
    const p = new URLSearchParams(obj);
    return p.size ? `?${p}` : "";
  };
  function table(headers, rows) {
    return `<div class="panel"><table><thead><tr>${headers.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${rows || ""}</tbody></table>${!rows ? '<div class="empty">Chưa có dữ liệu</div>' : ""}</div>`;
  }
  function act(label, path, method = "POST", body = {}) {
    return `<button class="action" data-act="${esc(path)}" data-method="${method}" data-body='${esc(JSON.stringify(body))}'>${esc(label)}</button>`;
  }
  async function load() {
    if (!token) {
      dlg.showModal();
      return;
    }
    const role = me?.role?.code || me?.roleCode;
    const requestedPage =
      location.hash.slice(1) || roleHome[role] || "dashboard";
    const allowedPages = Object.entries(pagePermissions)
      .filter(([page, permissions]) => canAny(permissions) && (page !== "table-map" || isWaiter() || ["MANAGER", "ADMIN"].includes(role)) && (page !== "payments" || canAny(["table.view", "order.view"])))
      .map(([page]) => page);
    if (role === "ADMIN" || role === "MANAGER") allowedPages.unshift("dashboard");
    const page = allowedPages.includes(requestedPage)
      ? requestedPage
      : "forbidden";
    const names = {
      dashboard: "Tổng quan",
      "table-map": "Sơ đồ bàn",
      reservations: "Đặt bàn",
      orders: "Đơn hàng",
      payments: "Thanh toán",
      kitchen: "Bếp",
      menu: "Thực đơn",
      customers: "Tài khoản",
      settings: "Thông tin nhà hàng",
      forbidden: "Truy cập bị từ chối",
    };
    $("#title").textContent = names[page] || names.dashboard;
    $("#subtitle").textContent = me
      ? `BẾP NHÀ · ${me.fullName || me.username || "NHÂN VIÊN"}`
      : "BẾP NHÀ · QUẢN TRỊ";
    $$("#nav a").forEach((a) => {
      const linkPage = a.hash.slice(1);
      a.hidden = !allowedPages.includes(linkPage);
      a.classList.toggle("active", linkPage === page);
    });
    if (page === "forbidden") {
      app.innerHTML =
        '<div class="panel error"><h2>Truy cập bị từ chối</h2><p>Bạn không có quyền truy cập màn hình này.</p></div>';
      return;
    }
    app.innerHTML = '<div class="empty">Đang tải dữ liệu…</div>';
    try {
      if (page === "dashboard") await dashboard();
      else if (page === "table-map") await tableMap();
      else if (page === "reservations") await reservations();
      else if (page === "orders") await orders();
      else if (page === "payments") await payments();
      else if (page === "kitchen") await kitchen();
      else if (page === "menu") await menu();
      else if (page === "settings") await restaurantSettings();
      else await customers();
    } catch (e) {
      app.innerHTML = `<div class="panel error">${esc(e.message)}<p>Kiểm tra quyền tài khoản và kết nối API.</p></div>`;
    }
  }
  async function tableMap() {
    const data = await api("/tables/floor-plan");
    const zones = Array.isArray(data) ? data : data.zones || [];
    const tables = zones.flatMap((zone) =>
      (zone.tables || zone.items || []).map((item) => ({
        ...item,
        zoneName: zone.name,
      })),
    );
    const labels = {
      AVAILABLE: "Trống",
      OCCUPIED: "Đã có khách",
      RESERVED: "Trống",
      CLEANING: "Trống",
    };
    const permissions = me?.role?.permissions || [];
    const canConfigure = permissions.includes("*") || permissions.includes("table.configure");
    app.innerHTML = '<div class="account-toolbar"><div><h2>Sơ đồ bàn</h2><p class="muted">Theo dõi bàn và thông tin khách đặt theo khu vực.</p></div><div class="table-map-actions">' + (canConfigure ? '<button class="primary" data-table-new>＋ Thêm bàn</button>' : '') + '<button class="quiet" data-reload>Làm mới</button></div></div>' + (zones.map(z => { const zoneTables = tables.filter(t => t.zoneName === z.name); return zoneTables.length ? `<section><h2>${esc(z.name)}</h2><div class="grid">${zoneTables.map(item => { const displayStatus = item.displayStatus || item.status, r = item.upcomingReservation, session = item.session; return '<article class="card"><strong>' + esc(item.code || item.name || 'Bàn') + '</strong><span class="badge">' + esc(labels[displayStatus] || displayStatus || 'Chưa rõ') + '</span><small>' + esc(item.capacity || 0) + ' chỗ</small>' + (session ? `<small>${session.guestCount || 0} khách · ${session.pendingItems || 0} món chờ · ${session.readyItems || 0} món sẵn sàng · ${(session.openRequests || []).length} yêu cầu</small>` : '') + (r ? '<div class="reservation-on-table"><b>Khách đã đặt</b><span>' + esc(r.customerName) + '</span><span>' + esc(r.customerPhone) + '</span><span>' + esc(r.partySize) + ' khách · ' + esc(new Date(r.startAt).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })) + '</span><small>Mã ' + esc(r.code) + ' · ' + (r.status === 'PENDING' ? 'Chờ xác nhận' : 'Đã xác nhận') + '</small></div>' : '') + '<div class="table-card-actions">' + (canConfigure ? `<button class="quiet" data-table-edit="${item.id}" data-zone-id="${item.zoneId || item.zone?.id || ''}" data-code="${esc(item.code || '')}" data-capacity="${Number(item.capacity || 2)}">Sửa bàn</button><button class="quiet" data-table-delete="${item.id}" data-table-code="${esc(item.code || item.name || '')}">Xóa bàn</button>` : '') + (!item.mergedIntoId && session?.canClose ? closeSessionButton(session.id, "quiet") : "") + `<button class="quiet" data-table-qr="${item.id}">Mã QR</button></div></article>`; }).join('')}</div></section>` : ''; }).join('') || '<div class="panel empty">Chưa có dữ liệu bàn.</div>');
  }

  async function restaurantSettings() {
    const [info, publicSettings] = await Promise.all([api("/admin/settings/restaurant"), api("/public/settings")]);
    const visible = publicSettings.restaurant || {};
    app.innerHTML = `<section class="panel"><div class="account-toolbar"><div><h2>Thông tin nhà hàng</h2><p class="muted">Thông tin này được hiển thị trên trang khách và thực đơn.</p></div></div><form id="restaurant-settings-form"><div class="dialog-grid"><label class="span-2">Tên nhà hàng<input name="name" maxlength="120" required value="${esc(info.name || "")}"></label><label>Hotline<input name="hotline" maxlength="40" value="${esc(info.hotline || "")}"></label><label>Email<input name="email" type="email" maxlength="160" value="${esc(info.email || "")}"></label><label class="span-2">Vị trí / địa chỉ<input name="address" maxlength="300" required value="${esc(info.address || visible.address || "")}" placeholder="Số nhà, đường, quận, thành phố"></label><label>Giờ mở cửa<input name="openTime" type="time" required value="${esc(info.openTime || visible.openTime || "10:00")}"></label><label>Giờ đóng cửa<input name="closeTime" type="time" required value="${esc(info.closeTime || visible.closeTime || "22:00")}"></label><label class="span-2">Đường dẫn ảnh logo<input name="logoUrl" type="text" maxlength="500" value="${esc(info.logoUrl || "")}" placeholder="https://… hoặc /uploads/…"><small class="hint">Dán URL ảnh trực tiếp hoặc đường dẫn ảnh đã tải lên.</small></label><label class="span-2">Tải logo từ thiết bị<input name="logoFile" type="file" accept="image/png,image/jpeg,image/webp,image/gif"><small class="hint">Tối đa 5 MB. Nếu chọn file, ảnh tải lên sẽ được dùng thay URL.</small></label><label class="span-2">Mô tả<textarea name="description" rows="4" maxlength="1000">${esc(info.description || "")}</textarea></label></div><div class="dialog-actions"><button class="primary">Lưu thông tin</button></div><p class="error" id="settings-error"></p></form></section>`;
    $("#restaurant-settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const fd = new FormData(form);
      const value = Object.fromEntries(["name", "hotline", "email", "logoUrl", "description", "address", "openTime", "closeTime"].map((key) => [key, String(fd.get(key) || "").trim()]));
      const error = $("#settings-error");
      error.textContent = "";
      try {
        if (!/\p{L}/u.test(value.name)) throw new Error("Tên nhà hàng phải chứa ít nhất một chữ cái");
        if (value.openTime === value.closeTime) throw new Error("Giờ đóng cửa phải khác giờ mở cửa");
        const file = fd.get("logoFile");
        if (file instanceof File && file.size) {
          const upload = new FormData();
          upload.append("file", file);
          const saved = await api("/admin/settings/restaurant/logo", { method: "POST", body: upload });
          value.logoUrl = saved.logoUrl;
        }
        await api("/admin/settings/restaurant", { method: "PUT", body: JSON.stringify({ value }) });
        form.elements.logoUrl.value = value.logoUrl;
        form.elements.logoFile.value = "";
        toast("Đã lưu thông tin nhà hàng");
      } catch (err) { error.textContent = err.message; }
    });
  }

  async function openTableForm(table) {
    const zones = await api("/admin/zones");
    if (!zones.length) throw new Error("Chưa có khu vực bàn. Hãy tạo khu vực trước.");
    const f = $("#account-form"), editing = !!table;
    f.dataset.mode = editing ? "table-edit" : "table-create";
    f.dataset.id = table?.id || "";
    f.innerHTML = `<h2>${editing ? "Chỉnh sửa bàn" : "Thêm bàn mới"}</h2><p class="hint">Chọn khu vực, mã bàn và sức chứa. Bàn mới sẽ tự có mã QR riêng.</p><div class="dialog-grid"><label class="span-2">Khu vực<select name="zoneId" required>${zones.filter(z => z.isActive).map(z => `<option value="${z.id}" ${Number(table?.zoneId) === z.id ? "selected" : ""}>${esc(z.name)}</option>`).join("")}</select></label><label>Mã bàn<input name="code" maxlength="30" required value="${esc(table?.code || "")}" placeholder="Ví dụ: A09"></label><label>Sức chứa<input name="capacity" type="number" min="1" max="50" value="${Number(table?.capacity || 2)}" required></label></div><div class="dialog-actions"><button type="button" class="secondary" data-close-account>Hủy</button><button class="primary">${editing ? "Lưu thay đổi" : "Tạo bàn"}</button></div><p class="error" id="account-error"></p>`;
    $("#account-dialog").showModal();
  }

  async function submitTableForm(e) {
    e.preventDefault();
    const f = e.currentTarget, fd = new FormData(f), editing = f.dataset.mode === "table-edit";
    const body = { zoneId: Number(fd.get("zoneId")), code: String(fd.get("code")).trim(), capacity: Number(fd.get("capacity")) };
    try {
      const result = await api(editing ? `/admin/tables/${f.dataset.id}` : "/admin/tables", { method: editing ? "PATCH" : "POST", body: JSON.stringify(body) });
      $("#account-dialog").close(); responseCache.clear(); toast(editing ? "Đã cập nhật bàn" : "Đã thêm bàn"); await load();
      if (!editing && result?.id) await showTableQr(result.id);
    } catch (error) { $("#account-error").textContent = error.message; }
  }

  async function showTableQr(id) {
    const result = await api(`/admin/tables/${id}/qr`, { cache: "no-store" });
    const f = $("#account-form"); f.dataset.mode = "table-qr";
    f.innerHTML = `<h2>Mã QR bàn ${esc(result.code)}</h2><p class="hint">Dán mã này tại bàn. Mỗi lượt khách quét cùng mã để mở phiên gọi món của mình.</p><div class="qr-preview"><img src="${esc(result.qrDataUrl)}" alt="Mã QR bàn ${esc(result.code)}"><a href="${esc(result.url)}" target="_blank" rel="noopener">${esc(result.url)}</a></div><div class="dialog-actions"><button type="button" class="secondary" data-close-account>Đóng</button><a class="primary" href="${esc(result.qrDataUrl)}" download="qr-ban-${esc(result.code)}.png">Tải mã QR</a><a class="secondary" href="${esc(result.url)}" target="_blank" rel="noopener">Mở thử</a></div>`;
    $("#account-dialog").showModal();
  }

  async function dashboard() {
    const now = new Date(), date = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    let period = "day";
    const load = async () => {
      const fromDate = new Date(now), toDate = new Date(now);
      if (period === "week") fromDate.setDate(fromDate.getDate() - 6);
      if (period === "month") fromDate.setDate(1);
      const from = date(fromDate), to = date(toDate), range = query({ from, to });
      const [rev, dishes, feedback] = await Promise.all([
        api("/reports/revenue" + range),
        api("/reports/dishes" + range + "&limit=10"),
        can("feedback.view") ? api("/feedback/latest?limit=10") : Promise.resolve([]),
      ]);
      const s = rev.summary || {}, series = rev.series || [], max = Math.max(1, ...series.map((x) => Number(x.revenue || 0))), label = { day: "hôm nay", week: "7 ngày gần nhất", month: "tháng này" }[period];
      const feedbackRows = (feedback || []).map(({ kind, data: item, createdAt }) => {
        const dish = kind === "DISH", rating = Number(item.rating || 0), stars = rating ? `${"★".repeat(rating)}${"☆".repeat(5 - rating)}` : "Chưa chấm sao";
        const who = item.isAnonymous ? "Khách ẩn danh" : item.customer?.fullName || "Khách";
        const reaction = dish && item.reaction === "LIKE" ? '<span class="review-reaction liked">♥ Khách thả tim</span>' : dish && item.reaction === "DISLIKE" ? '<span class="review-reaction disliked">♡ Khách chưa thích</span>' : "";
        const where = dish ? `Món: ${esc(item.menuItem?.name || "Món ăn")}` : `Hóa đơn ${esc(item.bill?.code || "—")}${item.bill?.table?.code ? ` · Bàn ${esc(item.bill.table.code)}` : ""}`;
        const details = !dish ? `<div class="review-scores">${item.foodRating ? `<span>Món ${item.foodRating}/5</span>` : ""}${item.serviceRating ? `<span>Phục vụ ${item.serviceRating}/5</span>` : ""}${item.ambienceRating ? `<span>Không gian ${item.ambienceRating}/5</span>` : ""}</div>` : "";
        const responses = (item.responses || []).map((response) => `<div class="review-response"><b>${esc(response.responder?.fullName || "Nhà hàng")}</b><p>${esc(response.message)}</p></div>`).join("");
        const reply = can("feedback.respond") ? `<form class="review-reply-form" data-review-reply data-review-kind="${kind}" data-review-id="${item.id}"><label>Phản hồi công khai<textarea name="message" maxlength="2000" rows="2" required placeholder="Viết phản hồi cho khách…"></textarea></label><button class="action" type="submit">Gửi phản hồi</button></form>` : "";
        const removeComment = can("feedback.respond") && item.comment ? `<button class="action danger" type="button" data-review-delete data-review-kind="${kind}" data-review-id="${item.id}">Xóa bình luận</button>` : "";
        return `<article class="review-card"><div class="review-card-top"><div><b>${esc(who)}</b><small>${where}</small></div><time>${esc(new Date(createdAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }))}</time></div><div class="review-rating"><span class="review-stars" aria-label="${rating} trên 5 sao">${stars}</span>${reaction}<span class="badge">${dish ? "Đánh giá món" : "Trải nghiệm"}</span></div>${details}${item.comment ? `<p class="review-comment">${esc(item.comment)}</p>` : '<p class="muted review-comment">Khách không để lại nhận xét.</p>'}${responses ? `<div class="review-responses">${responses}</div>` : ""}${reply}${removeComment}</article>`;
      }).join("");
      const reviewPanel = can("feedback.view") ? `<section class="panel dashboard-reviews"><div class="account-toolbar"><div><h2>Đánh giá của khách</h2><p class="muted">Đánh giá mới nhất · Có thể trả lời trực tiếp tại đây.</p></div><button class="quiet" type="button" data-refresh-reviews>↻ Cập nhật</button></div><div class="review-list">${feedbackRows || '<p class="empty">Chưa có đánh giá nào.</p>'}</div></section>` : "";
      app.innerHTML = `<div class="panel"><div class="account-toolbar"><div><h2>Hiệu quả kinh doanh</h2><p class="muted">${esc(from)} – ${esc(to)}</p></div><select id="dashboard-period" aria-label="Kỳ báo cáo"><option value="day" ${period === "day" ? "selected" : ""}>Ngày</option><option value="week" ${period === "week" ? "selected" : ""}>Tuần</option><option value="month" ${period === "month" ? "selected" : ""}>Tháng</option></select></div><div class="grid"><div class="card metric"><span>Doanh thu · ${label}</span><strong>${money(s.revenue)}</strong></div><div class="card metric"><span>Hóa đơn đã thanh toán</span><strong>${s.bills || 0}</strong></div></div></div><div class="panel"><h2>Doanh thu ${label}</h2><div class="revenue-strip">${series.map((x) => `<span title="${esc(x.period)}: ${money(x.revenue)}" style="--bar:${Math.max(4, Number(x.revenue || 0) / max * 100)}%"><i></i><small>${esc(x.period)}</small></span>`).join("") || '<p class="empty">Chưa có dữ liệu doanh thu.</p>'}</div></div><div class="panel"><h2>10 món bán chạy nhất</h2>${table(["#", "Món", "Số lượng", "Doanh thu"], (dishes.topOrdered || []).map((x, i) => `<tr><td>${i + 1}</td><td><b>${esc(x.name)}</b></td><td>${x.quantity}</td><td>${money(x.revenue)}</td></tr>`).join("") || '<tr><td colspan="4" class="empty">Chưa có dữ liệu món bán.</td></tr>')}</div>${reviewPanel}`;
      $("#dashboard-period").onchange = (e) => { period = e.target.value; load(); };
      $$("[data-refresh-reviews]").forEach((button) => button.onclick = () => { responseCache.clear(); load(); });
      $$('[data-review-reply]').forEach((form) => form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const button = form.querySelector('button[type="submit"]'), message = String(new FormData(form).get("message") || "").trim();
        if (!message) return;
        button.disabled = true; button.textContent = "Đang gửi…";
        const kind = form.dataset.reviewKind, id = form.dataset.reviewId;
        try {
          await api(kind === "DISH" ? `/feedback/dish-reviews/${id}/respond` : `/feedback/${id}/respond`, { method: "POST", body: JSON.stringify({ message, isPublic: true }) });
          toast("Đã gửi phản hồi cho khách"); responseCache.clear(); await load();
        } catch (error) { toast(error.message); button.disabled = false; button.textContent = "Gửi phản hồi"; }
      }));
      $$('[data-review-delete]').forEach((button) => button.addEventListener("click", async () => {
        const kind = button.dataset.reviewKind, id = button.dataset.reviewId;
        if (!confirm("Xóa bình luận không phù hợp này? Phần đánh giá sao vẫn được giữ.")) return;
        button.disabled = true;
        try {
          const path = kind === "DISH" ? `/feedback/dish-reviews/${id}/comment` : `/feedback/${id}/comment`;
          await api(path, { method: "DELETE" });
          toast("Đã xóa bình luận; đánh giá sao vẫn được giữ"); responseCache.clear(); await load();
        } catch (error) { toast(error.message); button.disabled = false; }
      }));
    };
    await load();
  }
  async function reservations() {
    const data = await api("/reservations" + query({ page: 1, limit: 100 }));
    const list = data.items || data || [];
    const rows = list
      .map(
        (x) =>
          `<tr><td><b>${esc(x.code)}</b></td><td>${esc(x.customerName)}<br><small>${esc(x.customerPhone)}</small></td><td>${esc(x.startAt && new Date(x.startAt).toLocaleString("vi-VN"))}<br>${x.partySize || 0} khách · ${esc(x.branch?.name || "")}</td><td><span class="badge status-${esc(String(x.status).toLowerCase())}">${esc(statusName(x.status))}</span></td><td class="user-actions">${can("reservation.manage") && x.status === "PENDING" ? act("Xác nhận", `/reservations/${x.id}/confirm`) : ""}${can("reservation.manage") && ["CONFIRMED", "CHECKED_IN"].includes(x.status) ? `<button class="action alt" data-reservation-complete="${x.id}">Ăn xong</button>` : ""}${can("reservation.manage") && ["PENDING", "CONFIRMED"].includes(x.status) ? `<button class="action alt" data-reservation-reject="${x.id}">Từ chối</button>` : ""}${can("reservation.manage") && ["REJECTED", "CANCELLED", "COMPLETED", "NO_SHOW"].includes(x.status) ? `<button class="action danger" data-reservation-delete="${x.id}">Xóa</button>` : ""}</td></tr>`,
      )
      .join("");
    app.innerHTML = `<div class="account-toolbar"><div><h2>Quản lý đặt bàn</h2><p class="muted">${data.total ?? list.length} lượt đặt · Lịch hoàn tất và bị từ chối có thể xem trong bộ lọc.</p></div><button class="quiet" data-reload>Làm mới</button></div><div class="account-filters"><input id="reservation-search" type="search" placeholder="Tìm mã đặt bàn, tên hoặc số điện thoại"><select id="reservation-status"><option value="ACTIVE">Lịch đang hoạt động</option><option value="">Mọi trạng thái</option>${["PENDING", "CONFIRMED", "CHECKED_IN", "COMPLETED", "CANCELLED", "REJECTED", "NO_SHOW"].map((s) => `<option value="${s}">${statusName(s)}</option>`).join("")}</select><input id="reservation-date" type="date" aria-label="Lọc theo ngày"></div>${table(["Mã đặt", "Khách", "Thời gian", "Trạng thái", "Thao tác"], rows)}`;
    if (can("reservation.manage")) app.querySelector("[data-reload]").insertAdjacentHTML("beforebegin", '<button class="primary" data-reservation-new>＋ Tạo lịch đặt</button>');
    if (can("reservation.manage")) {
      app.querySelector(".account-filters").insertAdjacentHTML("beforebegin", '<form id="reservation-checkin" class="tools reservation-checkin"><label>Mã đặt chỗ để check-in<input name="code" required maxlength="30" placeholder="Ví dụ: RS-ABC123"></label><button class="primary">Check-in</button><span class="error" id="checkin-error"></span></form>');
      $("#reservation-checkin").addEventListener("submit", async (e) => {
        e.preventDefault();
        const code = String(new FormData(e.currentTarget).get("code") || "").trim().toUpperCase();
        try {
          const result = await api("/reservations/check-in", { method: "POST", body: JSON.stringify({ code }) });
          toast(`Check-in thành công · Bàn ${result.reservation?.table?.code || "đã được xếp"}`);
          await load();
        } catch (err) { $("#checkin-error").textContent = err.message; }
      });
    }
    const apply = () => {
      const q = $("#reservation-search").value.toLocaleLowerCase("vi"),
        st = $("#reservation-status").value,
        dt = $("#reservation-date").value;
      $$("tbody tr", app).forEach((row, i) => {
        const x = list[i],
          matches =
            (!q ||
              [x.code, x.customerName, x.customerPhone].some((v) =>
                String(v || "")
                  .toLocaleLowerCase("vi")
                  .includes(q),
              )) &&
            (st === "ACTIVE" ? ["PENDING", "CONFIRMED", "CHECKED_IN"].includes(x.status) : !st || x.status === st) &&
            (!dt || String(x.startAt || "").slice(0, 10) === dt);
        row.hidden = !matches;
      });
    };
    $("#reservation-search").oninput = apply;
    $("#reservation-status").onchange = apply;
    $("#reservation-date").onchange = apply;
  }
  async function orders() {
    const data = await api("/orders" + query({ page: 1, limit: 100 }));
    const list = data.items || data || [];
    const rows = list
      .map(
        (x) =>
          `<tr><td><b>${esc(x.code || `#${x.id}`)}</b><br><small>${esc(new Date(x.createdAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }))}</small></td><td>${esc(x.table?.code || x.session?.table?.code || "—")}</td><td>${(x.items || []).map((i) => `${esc(i.quantity)} × ${esc(i.name || i.menuItem?.name || i.combo?.name || "Món")}`).join("<br>") || "—"}</td><td><span class="badge">${esc(statusName(x.status))}</span><br><small>Ưu tiên ${x.priority || 0}</small></td><td class="user-actions">${can("order.manage") && x.status === "PENDING_CONFIRM" ? act("Gửi bếp", `/orders/${x.id}/send-to-kitchen`) : ""}${can("order.manage") && x.status === "SENT_TO_KITCHEN" ? `<button class="action alt" data-priority="${x.id}" data-level="${(Number(x.priority || 0) + 1) % 3}">Ưu tiên ${(Number(x.priority || 0) + 1) % 3}</button>` : ""}${can("order.manage") && x.status === "COMPLETED" && x.session?.status === "CLOSED" ? `<button class="action danger" data-order-delete="${x.id}">Xóa</button>` : ""}${(
            x.items || []
          )
            .filter((i) => i.status === "READY")
            .map((i) => isWaiter() ? act(`Đã phục vụ: ${i.name}`, `/order-items/${i.id}/serve`) : "")
            .join("")}</td></tr>`,
      )
      .join("");
    app.innerHTML = `<div class="account-toolbar"><div><h2>Đơn hàng</h2><p class="muted">${data.total ?? list.length} đơn · Sắp xếp và lọc tại trình duyệt sau một lần tải.</p></div><div class="table-map-actions">${can("order.create") ? '<button class="primary" data-order-create>＋ Tạo đơn</button>' : ""}<button class="quiet" data-reload>Làm mới</button></div></div><div class="account-filters"><input id="order-search" type="search" placeholder="Tìm mã đơn hoặc mã bàn"><select id="order-status"><option value="">Mọi trạng thái</option>${["PENDING_CONFIRM", "SENT_TO_KITCHEN", "PREPARING", "READY", "COMPLETED", "CANCELLED"].map((s) => `<option value="${s}">${statusName(s)}</option>`).join("")}</select></div>${table(["Đơn hàng", "Bàn / giờ", "Món", "Trạng thái", "Thao tác"], rows)}`;
    const apply = () => {
      const q = $("#order-search").value.toLocaleLowerCase("vi"),
        st = $("#order-status").value;
      $$("tbody tr", app).forEach(
        (row, i) =>
          (row.hidden =
            !!(st && list[i].status !== st) ||
            !!(
              q &&
              ![
                list[i].code,
                list[i].table?.code,
                list[i].session?.table?.code,
              ].some((v) =>
                String(v || "")
                  .toLocaleLowerCase("vi")
                  .includes(q),
              )
            )),
      );
    };
    $("#order-search").oninput = apply;
    $("#order-status").onchange = apply;
  }
  async function payments() {
    const sessions = await api("/sessions" + query({ status: "OPEN" }));
    const rows = sessions.map((s) => `<tr><td><b>Bàn ${esc(s.table?.code || "—")}</b></td><td>${esc(new Date(s.openedAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }))}</td><td>${s.guestCount || 0}</td><td>${s._count?.orders || 0}</td><td>${s.customer?.fullName ? esc(s.customer.fullName) : "—"}</td><td>${s._count?.orders ? `<button class="action" data-bill-session="${s.id}">Lập hóa đơn / thanh toán</button>` : (s._count?.bills ? '' : closeSessionButton(s.id)) || '<span class="muted">Chưa gọi món</span>'}</td></tr>`).join("");
    app.innerHTML = `<div class="account-toolbar"><div><h2>Bàn đang mở</h2><p class="muted">Chọn bàn để tạo hoặc chỉnh hóa đơn, sau đó xác nhận tiền mặt hoặc chuyển khoản.</p></div><button class="quiet" data-reload>↻ Làm mới</button></div>${table(["Bàn", "Mở lúc", "Khách", "Đơn", "Thành viên", "Thao tác"], rows)}`;
  }
  async function openStaffOrderForm() {
    const [floor, menuItems] = await Promise.all([api("/tables/floor-plan"), api("/menu/items?isAvailable=true&isVisible=true")]);
    const tables = (floor.zones || []).flatMap((zone) => (zone.tables || []).filter((item) => !item.mergedIntoId).map((item) => ({ ...item, zoneName: zone.name })));
    if (!tables.length) throw new Error("Chưa có bàn hoạt động để tạo đơn.");
    if (!menuItems.length) throw new Error("Thực đơn chưa có món đang bán.");
    const f = $("#account-form");
    f.dataset.mode = "order-create";
    f.innerHTML = `<h2>Tạo đơn cho khách</h2><p class="hint">Chọn bàn và các món khách gọi. Đơn sẽ được gửi thẳng đến bếp.</p><label>Bàn<select name="tableId" required>${tables.map((item) => `<option value="${item.id}">${esc(item.code)} · ${esc(item.zoneName)} · ${Number(item.capacity || 0)} chỗ · ${item.displayStatus === "OCCUPIED" ? "Đang có khách" : "Trống"}</option>`).join("")}</select></label><div id="staff-order-lines"></div><button type="button" class="secondary" data-order-line-add>＋ Thêm món</button><label>Ghi chú cho đơn<input name="note" maxlength="100" placeholder="Ví dụ: phục vụ cùng lúc"></label><label>Ưu tiên<select name="priority"><option value="0">Thường</option><option value="1">Ưu tiên</option><option value="2">Gấp</option></select></label><div class="dialog-actions"><button type="button" class="secondary" data-close-account>Hủy</button><button class="primary">Gửi đơn đến bếp</button></div><p class="error" id="account-error"></p>`;
    const lines = $("#staff-order-lines", f);
    const addLine = () => {
      const row = document.createElement("div");
      row.className = "dialog-grid staff-order-line";
      row.innerHTML = `<label class="span-2">Món<select data-order-item required><option value="">Chọn món</option>${menuItems.map((item) => `<option value="${item.id}">${esc(item.name)} · ${money(item.price)}</option>`).join("")}</select></label><label>Số lượng<input data-order-quantity type="number" min="1" max="20" value="1" required></label><label>Ghi chú món<input data-order-note maxlength="100" placeholder="Ít cay..."></label><button type="button" class="action danger" data-order-line-remove>Xóa món</button>`;
      lines.append(row);
    };
    addLine();
    $("[data-order-line-add]", f).onclick = addLine;
    lines.addEventListener("click", (e) => {
      if (e.target.closest("[data-order-line-remove]") && lines.children.length > 1) e.target.closest(".staff-order-line").remove();
    });
    $("#account-dialog").showModal();
  }
  async function submitStaffOrderForm(e) {
    e.preventDefault();
    const f = e.currentTarget, fd = new FormData(f);
    const items = $$(".staff-order-line", f).map((row) => ({ menuItemId: Number($("[data-order-item]", row).value), quantity: Number($("[data-order-quantity]", row).value), note: $("[data-order-note]", row).value.trim() || undefined }));
    try {
      await api("/orders", { method: "POST", body: JSON.stringify({ tableId: Number(fd.get("tableId")), items, note: String(fd.get("note") || "").trim() || undefined, priority: Number(fd.get("priority") || 0) }) });
      $("#account-dialog").close(); toast("Đã tạo đơn và gửi đến bếp"); responseCache.clear(); await load();
    } catch (err) { $("#account-error").textContent = err.message; }
  }
  async function openBill(sessionId) {
    try {
      const session = await api(`/sessions/${sessionId}`);
      const current = (session.bills || []).find((b) => b.status === "OPEN" || b.status === "SPLIT");
      if (current?.status === "SPLIT") throw Error("Hóa đơn đã tách; hãy thanh toán từng hóa đơn con trong mục này.");
      const bill = current ? await api(`/bills/${current.id}`) : await api("/bills", { method: "POST", body: JSON.stringify({ sessionId: Number(sessionId) }) });
      renderBillDialog(bill, session);
    } catch (err) { toast(err.message); }
  }
  function renderBillDialog(bill, session) {
    const f = $("#account-form"), remaining = Math.max(0, bill.total - bill.paidAmount), canPay = can("payment.confirm"), canEdit = can("bill.manage") && bill.status === "OPEN" && !bill.paidAmount;
    f.dataset.mode = "bill"; f.dataset.sessionId = session.id; f.dataset.billId = bill.id;
    const lines = (bill.lines || []).map((l) => `<tr><td>${esc(l.name)}</td><td>${esc(l.quantity)}</td><td>${money(l.unitPrice)}</td><td>${money(l.amount)}</td></tr>`).join("");
    const payments = (bill.payments || []).map((p) => `<small>${esc(p.method === "CASH" ? "Tiền mặt" : p.method === "BANK_TRANSFER" ? "Chuyển khoản" : p.method)} · ${money(p.amount)} · ${esc(new Date(p.createdAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }))}</small>`).join("<br>");
    const editFields = canEdit ? `<h3>Thông tin hóa đơn</h3><div class="dialog-grid"><label>Mã voucher<input name="voucherCode" value="${esc(bill.voucherCode || "")}"></label><label>SĐT thành viên<input name="customerPhone" value="${esc(bill.customer?.phone || "")}"></label><label>Điểm đổi<input name="redeemPoints" type="number" min="0" value="${Number(bill.pointsRedeemed || 0)}"></label>${can("bill.discount_override") ? `<label>Giảm giá đặc biệt (₫)<input name="manualDiscount" type="number" min="0" value="${Number(bill.manualDiscount || 0)}"><small class="hint">Tối đa ${Number(bill.maxManualDiscountPercent)}% sau giảm món và voucher.</small></label><label class="span-2">Lý do giảm giá<input name="manualDiscountReason" maxlength="300" value="${esc(bill.manualDiscountReason || "")}"></label>` : ""}</div>` : "";
    const paymentFields = canPay && bill.status === "OPEN" && remaining > 0 ? `<h3>Ghi nhận thanh toán</h3><div class="dialog-grid"><label>Phương thức<select name="method"><option value="CASH">Tiền mặt</option><option value="BANK_TRANSFER">Chuyển khoản</option></select></label><label>Số tiền nhận (₫)<input name="amount" type="number" min="1" value="${remaining}" required></label><label class="span-2">Mã giao dịch (nếu chuyển khoản)<input name="reference" maxlength="100"></label><label class="span-2">Ghi chú<input name="note" maxlength="300"></label></div>` : "";
    f.innerHTML = `<h2>${canEdit ? "Hóa đơn" : "Thanh toán hóa đơn"} · Bàn ${esc(session.table?.code || "—")}</h2><p class="hint">Mã ${esc(bill.code)} · ${esc(statusName(bill.status))}</p>${editFields}<div class="panel bill-lines-panel"><table class="bill-lines-table"><thead><tr><th>Món</th><th>SL</th><th>Đơn giá</th><th>Thành tiền</th></tr></thead><tbody>${lines}</tbody></table><p>Tạm tính: <b>${money(bill.subtotal)}</b> · Giảm món: ${money(bill.itemDiscount)} · Voucher: ${money(bill.voucherDiscount)} · Phí: ${money(bill.serviceCharge)} · VAT: ${money(bill.vatAmount)}</p><h2>Tổng: ${money(bill.total)} · Đã thu: ${money(bill.paidAmount)} · Còn lại: ${money(remaining)}</h2>${payments}</div>${paymentFields}<div class="dialog-actions"><button type="button" class="secondary no-print" data-close-account>Đóng</button><button type="button" class="secondary no-print" data-bill-print>In hóa đơn</button>${canEdit ? '<button class="primary no-print">Cập nhật hóa đơn</button>' : ""}${canPay && bill.status === "OPEN" && remaining > 0 ? '<button type="button" class="primary no-print" data-bill-pay>Xác nhận thanh toán</button>' : ""}</div><p class="error no-print" id="account-error"></p>`;
    $("#account-dialog").showModal();
  }
  function renderPaidBillReceipt(bill) {
    const f = $("#account-form");
    const lines = (bill.lines || []).map((line) => `<tr><td>${esc(line.name)}</td><td>${esc(line.quantity)}</td><td>${money(line.unitPrice)}</td><td>${money(line.amount)}</td></tr>`).join("");
    f.innerHTML = `<h2>Hóa đơn đã thanh toán · Bàn ${esc(bill.table?.code || "—")}</h2><p class="hint">Mã ${esc(bill.code)} · ${esc(statusName(bill.status))}</p><div class="panel bill-lines-panel"><table class="bill-lines-table"><thead><tr><th>Món</th><th>SL</th><th>Đơn giá</th><th>Thành tiền</th></tr></thead><tbody>${lines}</tbody></table><h2>Tổng thanh toán: ${money(bill.total)}</h2></div><section class="panel review-qr-receipt${bill.reviewQrCode ? "" : " no-print"}"><h3>Đánh giá bữa ăn</h3><p class="hint">Quét mã QR để gửi đánh giá cho hóa đơn này.</p>${bill.reviewQrCode ? `<img src="${esc(bill.reviewQrCode)}" alt="QR đánh giá hóa đơn ${esc(bill.code)}"><a class="no-print" href="${esc(bill.reviewUrl)}" target="_blank" rel="noopener">${esc(bill.reviewUrl)}</a>` : '<p class="error">Chưa tạo được mã QR đánh giá. Hãy thử mở lại hóa đơn đã thanh toán.</p>'}</section><div class="dialog-actions no-print"><button type="button" class="secondary" data-close-account>Đóng</button><button type="button" class="primary" data-bill-print>In hóa đơn</button></div>`;
    const dialog = $("#account-dialog");
    if (!dialog.open) dialog.showModal();
  }
  async function submitBillForm(e) {
    e.preventDefault();
    const f = e.currentTarget, fd = new FormData(f), body = { sessionId: Number(f.dataset.sessionId) };
    for (const key of ["voucherCode", "customerPhone", "manualDiscountReason"]) if (fd.get(key)) body[key] = String(fd.get(key)).trim();
    if (Number(fd.get("redeemPoints"))) body.redeemPoints = Number(fd.get("redeemPoints"));
    if (can("bill.discount_override") && Number(fd.get("manualDiscount"))) body.manualDiscount = Number(fd.get("manualDiscount"));
    try {
      const bill = await api("/bills", { method: "POST", body: JSON.stringify(body) });
      responseCache.clear();
      const session = await api(`/sessions/${body.sessionId}`);
      renderBillDialog(bill, session);
      toast("Đã cập nhật hóa đơn");
    } catch (err) { $("#account-error").textContent = err.message; }
  }
  async function payBill(button) {
    const f = $("#account-form"), fd = new FormData(f), method = fd.get("method");
    try {
      const result = await api(`/bills/${f.dataset.billId}/payments`, { method: "POST", body: JSON.stringify({ method, amount: Number(fd.get("amount")), reference: fd.get("reference") || undefined, note: fd.get("note") || undefined }) });
      responseCache.clear();
      if (result.sessionClosed) { renderPaidBillReceipt(result.bill); toast(`Đã thanh toán${result.change ? ` · Tiền thối ${money(result.change)}` : ""}; bàn đã đóng`); await load(); }
      else { toast("Đã ghi nhận khoản thanh toán"); await openBill(f.dataset.sessionId); }
    } catch (err) { $("#account-error").textContent = err.message; }
  }
  async function kitchen() {
    const data = await api("/kitchen/queue"),
      orders = data.orders || [],
      summary = data.summary || {},
      rows = orders
        .flatMap((o) =>
          (o.items || []).map(
            (x) =>
              `<tr><td><b>${esc(o.code || `#${o.id}`)}</b><br><small>${o.waitingMinutes || 0} phút · ${esc(o.createdByWaiter || "")}</small>${o.note ? `<br><small>Ghi chú đơn: ${esc(o.note)}</small>` : ""}${o.reservationNote ? `<br><small>Yêu cầu: ${esc(o.reservationNote)}</small>` : ""}</td><td>${esc(o.table?.code || "—")}<br>${o.guestCount || 0} khách</td><td><b>${esc(x.name || "Món")} × ${esc(x.quantity)}</b>${x.note ? `<br><small>Ghi chú: ${esc(x.note)}</small>` : ""}</td><td><span class="badge">${esc(statusName(x.status))}</span></td><td>${can("kitchen.update") && x.status === "PENDING" ? act("Đã nhận", `/kitchen/items/${x.id}/status`, "PATCH", { status: "RECEIVED" }) : can("kitchen.update") && x.status === "RECEIVED" ? act("Đang chuẩn bị", `/kitchen/items/${x.id}/status`, "PATCH", { status: "PREPARING" }) : can("kitchen.update") && x.status === "PREPARING" ? act("Sẵn sàng", `/kitchen/items/${x.id}/status`, "PATCH", { status: "READY" }) : can("order.manage") && x.status === "READY" ? act("Đã giao", `/kitchen/items/${x.id}/status`, "PATCH", { status: "SERVED" }) : ""}</td></tr>`,
          ),
        )
        .join("");
    app.innerHTML = `<div class="account-toolbar"><div><h2>Hàng đợi bếp</h2><p class="muted">Đơn cũ nhất ở đầu hàng đợi · Đồng bộ trực tiếp khi có đơn mới hoặc đổi trạng thái.</p></div><button class="quiet" data-reload>↻ Làm mới</button></div><div class="grid kitchen-summary">${[
      ["PENDING", "Chờ nhận"],
      ["RECEIVED", "Đã nhận"],
      ["PREPARING", "Đang làm"],
      ["READY", "Sẵn sàng"],
    ]
      .map(
        ([k, label]) =>
          `<div class="card metric"><span>${label}</span><strong>${summary[k] || 0}</strong></div>`,
      )
      .join(
        "",
      )}</div>${table(["Đơn / thời gian chờ", "Bàn", "Món", "Trạng thái", "Cập nhật"], rows)}`;
  }
  async function menu() {
    const [items, cats] = await Promise.all([
      api("/menu/items"),
      api("/menu/categories"),
    ]);
    menuRows = items;
    categoryRows = cats;
    renderMenu();
  }
  function renderMenu() {
    const q = ($("#menu-search")?.value || "").toLocaleLowerCase("vi"),
      cat = Number($("#menu-category")?.value || 0),
      avail = $("#menu-availability")?.value || "";
    const list = menuRows.filter(
      (x) =>
        (!q ||
          [x.name, x.description].some((v) =>
            String(v || "")
              .toLocaleLowerCase("vi")
              .includes(q),
          )) &&
        (!cat || x.categoryId === cat) &&
        (!avail || String(x.isAvailable) === avail),
    );
    const rows = list
      .map(
        (x) =>
          `<tr><td>${x.imageUrl ? `<img class="menu-thumb" src="${esc(x.imageUrl)}" alt="${esc(x.name)}">` : ""}<b>${esc(x.name)}</b><br><small>${esc(x.description || "")}</small></td><td>${esc(x.category?.name || categoryRows.find((c) => c.id === x.categoryId)?.name || "—")}</td><td>${money(x.price)}</td><td><span class="badge">${x.isAvailable ? "Còn món" : "Tạm hết"} · ${x.isVisible ? "Đang hiện" : "Đang ẩn"}</span></td><td class="user-actions">${can("menu.manage") ? `<button class="action alt" data-menu-edit="${x.id}">Sửa</button>` : ""}${can("menu.stock") ? act(x.isAvailable ? "Tạm hết" : "Còn món", `/menu/items/${x.id}/availability`, "PATCH", { isAvailable: !x.isAvailable }) : ""}${can("menu.manage") ? `${act(x.isVisible ? "Ẩn món" : "Hiện món", `/menu/items/${x.id}/visibility`, "PATCH", { isVisible: !x.isVisible })}<button class="action alt" data-menu-delete="${x.id}">Xóa</button>` : ""}</td></tr>`,
      )
      .join("");
    app.innerHTML = `<div class="account-toolbar"><div><h2>Thực đơn</h2><p class="muted">${menuRows.length} món · Tìm kiếm và lọc tại chỗ.</p></div>${can("menu.manage") ? '<button class="primary" data-category-new>＋ Danh mục</button><button class="primary" data-menu-new>＋ Thêm món</button>' : ""}</div>${can("menu.manage") ? `<div class="category-admin">${categoryRows.map(c => `<span class="category-chip">${esc(c.name)} · ${c.isActive ? "Đang hiện" : "Đang ẩn"}<button data-category-edit="${c.id}" aria-label="Sửa ${esc(c.name)}">Sửa</button><button data-category-visibility="${c.id}" data-active="${c.isActive}" aria-label="${c.isActive ? "Ẩn" : "Hiện"} ${esc(c.name)}">${c.isActive ? "Ẩn" : "Hiện"}</button><button data-category-delete="${c.id}">Xóa</button></span>`).join("")}</div>` : ""}<div class="account-filters"><input id="menu-search" type="search" placeholder="Tìm món ăn"><select id="menu-category"><option value="">Tất cả danh mục</option>${categoryRows.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select><select id="menu-availability"><option value="">Tất cả tình trạng</option><option value="true">Còn món</option><option value="false">Tạm hết</option></select></div>${table(["Món ăn", "Danh mục", "Giá bán", "Tình trạng", "Thao tác"], rows)}`;
    $("#menu-search").oninput = renderMenu;
    $("#menu-category").onchange = renderMenu;
    $("#menu-availability").onchange = renderMenu;
  }
  async function customers() {
    const data = await api("/admin/users" + query({ page: 1, limit: 200 }));
    userRows = (data.items || data || []).filter(
      (u) => u.role?.code !== "CUSTOMER",
    );
    renderUsers();
  }
  function renderUsers(search = "") {
    const q = search.trim().toLocaleLowerCase("vi");
    const rows = userRows
      .filter(
        (u) =>
          !q ||
          [
            u.fullName,
            u.username,
            u.email,
            u.phone,
            u.role?.name,
            u.branch?.name,
          ].some((v) =>
            String(v || "")
              .toLocaleLowerCase("vi")
              .includes(q),
          ),
      )
      .map(
        (u) =>
          `<tr><td><b>${esc(u.fullName)}</b><br><small>@${esc(u.username || "—")}</small></td><td>${esc(u.email || "—")}<br>${esc(u.phone || "")}</td><td>${esc(u.role?.name || u.role?.code || "—")}</td><td>${esc(u.branch?.name || "Chưa gán")}</td><td><span class="badge ${u.status === "LOCKED" ? "locked" : ""}">${u.status === "LOCKED" ? "Đã khóa" : "Đang hoạt động"}</span></td><td class="user-actions"><button class="action alt" data-user-action="edit" data-id="${u.id}">Sửa</button><button class="action alt" data-user-action="password" data-id="${u.id}">Mật khẩu</button><button class="action ${u.status === "LOCKED" ? "alt" : ""}" data-user-action="${u.status === "LOCKED" ? "unlock" : "lock"}" data-id="${u.id}">${u.status === "LOCKED" ? "Mở khóa" : "Khóa"}</button></td></tr>`,
      )
      .join("");
    app.innerHTML = `<div class="account-toolbar"><div><h2>Tài khoản nhân viên</h2><p class="muted">${userRows.length} tài khoản · Tìm kiếm ngay trên danh sách.</p></div><button class="primary" data-user-action="create">＋ Tạo tài khoản</button></div><div class="account-filters"><input id="user-search" type="search" placeholder="Tìm tên, username, email, số điện thoại…" aria-label="Tìm tài khoản"><select id="role-filter"><option value="">Tất cả vai trò</option>${Object.entries(
      roleNames,
    )
      .map(([code, name]) => `<option value="${code}">${name}</option>`)
      .join(
        "",
      )}</select><select id="status-filter"><option value="">Mọi trạng thái</option><option value="ACTIVE">Đang hoạt động</option><option value="LOCKED">Đã khóa</option></select></div>${table(["Nhân viên", "Liên hệ", "Vai trò", "Chi nhánh", "Trạng thái", "Thao tác"], rows)}`;
    userRows.filter((u) => u.status === "LOCKED").forEach((u) => {
      const edit = app.querySelector(`[data-user-action="edit"][data-id="${u.id}"]`);
      edit?.parentElement.insertAdjacentHTML("beforeend", `<button class="action danger" data-user-action="archive" data-id="${u.id}">Xóa</button>`);
    });
    $("#user-search").value = search;
    $("#user-search").oninput = filterUsers;
    $("#role-filter").onchange = filterUsers;
    $("#status-filter").onchange = filterUsers;
  }
  function filterUsers() {
    const role = $("#role-filter").value,
      status = $("#status-filter").value,
      q = $("#user-search").value.trim().toLocaleLowerCase("vi");
    const filtered = userRows.filter(
      (u) =>
        (!role || u.role?.code === role) &&
        (!status || u.status === status) &&
        (!q ||
          [
            u.fullName,
            u.username,
            u.email,
            u.phone,
            u.role?.name,
            u.branch?.name,
          ].some((v) =>
            String(v || "")
              .toLocaleLowerCase("vi")
              .includes(q),
          )),
    );
    const rows = filtered
      .map(
        (u) =>
          `<tr><td><b>${esc(u.fullName)}</b><br><small>@${esc(u.username || "—")}</small></td><td>${esc(u.email || "—")}<br>${esc(u.phone || "")}</td><td>${esc(u.role?.name || u.role?.code || "—")}</td><td>${esc(u.branch?.name || "Chưa gán")}</td><td><span class="badge">${u.status === "LOCKED" ? "Đã khóa" : "Đang hoạt động"}</span></td><td class="user-actions"><button class="action alt" data-user-action="edit" data-id="${u.id}">Sửa</button><button class="action alt" data-user-action="password" data-id="${u.id}">Mật khẩu</button><button class="action ${u.status === "LOCKED" ? "alt" : ""}" data-user-action="${u.status === "LOCKED" ? "unlock" : "lock"}" data-id="${u.id}">${u.status === "LOCKED" ? "Mở khóa" : "Khóa"}</button></td></tr>`,
      )
      .join("");
    const body = $("tbody", app);
    body.innerHTML =
      rows ||
      '<tr><td colspan="6" class="empty">Không tìm thấy tài khoản phù hợp.</td></tr>';
  }
  async function branches() {
    if (!branchRows) branchRows = await api("/public/branches");
    return branchRows;
  }
  function openMenuForm(item = {}) {
    const f = $("#account-form");
    f.dataset.mode = item.id ? "menu-edit" : "menu-create";
    f.dataset.id = item.id || "";
    f.innerHTML = `<h2>${item.id ? "Sửa món" : "Thêm món"}</h2><div class="dialog-grid"><label class="span-2">Tên món<input name="name" required maxlength="120" value="${esc(item.name || "")}"></label><label>Danh mục<select name="categoryId" required>${categoryRows.filter(c => c.isActive || c.id === item.categoryId).map((c) => `<option value="${c.id}" ${item.categoryId === c.id ? "selected" : ""}>${esc(c.name)}${c.isActive ? "" : " (đang ẩn)"}</option>`).join("")}</select></label><label>Giá (₫)<input name="price" type="number" min="1" step="1" required value="${esc(item.price || "")}"></label><label>Thời gian chế biến (phút)<input name="prepTimeMinutes" type="number" min="1" value="${esc(item.prepTimeMinutes || "")}"></label><div class="span-2"><span class="field-label">Ảnh món ăn</span><label class="image-dropzone" tabindex="0"><strong>${item.imageUrl ? "Kéo ảnh mới vào đây để thay ảnh hiện tại" : "Kéo ảnh và thả vào đây"}</strong><span>hoặc bấm để chọn ảnh từ thiết bị</span><small>JPG, PNG, WEBP hoặc GIF · tối đa 5 MB</small><input class="image-drop-target" name="imageFile" type="file" accept="image/jpeg,image/png,image/webp,image/gif" aria-label="Chọn ảnh món ăn"></label><img name="imagePreview" class="menu-preview" src="${esc(item.imageUrl || "")}" ${item.imageUrl ? "" : "hidden"} alt="Xem trước ảnh món"></div><label class="span-2">Mô tả<textarea name="description" rows="3">${esc(item.description || "")}</textarea></label>${item.id ? `<label><input name="isAvailable" type="checkbox" ${item.isAvailable ? "checked" : ""}> Đang có món</label><label><input name="isVisible" type="checkbox" ${item.isVisible ? "checked" : ""}> Hiện trên thực đơn</label>` : ""}</div><div class="dialog-actions"><button type="button" class="secondary" data-close-account>Hủy</button><button class="primary">${item.id ? "Lưu món" : "Tạo món"}</button></div><p class="error" id="account-error"></p>`;
    const dropInput = f.elements.imageFile, dropzone = $(".image-dropzone", f);
    const chooseImage = (file) => {
      if (!file) return;
      if (!file.type.startsWith("image/") || file.size > 5 * 1024 * 1024) { $("#account-error").textContent = "Chọn ảnh JPG, PNG, WEBP hoặc GIF có dung lượng tối đa 5 MB."; return; }
      const transfer = new DataTransfer(); transfer.items.add(file); dropInput.files = transfer.files;
      const preview = f.elements.imagePreview;
      if (preview.dataset.objectUrl) URL.revokeObjectURL(preview.dataset.objectUrl);
      preview.dataset.objectUrl = URL.createObjectURL(file); preview.src = preview.dataset.objectUrl; preview.hidden = false;
      dropzone.querySelector("strong").textContent = file.name; $("#account-error").textContent = "";
    };
    dropInput.addEventListener("change", () => chooseImage(dropInput.files[0]));
    for (const eventName of ["dragenter", "dragover"]) dropzone.addEventListener(eventName, e => { e.preventDefault(); dropzone.classList.add("dragging"); });
    for (const eventName of ["dragleave", "drop"]) dropzone.addEventListener(eventName, e => { e.preventDefault(); dropzone.classList.remove("dragging"); });
    dropzone.addEventListener("drop", e => chooseImage(e.dataTransfer.files[0]));
    dropzone.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); dropInput.click(); } });
    $("#account-dialog").showModal();
  }
  async function submitMenuForm(e) {
    e.preventDefault();
    const f = e.currentTarget,
      fd = new FormData(f),
      edit = f.dataset.mode === "menu-edit",
      body = {
        name: String(fd.get("name")).trim(),
        categoryId: Number(fd.get("categoryId")),
        price: Number(fd.get("price")),
        description: String(fd.get("description") || "").trim(),
      };
    if (fd.get("prepTimeMinutes"))
      body.prepTimeMinutes = Number(fd.get("prepTimeMinutes"));
    if (edit) {
      body.isAvailable = f.elements.isAvailable.checked;
      body.isVisible = f.elements.isVisible.checked;
    }
    try {
      const saved = await api(edit ? `/menu/items/${f.dataset.id}` : "/menu/items", {
        method: edit ? "PATCH" : "POST",
        body: JSON.stringify(body),
      });
      const imageFile = fd.get("imageFile");
      if (imageFile?.size) { const upload = new FormData(); upload.append("file", imageFile); await api(`/menu/items/${saved.id || f.dataset.id}/image`, { method: "POST", body: upload }); }
      $("#account-dialog").close();
      toast(edit ? "Đã lưu món" : "Đã thêm món");
      await load();
    } catch (err) {
      $("#account-error").textContent = err.message;
    }
  }
  async function openReservationForm() {
    const bs = await branches(),
      f = $("#account-form");
    f.dataset.mode = "reservation-create";
    f.innerHTML = `<h2>Tạo lịch đặt bàn</h2><p class="hint">Nhập thông tin khách. Hệ thống sẽ kiểm tra quy tắc đặt bàn khi lưu.</p><div class="dialog-grid"><label class="span-2">Khách hàng<input name="customerName" required maxlength="100"></label><label>Số điện thoại<input name="customerPhone" required placeholder="090…"></label><label>Email<input name="customerEmail" type="email"></label><label>Chi nhánh<select name="branchId" required>${bs.map((b) => `<option value="${b.id}" ${Number(me?.branchId) === b.id ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select></label><label>Số khách<input name="partySize" type="number" min="1" max="12" value="2" required></label><label class="span-2">Thời gian đến<input name="startAt" type="datetime-local" required></label><label class="span-2">Ghi chú<textarea name="note" rows="2" maxlength="500"></textarea></label></div><div class="dialog-actions"><button type="button" class="secondary" data-close-account>Hủy</button><button class="primary">Tạo lịch đặt</button></div><p class="error" id="account-error"></p>`;
    $("#account-dialog").showModal();
  }
  async function submitReservationForm(e) {
    e.preventDefault();
    const f = e.currentTarget,
      fd = new FormData(f),
      body = {
        branchId: Number(fd.get("branchId")),
        startAt: new Date(fd.get("startAt")).toISOString(),
        partySize: Number(fd.get("partySize")),
        customerName: String(fd.get("customerName")).trim(),
        customerPhone: String(fd.get("customerPhone")).trim(),
      };
    if (fd.get("customerEmail")) body.customerEmail = fd.get("customerEmail");
    if (fd.get("note")) body.note = fd.get("note");
    try {
      await api("/reservations", {
        method: "POST",
        body: JSON.stringify(body),
      });
      $("#account-dialog").close();
      toast("Đã tạo lịch đặt");
      await load();
    } catch (err) {
      $("#account-error").textContent = err.message;
    }
  }
  async function openUserForm(mode, user = {}) {
    const d = $("#account-dialog"),
      f = $("#account-form");
    f.dataset.mode = mode;
    f.dataset.id = user.id || "";
    f.innerHTML = `<h2>${mode === "create" ? "Tạo tài khoản nhân viên" : "Cập nhật tài khoản"}</h2><p class="hint">Tài khoản dùng username và mật khẩu để đăng nhập. Mật khẩu tối thiểu 8 ký tự.</p><div class="dialog-grid"><label class="span-2">Họ tên<input name="fullName" maxlength="100" required value="${esc(user.fullName || "")}"></label><label>Tên đăng nhập<input name="username" minlength="3" maxlength="30" pattern="[a-zA-Z0-9._]+" required value="${esc(user.username || "")}"></label><label>Vai trò<select name="roleCode" required>${Object.entries(
      roleNames,
    )
      .map(
        ([code, name]) =>
          `<option value="${code}" ${user.role?.code === code ? "selected" : ""}>${name}</option>`,
      )
      .join(
        "",
      )}</select></label><label>Email (không bắt buộc)<input name="email" type="email" value="${esc(user.email || "")}"></label><label>Số điện thoại<input name="phone" type="tel" value="${esc(user.phone || "")}"></label><label class="span-2">Chi nhánh<select name="branchId"><option value="">Không gán chi nhánh</option></select></label>${mode === "create" ? '<label class="span-2">Mật khẩu ban đầu<input name="password" type="password" minlength="8" autocomplete="new-password" required></label>' : ""}</div><div class="dialog-actions"><button type="button" class="secondary" data-close-account>Hủy</button><button class="primary">${mode === "create" ? "Tạo tài khoản" : "Lưu thay đổi"}</button></div><p class="error" id="account-error"></p>`;
    try {
      const bs = await branches();
      const select = f.elements.branchId;
      select.innerHTML =
        '<option value="">Không gán chi nhánh</option>' +
        bs
          .map(
            (b) =>
              `<option value="${b.id}" ${Number(user.branchId ?? user.branch?.id) === b.id ? "selected" : ""}>${esc(b.name)}</option>`,
          )
          .join("");
    } catch (e) {
      $("#account-error").textContent =
        `Không tải được danh sách chi nhánh: ${e.message}`;
    }
    d.showModal();
  }
  async function submitUserForm(e) {
    e.preventDefault();
    const f = e.currentTarget,
      mode = f.dataset.mode,
      fd = new FormData(f),
      id = f.dataset.id;
    const body = {
      fullName: String(fd.get("fullName")).trim(),
      username: String(fd.get("username")).trim().toLowerCase(),
      roleCode: fd.get("roleCode"),
      branchId: fd.get("branchId") ? Number(fd.get("branchId")) : null,
    };
    if (fd.get("email")) body.email = String(fd.get("email")).trim();
    if (fd.get("phone")) body.phone = String(fd.get("phone")).trim();
    if (mode === "create") body.password = fd.get("password");
    const err = $("#account-error");
    try {
      await api(mode === "create" ? "/admin/users" : `/admin/users/${id}`, {
        method: mode === "create" ? "POST" : "PATCH",
        body: JSON.stringify(body),
      });
      $("#account-dialog").close();
      toast(mode === "create" ? "Đã tạo tài khoản" : "Đã cập nhật tài khoản");
      await load();
    } catch (e) {
      err.textContent = e.message;
    }
  }
  async function resetUserPassword(user) {
    const d = $("#account-dialog"),
      f = $("#account-form");
    f.dataset.mode = "reset";
    f.dataset.id = user.id;
    f.innerHTML = `<h2>Đặt lại mật khẩu</h2><p>Đổi mật khẩu cho <b>${esc(user.fullName)}</b> (@${esc(user.username)}). Các phiên đăng nhập hiện tại sẽ bị thu hồi.</p><label>Mật khẩu mới <span class="hint">Để trống để hệ thống tự tạo mật khẩu tạm</span><input name="newPassword" type="password" minlength="8" autocomplete="new-password"></label><div class="dialog-actions"><button type="button" class="secondary" data-close-account>Hủy</button><button class="primary">Đặt lại mật khẩu</button></div><p class="error" id="account-error"></p>`;
    d.showModal();
  }
  document.addEventListener("click", async (e) => {
    if (e.target.closest("[data-reload]")) {
      responseCache.clear();
      return load();
    }
    if (e.target.closest("[data-close-account]"))
      return $("#account-dialog").close();
    if (e.target.closest("[data-table-new]")) {
      try { await openTableForm(); } catch (err) { toast(err.message); }
      return;
    }
    const tableEdit = e.target.closest("[data-table-edit]");
    if (tableEdit) {
      try { await openTableForm({ id: Number(tableEdit.dataset.tableEdit), zoneId: Number(tableEdit.dataset.zoneId), code: tableEdit.dataset.code, capacity: Number(tableEdit.dataset.capacity) }); } catch (err) { toast(err.message); }
      return;
    }
    const tableQr = e.target.closest("[data-table-qr]");
    if (tableQr) {
      try { await showTableQr(Number(tableQr.dataset.tableQr)); } catch (err) { toast(err.message); }
      return;
    }
    const tableDelete = e.target.closest("[data-table-delete]");
    if (tableDelete) {
      if (!confirm(`Xóa bàn ${tableDelete.dataset.tableCode}? Bàn đã có lịch sử sẽ được ngừng hoạt động để giữ báo cáo.`)) return;
      try { await api(`/admin/tables/${tableDelete.dataset.tableDelete}`, { method: "DELETE" }); toast("Đã xóa bàn khỏi sơ đồ"); await load(); }
      catch (err) { toast(err.message); }
      return;
    }
    const billSession = e.target.closest("[data-bill-session]");
    if (billSession) return openBill(Number(billSession.dataset.billSession));
    const closeSession = e.target.closest("[data-session-close]");
    if (closeSession) {
      if (!confirm("Đóng phiên chưa gọi món và trả bàn về trống? Giỏ hàng của phiên sẽ được xóa.")) return;
      closeSession.disabled = true;
      try {
        await api(`/sessions/${Number(closeSession.dataset.sessionClose)}/close`, { method: "POST" });
        toast("Đã đóng phiên và trả bàn");
        await load();
      } catch (err) {
        toast(err.message);
      } finally {
        closeSession.disabled = false;
      }
      return;
    }
    const billPrint = e.target.closest("[data-bill-print]");
    if (billPrint) {
      const reviewImage = $("#account-dialog .review-qr-receipt img");
      if (reviewImage?.decode) await reviewImage.decode().catch(() => {});
      document.body.classList.add("print-bill");
      window.addEventListener("afterprint", () => document.body.classList.remove("print-bill"), { once: true });
      window.print();
      return;
    }
    const billPay = e.target.closest("[data-bill-pay]");
    if (billPay) return payBill(billPay);
    const ub = e.target.closest("[data-user-action]");
    if (ub) {
      const action = ub.dataset.userAction,
        user = userRows.find((x) => String(x.id) === ub.dataset.id);
      if (action === "create")
        return openUserForm("create", { branchId: me?.branchId });
      if (action === "edit") return openUserForm("edit", user);
      if (action === "password") return resetUserPassword(user);
      if (action === "archive") {
        if (!confirm(`Xóa tài khoản ${user.fullName} khỏi danh sách? Hồ sơ vẫn được giữ để bảo toàn lịch sử.`)) return;
        try { await api(`/admin/users/${user.id}`, { method: "DELETE" }); toast("Đã xóa tài khoản khỏi danh sách"); await load(); }
        catch (err) { toast(err.message); }
        return;
      }
      if (action === "lock" || action === "unlock") {
        if (action === "lock" && !confirm(`Khóa tài khoản ${user.fullName}?`))
          return;
        try {
          await api(`/admin/users/${user.id}/${action}`, {
            method: "POST",
            body: action === "lock" ? JSON.stringify({}) : undefined,
          });
          toast(
            action === "lock" ? "Đã khóa tài khoản" : "Đã mở khóa tài khoản",
          );
          await load();
        } catch (err) {
          toast(err.message);
        }
      }
      return;
    }
    if (e.target.closest("[data-copy-password]")) {
      const value = e.target.closest("[data-copy-password]").dataset
        .copyPassword;
      await navigator.clipboard.writeText(value);
      toast("Đã sao chép mật khẩu");
      return;
    }
    const b = e.target.closest("[data-act]");
    if (!b) return;
    try {
      await api(b.dataset.act, {
        method: b.dataset.method,
        body: b.dataset.method === "GET" ? undefined : b.dataset.body,
      });
      toast("Đã cập nhật");
      await load();
    } catch (err) {
      toast(err.message);
    }
  });
  document.addEventListener("click", async (e) => {
    const b = e.target.closest(
      "[data-menu-new],[data-menu-edit],[data-menu-delete],[data-category-new],[data-category-edit],[data-category-visibility],[data-category-delete],[data-reservation-new],[data-reservation-complete],[data-reservation-reject],[data-reservation-delete],[data-order-delete],[data-order-create],[data-priority]",
    );
    if (!b) return;
    try {
      if (b.hasAttribute("data-order-create")) {
        await openStaffOrderForm();
      } else if (b.hasAttribute("data-category-new")) {
        const name = prompt("Tên danh mục mới?");
        if (!name?.trim()) return;
        await api("/menu/categories", { method: "POST", body: JSON.stringify({ name: name.trim() }) });
        toast("Đã thêm danh mục"); await load();
      } else if (b.hasAttribute("data-category-edit")) {
        const category = categoryRows.find(c => String(c.id) === b.dataset.categoryEdit);
        const name = prompt("Tên danh mục", category?.name || "");
        if (!name?.trim() || name.trim() === category?.name) return;
        await api(`/menu/categories/${b.dataset.categoryEdit}`, { method: "PATCH", body: JSON.stringify({ name: name.trim() }) });
        toast("Đã sửa danh mục"); await load();
      } else if (b.hasAttribute("data-category-visibility")) {
        await api(`/menu/categories/${b.dataset.categoryVisibility}`, { method: "PATCH", body: JSON.stringify({ isActive: b.dataset.active !== "true" }) });
        toast("Đã cập nhật danh mục"); await load();
      } else if (b.hasAttribute("data-category-delete")) {
        if (!confirm("Xóa danh mục này? Danh mục phải không còn món đang hoạt động.")) return;
        await api(`/menu/categories/${b.dataset.categoryDelete}`, { method: "DELETE" });
        toast("Đã xóa danh mục"); await load();
      } else if (b.hasAttribute("data-reservation-delete")) {
        if (!confirm("Xóa lịch cũ khỏi danh sách quản trị? Hồ sơ vẫn được giữ để bảo toàn lịch sử và thanh toán.")) return;
        await api(`/reservations/${b.dataset.reservationDelete}`, { method: "DELETE" });
        toast("Đã xóa lịch khỏi danh sách"); await load();
      } else if (b.hasAttribute("data-order-delete")) {
        if (!confirm("Xóa đơn đã hoàn tất khỏi danh sách? Dữ liệu vẫn được giữ cho hóa đơn và báo cáo.")) return;
        await api(`/orders/${b.dataset.orderDelete}`, { method: "DELETE" });
        toast("Đã xóa đơn khỏi danh sách"); await load();
      } else if (b.hasAttribute("data-menu-new")) openMenuForm();
      else if (b.hasAttribute("data-menu-edit"))
        openMenuForm(menuRows.find((x) => String(x.id) === b.dataset.menuEdit));
      else if (b.hasAttribute("data-menu-delete")) {
        if (!confirm("Xóa món này khỏi thực đơn khách hàng?")) return;
        await api(`/menu/items/${b.dataset.menuDelete}`, { method: "DELETE" });
        toast("Đã xóa món khỏi thực đơn");
        await load();
      }
      else if (b.hasAttribute("data-reservation-new"))
        await openReservationForm();
      else if (b.hasAttribute("data-reservation-complete")) {
        if (!confirm("Xác nhận khách đã ăn xong và thanh toán?")) return;
        await api(`/reservations/${b.dataset.reservationComplete}/complete`, { method: "POST" });
        toast("Đã hoàn tất lượt đặt bàn");
        await load();
      }
      else if (b.hasAttribute("data-reservation-reject")) {
        const reason = prompt("Lý do từ chối lịch đặt bàn?");
        if (reason === null || !reason.trim()) return;
        await api(`/reservations/${b.dataset.reservationReject}/reject`, {
          method: "POST",
          body: JSON.stringify({ reason: reason.trim() }),
        });
        toast("Đã từ chối lịch đặt");
        await load();
      } else if (b.hasAttribute("data-priority")) {
        await api(`/orders/${b.dataset.priority}/priority`, {
          method: "PATCH",
          body: JSON.stringify({ priority: Number(b.dataset.level) }),
        });
        toast("Đã cập nhật mức ưu tiên");
        await load();
      }
    } catch (err) {
      toast(err.message);
    }
  });
  $("#account-form").addEventListener("submit", async (e) => {
    const mode = e.currentTarget.dataset.mode;
    if (mode === "order-create") submitStaffOrderForm(e);
    else if (mode === "bill") submitBillForm(e);
    else if (mode === "table-create" || mode === "table-edit") submitTableForm(e);
    else if (mode === "reset") {
      e.preventDefault();
      const f = e.currentTarget,
        id = f.dataset.id,
        pw = new FormData(f).get("newPassword") || "";
      try {
        const result = await api(`/admin/users/${id}/reset-password`, {
          method: "POST",
          body: JSON.stringify(pw ? { newPassword: pw } : {}),
        });
        const generated = pw || result.temporaryPassword;
        f.innerHTML = `<h2>Mật khẩu đã được đổi</h2><p>Gửi mật khẩu này cho nhân viên qua kênh riêng.</p><div class="copy-box" id="new-password">${esc(generated)}</div><div class="dialog-actions"><button type="button" class="secondary" data-copy-password="${esc(generated)}">Sao chép</button><button type="button" class="primary" data-close-account>Đóng</button></div>`;
        await load();
      } catch (err) {
        $("#account-error").textContent = err.message;
      }
    } else if (mode === "menu-create" || mode === "menu-edit")
      submitMenuForm(e);
    else if (mode === "reservation-create") submitReservationForm(e);
    else submitUserForm(e);
  });
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      const data = await api("/auth/login", {
        method: "POST",
        body: JSON.stringify({
          identifier: f.get("identifier"),
          password: f.get("password"),
        }),
      });
      token = data.accessToken;
      localStorage.setItem("bn_access", token);
      localStorage.setItem("bn_refresh", data.refreshToken);
      me = data.user || null;
      connectRealtime();
      unlockScreen();
      dlg.close();
      location.hash = roleHome[me?.role?.code || me?.roleCode] || "dashboard";
      await load();
    } catch (err) {
      $("#login-error").textContent = err.message;
    }
  });
  dlg.addEventListener("cancel", (e) => e.preventDefault());
  $("#logout").onclick = async () => {
    lockScreen();
    try {
      if (token) await api("/auth/logout", { method: "POST" });
    } catch {
      // Xóa phiên cục bộ ngay cả khi máy chủ tạm thời không phản hồi.
    }
    token = null;
    me = null;
    realtimeSocket?.disconnect();
    realtimeSocket = null;
    responseCache.clear();
    $("#login-error").textContent = "";
    localStorage.removeItem("bn_access");
    localStorage.removeItem("bn_refresh");
    dlg.showModal();
  };
  $("#reload").onclick = () => {
    responseCache.clear();
    load();
  };
  addEventListener("hashchange", load);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && ["#table-map", "#reservations"].includes(location.hash)) {
      responseCache.clear();
      load();
    }
  });
  addEventListener("storage", (event) => {
    if (event.key !== "bn_access") return;
    token = event.newValue;
    responseCache.clear();
    if (!token) {
      me = null;
      lockScreen();
      realtimeSocket?.disconnect();
      realtimeSocket = null;
      if (!dlg.open) dlg.showModal();
      return;
    }
    lockScreen();
    api("/auth/me").then((user) => { me = user; connectRealtime(); unlockScreen(); load(); }).catch(() => {});
  });
  if (token)
    api("/auth/me")
      .then((x) => {
        me = x;
        connectRealtime();
        unlockScreen();
        load();
      })
      .catch(() => {
        token = null;
        lockScreen();
        localStorage.removeItem("bn_access");
        localStorage.removeItem("bn_refresh");
        dlg.showModal();
      });
  else dlg.showModal();
})();
