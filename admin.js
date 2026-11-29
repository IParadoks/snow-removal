// admin.js — панель администратора

let currentTicketId = null;
let adminMessagesChannel = null;
let adminTicketsChannel = null;

// --- Анонимный вход (для админа тоже, пока без email) ---
async function initAuth() {
  const { data, error } = await supabaseClient.auth.signInAnonymously();
  if (error) {
    console.error('Ошибка входа:', error);
    return;
  }
  console.log('Админ-пользователь:', data.user.id);
  loadAllTickets();
  loadAllReviews();
  subscribeToAllTickets();
}

initAuth();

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

  const list = document.getElementById('admin-ticket-list');
  list.innerHTML = '';

  if (!tickets || tickets.length === 0) {
    list.innerHTML = '<li>Пока нет заявок.</li>';
    return;
  }

  tickets.forEach(t => {
    const li = document.createElement('li');
    li.className = 'ticket-item' + (t.id === currentTicketId ? ' active' : '');
    li.innerHTML = `<strong>${t.service}</strong> — ${t.address} 
      <span class="status ${t.status}">${t.status}</span>
      <small>(${t.client_id.slice(0, 6)}...)</small>`;
    li.addEventListener('click', () => openAdminTicket(t.id));
    list.appendChild(li);
  });
}

// --- Realtime-подписка на новые тикеты ---
function subscribeToAllTickets() {
  if (adminTicketsChannel) supabaseClient.removeChannel(adminTicketsChannel);
  adminTicketsChannel = supabaseClient
    .channel('admin-tickets')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tickets' }, () => {
      loadAllTickets();
    })
    .subscribe();
}

// --- Открытие тикета в админке ---
async function openAdminTicket(ticketId) {
  currentTicketId = ticketId;
  document.getElementById('admin-chat-section').style.display = 'block';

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
  document.getElementById('admin-ticket-info').textContent = `Детали: ${ticket.details || '—'}`;
  document.getElementById('close-ticket-btn').disabled = ticket.status === 'closed';

  await loadAdminMessages(ticketId);
  subscribeToAdminMessages(ticketId);
  loadAllTickets();
}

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
  (messages || []).forEach(renderAdminMessage);
  box.scrollTop = box.scrollHeight;
}

function renderAdminMessage(m) {
  const box = document.getElementById('admin-chat-box');
  const div = document.createElement('div');
  div.className = `message ${m.sender_role}`;
  const meta = m.sender_role === 'admin' ? 'Вы' : 'Клиент';
  div.innerHTML = `<div class="meta">${meta} · ${new Date(m.created_at).toLocaleString()}</div>${escapeHtml(m.text)}`;
  box.appendChild(div);
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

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
      const box = document.getElementById('admin-chat-box');
      box.scrollTop = box.scrollHeight;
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
    alert('Ошибка отправки: ' + error.message);
    return;
  }
  input.value = '';
});

// --- Закрытие тикета ---
document.getElementById('close-ticket-btn').addEventListener('click', async () => {
  if (!currentTicketId) return;
  const { error } = await supabaseClient
    .from('tickets')
    .update({ status: 'closed', closed_at: new Date().toISOString() })
    .eq('id', currentTicketId);

  if (error) {
    alert('Ошибка закрытия: ' + error.message);
    return;
  }
  alert('Заявка закрыта. Клиент может оставить отзыв.');
  loadAllTickets();
});

// --- Все отзывы с редактированием ---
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
    container.textContent = 'Отзывов пока нет.';
    return;
  }

  reviews.forEach(r => {
    const div = document.createElement('div');
    div.className = 'review-item';
    div.innerHTML = `
      <div><span class="rating">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</span> 
      ${r.is_edited ? '(ред.)' : ''}</div>
      <p>${escapeHtml(r.comment || 'Без комментария')}</p>
      <button class="secondary edit-review-btn" data-id="${r.id}">Редактировать</button>
    `;
    container.appendChild(div);
  });

  container.querySelectorAll('.edit-review-btn').forEach(btn => {
    btn.addEventListener('click', () => editReview(btn.dataset.id));
  });
}

async function editReview(reviewId) {
  const newRating = prompt('Новая оценка (1-5):', '5');
  if (!newRating || isNaN(newRating) || newRating < 1 || newRating > 5) return;
  const newComment = prompt('Новый комментарий (оставьте пустым, чтобы удалить):', '');

  const { error } = await supabaseClient
    .from('reviews')
    .update({
      rating: parseInt(newRating),
      comment: newComment || '',
      is_edited: true,
      edited_at: new Date().toISOString()
    })
    .eq('id', reviewId);

  if (error) {
    alert('Ошибка редактирования: ' + error.message);
    return;
  }
  alert('Отзыв обновлён.');
  loadAllReviews();
}
