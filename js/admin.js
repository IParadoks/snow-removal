import { sb, escapeHtml, initAuth } from './supabase.js';
import { enablePush, notifyTicket } from './push.js';

let userId = null;
let tickets = [];
let reviews = [];
let currentView = 'tickets';
let adminTicketsChannel = null;
let adminMessagesChannel = null;
let adminReviewsChannel = null;
let currentTicketId = null;
let modalRating = 0;
let modalSetupDone = false;
let adminInitStarted = false;

const SERVICE_LABELS = {
  parking: 'Уборка парковки',
  courtyard: 'Уборка двора',
  roof: 'Очистка крыши',
  removal: 'Вывоз снега',
  car: 'Чистка машины от снега',
  territory: 'Уборка территории',
};

const STATUS_LABELS = { open: 'Новая', 'in-progress': 'В работе', ordered: 'Услуга заказана', completed: 'Выполнено', closed: 'Выполнено' };

// ── Access gate ──────────────────────────────────────────────────────
// The browser-side gate is only a UI step. Actual authorization is checked
// against profiles.is_admin in Supabase; database RLS policies must protect
// every table and operation independently.
document.getElementById('gateSubmit').addEventListener('click', showAdmin);
document.getElementById('adminPassword')?.addEventListener('keydown', e => { if (e.key === 'Enter') showAdmin(); });

// Администратор входит явно через Supabase Auth; флаг в sessionStorage не заменяет проверку роли.

// ── Init ────────────────────────────────────────────────────────────
async function showAdmin() {
  if (adminInitStarted) return;
  adminInitStarted = true;
  const gateButton = document.getElementById('gateSubmit');
  gateButton.disabled = true;
  gateButton.textContent = 'Проверка доступа…';

  const email = document.getElementById('adminEmail').value.trim();
  const password = document.getElementById('adminPassword').value;
  if (!email || !password) {
    document.getElementById('gateError').textContent = 'Введите логин и пароль.';
    gateButton.disabled = false; gateButton.textContent = 'Войти'; adminInitStarted = false; return;
  }

  if (email === 'admin@$') {
    // Anonymous Supabase session identifies this browser. The shared code is
    // checked inside Postgres (Vault), never shipped in public JavaScript.
    userId = await initAuth();
    if (!userId) {
      document.getElementById('gateError').textContent = 'Не удалось создать сессию. Включите Anonymous Sign-Ins в Supabase.';
      gateButton.disabled = false; gateButton.textContent = 'Войти'; adminInitStarted = false; return;
    }
    const { error: accessError } = await sb.rpc('claim_admin_access', { p_code: password });
    if (accessError) {
      document.getElementById('gateError').textContent = 'Неверный код или не настроен серверный доступ администратора.';
      gateButton.disabled = false; gateButton.textContent = 'Войти'; adminInitStarted = false; return;
    }
  } else {
    const { data: authData, error: authError } = await sb.auth.signInWithPassword({ email, password });
    userId = authData?.user?.id || null;
    if (!userId || authError) {
      document.getElementById('gateError').textContent = authError?.message || 'Не удалось войти. Проверьте email и пароль.';
      gateButton.disabled = false;
      gateButton.textContent = 'Войти';
      adminInitStarted = false;
      return;
    }
  }

  // Mandatory is_admin check
  const { data: profile, error } = await sb
    .from('profiles').select('is_admin').eq('user_id', userId).single();

  if (error || !profile?.is_admin) {
    document.getElementById('gateError').textContent = 'Доступ запрещён. У этой учётной записи нет прав администратора.';
    document.getElementById('gateScreen').classList.remove('hidden');
    document.getElementById('adminPanel').classList.add('hidden');
    gateButton.disabled = false;
    gateButton.textContent = 'Войти';
    sessionStorage.removeItem('admin_auth');
    adminInitStarted = false;
    return;
  }

  document.getElementById('gateScreen').classList.add('hidden');
  document.getElementById('adminPanel').classList.remove('hidden');
  sessionStorage.setItem('admin_auth', '1');
  document.getElementById('adminUid').textContent = `ID: ${userId.slice(0, 8)}…`;

  document.getElementById('adminEnableNotifications').addEventListener('click', async () => {
    const btn = document.getElementById('adminEnableNotifications'); btn.disabled = true;
    try { await enablePush({ role: 'admin', ticketId: null }); btn.textContent = '✓ Уведомления включены'; }
    catch (error) { alert(error.message || 'Не удалось включить уведомления.'); }
    finally { btn.disabled = false; }
  });

  // Sidebar nav
  document.querySelectorAll('.sidebar nav a').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      switchView(a.dataset.view);
    });
  });

  document.getElementById('logoutBtn').addEventListener('click', async () => {
    await sb.auth.signOut();
    sessionStorage.removeItem('admin_auth');
    location.href = 'index.html';
  });

  // Filters
  document.getElementById('filterStatus').addEventListener('change', applyFilters);
  document.getElementById('filterService').addEventListener('change', applyFilters);
  document.getElementById('filterSearch').addEventListener('input', debounce(applyFilters, 300));

  listenRealtime();
  setupReviewEditModal();
  await loadAll();
}

