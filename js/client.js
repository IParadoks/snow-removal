import { sb, initAuth, escapeHtml } from './supabase.js';

// ── Helpers ────────────────────────────────────────────────────────
const SERVICE_LABELS = { parking: 'Уборка парковки', courtyard: 'Уборка двора', roof: 'Очистка крыши', removal: 'Вывоз снега' };
const STATUS_LABELS   = { open: 'Новая', 'in-progress': 'В работе', closed: 'Закрыта' };
const BADGE_CLASS     = { open: 'badge--open', 'in-progress': 'badge--progress', closed: 'badge--closed' };

function timeAgo(ts) {
  const diff = Date.now() - new Date(ts).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'только что';
  if (m < 60) return `${m} мин назад`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ч назад`;
  return `${Math.floor(h/24)} дн назад`;
}

function showError(id, msg) {
  const el = document.getElementById(id);
  if (el) { el.textContent = msg; el.classList.remove('hidden'); }
}
function clearError(id) {
  const el = document.getElementById(id);
  if (el) { el.classList.add('hidden'); el.textContent = ''; }
}

// ── State ───────────────────────────────────────────────────────────
let userId = null;
let tickets = [];
let selectedTicketId = null;
let selectedRating = 0;
let ticketListener = null;
let messagesListener = null;
let reviewsListener = null;

// ── Init ────────────────────────────────────────────────────────────
async function init() {
  // Mobile nav
  const menuButton = document.querySelector('.burger');
const mainNav = document.querySelector('.nav');
menuButton?.addEventListener('click', () => {
  const isOpen = mainNav?.classList.toggle('open') ?? false;
  menuButton.setAttribute('aria-expanded', String(isOpen));
});
mainNav?.querySelectorAll('a').forEach(link => link.addEventListener('click', () => {
  mainNav.classList.remove('open');
  menuButton?.setAttribute('aria-expanded', 'false');
}));

  // Tabs
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  // Auth
  userId = await initAuth();
  if (!userId) { alert('Не удалось подключиться к серверу'); return; }

  const uidEl = document.getElementById('userIdDisplay');
  if (uidEl) uidEl.textContent = `Пользователь: ${userId.slice(0, 8)}…`;

  setupStars();
  setupReviewSubmit();
  await loadTickets();
  await loadReviews();
  listenForTickets();
  listenForChatUpdates();
  listenForReviewUpdates();
}

// ── Tickets ─────────────────────────────────────────────────────────
function listenForTickets() {
  // Unsubscribe previous
  if (ticketListener) sb.removeChannel(ticketListener);
  
  ticketListener = sb.channel('client_tickets_' + userId)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'tickets',
      filter: `client_id=eq.${userId}`
    }, async () => {
      await loadTickets();
      await loadReviews();
    })
    .subscribe();
}

async function loadTickets() {
  const { data } = await sb.from('tickets').select('*').eq('client_id', userId).order('created_at', { ascending: false });
  tickets = data || [];
  renderTickets(tickets);
}

function renderTickets(list) {
  const container = document.getElementById('ticketsList');
  if (!container) return;

  if (!list.length) {
    container.innerHTML = `<div class="empty-state"><div class="icon">📭</div><p>У вас пока нет заявок.<br><a href="index.html#order">Оставить заявку →</a></p></div>`;
    return;
  }

  container.innerHTML = list.map(t => `
    <div class="ticket-card" id="ticket-${t.id}">
      <div class="ticket-card__head">
        <div>
          <div class="service-name">${SERVICE_LABELS[t.service] || t.service}</div>
          <div class="ticket-id">Заявка #${t.id?.slice(-6)} · ${new Date(t.created_at).toLocaleDateString('ru-RU')}</div>
        </div>
        <span class="badge ${BADGE_CLASS[t.status] || 'badge--open'}">${STATUS_LABELS[t.status] || t.status}</span>
      </div>
      <div class="ticket-card__body">
        <div class="meta-row">
          <span><strong>📍 Адрес:</strong> ${escapeHtml(t.address)}</span>
          ${t.contact ? `<span><strong>📞 Контакт:</strong> ${escapeHtml(t.contact)}</span>` : ''}
          ${t.preferred_time ? `<span><strong>🕐 Удобное время:</strong> ${escapeHtml(t.preferred_time)}</span>` : ''}
        </div>
        ${t.details ? `<div class="details-text">${escapeHtml(t.details)}</div>` : ''}
      </div>
      <div class="chat-area">
        <div class="chat-messages" id="msgs-${t.id}">
          <div style="text-align:center;color:var(--gray-400);font-size:13px;padding:12px;">Загрузка сообщений…</div>
        </div>
        ${t.status !== 'closed' ? `
        <div class="chat-input-row">
          <input id="chatInput-${t.id}" type="text" placeholder="Написать сообщение…" maxlength="1000">
          <button class="btn btn--primary btn--small" onclick="window.sendMsg('${t.id}')">➤</button>
        </div>` : ''}
      </div>
    </div>
  `).join('');

  list.forEach(t => loadMessages(t));
}

// ── Chat ────────────────────────────────────────────────────────────
async function loadMessages(ticket) {
  const { data } = await sb.from('messages').select('*').eq('ticket_id', ticket.id).order('created_at', { ascending: true });
  renderMessages(ticket.id, data || []);
}

function renderMessages(ticketId, msgs) {
  const el = document.getElementById('msgs-' + ticketId);
  if (!el) return;
  if (!msgs.length) {
    el.innerHTML = '<div style="text-align:center;color:var(--gray-400);font-size:13px;padding:12px;">Пока нет сообщений</div>';
    return;
  }
  el.innerHTML = msgs.map(m => `
    <div class="msg ${m.sender_role === 'admin' ? 'msg--admin' : 'msg--client'}">
      ${escapeHtml(m.text)}
      <div class="msg-meta">${timeAgo(m.created_at)}</div>
    </div>
  `).join('');
  el.scrollTop = el.scrollHeight;
}

function listenForChatUpdates() {
  // Unsubscribe previous
  if (messagesListener) sb.removeChannel(messagesListener);
  
  messagesListener = sb.channel('client_messages_' + userId)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'messages'
    }, async payload => {
      const tid = payload.new.ticket_id;
      // Filter: only refresh if ticket belongs to this user
      const ticket = tickets.find(t => t.id === tid);
      if (!ticket) return;
      
      const { data } = await sb.from('messages').select('*').eq('ticket_id', tid).order('created_at', { ascending: true });
      renderMessages(tid, data || []);
      
      // Desktop notification for admin replies
      if (payload.new.sender_role === 'admin' && document.hidden) {
        new Notification('СнегКазань', { body: 'Новое сообщение от администратора', icon: '❄️' });
      }
    })
    .subscribe();
}

window.sendMsg = async function(ticketId) {
  const input = document.getElementById('chatInput-' + ticketId);
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  
  const { error } = await sb.from('messages').insert({ ticket_id: ticketId, sender_id: userId, sender_role: 'client', text });
  if (error) { alert('Ошибка отправки: ' + error.message); return; }
  input.value = '';
  
  const ticket = tickets.find(t => t.id === ticketId);
  if (ticket) loadMessages(ticket);
};

// ── Reviews ─────────────────────────────────────────────────────────
function setupStars() {
  document.querySelectorAll('#starsRow .star').forEach(star => {
    star.addEventListener('click', () => {
      selectedRating = parseInt(star.dataset.v);
      document.querySelectorAll('#starsRow .star').forEach(s => s.classList.toggle('filled', parseInt(s.dataset.v) <= selectedRating));
    });
    star.addEventListener('mouseover', () => {
      const v = parseInt(star.dataset.v);
      document.querySelectorAll('#starsRow .star').forEach(s => s.style.color = parseInt(s.dataset.v) <= v ? 'var(--amber)' : 'var(--gray-200)');
    });
    star.addEventListener('mouseout', () => {
      document.querySelectorAll('#starsRow .star').forEach(s => s.style.color = parseInt(s.dataset.v) <= selectedRating ? 'var(--amber)' : 'var(--gray-200)');
    });
  });
}

function listenForReviewUpdates() {
  // Unsubscribe previous
  if (reviewsListener) sb.removeChannel(reviewsListener);
  
  reviewsListener = sb.channel('client_reviews_' + userId)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'reviews'
    }, async payload => {
      if (payload.new.client_id === userId) loadReviews();
    })
    .subscribe();
}

async function loadReviews() {
  const { data } = await sb.from('reviews').select('*, tickets(address, service)').eq('client_id', userId);
  const wrap = document.getElementById('reviewSelectWrap');
  if (!wrap) return;

  const alreadyReviewed = new Set(data?.map(r => r.ticket_id) || []);
  const closedTickets = tickets.filter(t => t.status === 'closed');
  const notYetReviewed = closedTickets.filter(t => !alreadyReviewed.has(t.id));

  const reviewedMarkup = (data || []).map(r => `
    <div class="ticket-card" style="padding:20px;">
      <div style="font-weight:700;margin-bottom:4px;">${SERVICE_LABELS[r.tickets?.service] || '?'} · ${escapeHtml(r.tickets?.address || '')}</div>
      <div style="color:var(--amber);font-size:20px;margin-bottom:6px;">${'★'.repeat(r.rating)}${'☆'.repeat(5-r.rating)}</div>
      <div style="color:var(--gray-600);font-size:14px;">${r.comment ? escapeHtml(r.comment) : '<em>Без комментария</em>'}</div>
      <div style="font-size:12px;color:var(--gray-400);margin-top:6px;">${new Date(r.created_at).toLocaleString('ru-RU')}</div>
      ${r.is_edited ? '<div style="font-size:12px;color:var(--amber);margin-top:2px;">✏️ Отзыв отредактирован</div>' : ''}
    </div>
  `).join('');

  const selectMarkup = notYetReviewed.length
    ? `<div class="ticket-card" style="padding:20px;margin-bottom:18px;">
         <p style="margin-bottom:12px;color:var(--gray-600);font-weight:600;">Оставить отзыв о завершённой заявке</p>
         <select id="reviewTicketSelect" style="width:100%;padding:10px;border-radius:8px;border:1.5px solid var(--gray-200);font-size:15px;">
           ${notYetReviewed.map(t => `<option value="${t.id}">#${t.id?.slice(-6)} · ${SERVICE_LABELS[t.service]} · ${escapeHtml(t.address)}</option>`).join('')}
         </select>
       </div>`
    : '<p style="text-align:center;color:var(--gray-400);padding:18px 0;">Нет заявок, доступных для нового отзыва.</p>';

  wrap.innerHTML = (reviewedMarkup ? `<h3 style="margin:8px 0 14px;color:var(--blue-dark);">Ваши отзывы</h3>${reviewedMarkup}` : '') + selectMarkup;
  selectedTicketId = notYetReviewed[0]?.id || null;
  if (selectedTicketId) {
    const firstTicket = notYetReviewed[0];
    document.getElementById('reviewFormWrap').classList.remove('hidden');
    document.getElementById('reviewTicketInfo').textContent =
      `#${firstTicket.id?.slice(-6)} · ${SERVICE_LABELS[firstTicket.service]} · ${firstTicket.address}`;
  } else {
    document.getElementById('reviewFormWrap').classList.add('hidden');
  }

  document.getElementById('reviewTicketSelect')?.addEventListener('change', e => {
    selectedTicketId = e.target.value;
    document.getElementById('reviewFormWrap').classList.remove('hidden');
    const ticket = notYetReviewed.find(t => t.id === selectedTicketId);
    document.getElementById('reviewTicketInfo').textContent = ticket
      ? `#${ticket.id?.slice(-6)} · ${SERVICE_LABELS[ticket.service]} · ${ticket.address}` : '';
  });
}

function setupReviewSubmit() {
  document.getElementById('submitReview')?.addEventListener('click', async () => {
    if (!selectedTicketId) { showError('reviewMsg','Сначала выберите заявку.'); return; }
    if (!selectedRating) { showError('reviewMsg','Поставьте оценку.'); return; }
    const comment = document.getElementById('reviewComment').value.trim();

    const { error } = await sb.from('reviews').insert({
      ticket_id: selectedTicketId,
      client_id: userId,
      rating: selectedRating,
      comment: comment || null,
      is_edited: false,
    });
    if (error) { showError('reviewMsg', error.message); return; }
    clearError('reviewMsg');
    selectedRating = 0;
    document.querySelectorAll('#starsRow .star').forEach(s => s.classList.remove('filled'));
    document.getElementById('reviewComment').value = '';
    await loadReviews();
    document.getElementById('reviewFormWrap').classList.add('hidden');
    alert('Спасибо за отзыв! ⭐');
  });
}

// Initialize
init().catch(console.error);

// Unsubscribe on page unload
window.addEventListener('beforeunload', () => {
  if (ticketListener) sb.removeChannel(ticketListener);
  if (messagesListener) sb.removeChannel(messagesListener);
  if (reviewsListener) sb.removeChannel(reviewsListener);
});