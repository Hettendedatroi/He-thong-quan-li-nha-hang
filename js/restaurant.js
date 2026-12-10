(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [
    ...root.querySelectorAll(selector),
  ];
  const api = ["localhost:5173", "127.0.0.1:5173"].includes(location.host)
    ? "http://127.0.0.1:3000/api"
    : "/api";
  const toast = (message) => {
    const node = $("#toast");
    if (!node) return;
    node.textContent = message;
    node.classList.add("show");
    window.setTimeout(() => node.classList.remove("show"), 2800);
  };
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  async function loadRestaurantInfo() {
    try {
      const response = await fetch(`${api}/public/settings`);
      if (!response.ok) return;
      const info = (await response.json()).restaurant || {};
      if (info.name) {
        $("#restaurant-name").textContent = info.name;
        document.title = `${info.name} | Đặt bàn và gọi món`;
      }
      if (info.description) $("#restaurant-description").textContent = info.description;
      const logo = $("#restaurant-logo"), mark = $("#restaurant-mark");
      if (info.logoUrl) {
        logo.src = info.logoUrl;
        logo.hidden = false;
        mark.hidden = true;
        logo.onerror = () => { logo.hidden = true; mark.hidden = false; };
      } else {
        logo.hidden = true;
        mark.hidden = false;
      }
      const hours = $("#restaurant-hours");
      if (info.openTime && info.closeTime) {
        hours.textContent = `● Mở cửa ${info.openTime} - ${info.closeTime}`;
        hours.hidden = false;
      } else hours.hidden = true;
      const address = $("#restaurant-address");
      if (info.address) {
        address.textContent = `⌁ ${info.address}`;
        address.hidden = false;
      } else address.hidden = true;
      const hotline = $("#restaurant-hotline");
      if (info.hotline) {
        hotline.textContent = `☎ ${info.hotline}`;
        hotline.hidden = false;
      } else hotline.hidden = true;
    } catch {
      // Keep the page usable if public settings are temporarily unavailable.
    }
  }
  loadRestaurantInfo();
  async function loadCustomerReviews() {
    const list = $("#customer-reviews-list");
    if (!list) return;
    try {
      const response = await fetch(`${api}/public/feedback?branchId=1&limit=8`);
      if (!response.ok) throw new Error("Không tải được đánh giá");
      const reviews = await response.json();
      if (!reviews.length) {
        list.innerHTML = '<p class="customer-reviews-empty">Nhà hàng chưa có đánh giá công khai.</p>';
        return;
      }
      list.innerHTML = reviews.map((review) => {
        const rating = Number(review.rating || 0);
        const stars = rating ? `${"★".repeat(rating)}${"☆".repeat(5 - rating)}` : "Chưa chấm sao";
        const type = review.kind === "DISH" ? `Đánh giá món · ${esc(review.menuItemName || "Món ăn")}` : "Đánh giá trải nghiệm";
        const reaction = review.reaction === "LIKE" ? '<span class="customer-review-reaction liked">♥ Đã thả tim</span>' : review.reaction === "DISLIKE" ? '<span class="customer-review-reaction">♡ Chưa thích</span>' : "";
        const responses = (review.responses || []).map((item) => `<div class="customer-review-response"><b>Bếp Nhà · Phản hồi từ quản lý</b><p>${esc(item.message)}</p></div>`).join("");
        const scores = review.kind === "EXPERIENCE" ? `<div class="customer-review-scores">${review.foodRating ? `<span>Món ăn ${review.foodRating}/5</span>` : ""}${review.serviceRating ? `<span>Phục vụ ${review.serviceRating}/5</span>` : ""}${review.ambienceRating ? `<span>Không gian ${review.ambienceRating}/5</span>` : ""}</div>` : "";
        return `<article class="customer-review-card"><div class="customer-review-meta"><span>${type}</span><time>${esc(new Date(review.createdAt).toLocaleDateString("vi-VN", { day: "2-digit", month: "short", year: "numeric" }))}</time></div><div class="customer-review-rating"><span class="customer-review-stars" aria-label="${rating} trên 5 sao">${stars}</span>${reaction}</div>${scores}<p class="customer-review-comment">${review.comment ? esc(review.comment) : "Khách đã gửi đánh giá sao."}</p>${responses}</article>`;
      }).join("");
    } catch {
      list.innerHTML = '<p class="customer-reviews-empty">Chưa thể tải đánh giá lúc này.</p>';
    }
  }
  loadCustomerReviews();
  const bookingResult = $("#booking-result");
  const showBookingConfirmation = (result, guest) => {
    const time = result.startAt
      ? new Date(result.startAt).toLocaleString("vi-VN", {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : "—";
    $("#booking-result-code").textContent = result.code || "—";
    $("#booking-result-guest").textContent = `${guest.name} · ${guest.phone}`;
    $("#booking-result-time").textContent = time;
    $("#booking-result-count").textContent = `${result.partySize || guest.partySize} người`;
    $("#booking-result-status").textContent =
      result.status === "PENDING" ? "Chờ nhà hàng xác nhận" : "Đã xác nhận";
    $("#booking-result-table").textContent = result.table?.code
      ? `Bàn ${result.table.code}`
      : "Nhà hàng sẽ sắp xếp bàn";
    $("#booking-result-zone").textContent = result.table?.zone?.name || "";
    $("#booking-result-intro").textContent = result.areaAdjusted
      ? "Khu vực bạn chọn đã hết bàn; nhà hàng đã tự chọn bàn trống gần nhất phù hợp với số khách."
      : "Nhà hàng đã tự động chọn bàn còn trống phù hợp với số khách.";
    const qr = $("#booking-result-qr");
    qr.hidden = !result.qrCode;
    if (result.qrCode) qr.src = result.qrCode;
    if (bookingResult?.showModal) bookingResult.showModal();
    else toast(`Đặt bàn ${result.code} thành công · Bàn ${result.table?.code || "sẽ được sắp xếp"}`);
  };
  $$('[data-close-booking]').forEach((button) =>
    button.addEventListener("click", () => bookingResult?.close()),
  );
  const today = new Date();
  const dateField = $('input[type="date"]');
  const localDate = (date) => {
    const offset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 10);
  };
  if (dateField) dateField.value = localDate(today);
  const timeField = $('[name="time"]');
  const bookingRules = { minAdvanceMinutes: 30, maxAdvanceDays: 30, openTime: "09:00", closeTime: "22:30" };
  const applyBookingLimits = () => {
    if (!dateField || !timeField) return;
    const startDay = new Date();
    const endDay = new Date();
    endDay.setDate(endDay.getDate() + Number(bookingRules.maxAdvanceDays || 30));
    const minDate = localDate(startDay), maxDate = localDate(endDay);
    dateField.min = minDate;
    dateField.max = maxDate;
    if (!dateField.value || dateField.value < minDate || dateField.value > maxDate) dateField.value = minDate;
    const toMinutes = (value) => {
      const [h, m] = String(value || "").split(":").map(Number);
      return h * 60 + m;
    };
    const open = toMinutes(bookingRules.openTime), close = toMinutes(bookingRules.closeTime);
    const earliest = Date.now() + Number(bookingRules.minAdvanceMinutes || 0) * 60000;
    const latest = Date.now() + Number(bookingRules.maxAdvanceDays || 30) * 86400000;
    const oldValue = timeField.value;
    const options = [];
    for (let minute = open; minute < close; minute += 30) {
      const value = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
      const startAt = new Date(`${dateField.value}T${value}:00+07:00`).getTime();
      if (startAt < earliest || startAt > latest) continue;
      options.push(value);
    }
    timeField.innerHTML = options.length
      ? options.map((value) => `<option value="${value}">${value}</option>`).join("")
      : '<option value="">Không còn giờ đặt phù hợp hôm nay</option>';
    if (options.includes(oldValue)) timeField.value = oldValue;
  };
  const loadBookingRules = async () => {
    try {
      const response = await fetch(`${api}/public/settings`);
      if (!response.ok) return;
      const data = await response.json();
      Object.assign(bookingRules, data.reservation || {});
      bookingRules.openTime = data.restaurant?.openTime || bookingRules.openTime;
      bookingRules.closeTime = data.restaurant?.closeTime || bookingRules.closeTime;
      applyBookingLimits();
      refreshOccupancy();
    } catch { /* Giữ các giới hạn mặc định nếu chưa tải được cấu hình. */ }
  };
  let occupancyRequest = 0;
  const refreshOccupancy = async () => {
    const date = dateField?.value;
    const time = $('[name="time"]')?.value;
    if (!date || !time) return;
    const requestId = ++occupancyRequest;
    const startAt = new Date(`${date}T${time}:00+07:00`).toISOString();
    const params = new URLSearchParams({ branchId: "1", startAt, partySize: "1" });
    try {
      const response = await fetch(`${api}/public/reservations/occupancy?${params}`);
      if (!response.ok) throw Error("Không tải được tình trạng bàn");
      const data = await response.json();
      if (requestId !== occupancyRequest) return;
      $("#booking-occupancy-percent").textContent = `${data.percentBooked}%`;
      $("#booking-occupancy-bar").style.width = `${data.percentBooked}%`;
      $("#booking-occupancy-caption").textContent = data.totalTables
        ? `Đã đặt ${data.bookedTables}/${data.totalTables} bàn · Còn ${data.availableTables} bàn vào ${time}`
        : "Chi nhánh chưa có bàn hoạt động.";
    } catch {
      if (requestId !== occupancyRequest) return;
      $("#booking-occupancy-percent").textContent = "—%";
      $("#booking-occupancy-bar").style.width = "0%";
      $("#booking-occupancy-caption").textContent = "Chưa tải được số liệu bàn.";
    }
  };
  timeField?.addEventListener("change", refreshOccupancy);
  dateField?.addEventListener("change", () => { applyBookingLimits(); refreshOccupancy(); });
  refreshOccupancy();
  loadBookingRules();
  const connectAvailability = () => {
    if (!window.io) return;
    const socket = window.io(api.replace(/\/api$/, ""));
    const subscribe = () => socket.emit("subscribe.reservation-availability", { branchId: 1 });
    socket.on("connect", subscribe);
    socket.on("reservation.availability-updated", (event) => {
      if (Number(event?.branchId) === 1) refreshOccupancy();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") refreshOccupancy();
    });
  };
  const socketScript = document.createElement("script");
  socketScript.src = `${api.replace(/\/api$/, "")}/socket.io/socket.io.js`;
  socketScript.onload = connectAvailability;
  document.head.appendChild(socketScript);
  let guests = 2;
  $$("[data-step]").forEach((button) =>
    button.addEventListener("click", () => {
      guests = Math.max(1, Math.min(12, guests + Number(button.dataset.step)));
      const count = $("#guest-count");
      if (count) count.textContent = `${guests} người`;
    }),
  );
  $$(".table-option").forEach((option) =>
    option.addEventListener("click", () => {
      $$(".table-option").forEach((item) => item.classList.remove("selected"));
      option.classList.add("selected");
      option.querySelector("input").checked = true;
    }),
  );
  const bookingForm = $("#booking-form");
  if (bookingForm)
    bookingForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const data = new FormData(bookingForm);
      const locationType = {
        "Trong nhà": "INDOOR",
        "Sân vườn": "OUTDOOR",
        "Phòng riêng": "VIP",
      }[data.get("area")];
      let response;
      try {
        response = await fetch(`${api}/public/reservations`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            branchId: 1,
            startAt: new Date(
              `${data.get("date")}T${data.get("time")}:00+07:00`,
            ).toISOString(),
            partySize: guests,
            locationType,
            customerName: String(data.get("name") || "").trim(),
            customerPhone: String(data.get("phone") || "").trim().replace(/[\s.-]/g, ""),
            note: String(data.get("note") || "").trim() || undefined,
          }),
        });
      } catch {
        toast("Không kết nối được máy chủ. Vui lòng thử lại.");
        return;
      }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = Array.isArray(result.message)
          ? result.message.join("; ")
          : typeof result.message === "string"
            ? result.message
            : response.status >= 502
              ? "Máy chủ đang khởi động hoặc tạm thời quá tải. Vui lòng thử lại sau ít giây."
              : `Không thể đặt bàn (mã lỗi ${response.status})`;
        toast(message);
        return;
      }
      showBookingConfirmation(result, {
        name: String(data.get("name") || "").trim(),
        phone: String(data.get("phone") || "").trim(),
        partySize: guests,
      });
      bookingForm.reset();
      if (dateField) dateField.value = localDate(new Date());
      applyBookingLimits();
      guests = 2;
      const count = $("#guest-count");
      if (count) count.textContent = "2 người";
    });
  const modal = $("#booking-modal");
  $$("[data-open-modal]").forEach((button) =>
    button.addEventListener("click", () => modal?.classList.add("open")),
  );
  $$("[data-close-modal]").forEach((button) =>
    button.addEventListener("click", () => modal?.classList.remove("open")),
  );
  const quickBooking = $("#quick-booking");
  if (quickBooking)
    quickBooking.addEventListener("submit", (event) => {
      event.preventDefault();
      modal.classList.remove("open");
      toast("Đặt bàn mới đã được thêm vào lịch hôm nay.");
    });
  $$(".table").forEach((table) =>
    table.addEventListener("click", () => {
      const labels = {
        available: "đang trống",
        occupied: "đang có khách",
        reserved: "đã được đặt",
      };
      const state = [...table.classList].find((item) => labels[item]);
      const help = $("#table-help");
      if (help)
        help.textContent = `Bàn ${table.dataset.table} ${labels[state]}. Bấm lại để cập nhật`;
    }),
  );
  const themeToggle = $("[data-theme-toggle]");
  const themeKey = "bep-nha-theme";
  let darkTheme = false;
  try {
    darkTheme = localStorage.getItem(themeKey) === "dark";
  } catch {}
  const setTheme = (dark) => {
    darkTheme = dark;
    document.body.classList.toggle("theme-dark", dark);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    if (themeToggle) {
      themeToggle.textContent = dark ? "☼" : "☾";
      themeToggle.setAttribute("aria-label", dark ? "Bật giao diện sáng" : "Bật giao diện tối");
      themeToggle.title = dark ? "Bật giao diện sáng" : "Bật giao diện tối";
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#171b19" : "#ffffff");
  };
  setTheme(darkTheme);
  themeToggle?.addEventListener("click", () => {
    const next = !darkTheme;
    setTheme(next);
    try { localStorage.setItem(themeKey, next ? "dark" : "light"); } catch {}
  });
})();