function switchView(view) {
  currentView = view;
  document.querySelectorAll('.sidebar nav a').forEach(a => a.classList.toggle('active', a.dataset.view === view));
  document.getElementById('view-tickets').classList.toggle('hidden', view !== 'tickets');
  document.getElementById('view-reviews').classList.toggle('hidden', view !== 'reviews');
  document.getElementById('viewTitle').textContent = view === 'tickets' ? 'Заявки' : 'Отзывы';
}

// ── Data loading ────────────────────────────────────────────────────
async function loadAll() {
  await Promise.all([loadTickets(), loadReviews()]);
  renderStats();
  renderTickets(tickets);
  renderReviews(reviews);
}

async function loadTickets() {
  const { data } = await sb.from('tickets').select('*').order('created_at', { ascending: false });
  tickets = (data || []).map(t => ({ ...t, status: t.status === 'closed' ? 'completed' : t.status }));
}

async function loadReviews() {
  const { data } = await sb.from('reviews').select('*, tickets(address, service)').order('created_at', { ascending: false });
  reviews = data || [];
}

// ── Realtime ────────────────────────────────────────────────────────
function listenRealtime() {
  // Tickets
  if (adminTicketsChannel) sb.removeChannel(adminTicketsChannel);
  adminTicketsChannel = sb.channel('admin_tickets')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets' }, () => {
      loadTickets().then(() => {
        renderStats();
        applyFilters();
      });
    })
    .subscribe();

  // Messages
  if (adminMessagesChannel) sb.removeChannel(adminMessagesChannel);
  adminMessagesChannel = sb.channel('admin_messages')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, payload => {
      const tid = payload.new.ticket_id;
      refreshTicketMessages(tid);
    })
    .subscribe();

  // Reviews
  if (adminReviewsChannel) sb.removeChannel(adminReviewsChannel);
  adminReviewsChannel = sb.channel('admin_reviews')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'reviews' }, () => {
      loadReviews().then(() => renderReviews(reviews));
    })
    .subscribe();
}

// ── Stats ───────────────────────────────────────────────────────────
function renderStats() {
  const open = tickets.filter(t => t.status === 'open').length;
  const prog = tickets.filter(t => t.status === 'in-progress').length;
  const closed = tickets.filter(t => ['completed','closed'].includes(t.status)).length;
  document.getElementById('statsRow').innerHTML = [
    { num: tickets.length, label: 'Всего заявок' },
    { num: open, label: 'Новых' },
    { num: prog, label: 'В работе' },
    { num: closed, label: 'Закрытых' },
  ].map(s => `
    <div class="stat-card">
      <div class="stat-card__num">${s.num}</div>
      <div class="stat-card__label">${s.label}</div>
    </div>
  `).join('');
}

