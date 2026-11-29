// app.js — клиентская часть

let currentUser = null;
let currentTicketId = null;
let ticketsChannel = null;
let messagesChannel = null;
let selectedRating = 0;

// --- Анонимный вход ---
async function initAuth() {
  const { data, error } = await supabaseClient.auth.signInAnonymously();
  if (error) {
    console.error('Ошибка анонимного входа:', error);
    return;
  }
  currentUser = data.user;
  console.log('Анонимный пользователь:', currentUser.id);
  loadTickets();
}

initAuth();

// --- Создание тикета ---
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
      details,
      status: 'open'
    })
    .select()
    .single();

  if (error) {
    alert('Ошибка создания заявки: ' + error.message);
    return;
  }

  document.getElementById('ticket-form').reset();
  openTicket(data.id);
});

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

  const section = document.getElementById('ticket-list-section');
  const list = document.getElementById('ticket-list');
  list.innerHTML = '';

  if (!tickets || tickets.length === 0) {
    section.style.display = 'none';
    return;
  }
  section.style.display = 'block';

  tickets.forEach(t => {
    const li = document.createElement('li');
    li.className = 'ticket-item' + (t.id === currentTicketId ? ' active' : '');
    li.innerHTML = `<strong>${t.service}</strong> — ${t.address} 
      <span class="status ${t.status}">${t.status === 'open' ? 'Открыта' : 'Закрыта'}</span>`;
    li.addEventListener('click', () => openTicket(t.id));
    list.appendChild(li);
  });
}

// --- Открытие тикета ---
async function openTicket(ticketId) {
  currentTicketId = ticketId;

  document.getElementById('create-ticket-section').style.display = 'none';
  document.getElementById('ticket-list-section').style.display = 'block';
  document.getElementById('ticket-detail-section').style.display = 'block';

  // Загружаем тикет
  const { data: ticket, error } = await supabaseClient
    .from('tickets')
    .select('*')
    .eq('id', ticketId)
    .single();

  if (error || !ticket) {
    console.error('Ошибка загрузки тикета:', error);
    return;
  }

  document.getElementById('ticket-title').textContent = `${ticket.service} — ${ticket.address}`;
  document.getElementById('ticket-status').innerHTML =
    `Статус: <span class="status ${ticket.status}">${ticket.status === 'open' ? 'Открыта' : 'Закрыта'}</span>`;

  // Загружаем сообщения
  await loadMessages(ticketId);
  subscribeToMessages(ticketId);

  // Отзыв
  if (ticket.status === 'closed') {
    checkReview(ticketId);
  } else {
    document.getElementById('review-section').style.display = 'none';
    document.getElementById('review-done').style.display = 'none';
  }

  // Перерисовываем список, чтобы подсветить активный
  loadTickets();
}

// --- Загрузка сообщений ---
async function loadMessages(ticketId) {
  const { data: messages, error } = await supabaseClient
    .from('messages')
    .select('*')
    .eq('ticket_id', ticketId)
    .order('created_at', { ascending: true });

  if (error) {
    console.error('Ошибка загрузки сообщений:', error);
    return;
  }

  const box = document.getElementById('chat-box');
  box.innerHTML = '';
  (messages || []).forEach(renderMessage);
  box.scrollTop = box.scrollHeight;
}

function renderMessage(m) {
  const box = document.getElementById('chat-box');
  const div = document.createElement('div');
  div.className = `message ${m.sender_role}`;
  const meta = m.sender_role === 'admin' ? 'Администратор' : 'Вы';
  div.innerHTML = `<div class="meta">${meta} · ${new Date(m.created_at).toLocaleString()}</div>${escapeHtml(m.text)}`;
  box.appendChild(div);
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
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
      const box = document.getElementById('chat-box');
      box.scrollTop = box.scrollHeight;

      // Уведомление, если вкладка не активна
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
    alert('Ошибка отправки: ' + error.message);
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
      comment
    });

  if (error) {
    // Если отзыв уже есть (unique constraint), покажем сообщение
    if (error.code === '23505') {
      document.getElementById('review-section').style.display = 'none';
      document.getElementById('review-done').style.display = 'block';
    } else {
      alert('Ошибка отправки отзыва: ' + error.message);
    }
    return;
  }

  document.getElementById('review-section').style.display = 'none';
  document.getElementById('review-done').style.display = 'block';
});
