/**
 * Kiểm thử backend Sprint 4 theo Product Backlog: US-4, US-11, US-5, US-20
 * (US-6 đã đưa ra khỏi Sprint 4 - Sprint Backlog: Bị chặn).
 *
 * Yêu cầu: server đang chạy, DB đã migrate + seed. Chạy được ngay sau Sprint 1-3 trên cùng DB.
 *   BASE_URL=http://localhost:3000 npm run test:sprint4   (hoặc npm run test:e2e để chạy cả 4 sprint)
 *
 * Test tự tạo bàn S4-* và tạm mở giờ nhận khách 00:00-23:59 để chạy được ở mọi thời điểm trong ngày;
 * cuối test tắt bàn và trả lại giờ mở cửa cũ. Không chạy trên database thật / server dùng chung.
 */
import { call, check, expectRejected, expectStatus, login, messageOf, prisma, run, section } from './helpers.mjs';

const pad = (n) => String(n).padStart(2, '0');
/** Giờ địa phương (UTC+7) dạng ISO có múi giờ, sau `days` ngày */
function localAt(days, hh, mm = 0) {
  const d = new Date(Date.now() + 7 * 3600_000 + days * 86400_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(hh)}:${pad(mm)}:00+07:00`;
}
const localDate = (days) => localAt(days, 0).slice(0, 10);
/** Mốc gần: làm tròn lên 15 phút, cách hiện tại ít nhất `minutes` phút */
const soon = (minutes) => new Date(Math.ceil((Date.now() + minutes * 60_000) / 900_000) * 900_000).toISOString();

async function main() {
  section('Chuẩn bị');
  const manager = await login('manager', undefined, '10.4.0.' + Math.floor(Math.random() * 250 + 1));
  const waiter = await login('waiter1', undefined, '10.4.0.' + Math.floor(Math.random() * 250 + 1));
  const kitchen = await login('kitchen', undefined, '10.4.0.' + Math.floor(Math.random() * 250 + 1));
  if (!manager || !waiter || !kitchen) throw new Error('Không đăng nhập được tài khoản seed');

  const branch = (await call('GET', '/admin/branches', { token: manager })).data.find((b) => b.id === 1);
  const hours = { openTime: branch.openTime, closeTime: branch.closeTime };
  const uniq = Date.now().toString(36).slice(-5).toUpperCase();
  const anyTable = (await call('GET', '/admin/tables?branchId=1', { token: manager })).data.find((t) => t.isActive);
  const tables = [];
  for (let i = 1; i <= 7; i++) {
    const r = await call('POST', '/admin/tables', { token: manager, body: { zoneId: anyTable.zoneId, code: `S4-${uniq}-${i}`, capacity: 4 } });
    if (r.status !== 201) throw new Error('Không tạo được bàn test: ' + messageOf(r));
    tables.push(r.data);
  }
  const [T1, T2, T3, T4, T5, T6, T7] = tables;
  const menu = (await call('GET', '/public/menu')).data.categories.flatMap((c) => c.items);
  const [D1, D2, D3] = menu.filter((i) => i.inStock);
  let phoneSeq = 0;
  const phoneBase = String(Date.now()).slice(-6);
  const phone = () => `09${phoneBase}${pad(++phoneSeq)}`;
  const book = (body) =>
    call('POST', '/public/reservations', {
      body: { branchId: 1, partySize: 2, customerName: 'Khách Test S4', customerPhone: phone(), ...body },
    });

  try {
    // ---------------------------------------------------------------- US-4
    section('US-4: khách đặt bàn, tra cứu, hủy');
    expectRejected('US-4 AC1', 'Ngoài giờ mở cửa bị từ chối', await book({ startAt: localAt(1, 3, 0), tableId: T1.id }));
    await call('PATCH', '/admin/branches/1', { token: manager, body: { openTime: '00:00', closeTime: '23:59' } });

    const slot = localAt(1, 19, 0);
    expectRejected('US-4 AC1', 'Ngày trong quá khứ bị từ chối', await book({ startAt: localAt(-1, 19, 0) }));
    expectRejected('US-4 AC1', 'Số người 0 bị từ chối', await book({ startAt: slot, partySize: 0 }));
    expectRejected('US-4 AC1', 'Số người 13 bị từ chối', await book({ startAt: slot, partySize: 13 }));
    expectRejected('US-4 AC1', 'Số điện thoại sai bị từ chối', await book({ startAt: slot, customerPhone: '12345' }));
    expectRejected('US-4 AC1', 'Thiếu tên bị từ chối', await book({ startAt: slot, customerName: '' }));
    expectRejected('US-4 AC1', 'Ngày sai định dạng bị từ chối', await book({ startAt: 'ngay-mai' }));

    const p1 = phone();
    const r1 = await book({ startAt: slot, tableId: T1.id, customerPhone: p1, note: 'Sinh nhật, dị ứng tôm', specialRequests: ['BIRTHDAY', 'ALLERGY'] });
    expectStatus('US-4 AC2', 'Đặt bàn hợp lệ', r1, 201);
    check('US-4 AC2', 'Trả về mã đặt chỗ', /^RS/.test(r1.data?.code ?? ''), r1.data?.code);
    check('US-4 AC3', 'Lưu ghi chú và yêu cầu đặc biệt', r1.data?.note === 'Sinh nhật, dị ứng tôm' && r1.data?.specialRequests?.includes('ALLERGY'));
    const full = await book({ startAt: slot, tableId: T1.id });
    expectRejected('US-4 AC2', 'Bàn đã có người đặt cùng giờ bị từ chối', full, 409);
    check('US-4 AC2', 'Bàn chọn đã có người: gợi ý bàn khác còn trống', (full.data?.availableTables?.length ?? 0) > 0, JSON.stringify(full.data ?? {}).slice(0, 160));
    // Hết hẳn bàn đủ chỗ: nhà hàng chỉ có 1 bàn 12 chỗ (VIP)
    const big1 = await book({ startAt: localAt(1, 21, 0), partySize: 12 });
    if (big1.status === 201) {
      const big2 = await book({ startAt: localAt(1, 21, 0), partySize: 12 });
      expectRejected('US-4 AC2', 'Không còn bàn đủ chỗ: báo lỗi', big2, 409);
      check('US-4 AC2', 'Kèm gợi ý khung giờ khác', (big2.data?.alternatives?.timeSlots?.length ?? 0) > 0, JSON.stringify(big2.data?.alternatives ?? {}).slice(0, 160));
    } else console.log(`  (bỏ qua: không có bàn 12 chỗ trống - ${messageOf(big1)})`);

    const dbl = await Promise.all([1, 2].map(() => call('POST', '/public/reservations', {
      body: { branchId: 1, partySize: 2, customerName: 'Bấm đúp', customerPhone: '0911222333', startAt: localAt(1, 12, 0) },
    })));
    check('DoD B-06', 'Bấm đặt 2 lần cùng lúc chỉ tạo 1 lượt', dbl.filter((r) => r.status === 201).length === 1, dbl.map((r) => r.status).join(','));

    const look = await call('GET', `/public/reservations/${r1.data.code}?phone=${p1}`);
    expectStatus('US-4 AC4', 'Tra cứu bằng mã + SĐT', look, 200);
    check('US-4 AC4', 'Hiện trạng thái', look.data?.status === 'PENDING' || look.data?.status === 'CONFIRMED', look.data?.status);
    expectRejected('US-4 AC4', 'Sai SĐT không xem được', await call('GET', `/public/reservations/${r1.data.code}?phone=0900000000`), 403);
    expectRejected('US-4 AC4', 'Thiếu SĐT không xem được', await call('GET', `/public/reservations/${r1.data.code}`), 403);
    expectRejected('US-4 AC4', 'Mã không tồn tại', await call('GET', `/public/reservations/RSKHONGCO?phone=${p1}`), 404);
    expectRejected('US-4 AC4', 'Sai SĐT không hủy được', await call('POST', `/public/reservations/${r1.data.code}/cancel`, { body: { phone: '0900000000' } }), 403);
    const cancel = await call('POST', `/public/reservations/${r1.data.code}/cancel`, { body: { phone: p1, reason: 'Đổi kế hoạch' } });
    expectStatus('US-4 AC4', 'Hủy trước 2 giờ', cancel, [200, 201]);
    check('US-4 AC4', 'Trạng thái Đã hủy', cancel.data?.status === 'CANCELLED');
    expectStatus('US-4 AC4', 'Hủy xong bàn được trả lại (đặt lại cùng bàn, cùng giờ)', await book({ startAt: slot, tableId: T1.id }), 201);
    expectRejected('US-4 AC4', 'Không hủy lại lần nữa', await call('POST', `/public/reservations/${r1.data.code}/cancel`, { body: { phone: p1 } }));

    const pNear = phone();
    const near = await book({ startAt: soon(60), tableId: T2.id, customerPhone: pNear });
    expectStatus('US-4 AC4', 'Đặt bàn sau 1 giờ', near, 201);
    expectRejected('US-4 AC4', 'Trong vòng 2 giờ không tự hủy được', await call('POST', `/public/reservations/${near.data?.code}/cancel`, { body: { phone: pNear } }));

    // ---------------------------------------------------------------- US-11
    section('US-11: xác nhận, từ chối, check-in');
    const late = await book({ startAt: localAt(2, 20, 0), tableId: T3.id });
    const early = await book({ startAt: localAt(2, 11, 0), tableId: T4.id });
    const list = (await call('GET', `/reservations?status=PENDING&date=${localDate(2)}&limit=100`, { token: waiter })).data;
    const rows = list.items ?? list.data ?? list;
    const ids = rows.map((r) => r.id);
    check('US-11 AC1', 'Danh sách lượt đang chờ có các lượt mới', ids.includes(late.data.id) && ids.includes(early.data.id));
    check('US-11 AC1', 'Sắp theo ngày giờ (sớm trước)', rows.every((r, i) => !i || new Date(rows[i - 1].startAt) <= new Date(r.startAt)), rows.map((r) => r.startAt.slice(11, 16)).join(' '));
    check('US-11 AC1', 'Chỉ gồm lượt đang chờ', rows.every((r) => r.status === 'PENDING'));

    expectStatus('DoD B-02', 'Bếp không xác nhận được', await call('POST', `/reservations/${early.data.id}/confirm`, { token: kitchen, body: {} }), 403);
    const conf = await call('POST', `/reservations/${early.data.id}/confirm`, { token: waiter, body: {} });
    expectStatus('US-11 AC2', 'Phục vụ xác nhận', conf, [200, 201]);
    const seen = await call('GET', `/public/reservations/${early.data.code}?phone=${early.data.customerPhone}`);
    check('US-11 AC2', 'Khách thấy Đã xác nhận', seen.data?.status === 'CONFIRMED', seen.data?.status);
    expectRejected('US-11 AC2', 'Từ chối thiếu lý do bị chặn', await call('POST', `/reservations/${late.data.id}/reject`, { token: waiter, body: {} }));
    expectRejected('US-11 AC2', 'Lý do chỉ có khoảng trắng bị chặn', await call('POST', `/reservations/${late.data.id}/reject`, { token: waiter, body: { reason: '   ' } }));
    const rej = await call('POST', `/reservations/${late.data.id}/reject`, { token: waiter, body: { reason: 'Hết bàn khu vực VIP' } });
    expectStatus('US-11 AC2', 'Từ chối kèm lý do', rej, [200, 201]);
    const seenRej = await call('GET', `/public/reservations/${late.data.code}?phone=${late.data.customerPhone}`);
    check('US-11 AC2', 'Khách thấy Từ chối kèm lý do', seenRej.data?.status === 'REJECTED' && /VIP/.test(JSON.stringify(seenRej.data)), seenRej.data?.status);
    expectRejected('US-11 AC2', 'Lượt đã xác nhận không xác nhận lại', await call('POST', `/reservations/${early.data.id}/confirm`, { token: waiter, body: {} }));
    // Nhóm quyết định (10/12): khách chỉ tự sửa / hủy khi lượt còn Chờ xác nhận; lượt Đã xác nhận phải liên hệ nhà hàng
    const pConf = phone();
    const confBook = await book({ startAt: localAt(3, 19, 0), tableId: T3.id, customerPhone: pConf });
    await call('POST', `/reservations/${confBook.data?.id}/confirm`, { token: waiter, body: {} });
    const cancelConf = await call('POST', `/public/reservations/${confBook.data?.code}/cancel`, { body: { phone: pConf, reason: 'Đổi kế hoạch' } });
    expectRejected('US-4 AC4', 'Lượt Đã xác nhận: khách không tự hủy, phải liên hệ nhà hàng', cancelConf, 400);
    check('DoD A-04', 'Báo hướng dẫn liên hệ nhà hàng', /liên hệ nhà hàng/.test(messageOf(cancelConf)), messageOf(cancelConf));
    const logged = async (action, id, staff = true) =>
      (await prisma.auditLog.count({ where: { action, entityId: String(id), ...(staff ? { userId: { not: null } } : {}) } })) === 1;
    check('DoD B-05', 'Ghi nhật ký xác nhận đặt bàn kèm nhân viên', await logged('reservation.confirm', early.data.id));
    check('DoD B-05', 'Ghi nhật ký từ chối đặt bàn kèm nhân viên', await logged('reservation.reject', late.data.id));
    check('DoD B-05', 'Ghi nhật ký khách hủy đặt bàn', await logged('reservation.cancel', r1.data.id, false));

    // Check-in: lượt gần giờ đã xác nhận
    await call('POST', `/reservations/${near.data.id}/confirm`, { token: waiter, body: {} });
    expectRejected('US-4 AC4', 'Lượt Đã xác nhận trong vòng 2 giờ không tự hủy được', await call('POST', `/public/reservations/${near.data.code}/cancel`, { body: { phone: pNear } }));
    const pending = await book({ startAt: soon(75), tableId: T5.id });
    expectRejected('US-11 AC4', 'Mã chưa xác nhận không check-in được', await call('POST', '/reservations/check-in', { token: waiter, body: { code: pending.data.code } }));
    expectRejected('US-11 AC4', 'Mã không tồn tại báo lỗi', await call('POST', '/reservations/check-in', { token: waiter, body: { code: 'RSKHONGCO' } }), 404);
    expectRejected('US-11 AC4', 'Lượt còn xa (quá 2 giờ) chưa check-in được', await call('POST', '/reservations/check-in', { token: waiter, body: { code: early.data.code } }));
    const ins = await Promise.all([1, 2].map(() => call('POST', '/reservations/check-in', { token: waiter, body: { code: near.data.code.toLowerCase() } })));
    const okIn = ins.find((r) => r.status === 201 || r.status === 200);
    check('US-11 AC3', 'Mã hợp lệ check-in được (không phân biệt hoa thường)', !!okIn, ins.map((r) => r.status).join(','));
    check('DoD B-06', 'Quét mã 2 lần cùng lúc chỉ check-in 1 lần', ins.filter((r) => r.status === 201 || r.status === 200).length === 1, ins.map((r) => r.status).join(','));
    const fp = (await call('GET', '/tables/floor-plan?branchId=1', { token: waiter })).data.zones.flatMap((z) => z.tables);
    const tIn = fp.find((t) => t.id === okIn?.data?.reservation?.tableId);
    check('US-11 AC3', 'Bàn chuyển Đang có khách', tIn?.displayStatus === 'OCCUPIED', tIn?.displayStatus);
    expectRejected('US-11 AC4', 'Mã đã dùng báo lỗi', await call('POST', '/reservations/check-in', { token: waiter, body: { code: near.data.code } }));
    const lookup = `/public/reservations/${near.data.code}?phone=${pNear}`;
    expectStatus('US-11 QR', 'QR đặt bàn còn hiệu lực trước khi trả bàn', await call('GET', `${lookup}&qr=true`), 200);
    expectStatus('US-11 QR', 'Đóng phiên đặt bàn chưa gọi món', await call('POST', `/sessions/${okIn.data.session.id}/close`, { token: waiter }), 201);
    expectRejected('US-11 QR', 'QR đặt bàn hết hạn sau khi trả bàn', await call('GET', `${lookup}&qr=true`), 410);
    expectRejected('US-11 QR', 'QR đặt bàn đã hết hạn không check-in lại được', await call('POST', '/reservations/check-in', { token: waiter, body: { code: near.data.code } }), 410);
    const manualLookup = await call('GET', lookup);
    check('US-11 QR', 'Tra cứu bằng tay vẫn xem được lịch sử và không cấp lại QR', manualLookup.data?.status === 'COMPLETED' && manualLookup.data.qrCode === null);

    // ---------------------------------------------------------------- US-5
    section('US-5: khách đánh giá món');
    const qr = await call('POST', `/public/tables/${T6.qrToken}/session`);
    const S = `/public/sessions/${qr.data.sessionToken}`;
    const order = await call('POST', `${S}/orders`, { body: { items: [{ menuItemId: D1.id, quantity: 1 }, { menuItemId: D2.id, quantity: 1 }, { menuItemId: D3.id, quantity: 1 }] } });
    const [i1, i2, i3] = order.data.items;
    expectRejected('US-5 AC1', 'Chưa thanh toán thì chưa đánh giá được', await call('POST', `${S}/dish-reviews`, { body: { orderItemId: i1.id, rating: 5 } }));
    const bill = await call('POST', '/bills', { token: waiter, body: { sessionId: qr.data.sessionId } });
    await call('POST', `/bills/${bill.data.id}/payments`, { token: waiter, body: { method: 'CASH', amount: bill.data.total } });

    expectRejected('US-5 AC2', 'Thiếu số sao bị từ chối', await call('POST', `${S}/dish-reviews`, { body: { orderItemId: i1.id } }));
    expectRejected('US-5 AC2', '0 sao bị từ chối', await call('POST', `${S}/dish-reviews`, { body: { orderItemId: i1.id, rating: 0 } }));
    expectRejected('US-5 AC2', '6 sao bị từ chối', await call('POST', `${S}/dish-reviews`, { body: { orderItemId: i1.id, rating: 6 } }));
    expectRejected('US-5 AC2', 'Bình luận 301 ký tự bị từ chối', await call('POST', `${S}/dish-reviews`, { body: { orderItemId: i1.id, rating: 4, comment: 'x'.repeat(301) } }));
    const rv1 = await call('POST', `${S}/dish-reviews`, { body: { orderItemId: i1.id, rating: 5, comment: 'y'.repeat(300) } });
    expectStatus('US-5 AC2', 'Đánh giá 5 sao, bình luận 300 ký tự', rv1, 201);
    const rv2 = await call('POST', `${S}/dish-reviews`, { body: { orderItemId: i2.id, rating: 2, comment: 'Món hơi mặn' } });
    expectStatus('US-5 AC2', 'Đánh giá 2 sao', rv2, 201);
    expectRejected('US-5 AC3', 'Đánh giá rồi thì bị khóa', await call('POST', `${S}/dish-reviews`, { body: { orderItemId: i1.id, rating: 1 } }), 409);
    const race = await Promise.all([1, 2].map(() => call('POST', `${S}/dish-reviews`, { body: { orderItemId: i3.id, rating: 4 } })));
    check('DoD B-06', 'Gửi 2 lần cùng lúc chỉ lưu 1 đánh giá', race.filter((r) => r.status === 201).length === 1 && race.every((r) => [201, 409].includes(r.status)), race.map((r) => r.status).join(','));
    check('DoD A-04', 'Gửi trùng báo lỗi dễ hiểu', race.filter((r) => r.status === 409).every((r) => /đã đánh giá/.test(messageOf(r))), race.map(messageOf).join(' | '));
    expectRejected('US-5 AC1', 'Không đánh giá món của bàn khác', await call('POST', `${S}/dish-reviews`, { body: { orderItemId: 999999, rating: 5 } }));
    const fb = await call('POST', `${S}/feedback`, { body: { billId: bill.data.id, rating: 5, comment: 'Phục vụ tốt' } });
    expectStatus('US-5 AC1', 'Đánh giá chung cho hóa đơn', fb, 201);
    expectRejected('US-5 AC1', 'Mỗi hóa đơn chỉ đánh giá 1 lần', await call('POST', `${S}/feedback`, { body: { billId: bill.data.id, rating: 4 } }), 409);
    const mine = (await call('GET', `${S}/feedback`)).data;
    check('US-5 AC3', 'Khách xem lại được đánh giá đã gửi (để khóa form)', mine.dishReviews?.length === 3 && mine.feedback?.length === 1);

    // Bổ sung 28/11 (PB US-5, US-8): khách đánh giá bằng QR in trên hóa đơn, kể cả khi nhân viên gọi món hộ
    const wo = await call('POST', '/orders', { token: waiter, body: { tableId: T7.id, items: [{ menuItemId: D1.id, quantity: 1 }] } });
    expectStatus('US-5 QR', 'Nhân viên gọi món hộ khách (khách không quét QR bàn)', wo, 201);
    const wBill = await call('POST', '/bills', { token: waiter, body: { sessionId: wo.data.sessionId } });
    expectRejected('US-5 QR', 'Chưa thanh toán thì chưa có QR đánh giá', await call('GET', `/bills/${wBill.data.id}/review-qr`, { token: waiter }));
    const wPaid = await call('POST', `/bills/${wBill.data.id}/payments`, { token: waiter, body: { method: 'CASH', amount: wBill.data.total } });
    const rq = await call('GET', `/bills/${wBill.data.id}/review-qr`, { token: waiter });
    expectStatus('US-5 QR', 'Thanh toán xong lấy được QR đánh giá in trên hóa đơn', rq, 200);
    check('US-5 QR', 'QR là ảnh, mở trang review.html đúng hóa đơn, có hạn dùng', /^data:image\/png;base64,/.test(rq.data?.qrDataUrl ?? '') && /\/review\.html\?token=[^&]+&billId=\d+$/.test(rq.data?.url ?? '') && new URL(rq.data.url).searchParams.get('billId') === String(wBill.data.id) && !!rq.data?.expiresAt, rq.data?.url);
    check('US-5 QR', 'QR in lại sau thanh toán giống QR lúc thanh toán', rq.data?.url === wPaid.data?.bill?.reviewUrl, `${rq.data?.url} | ${wPaid.data?.bill?.reviewUrl}`);
    const qrToken = new URL(rq.data.url).searchParams.get('token');
    const QS = `/public/sessions/${qrToken}`;
    expectRejected('US-5 QR', 'Mã trên hóa đơn không dùng để gọi thêm món', await call('POST', `${QS}/orders`, { body: { items: [{ menuItemId: D1.id, quantity: 1 }] } }), 410);
    const qBills = (await call('GET', `${QS}/bills`)).data ?? [];
    const qItem = qBills[0]?.lines?.[0];
    check('US-5 QR', 'Quét QR thấy hóa đơn và món đã ăn', qBills.length === 1 && !!qItem, JSON.stringify(qBills[0]?.lines?.map((l) => l.name ?? l.orderItemId)));
    const wOrderItem = wo.data.items?.[0];
    expectStatus('US-5 QR', 'Quét QR rồi đánh giá món', await call('POST', `${QS}/dish-reviews`, { body: { orderItemId: wOrderItem?.id, rating: 4 } }), 201);
    expectStatus('US-5 QR', 'Quét QR rồi đánh giá chung hóa đơn', await call('POST', `${QS}/feedback`, { body: { billId: wBill.data.id, rating: 5 } }), 201);
    expectRejected('US-5 QR', 'Bếp không lấy được QR hóa đơn', await call('GET', `/bills/${wBill.data.id}/review-qr`, { token: kitchen }), 403);

    // ---------------------------------------------------------------- US-20
    section('US-20: quản lý xem và phản hồi đánh giá');
    const all = (await call('GET', '/feedback/dish-reviews?limit=100', { token: manager })).data;
    const items = all.items ?? all.data;
    check('US-20 AC1', 'Mới nhất trước', items.length >= 3 && items.every((r, i) => !i || new Date(items[i - 1].createdAt) >= new Date(r.createdAt)));
    const byDish = (await call('GET', `/feedback/dish-reviews?menuItemId=${D2.id}`, { token: manager })).data;
    check('US-20 AC1', 'Lọc theo món', (byDish.items ?? byDish.data).every((r) => r.menuItemId === D2.id) && (byDish.items ?? byDish.data).some((r) => r.id === rv2.data.id));
    const byStar = (await call('GET', '/feedback/dish-reviews?minRating=5&maxRating=5', { token: manager })).data;
    check('US-20 AC1', 'Lọc theo số sao', (byStar.items ?? byStar.data).every((r) => r.rating === 5));
    const byDate = (await call('GET', `/feedback/dish-reviews?from=${localDate(0)}&to=${localDate(0)}`, { token: manager })).data;
    check('US-20 AC1', 'Lọc theo ngày', (byDate.items ?? byDate.data).some((r) => r.id === rv1.data.id));
    const oldDate = (await call('GET', '/feedback/dish-reviews?from=2020-01-01&to=2020-01-02', { token: manager })).data;
    check('US-20 AC1', 'Ngày không có đánh giá trả về rỗng', (oldDate.items ?? oldDate.data).length === 0);
    expectRejected('DoD A-03', 'Ngày sai định dạng bị từ chối', await call('GET', '/feedback/dish-reviews?from=abc', { token: manager }));

    const avg = all.dishAverages?.find((a) => a.menuItemId === D2.id);
    check('US-20 AC3', 'Có điểm trung bình từng món', typeof avg?.averageRating === 'number' && avg.ratingCount >= 1, JSON.stringify(avg));
    const low = items.find((r) => r.id === rv2.data.id);
    const high = items.find((r) => r.id === rv1.data.id);
    check('US-20 AC4', 'Đánh giá 2 sao được gắn cờ', low?.isFlagged === true);
    check('US-20 AC4', 'Đánh giá 5 sao không gắn cờ', high?.isFlagged === false);
    const flagged = (await call('GET', '/feedback/dish-reviews?flagged=true', { token: manager })).data;
    check('US-20 AC4', 'Lọc riêng đánh giá bị gắn cờ', (flagged.items ?? flagged.data).every((r) => r.rating <= 2));

    expectRejected('US-20 AC2', 'Phản hồi trống bị từ chối', await call('POST', `/feedback/dish-reviews/${rv2.data.id}/respond`, { token: manager, body: { message: '' } }));
    expectStatus('DoD B-02', 'Phục vụ không phản hồi được', await call('POST', `/feedback/dish-reviews/${rv2.data.id}/respond`, { token: waiter, body: { message: 'x' } }), 403);
    expectStatus('DoD B-02', 'Bếp không xem được đánh giá', await call('GET', '/feedback/dish-reviews', { token: kitchen }), 403);
    const resp = await call('POST', `/feedback/dish-reviews/${rv2.data.id}/respond`, { token: manager, body: { message: 'Cảm ơn góp ý, bếp sẽ giảm muối.' } });
    expectStatus('US-20 AC2', 'Quản lý viết phản hồi', resp, 201);
    const after = ((await call('GET', `/feedback/dish-reviews?menuItemId=${D2.id}`, { token: manager })).data.items ?? []).find((r) => r.id === rv2.data.id);
    check('US-20 AC2', 'Phản hồi được lưu, hiện dưới đánh giá', after?.responses?.some((x) => /giảm muối/.test(x.message)));
    const custView = (await call('GET', `${S}/feedback`)).data.dishReviews.find((r) => r.id === rv2.data.id);
    check('US-20 AC2', 'Khách thấy phản hồi dưới đánh giá của mình', custView?.responses?.some((x) => /giảm muối/.test(x.message)), JSON.stringify(custView ?? {}).slice(0, 160));
  } finally {
    // Dọn: trả giờ mở cửa, tắt bàn test
    await call('PATCH', '/admin/branches/1', { token: manager, body: hours });
    for (const t of tables) await call('PATCH', `/admin/tables/${t.id}`, { token: manager, body: { isActive: false } });
  }
  await Promise.all([manager, waiter, kitchen].map((token) => call('POST', '/auth/logout', { token })));
}

run(main);