// ── Filter & Render tickets ─────────────────────────────────────────
function applyFilters() {
  const status = document.getElementById('filterStatus').value;
  const service = document.getElementById('filterService').value;
  const search = document.getElementById('filterSearch').value.toLowerCase();

  let filtered = tickets.filter(t => {
    if (status && t.status !== status) return false;
    if (service && t.service !== service) return false;
    if (search && !(t.address||'').toLowerCase().includes(search) && !(t.contact||'').toLowerCase().includes(search)) return false;
    return true;
  });
  renderTickets(filtered);
}

function renderTickets(list) {
  const container = document.getElementById('ticketsList');
  if (!list.length) {
    container.innerHTML = '<div class="empty-state"><div class="icon">📭</div><p>Нет заявок</p></div>';
    return;
  }
  container.innerHTML = list.map(t => `
    <div class="admin-ticket" id="atkt-${t.id}">
      <div class="admin-ticket__head" onclick="toggleTicket('${t.id}')">
        <div class="admin-ticket__info">
          <span class="admin-ticket__service">${SERVICE_LABELS[t.service] || t.service}</span>
          <span class="admin-ticket__address">📍 ${escapeHtml(t.address)}</span>
          <span class="admin-ticket__time">${new Date(t.created_at).toLocaleString('ru-RU')}</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <select class="status-select" onclick="event.stopPropagation()" onchange="updateStatus('${t.id}', this.value)">
            ${['open','in-progress','ordered','completed'].map(s => `<option value="${s}" ${t.status===s?'selected':''}>${STATUS_LABELS[s]}</option>`).join('')}
          </select>
          <span class="chevron">▼</span>
        </div>
      </div>
      <div class="admin-ticket__body">
        <div class="detail-grid">
          <div><strong>📞 Контакт:</strong> ${escapeHtml(t.contact || '—')}</div>
          <div><strong>🕐 Время:</strong> ${escapeHtml(t.preferred_time || '—')}</div>
          <div class="detail-full"><strong>🆔 Клиент:</strong> <code style="font-size:12px;">${escapeHtml(t.client_id)}</code></div>
        </div>
        ${t.details ? `<div class="details-box">${escapeHtml(t.details)}</div>` : ''}
        <div class="chat-messages" id="amsg-${t.id}">
          <div style="text-align:center;color:var(--gray-400);font-size:13px;padding:12px;">Загрузка…</div>
        </div>
        <div class="chat-input-row">
          <label class="admin-attach" for="afile-${t.id}" title="Прикрепить фото">＋</label><input id="afile-${t.id}" type="file" accept="image/*" hidden onchange="window.adminSendImage('${t.id}', this)">
          <input id="ainput-${t.id}" type="text" placeholder="Ответить от имени администратора…" maxlength="1000"
                 onkeydown="if(event.key==='Enter')window.adminSendMsg('${t.id}')">
          <button class="btn btn--primary btn--small" onclick="window.adminSendMsg('${t.id}')">➤</button>
        </div>
      </div>
    </div>
  `).join('');

  // Load messages for each ticket
  list.forEach(t => refreshTicketMessages(t.id));
}

window.toggleTicket = function(id) {
  document.getElementById(`atkt-${id}`)?.classList.toggle('open');
}

window.updateStatus = async function(ticketId, newStatus) {
  const { error } = await sb.from('tickets').update({ status: newStatus, closed_at: ['completed','closed'].includes(newStatus) ? new Date().toISOString() : null }).eq('id', ticketId);
  if (error) { alert('Ошибка: ' + error.message); return; }
  const t = tickets.find(x => x.id === ticketId);
  if (t) t.status = newStatus;
  const systemText = ({open:'Статус заявки изменён: заявка отправлена.', 'in-progress':'Мы начали обсуждать детали вашей заявки.', ordered:'Услуга заказана. Детали и время согласованы.', completed:'Работы выполнены. Чат закрыт. Вы можете оставить оценку.'})[newStatus];
  if (systemText) {
    const { data: statusMsg, error: msgError } = await sb.from('messages').insert({ ticket_id: ticketId, sender_id: userId, sender_role: 'system', message_type: 'system', text: systemText }).select().single();
    if (msgError) console.error('Не удалось добавить системное сообщение', msgError); else notifyTicket(ticketId, statusMsg.id);
  }
  renderStats(); renderTickets(tickets);
}

