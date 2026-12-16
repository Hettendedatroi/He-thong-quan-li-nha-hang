(() => {
  const root = document.querySelector('#review-root');
  const params = new URLSearchParams(location.search);
  const token = params.get('token') || '';
  const billId = Number(params.get('billId'));
  const api = ['localhost:5173', '127.0.0.1:5173'].includes(location.host) ? 'http://127.0.0.1:3000/api' : '/api';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  async function request(path, options = {}) {
    const response = await fetch(`${api}${path}`, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(Array.isArray(data.message) ? data.message.join('; ') : data.message || `Lỗi ${response.status}`);
    return data;
  }

  function ratingField(name, label) {
    return `<label>${label}<select name="${name}" required><option value="" disabled selected>Chọn số sao</option><option value="5">★★★★★ · Rất hài lòng</option><option value="4">★★★★☆ · Hài lòng</option><option value="3">★★★☆☆ · Bình thường</option><option value="2">★★☆☆☆ · Chưa hài lòng</option><option value="1">★☆☆☆☆ · Không hài lòng</option></select></label>`;
  }

  async function init() {
    if (!token || !Number.isInteger(billId) || billId < 1) throw new Error('Liên kết đánh giá không hợp lệ. Vui lòng quét lại mã QR trên hóa đơn.');
    const session = await request(`/public/sessions/${encodeURIComponent(token)}`);
    const bill = (session.bills || []).find((item) => item.id === billId);
    if (!bill) throw new Error('Không tìm thấy hóa đơn trong phiên bàn này. Vui lòng quét đúng mã QR.');
    if (bill.status !== 'PAID' && bill.status !== 'REFUNDED') throw new Error('Trang đánh giá chỉ mở sau khi hóa đơn đã thanh toán.');
    if (bill.feedback) {
      root.innerHTML = `<h1>Cảm ơn bạn!</h1><p class="review-success">Hóa đơn <b>${esc(bill.code)}</b> đã được đánh giá. Mỗi hóa đơn chỉ nhận một đánh giá.</p>`;
      return;
    }
    root.innerHTML = `<span class="eyebrow">BẾP NHÀ · GÓP Ý CỦA BẠN</span><h1>Buổi ăn của bạn thế nào?</h1><p>Đánh giá giúp nhà hàng cải thiện món ăn và trải nghiệm phục vụ.</p><p class="review-meta">Hóa đơn <b>${esc(bill.code)}</b> · Bàn <b>${esc(bill.table?.code || session.table?.code || '—')}</b></p><form class="review-form" id="review-form">${ratingField('rating', 'Đánh giá tổng thể')}${ratingField('foodRating', 'Chất lượng món ăn')}${ratingField('serviceRating', 'Phục vụ')}${ratingField('ambienceRating', 'Không gian') }<label>Chia sẻ thêm<textarea name="comment" maxlength="300" placeholder="Bạn thích điều gì? Nhà hàng có thể làm tốt hơn ở điểm nào?"></textarea></label><label class="review-anon"><input type="checkbox" name="isAnonymous" /> Gửi đánh giá ẩn danh</label><button class="review-submit" type="submit">Gửi đánh giá</button><p class="review-message" id="review-message" role="status"></p></form>`;
    root.querySelector('#review-form').addEventListener('submit', submit);
  }

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const message = form.querySelector('#review-message');
    const values = new FormData(form);
    const body = { billId, rating: Number(values.get('rating')), foodRating: Number(values.get('foodRating')), serviceRating: Number(values.get('serviceRating')), ambienceRating: Number(values.get('ambienceRating')), comment: String(values.get('comment') || '').trim() || undefined, isAnonymous: values.has('isAnonymous') };
    button.disabled = true; button.textContent = 'Đang gửi…'; message.textContent = '';
    try {
      await request(`/public/sessions/${encodeURIComponent(token)}/feedback`, { method: 'POST', body: JSON.stringify(body) });
      root.innerHTML = '<h1>Cảm ơn bạn!</h1><p class="review-success">Đánh giá của bạn đã được gửi. Mỗi hóa đơn chỉ có thể gửi một lần.</p>';
    } catch (error) {
      message.textContent = error.message;
      button.disabled = false; button.textContent = 'Gửi đánh giá';
    }
  }

  init().catch((error) => { root.innerHTML = `<h1>Không mở được trang đánh giá</h1><p class="review-error">${esc(error.message)}</p>`; });
})();
