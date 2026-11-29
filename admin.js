// admin.js — панель администратора

let currentTicketId = null;
let adminMessagesChannel = null;
let adminTicketsChannel = null;
let currentFilter = 'all';

async function initAuth() {
  supabaseClient.auth.onAuthStateChange(async (event, session) => {
    if (event !== 'INITIAL_SESSION') return;

    if (session && session.user) {
      currentUser = session.user;
      console.log('Сессия восстановлена:', currentUser.id);
    } else {
      const { data, error } = await supabaseClient.auth.signInAnonymously();
      if (error) { console.error('Ошибка входа:', error); return; }
      currentUser = data.user;
      console.log('Создан новый пользователь:', currentUser.id);
    }

    // дальше — ваша инициализация
    if (typeof loadTickets === 'function') loadTickets();
    if (typeof loadAllTickets === 'function') {
      loadAllTickets(); loadAllReviews(); updateStats();
      subscribeToAllTickets(); subscribeToAllReviews();
    }
  });
}

// --- Toast уведомления ---
function showToast(message) {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

// --- Escape HTML ---
function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// --- Статистика ---
async function updateStats() {
  const [{ data: tickets }, { data: reviews }] = await Promise.all([
    supabaseClient.from('tickets').select('*', { count: 'exact', head: false }),
    supabaseClient.from('reviews').select('rating', { count: 'exact', head: false })
  ]);

  const t = tickets || [];
  const r = reviews || [];

  const open = t.filter(x => x.status === 'open').length;
  const closed = t.filter(x => x.status === 'closed').length;

  document.getElementById('stat-open').textContent = open;
  document.getElementById('stat-closed').textContent = closed;
  document.getElementById('stat-reviews').textContent = r.length;

  if (r.length > 0) {
    const avg = (r.reduce((s, x) => s + x.rating, 0) / r.length).toFixed(1);
    document.getElementById('stat-rating').textContent = '★ ' + avg;
  } else {
    document.getElementById('stat-rating').textContent = '—';
  }
}

// --- Фильтры ---
document.querySelectorAll('.filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentFilter = btn.dataset.filter;
    loadAllTickets();
  });
});

// --- Загрузка всех тикетов ---
async function loadAllTickets() {
  const { data: tickets, error } = await supabaseClient
    .from('tickets')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Ошибка загрузки тикетов:', error);
    return;
  }

  const filtered = currentFilter === 'all'
    ? tickets
    : tickets.filter(t => t.status === currentFilter);

  const list = document.getElementById('admin-ticket-list');
  list.innerHTML = '';

  if (!filtered || filtered.length === 0) {
    list.innerHTML = '<div class="empty-state"><div class="empty-icon">📭</div><p>Заявок пока нет.</p></div>';
    return;
  }

  filtered.forEach(t => {
    const li = document.createElement('li');
    li.className = 'ticket-item' + (t.id === currentTicketId ? ' active' : '');
    const date = new Date(t.created_at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
    li.innerHTML = `
      <div class="ticket-info">
        <strong>${escapeHtml(t.service)}</strong>
        <div class="ticket-meta">${escapeHtml(t.address)} · ${date}</div>
      </div>
      <span class="status-badge ${t.status}">${getStatusText(t.status)}</span>
    `;
    li.addEventListener('click', () => openAdminTicket(t.id));
    list.appendChild(li);
  });
}

function getStatusText(status) {
  const map = { open: 'Открыта', closed: 'Закрыта', 'in-progress': 'В работе' };
  return map[status] || status;
}

// --- Realtime-подписка на все тикеты ---
function subscribeToAllTickets() {
  if (adminTicketsChannel) supabaseClient.removeChannel(adminTicketsChannel);
  adminTicketsChannel = supabaseClient
    .channel('admin-tickets-all')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets' }, async () => {
      await loadAllTickets();
      await updateStats();
      if (currentTicketId) {
        await openAdminTicket(currentTicketId);
      }
    })
    .subscribe();
}

// --- Realtime-подписка на отзывы ---
function subscribeToAllReviews() {
  supabaseClient
    .channel('admin-reviews-all')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'reviews' }, async () => {
      await loadAllReviews();
      await updateStats();
    })
    .subscribe();
}

// --- Открытие тикета в админке ---
async function openAdminTicket(ticketId) {
  currentTicketId = ticketId;
  document.getElementById('admin-chat-section').style.display = 'block';
  document.getElementById('admin-chat-section').scrollIntoView({ behavior: 'smooth' });

  const { data: ticket, error } = await supabaseClient
    .from('tickets')
    .select('*')
    .eq('id', ticketId)
    .single();

  if (error || !ticket) {
    console.error('Ошибка загрузки тикета:', error);
    return;
  }

  document.getElementById('admin-ticket-title').textContent = `${ticket.service} — ${ticket.address}`;
  document.getElementById('admin-ticket-info').textContent =
    `Детали: ${ticket.details || 'Нет деталей'}  ·  Заказчик: ${ticket.client_id.slice(0, 8)}…`;

  const startBtn = document.getElementById('start-ticket-btn');
  const closeBtn = document.getElementById('close-ticket-btn');

  startBtn.style.display = ticket.status === 'open' ? 'inline-block' : 'none';
  closeBtn.style.display = ticket.status !== 'closed' ? 'inline-block' : 'none';

  await loadAdminMessages(ticketId);
  subscribeToAdminMessages(ticketId);
  loadAllTickets();
}