async function refreshTicketMessages(ticketId) {
  const { data } = await sb.from('messages').select('*').eq('ticket_id', ticketId).order('created_at', { ascending: true });
  const el = document.getElementById(`amsg-${ticketId}`);
  if (!el) return;
  if (!data?.length) {
    el.innerHTML = '<div style="text-align:center;color:var(--gray-400);font-size:13px;padding:12px;">Нет сообщений</div>';
    return;
  }
  const rows = await Promise.all((data || []).map(async m => {
    if (m.image_url && !/^https?:\/\//i.test(m.image_url)) {
      const { data: signed } = await sb.storage.from('chat-attachments').createSignedUrl(m.image_url, 3600);
      return { ...m, signed_image_url: signed?.signedUrl || '' };
    }
    return { ...m, signed_image_url: m.image_url || '' };
  }));
  el.innerHTML = rows.map(m => `
    <div class="msg ${m.sender_role === 'admin' ? 'msg--admin' : 'msg--client'}">
      ${m.message_type === 'system' || m.sender_role === 'system' ? `<div class="system-message">${escapeHtml(m.text)}</div>` : `${m.text ? escapeHtml(m.text) : ''}${m.signed_image_url ? `<a href="${escapeHtml(m.signed_image_url)}" target="_blank" rel="noopener"><img src="${escapeHtml(m.signed_image_url)}" alt="Фото из чата" style="display:block;max-width:220px;border-radius:10px;margin-top:6px;"></a>` : ''}`}
      <div class="msg-meta">${timeAgo(m.created_at)} · ${m.sender_role === 'admin' ? 'админ' : m.sender_role === 'system' ? 'система' : 'клиент'}</div>
    </div>
  `).join('');
  el.scrollTop = el.scrollHeight;
}

window.adminSendMsg = async function(ticketId) {
  const input = document.getElementById(`ainput-${ticketId}`);
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const { data, error } = await sb.from('messages').insert({ ticket_id: ticketId, sender_id: userId, sender_role: 'admin', text }).select().single();
  if (error) { alert('Ошибка: ' + error.message); return; }
  input.value = '';
  await refreshTicketMessages(ticketId);
  notifyTicket(ticketId, data.id);
};

window.adminSendImage = async function(ticketId, input) {
  const file = input?.files?.[0]; if (!file) return;
  if (!file.type.startsWith('image/')) { alert('Можно отправить только изображение.'); input.value=''; return; }
  if (file.size > 8 * 1024 * 1024) { alert('Размер изображения не должен превышать 8 МБ.'); input.value=''; return; }
  const path = `${ticketId}/admin/${crypto.randomUUID()}-${file.name.replace(/[^\w.-]/g, '_')}`;
  const { error: uploadError } = await sb.storage.from('chat-attachments').upload(path, file, { contentType: file.type, upsert: false });
  if (uploadError) { alert('Не удалось загрузить фото: ' + uploadError.message); input.value=''; return; }
  const { data, error } = await sb.from('messages').insert({ ticket_id: ticketId, sender_id: userId, sender_role: 'admin', text: '', image_url: path, message_type: 'image' }).select().single();
  if (error) alert('Фото загружено, но сообщение не сохранилось: ' + error.message);
  else { await refreshTicketMessages(ticketId); notifyTicket(ticketId, data.id); }
  input.value='';
};

