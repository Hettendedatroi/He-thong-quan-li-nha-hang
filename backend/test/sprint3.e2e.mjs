/**
 * Kiểm thử backend Sprint 3 theo Product Backlog: US-9, US-10, US-14, US-19
 * (US-3 đã loại khỏi phạm vi - giữ code, không nghiệm thu) + lỗi từ kiểm thử lần 3 (BUG-02, BUG-05).
 *
 * Yêu cầu: server đang chạy, DB đã migrate + seed. Chạy được ngay sau Sprint 1 + 2 trên cùng DB.
 *   BASE_URL=http://localhost:3000 npm run test:sprint3   (hoặc npm run test:e2e để chạy cả 3 sprint)
 *
 * Mỗi kiểm tra ghi rõ AC / DoD để đối chiếu vào bảng AC - Test case (DoD A-01, F-03).
 * Lưu ý: test tạo đơn, hóa đơn, đặt bàn - không chạy trên database thật / server dùng chung.
 */
import { io } from 'socket.io-client';
import { BASE, call, check, expectRejected, expectStatus, login, messageOf, run, section, sleep } from './helpers.mjs';

function socketOf(auth) {
  return new Promise((resolve, reject) => {
    const s = io(BASE, { auth, transports: ['websocket'] });
    const timer = setTimeout(() => reject(new Error('Socket không kết nối được')), 5000);
    s.once('connect', () => {
      clearTimeout(timer);
      setTimeout(() => resolve(s), 150);
    });
  });
}
function waitEvent(socket, event, predicate = () => true, timeout = 5000) {
  const started = Date.now();
  return new Promise((resolve) => {
    const handler = (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve({ ms: Date.now() - started, payload });
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve(null);
    }, timeout);
    socket.on(event, handler);
  });
}
const openQr = async (table) => {
  const r = await call('POST', `/public/tables/${table.qrToken}/session`);
  return { token: r.data.sessionToken, id: r.data.sessionId, S: `/public/sessions/${r.data.sessionToken}` };
};
const floorTable = async (token, id) =>
  (await call('GET', '/tables/floor-plan?branchId=1', { token })).data.zones.flatMap((z) => z.tables).find((t) => t.id === id);
const localDate = (d) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 10);

