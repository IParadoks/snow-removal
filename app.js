// app.js — клиентская часть

let currentUser = null;
let currentTicketId = null;
let ticketsChannel = null;
let messagesChannel = null;
let selectedRating = 0;

// --- Анонимный вход ---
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
	// в initAuth после loadTickets():
	subscribeToTickets();

    	// в loadTickets() убрать вызов subscribeToTickets()
    	// в колбэке subscribeToTickets:
    	async () => {
  		const { data } = await supabaseClient.from('tickets').select('*')
    		.eq('client_id', currentUser.id).order('created_at', { ascending: false });
  		renderTicketList(data || []);
}
    if (typeof loadAllTickets === 'function') {
      loadAllTickets(); loadAllReviews(); updateStats();
      subscribeToAllTickets(); subscribeToAllReviews();
    }
  });
}

// --- Уведомления ---
function showToast(message) {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

// --- Загрузка списка тикетов ---
async function loadTickets() {
  if (!currentUser) return;

  const { data: tickets, error } = await supabaseClient
    .from('tickets')
    .select('*')
    .eq('client_id', currentUser.id)
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Ошибка загрузки тикетов:', error);
    return;
  }

  renderTicketList(tickets || []);
  subscribeToTickets();
}

function renderTicketList(tickets) {
  const section = document.getElementById('ticket-list-section');
  const list = document.getElementById('ticket-list');
  list.innerHTML = '';

  if (tickets.length === 0) {
    section.style.display = 'none';
    return;
  }

  section.style.display = 'block';
  tickets.forEach(t => {
    const li = document.createElement('li');
    li.className = 'ticket-item' + (t.id === currentTicketId ? ' active' : '');
    const date = new Date(t.created_at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
    li.innerHTML = `
      <div class="ticket-info">
        <strong>${escapeHtml(t.service)}</strong>
        <div class="ticket-meta">${escapeHtml(t.address)} · ${date}</div>
      </div>
      <span class="status-badge ${t.status}">${getStatusText(t.status)}</span>
    `;
    li.addEventListener('click', () => openTicket(t.id));
    list.appendChild(li);
  });
}

function getStatusText(status) {
  const map = { open: 'Открыта', closed: 'Закрыта', 'in-progress': 'В работе' };
  return map[status] || status;
}

// --- Realtime-подписка на изменение тикетов клиента ---
function subscribeToTickets() {
  if (ticketsChannel) {
    supabaseClient.removeChannel(ticketsChannel);
  }
  ticketsChannel = supabaseClient
    .channel('tickets-' + currentUser?.id)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'tickets',
      filter: `client_id=eq.${currentUser?.id}`
    }, async (payload) => {
      // Обновляем список если открыт детальный вид или просто обновляем список
      await loadTickets();
      if (currentTicketId && payload.new?.id === currentTicketId) {
        await openTicket(currentTicketId);
      }
    })
    .subscribe();
}

// --- Открытие тикета ---
async function openTicket(ticketId) {
  currentTicketId = ticketId;

  document.getElementById('create-ticket-section').style.display = 'none';
  document.getElementById('ticket-list-section').style.display = 'none';
  document.getElementById('ticket-detail-section').style.display = 'block';
  document.getElementById('back-to-create').style.display = 'none';

  const { data: ticket, error } = await supabaseClient
    .from('tickets')
    .select('*')
    .eq('id', ticketId)
    .single();

  if (error || !ticket) {
    console.error('Ошибка загрузки тикета:', error);
    showToast('Не удалось загрузить заявку');
    return;
  }

  document.getElementById('ticket-title').textContent = `${ticket.service} — ${ticket.address}`;
  document.getElementById('ticket-status').innerHTML =
    `Статус: <span class="status-badge ${ticket.status}">${getStatusText(ticket.status)}</span>`;

  await loadMessages(ticketId);
  subscribeToMessages(ticketId);

  // Отзыв
  if (ticket.status === 'closed') {
    checkReview(ticketId);
  } else {
    document.getElementById('review-section').style.display = 'none';
    document.getElementById('review-done').style.display = 'none';
  }

  renderTicketListForActive();
}

async function renderTicketListForActive() {
  if (!currentUser) return;
  const { data: tickets } = await supabaseClient
    .from('tickets')
    .select('*')
    .eq('client_id', currentUser.id)
    .order('created_at', { ascending: false });
  renderTicketList(tickets || []);
}

// --- Назад к списку ---
document.getElementById('back-to-list').addEventListener('click', () => {
  currentTicketId = null;
  unsubscribeFromChannels();
  document.getElementById('ticket-detail-section').style.display = 'none';
  document.getElementById('ticket-list-section').style.display = 'block';
});

// --- Назад к созданию ---
document.getElementById('back-to-create').addEventListener('click', () => {
  currentTicketId = null;
  unsubscribeFromChannels();
  document.getElementById('ticket-list-section').style.display = 'none';
  document.getElementById('create-ticket-section').style.display = 'block';
});