// --- Кнопка "Назад" ---
document.getElementById('admin-back-btn').addEventListener('click', () => {
  currentTicketId = null;
  if (adminMessagesChannel) {
    supabaseClient.removeChannel(adminMessagesChannel);
    adminMessagesChannel = null;
  }
  document.getElementById('admin-chat-section').style.display = 'none';
});

// --- Загрузка сообщений ---
async function loadAdminMessages(ticketId) {
  const { data: messages, error } = await supabaseClient
    .from('messages')
    .select('*')
    .eq('ticket_id', ticketId)
    .order('created_at', { ascending: true });

  if (error) {
    console.error('Ошибка загрузки сообщений:', error);
    return;
  }

  const box = document.getElementById('admin-chat-box');
  box.innerHTML = '';
  if (!messages || messages.length === 0) {
    box.innerHTML = '<div class="empty-state"><div class="empty-icon">💬</div><p>Нет сообщений.</p></div>';
  } else {
    messages.forEach(renderAdminMessage);
    box.scrollTop = box.scrollHeight;
  }
}

function renderAdminMessage(m) {
  const box = document.getElementById('admin-chat-box');
  const div = document.createElement('div');
  div.className = `message ${m.sender_role}`;
  const meta = m.sender_role === 'admin' ? 'Вы' : 'Клиент';
  div.innerHTML = `<div class="meta">${meta} · ${new Date(m.created_at).toLocaleString('ru-RU')}</div>${escapeHtml(m.text)}`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

// --- Realtime-сообщения ---
function subscribeToAdminMessages(ticketId) {
  if (adminMessagesChannel) supabaseClient.removeChannel(adminMessagesChannel);
  adminMessagesChannel = supabaseClient
    .channel('admin-messages-' + ticketId)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'messages',
      filter: `ticket_id=eq.${ticketId}`
    }, (payload) => {
      renderAdminMessage(payload.new);

      if (document.hidden && payload.new.sender_role === 'client') {
        new Notification('Новое сообщение от клиента', { body: payload.new.text });
      }
    })
    .subscribe();
}

// --- Ответ администратора ---
document.getElementById('admin-chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('admin-chat-input');
  const text = input.value.trim();
  if (!text || !currentTicketId) return;

  const { data: userData } = await supabaseClient.auth.getUser();
  if (!userData.user) return;

  const { error } = await supabaseClient
    .from('messages')
    .insert({
      ticket_id: currentTicketId,
      sender_id: userData.user.id,
      sender_role: 'admin',
      text
    });

  if (error) {
    showToast('❌ Ошибка: ' + error.message);
    return;
  }
  input.value = '';
});

// --- Начать работу ---
document.getElementById('start-ticket-btn').addEventListener('click', async () => {
  if (!currentTicketId) return;
  const { error } = await supabaseClient
    .from('tickets')
    .update({ status: 'in-progress' })
    .eq('id', currentTicketId);

  if (error) {
    showToast('❌ Ошибка: ' + error.message);
    return;
  }
  showToast('✅ Заявка начата в работе');
});

// --- Закрытие тикета ---
document.getElementById('close-ticket-btn').addEventListener('click', async () => {
  if (!currentTicketId) return;
  const { error } = await supabaseClient
    .from('tickets')
    .update({ status: 'closed', closed_at: new Date().toISOString() })
    .eq('id', currentTicketId);

  if (error) {
    showToast('❌ Ошибка: ' + error.message);
    return;
  }
  showToast('✅ Заявка закрыта');
  loadAllTickets();
});

// --- Отзывы ---
async function loadAllReviews() {
  const { data: reviews, error } = await supabaseClient
    .from('reviews')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Ошибка загрузки отзывов:', error);
    return;
  }

  const container = document.getElementById('all-reviews');
  container.innerHTML = '';

  if (!reviews || reviews.length === 0) {
    container.innerHTML = '<div class="empty-state"><p>Отзывов пока нет.</p></div>';
    return;
  }

  reviews.forEach(r => {
    const div = document.createElement('div');
    div.className = 'review-card';
    const stars = '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating);
    const date = new Date(r.created_at).toLocaleDateString('ru-RU');
    div.innerHTML = `
      <div class="review-stars">${stars}</div>
      <div class="review-comment">${escapeHtml(r.comment || 'Без комментария')}</div>
      <div class="review-date">${date}${r.is_edited ? ' · ✏ отредактирован' : ''}</div>
    `;
    container.appendChild(div);
  });
}

// --- Старт ---
initAuth();