async function main() {
  section('Chuẩn bị');
  const manager = await login('manager', undefined, '10.3.0.' + Math.floor(Math.random() * 250 + 1));
  const waiter = await login('waiter1', undefined, '10.3.0.' + Math.floor(Math.random() * 250 + 1));
  const kitchen = await login('kitchen', undefined, '10.3.0.' + Math.floor(Math.random() * 250 + 1));
  const customer = await login('customer@example.com', undefined, '10.3.0.' + Math.floor(Math.random() * 250 + 1));
  if (!manager || !waiter || !kitchen || !customer) throw new Error('Không đăng nhập được tài khoản seed');
  const me = (await call('GET', '/auth/me', { token: waiter })).data;
  // Bàn riêng cho Sprint 3 (S3-*) để không phụ thuộc bàn mà Sprint 1, 2 để lại; tắt đi ở cuối
  const anyTable = (await call('GET', '/admin/tables?branchId=1', { token: manager })).data.find((t) => t.isActive);
  const uniq = Date.now().toString(36).slice(-5).toUpperCase();
  const tables = [];
  for (let i = 1; i <= 5; i++) {
    const r = await call('POST', '/admin/tables', { token: manager, body: { zoneId: anyTable.zoneId, code: `S3-${uniq}-${i}`, capacity: 4 } });
    if (r.status !== 201) throw new Error('Không tạo được bàn test: ' + messageOf(r));
    tables.push(r.data);
  }
  const [T1, T2, T3, T4, T5] = tables;
  const menu = (await call('GET', '/public/menu')).data.categories.flatMap((c) => c.items);
  const [D1, D2, D3, D4] = menu.filter((i) => i.inStock);

  const staffSock = await socketOf({ token: waiter });
  const kitchenSock = await socketOf({ token: kitchen });
  const today = localDate(new Date());
  const revenueOf = async () => (await call('GET', `/reports/revenue?from=${today}&to=${today}&groupBy=day`, { token: manager })).data;
  const dishesOf = async () => (await call('GET', `/reports/dishes?from=${today}&to=${today}`, { token: manager })).data;
  const rev0 = await revenueOf();
  const dish0 = await dishesOf();

  // Bàn A: khách gọi 2 món, bếp mới nhận 1 món (dùng cho US-9 AC3, BUG-02, BUG-05, US-19)
  const A = await openQr(T1);
  const o1 = await call('POST', `${A.S}/orders`, { body: { items: [{ menuItemId: D1.id, quantity: 2 }, { menuItemId: D2.id, quantity: 1 }] } });
  if (o1.status !== 201) throw new Error('Không gửi được đơn bàn A: ' + messageOf(o1));
  await call('PATCH', `/kitchen/items/${o1.data.items[0].id}/status`, { token: kitchen, body: { status: 'RECEIVED' } });

  // ------------------------------------------------------------------ US-9
  section('US-9: sơ đồ bàn và thông báo');
  const emptySession = await openQr(T5);
  await call('POST', `${emptySession.S}/cart/items`, { body: { menuItemId: D1.id, quantity: 1 } });
  check('US-9 AC1', 'Sơ đồ cho phép đóng phiên chưa có đơn', (await floorTable(waiter, T5.id)).session?.canClose === true);
  expectStatus('US-9 AC1', 'Khách không có quyền đóng phiên', await call('POST', `/sessions/${emptySession.id}/close`, { token: customer }), 403);
  expectStatus('US-9 AC1', 'Phục vụ đóng được phiên chưa có đơn', await call('POST', `/sessions/${emptySession.id}/close`, { token: waiter }), 201);
  expectStatus('US-9 AC1', 'Phiên đã đóng không gọi món được bằng mã cũ', await call('POST', `${emptySession.S}/orders`, { body: {} }), 410);
  const emptyTable = await floorTable(waiter, T5.id);
  check('US-9 AC1', 'Đóng phiên trả bàn về trống', emptyTable.status === 'AVAILABLE' && !emptyTable.session);
  const printedQr = await call('GET', `/admin/tables/${T5.id}/qr`, { token: waiter });
  check('US-9 AC1', 'Đóng phiên giữ nguyên QR gọi món đã in', printedQr.data?.qrToken === T5.qrToken);
  const nextSession = await openQr(T5);
  check('US-9 AC1', 'Quét lại cùng QR mở phiên khác', !!nextSession.id && nextSession.id !== emptySession.id);
  await call('POST', `/sessions/${nextSession.id}/close`, { token: waiter });
  expectRejected('US-9 AC1', 'Phiên đã có đơn không đóng thủ công được', await call('POST', `/sessions/${A.id}/close`, { token: waiter }), 409);
  const fp = (await call('GET', '/tables/floor-plan?branchId=1', { token: waiter })).data;
  check('US-9 AC1', 'Sơ đồ chia theo khu vực', Array.isArray(fp.zones) && fp.zones.length > 0 && fp.zones.every((z) => z.name && Array.isArray(z.tables)));
  // Nhóm đã bỏ bước Đang dọn dẹp; sơ đồ bàn hiển thị Trống / Đang có khách (lượt đặt hiện kèm trên bàn)
  check('US-9 AC1', 'Có trạng thái Trống / Đang có khách', ['AVAILABLE', 'OCCUPIED'].every((k) => k in fp.summary), Object.keys(fp.summary).join());
  const B = await openQr(T2);
  check('US-9 AC1', 'Quét QR chưa làm bàn Đang có khách', (await floorTable(waiter, T2.id)).displayStatus === 'AVAILABLE');
  const notifPushed = waitEvent(staffSock, 'notification', (p) => JSON.stringify(p).includes(T2.code));
  const unread0 = (await call('GET', '/me/notifications/unread-count', { token: waiter })).data;
  const ob = await call('POST', `${B.S}/orders`, { body: { items: [{ menuItemId: D3.id, quantity: 1 }] } });
  check('US-9 AC1', 'Đơn đầu tiên -> bàn Đang có khách', (await floorTable(waiter, T2.id)).displayStatus === 'OCCUPIED');
  const nEv = await notifPushed;
  check('US-9 AC2', 'Thông báo đơn mới tới phục vụ trong 5 giây, có số bàn', !!nEv, nEv ? `${nEv.ms} ms` : 'không nhận được');
  const unread1 = (await call('GET', '/me/notifications/unread-count', { token: waiter })).data;
  const n0 = typeof unread0 === 'number' ? unread0 : unread0?.count ?? unread0?.unread;
  const n1 = typeof unread1 === 'number' ? unread1 : unread1?.count ?? unread1?.unread;
  check('US-9 AC2', 'Bộ đếm chưa đọc tăng', n1 > n0, `${n0} -> ${n1}`);
  const list = (await call('GET', '/me/notifications', { token: waiter })).data;
  const rows = list.items ?? list.data ?? list;
  check('US-9 AC2', 'Danh sách mới nhất trước', rows.length > 1 && rows.every((x, i) => !i || new Date(rows[i - 1].createdAt) >= new Date(x.createdAt)));
  const readOne = await call('PATCH', `/me/notifications/${rows[0].id}/read`, { token: waiter });
  const unread2 = (await call('GET', '/me/notifications/unread-count', { token: waiter })).data;
  const n2 = typeof unread2 === 'number' ? unread2 : unread2?.count ?? unread2?.unread;
  check('US-9 AC2', 'Đánh dấu đã đọc giảm bộ đếm', [200, 204].includes(readOne.status) && n2 === n1 - 1, `${n1} -> ${n2}`);
  const readyPushed = waitEvent(staffSock, 'notification', (p) => JSON.stringify(p).includes(T2.code));
  for (const s of ['RECEIVED', 'PREPARING', 'READY']) await call('POST', `/kitchen/orders/${ob.data.id}/status`, { token: kitchen, body: { status: s } });
  const rEv = await readyPushed;
  check('US-9 AC2', 'Món sẵn sàng -> phục vụ được báo trong 5 giây', !!rEv, rEv ? `${rEv.ms} ms` : 'không nhận được');

  const notReady = await call('POST', `/orders/${o1.data.id}/serve`, { token: waiter });
  expectRejected('US-9 AC3', 'Đơn chưa Sẵn sàng không đánh dấu Đã phục vụ được', notReady, [400, 409]);
  const bSock = await socketOf({ sessionToken: B.token });
  const servedPush = waitEvent(bSock, 'order-item.updated');
  const served = await call('POST', `/orders/${ob.data.id}/serve`, { token: waiter });
  expectStatus('US-9 AC3', 'Phục vụ đánh dấu Đã phục vụ', served, [200, 201]);
  const sEv = await servedPush;
  check('US-9 AC3', 'Trang trạng thái của khách cập nhật', !!sEv, sEv ? `${sEv.ms} ms` : 'không nhận được');
  const bDetail = (await call('GET', B.S)).data;
  const bItems = bDetail.orders.flatMap((o) => o.items);
  check('US-9 AC3', 'Trang của khách có trạng thái, thời điểm phục vụ và tổng tạm tính', bItems.every((i) => i.servedAt) && bDetail.estimate?.subtotal === D3.price);
  check('US-9 AC3', 'Món chuyển Đã phục vụ', bItems.every((i) => i.status === 'SERVED'));
  bSock.close();

  // Thanh toán bàn B -> bàn về Trống ngay (nhóm đã bỏ bước Đang dọn dẹp)
  const billB = await call('POST', '/bills', { token: waiter, body: { sessionId: B.id } });
  await call('POST', `/bills/${billB.data.id}/payments`, { token: waiter, body: { method: 'CASH', amount: billB.data.total } });
  const t2 = await floorTable(waiter, T2.id);
  check('US-9 AC1', 'Thanh toán xong bàn về Trống', t2.status === 'AVAILABLE' && t2.displayStatus === 'AVAILABLE', `${t2.status}/${t2.displayStatus}`);
  const nextPaidSession = await openQr(T2);
  check('US-9 AC1', 'Sau thanh toán cùng QR mở phiên mới', !!nextPaidSession.id && nextPaidSession.id !== B.id);
  await call('POST', `/sessions/${nextPaidSession.id}/close`, { token: waiter });
  expectRejected('DoD A-05', 'Không tự chuyển bàn sang Đang có khách', await call('PATCH', `/tables/${T2.id}/status`, { token: waiter, body: { status: 'OCCUPIED' } }), 400);

  // AC4: đặt bàn đã xác nhận
  const soon = new Date();
  soon.setTime(Math.ceil((Date.now() + 60 * 60_000) / 900_000) * 900_000);
  const far = new Date(Date.now() + 3 * 86400_000);
  far.setUTCHours(12, 0, 0, 0); // 19:00 giờ VN
  const mk = async (table, when, name) => {
    const r = await call('POST', '/public/reservations', {
      body: { branchId: 1, startAt: when.toISOString(), partySize: 2, tableId: table.id, customerName: name, customerPhone: '0912345678' },
    });
    if (r.data?.id && r.data.status === 'PENDING') await call('POST', `/reservations/${r.data.id}/confirm`, { token: waiter });
    return r;
  };
  const resNear = await mk(T3, soon, 'Khách Test Gần');
  if (resNear.status === 201) {
    const t3 = await floorTable(waiter, T3.id);
    check('US-9 AC4', 'Bàn có lượt đặt hiện giờ đặt và tên khách', t3.upcomingReservation?.customerName === 'Khách Test Gần' && !!t3.upcomingReservation?.startAt, JSON.stringify(t3.upcomingReservation ?? null).slice(0, 120));
  } else console.log(`  (bỏ qua AC4 gần giờ: không tạo được đặt bàn lúc ${soon.toISOString()} - ${messageOf(resNear)})`);
  const resFar = await mk(T4, far, 'Khách Test Xa');
  if (resFar.status === 201) {
    const t4 = await floorTable(waiter, T4.id);
    check('US-9 AC4', 'Lượt đặt ngày sau vẫn hiện thông tin trên bàn', t4.upcomingReservation?.customerName === 'Khách Test Xa', JSON.stringify(t4.upcomingReservation ?? null).slice(0, 120));
  } else console.log(`  (bỏ qua: không tạo được đặt bàn 3 ngày sau - ${messageOf(resFar)})`);

  // ------------------------------------------------------------------ US-10
  section('US-10: phục vụ tạo đơn hộ khách');
  const wo = await call('POST', '/orders', { token: waiter, body: { tableId: T5.id, items: [{ menuItemId: D1.id, quantity: 2, note: 'Không hành' }, { menuItemId: D4.id, quantity: 1 }] } });
  expectStatus('US-10 AC1', 'Phục vụ chọn bàn, món, số lượng, ghi chú', wo, 201);
  check('US-10 AC1', 'Lưu đúng số lượng và ghi chú', wo.data?.items?.some((i) => i.quantity === 2 && i.note === 'Không hành'));
  expectRejected('US-10 AC2', 'Đơn trống bị từ chối', await call('POST', '/orders', { token: waiter, body: { tableId: T5.id, items: [] } }));
  expectRejected('US-10 AC2', 'Số lượng 0 bị từ chối', await call('POST', '/orders', { token: waiter, body: { tableId: T5.id, items: [{ menuItemId: D1.id, quantity: 0 }] } }));
  await call('PATCH', `/kitchen/menu-items/${D4.id}/availability`, { token: kitchen, body: { isAvailable: false } });
  expectRejected('US-10 AC2', 'Món hết hàng bị từ chối', await call('POST', '/orders', { token: waiter, body: { tableId: T5.id, items: [{ menuItemId: D4.id, quantity: 1 }] } }), [400, 409]);
  await call('PATCH', `/kitchen/menu-items/${D4.id}/availability`, { token: kitchen, body: { isAvailable: true } });
  const queue = (await call('GET', '/kitchen/queue', { token: kitchen })).data.orders;
  check('US-10 AC3', 'Đơn hộ xuống bếp như đơn khác', queue.some((o) => o.id === wo.data.id));
  const woDetail = (await call('GET', `/orders/${wo.data.id}`, { token: waiter })).data;
  check('US-10 AC4', 'Đơn ghi "Do nhân viên phục vụ tạo" kèm tên', woDetail.createdBy?.fullName === me.fullName, JSON.stringify(woDetail.createdBy));
  expectStatus('DoD B-02', 'Bếp không tạo đơn hộ được', await call('POST', '/orders', { token: kitchen, body: { tableId: T5.id, items: [{ menuItemId: D1.id, quantity: 1 }] } }), 403);
  expectStatus('DoD B-02', 'Khách đăng nhập không tạo đơn hộ được', await call('POST', '/orders', { token: customer, body: { tableId: T5.id, items: [{ menuItemId: D1.id, quantity: 1 }] } }), 403);

  // ------------------------------------------------------------------ US-14
  section('US-14: đánh dấu hết món');
  const pubSock = await socketOf({});
  const menuPush = waitEvent(pubSock, 'menu.item-updated', (p) => p?.id === D1.id && p.isAvailable === false);
  const off = await call('PATCH', `/kitchen/menu-items/${D1.id}/availability`, { token: kitchen, body: { isAvailable: false } });
  expectStatus('US-14 AC1', 'Bếp bấm Hết hàng một lần', off, 200);
  const mEv = await menuPush;
  check('US-14 AC2', 'Thực đơn khách được báo trong 5 giây', !!mEv, mEv ? `${mEv.ms} ms` : 'không nhận được');
  const pub = (await call('GET', '/public/menu')).data.categories.flatMap((c) => c.items).find((i) => i.id === D1.id);
  check('US-14 AC2', 'Thực đơn khách hiện Hết hàng', pub && pub.inStock === false);
  const woAfter = (await call('GET', `/orders/${wo.data.id}`, { token: waiter })).data;
  check('US-14 AC3', 'Món đã có trong đơn không bị ảnh hưởng', woAfter.items.filter((i) => i.menuItemId === D1.id).every((i) => i.status !== 'CANCELLED'));
  const mgrItem = (await call('GET', `/menu/items/${D1.id}`, { token: manager })).data;
  check('US-14 AC4', 'Quản lý thấy cùng trạng thái', mgrItem.isAvailable === false, JSON.stringify({ isAvailable: mgrItem.isAvailable }));
  expectStatus('US-14 AC4', 'Quản lý đặt lại Còn hàng', await call('PATCH', `/menu/items/${D1.id}/availability`, { token: manager, body: { isAvailable: true } }), 200);
  const pub2 = (await call('GET', '/public/menu')).data.categories.flatMap((c) => c.items).find((i) => i.id === D1.id);
  check('US-14 AC4', 'Khách thấy lại Còn hàng', pub2?.inStock === true);
  expectStatus('DoD B-02', 'Chưa đăng nhập không đổi được', await call('PATCH', `/kitchen/menu-items/${D1.id}/availability`, { body: { isAvailable: false } }), 401);
  expectRejected('DoD A-03', 'Giá trị lạ bị từ chối', await call('PATCH', `/kitchen/menu-items/${D1.id}/availability`, { token: kitchen, body: { isAvailable: 'abc' } }));
  const asText = await call('PATCH', `/kitchen/menu-items/${D1.id}/availability`, { token: kitchen, body: { isAvailable: 'false' } });
  check('DoD A-03', 'Chữ "false" được hiểu là Hết hàng (không bị đảo thành true)', asText.status === 200 && asText.data.isAvailable === false, JSON.stringify({ s: asText.status, v: asText.data?.isAvailable }));
  await call('PATCH', `/kitchen/menu-items/${D1.id}/availability`, { token: kitchen, body: { isAvailable: true } });
  expectRejected('DoD A-03', 'Bộ lọc staffOnly=abc bị từ chối', await call('GET', '/admin/users?staffOnly=abc', { token: manager }));
  pubSock.close();

  // ------------------------------------------------------------------ Lỗi kiểm thử lần 3 (Sprint 2)
  section('BUG-02: giới hạn giảm giá trên hóa đơn');
  const huge = await call('POST', '/bills', { token: manager, body: { sessionId: A.id, manualDiscount: 999999999, manualDiscountReason: 'Thử giới hạn' } });
  expectRejected('BUG-02', 'Giảm giá 999.999.999đ (lớn hơn hóa đơn) bị từ chối', huge, 400);
  check('BUG-02', 'Câu báo nêu số tiền còn lại của hóa đơn', /lớn hơn số tiền còn lại/.test(messageOf(huge)), messageOf(huge));
  const estimate = (await call('GET', A.S)).data.estimate;
  const cap = Math.floor((estimate.subtotal - estimate.itemDiscount) * 0.2);
  const overCap = await call('POST', '/bills', {
    token: manager,
    body: { sessionId: A.id, manualDiscount: cap + 1, manualDiscountReason: 'Kiểm tra mức trần' },
  });
  expectRejected('BUG-02', 'Giảm quá trần 20% bị từ chối dù có quyền', overCap);
  check('BUG-02', 'Câu báo nêu mức trần 20%', /20%/.test(messageOf(overCap)), messageOf(overCap));
  check('BUG-02', 'Không có hóa đơn nào bị tạo', !(await call('GET', A.S)).data.bills.length);
  const okDisc = await call('POST', '/bills', { token: manager, body: { sessionId: A.id, manualDiscount: cap, manualDiscountReason: 'Khách quen' } });
  expectStatus('BUG-02', 'Giảm đúng mức trần vẫn dùng được', okDisc, 201);
  check('BUG-02', 'Giảm đúng số tiền', okDisc.data?.manualDiscount === cap && okDisc.data.total > 0, JSON.stringify({ m: okDisc.data?.manualDiscount, t: okDisc.data?.total }));

  // ------------------------------------------------------------------ US-19
  section('US-19: báo cáo doanh thu');
  // Bàn A: lập hóa đơn nhưng chưa thanh toán -> không tính
  // Lập lại hóa đơn không giảm giá (thay hóa đơn tạm ở BUG-02)
  const billA = await call('POST', '/bills', { token: waiter, body: { sessionId: A.id } });
  const rev1 = await revenueOf();
  check('US-19 AC1', 'Hóa đơn chưa thanh toán không tính doanh thu', rev1.summary.revenue === rev0.summary.revenue + billB.data.total, `${rev0.summary.revenue} -> ${rev1.summary.revenue}, bill B ${billB.data.total}`);
  check('BUG-05', 'Lập hóa đơn khi còn món chưa phục vụ: có cảnh báo', billA.data?.unservedItems === 3 && /chưa phục vụ/.test(billA.data?.warning ?? ''), JSON.stringify({ n: billA.data?.unservedItems, w: billA.data?.warning }));
  check('BUG-05', 'Trước khi thanh toán, đơn bàn A còn trên màn hình Bếp', (await call('GET', '/kitchen/queue', { token: kitchen })).data.orders.some((o) => o.id === o1.data.id));
  const queuePush = waitEvent(kitchenSock, 'kitchen.queue-updated', (p) => p?.sessionId === A.id);
  await call('POST', `/bills/${billA.data.id}/payments`, { token: waiter, body: { method: 'BANK_TRANSFER', amount: billA.data.total, reference: 'FT-S3' } });
  const qEv = await queuePush;
  check('BUG-05', 'Bếp được báo tải lại hàng đợi trong 5 giây', !!qEv, qEv ? `${qEv.ms} ms` : 'không nhận được');
  check('BUG-05', 'Bàn đã thanh toán không còn trong hàng đợi Bếp', !(await call('GET', '/kitchen/queue', { token: kitchen })).data.orders.some((o) => o.id === o1.data.id));
  check('BUG-05', 'Đơn vẫn còn trong lịch sử đơn hàng', (await call('GET', `/orders/${o1.data.id}`, { token: waiter })).status === 200);
  const rev2 = await revenueOf();
  check('US-19 AC1', 'Doanh thu = tổng hóa đơn Đã thanh toán', rev2.summary.revenue === rev0.summary.revenue + billB.data.total + billA.data.total, `${rev2.summary.revenue}`);
  check('US-19 AC1', 'Đếm số hóa đơn', rev2.summary.bills === rev0.summary.bills + 2, `${rev0.summary.bills} -> ${rev2.summary.bills}`);
  for (const g of ['day', 'week', 'month']) {
    const r = await call('GET', `/reports/revenue?groupBy=${g}`, { token: manager });
    check('US-19 AC1', `Chọn theo ${g}`, r.status === 200 && Array.isArray(r.data.series) && r.data.series.length > 0, `HTTP ${r.status}`);
  }
  check('US-19 AC2', 'Có bảng doanh thu theo kỳ', rev2.series.some((s) => s.revenue >= billA.data.total));
  const dish1 = await dishesOf();
  const top = dish1.topOrdered;
  check('US-19 AC3', 'Top món tối đa 10, kèm số lượng và doanh thu', top.length <= 10 && top.every((t) => t.quantity > 0 && typeof t.revenue === 'number'));
  check('US-19 AC3', 'Xếp theo số lượng giảm dần', top.every((t, i) => !i || top[i - 1].quantity >= t.quantity));
  const qty = (d, id) => d.topOrdered.find((t) => t.menuItemId === id)?.quantity ?? 0;
  check('US-19 AC3', 'Chỉ tính món trong hóa đơn Đã thanh toán (đơn hộ bàn chưa trả không tính)', qty(dish1, D4.id) === qty(dish0, D4.id), `${qty(dish0, D4.id)} -> ${qty(dish1, D4.id)}`);
  check('US-19 AC3', 'Món trong hóa đơn đã trả được tính', qty(dish1, D2.id) === qty(dish0, D2.id) + 1);
  const empty = (await call('GET', '/reports/revenue?from=2020-01-01&to=2020-01-07', { token: manager })).data;
  check('US-19 AC4', 'Kỳ không có dữ liệu: 0 và "Không có dữ liệu"', empty.summary.revenue === 0 && empty.hasData === false && empty.message === 'Không có dữ liệu');
  const emptyDish = (await call('GET', '/reports/dishes?from=2020-01-01&to=2020-01-07', { token: manager })).data;
  check('US-19 AC4', 'Top món kỳ trống báo "Không có dữ liệu"', emptyDish.hasData === false && emptyDish.message === 'Không có dữ liệu');
  expectRejected('DoD A-03', 'Ngày sai định dạng bị từ chối', await call('GET', '/reports/revenue?from=abc', { token: manager }));
  expectRejected('DoD A-03', 'Từ ngày sau đến ngày bị từ chối', await call('GET', '/reports/revenue?from=2026-02-01&to=2026-01-01', { token: manager }));
  expectRejected('DoD A-03', 'Kiểu kỳ lạ bị từ chối', await call('GET', '/reports/revenue?groupBy=abc', { token: manager }));
  expectStatus('DoD B-02', 'Phục vụ không xem được báo cáo', await call('GET', '/reports/revenue', { token: waiter }), 403);
  expectStatus('DoD B-02', 'Chưa đăng nhập không xem được báo cáo', await call('GET', '/reports/revenue'), 401);

  // Dọn: tắt các bàn test
  for (const t of tables) await call('PATCH', `/admin/tables/${t.id}`, { token: manager, body: { isActive: false } });
  staffSock.close();
  kitchenSock.close();
  await sleep(100);
  await Promise.all([manager, waiter, kitchen, customer].map((token) => call('POST', '/auth/logout', { token })));
}

run(main);