function unsubscribeFromChannels() {
  if (messagesChannel) {
    supabaseClient.removeChannel(messagesChannel);
    messagesChannel = null;
  }
}

// --- Создание заявки ---
document.getElementById('ticket-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentUser) return;

  const service = document.getElementById('service').value.trim();
  const address = document.getElementById('address').value.trim();
  const details = document.getElementById('details').value.trim();

  if (!service || !address) return;

  const { data, error } = await supabaseClient
    .from('tickets')
    .insert({
      client_id: currentUser.id,
      service,
      address,
      details: details || null,
      status: 'open'
    })
    .select()
    .single();

  if (error) {
    alert('Ошибка создания заявки: ' + error.message);
    return;
  }

  showToast('✅ Заявка создана!');
  document.getElementById('ticket-form').reset();
  currentTicketId = data.id;
  await openTicket(data.id);
});

// --- Загрузка сообщений ---
async function loadMessages(ticketId) {
  const box = document.getElementById('chat-box');
  box.innerHTML = '<div class="loading"><div class="spinner"></div></div>';

  const { data: messages, error } = await supabaseClient
    .from('messages')
    .select('*')
    .eq('ticket_id', ticketId)
    .order('created_at', { ascending: true });

  if (error) {
    console.error('Ошибка загрузки сообщений:', error);
    box.innerHTML = '<div class="empty-state"><p>Не удалось загрузить сообщения</p></div>';
    return;
  }

  box.innerHTML = '';
  if (!messages || messages.length === 0) {
    box.innerHTML = '<div class="empty-state"><div class="empty-icon">💬</div><p>Пока нет сообщений. Напишите первое!</p></div>';
  } else {
    messages.forEach(renderMessage);
    box.scrollTop = box.scrollHeight;
  }
}

function renderMessage(m) {
  const box = document.getElementById('chat-box');
  const div = document.createElement('div');
  div.className = `message ${m.sender_role}`;
  const meta = m.sender_role === 'admin' ? 'Администратор' : 'Вы';
  div.innerHTML = `<div class="meta">${meta} · ${new Date(m.created_at).toLocaleString('ru-RU')}</div>${escapeHtml(m.text)}`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

// --- Realtime-подписка на сообщения ---
function subscribeToMessages(ticketId) {
  if (messagesChannel) {
    supabaseClient.removeChannel(messagesChannel);
  }

  messagesChannel = supabaseClient
    .channel('messages-' + ticketId)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'messages',
      filter: `ticket_id=eq.${ticketId}`
    }, (payload) => {
      renderMessage(payload.new);

      if (document.hidden && payload.new.sender_role === 'admin') {
        new Notification('Новое сообщение от администратора', { body: payload.new.text });
      }
    })
    .subscribe();
}

// --- Отправка сообщения ---
document.getElementById('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text || !currentTicketId || !currentUser) return;

  const { error } = await supabaseClient
    .from('messages')
    .insert({
      ticket_id: currentTicketId,
      sender_id: currentUser.id,
      sender_role: 'client',
      text
    });

  if (error) {
    showToast('❌ Ошибка отправки: ' + error.message);
    return;
  }
  input.value = '';
});

// --- Отзывы ---
async function checkReview(ticketId) {
  const { data: review, error } = await supabaseClient
    .from('reviews')
    .select('*')
    .eq('ticket_id', ticketId)
    .maybeSingle();

  if (error) {
    console.error('Ошибка проверки отзыва:', error);
    return;
  }

  if (review) {
    document.getElementById('review-section').style.display = 'none';
    document.getElementById('review-done').style.display = 'block';
    return;
  }

  document.getElementById('review-section').style.display = 'block';
  document.getElementById('review-done').style.display = 'none';
  document.getElementById('submit-review').disabled = true;
  selectedRating = 0;
  document.querySelectorAll('.star').forEach(s => s.classList.remove('selected'));
}

document.querySelectorAll('.star').forEach(star => {
  star.addEventListener('click', () => {
    selectedRating = parseInt(star.dataset.value);
    document.querySelectorAll('.star').forEach(s => {
      s.classList.toggle('selected', parseInt(s.dataset.value) <= selectedRating);
    });
    document.getElementById('submit-review').disabled = false;
  });
});

document.getElementById('submit-review').addEventListener('click', async () => {
  if (!currentTicketId || !currentUser || selectedRating === 0) return;
  const comment = document.getElementById('review-comment').value.trim();

  const { error } = await supabaseClient
    .from('reviews')
    .insert({
      ticket_id: currentTicketId,
      client_id: currentUser.id,
      rating: selectedRating,
      comment: comment || null
    });

  if (error) {
    if (error.code === '23505') {
      document.getElementById('review-section').style.display = 'none';
      document.getElementById('review-done').style.display = 'block';
    } else {
      showToast('❌ Ошибка: ' + error.message);
    }
    return;
  }

  showToast('✅ Спасибо за отзыв!');
  document.getElementById('review-section').style.display = 'none';
  document.getElementById('review-done').style.display = 'block';
});

// --- Escape HTML ---
function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// --- Старт ---
initAuth();