// ── Reviews ─────────────────────────────────────────────────────────
function renderReviews(list) {
  const container = document.getElementById('reviewsContainer');
  if (!list.length) {
    container.innerHTML = '<div class="empty-state"><div class="icon">⭐</div><p>Пока нет отзывов</p></div>';
    return;
  }
  container.innerHTML = `
    <table class="reviews-table">
      <thead>
        <tr>
          <th>Дата</th>
          <th>Заявка</th>
          <th>Адрес</th>
          <th>Оценка</th>
          <th>Комментарий</th>
          <th>Ред.</th>
          <th>Действия</th>
        </tr>
      </thead>
      <tbody>
        ${list.map(r => `
          <tr>
            <td>${new Date(r.created_at).toLocaleDateString('ru-RU')}</td>
            <td>#${r.ticket_id?.slice(-6)}</td>
            <td>${escapeHtml(r.tickets?.address || '—')}</td>
            <td><span class="star-display">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</span></td>
            <td>${r.comment ? escapeHtml(r.comment) : '<em>—</em>'}</td>
            <td>${r.is_edited ? '✏️ Да' : '—'}</td>
            <td><button class="btn btn--small" onclick="window.editReview('${r.id}')">Редактировать</button></td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
}

// Setup modal event handlers - must be called after modal HTML exists in DOM
function setupReviewEditModal() {
  if (modalSetupDone) return;
  modalSetupDone = true;
  
  const modalStars = document.querySelectorAll('#modalStars .modal-star');
  modalStars.forEach(star => {
    star.addEventListener('click', () => {
      modalRating = parseInt(star.dataset.v);
      modalStars.forEach(s => { s.style.color = parseInt(s.dataset.v) <= modalRating ? '#f59e0b' : '#94a3b8'; });
    });
  });
  
  document.getElementById('modalCancel')?.addEventListener('click', () => {
    document.getElementById('reviewEditModal').style.display = 'none';
  });
  
  document.getElementById('modalSave')?.addEventListener('click', async () => {
    const reviewId = window._currentEditingReviewId;
    if (!reviewId) return;
    
    if (modalRating < 1 || modalRating > 5) {
      alert('Поставьте оценку от 1 до 5');
      return;
    }
    
    const comment = document.getElementById('modalReviewComment').value.trim();
    
    const { error } = await sb.from('reviews').update({
      rating: modalRating,
      comment: comment || null,
      is_edited: true,
      edited_at: new Date().toISOString()
    }).eq('id', reviewId);
    
    if (error) {
      alert('Ошибка сохранения: ' + error.message);
      return;
    }
    
    document.getElementById('reviewEditModal').style.display = 'none';
    await loadReviews();
    renderReviews(reviews);
  });
}

// Edit review modal
window._currentEditingReviewId = null;
window.editReview = function(reviewId) {
  const review = reviews.find(r => r.id === reviewId);
  if (!review) return;
  
  window._currentEditingReviewId = reviewId;
  const modal = document.getElementById('reviewEditModal');
  modal.style.display = 'flex';
  
  // Set initial rating
  modalRating = review.rating;
  const modalStars = document.querySelectorAll('#modalStars .modal-star');
  modalStars.forEach(star => {
    star.style.color = parseInt(star.dataset.v) <= modalRating ? '#f59e0b' : '#94a3b8';
  });
  
  // Set initial comment
  document.getElementById('modalReviewComment').value = review.comment || '';
};

// ── Utils ───────────────────────────────────────────────────────────
function timeAgo(ts) {
  const diff = Date.now() - new Date(ts).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'только что';
  if (mins < 60) return `${mins} мин назад`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} ч назад`;
  return `${Math.floor(hrs/24)} дн назад`;
}

function debounce(fn, ms) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}

// Cleanup on unload
window.addEventListener('beforeunload', () => {
  if (adminTicketsChannel) sb.removeChannel(adminTicketsChannel);
  if (adminMessagesChannel) sb.removeChannel(adminMessagesChannel);
  if (adminReviewsChannel) sb.removeChannel(adminReviewsChannel);
});