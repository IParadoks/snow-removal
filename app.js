import { initializeApp } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-auth.js";
import { getFirestore, collection, addDoc, doc, onSnapshot, query, where, orderBy, serverTimestamp, updateDoc } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";
import { getMessaging, getToken, onMessage } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-messaging.js";
import { firebaseConfig } from './firebase-config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let currentUser = null;
let currentTicketId = null;
let unsubscribeMessages = null;
let unsubscribeTickets = null;
let selectedRating = 0;

// Анонимный вход
signInAnonymously(auth).catch(console.error);

onAuthStateChanged(auth, (user) => {
  if (user) {
    currentUser = user;
    loadTickets();
    setupPushNotifications();
  }
});

// --- Push-уведомления ---
async function setupPushNotifications() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    const registration = await navigator.serviceWorker.register('./sw.js');
    const messaging = getMessaging(app);
    const token = await getToken(messaging, {
      vapidKey: 'ВАШ_ПУБЛИЧНЫЙ_VAPID_КЛЮЧ' // Замените на свой
    });
    if (token) {
      // Сохраняем токен в профиле пользователя (можно в отдельной коллекции)
      console.log('FCM Token:', token);
    }
    onMessage(messaging, (payload) => {
      const { title, body } = payload.notification;
      new Notification(title, { body, icon: '/icon.png' });
    });
  } catch (e) { console.warn('Push setup failed:', e); }
}

// --- Создание тикета ---
document.getElementById('ticket-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const service = document.getElementById('service').value.trim();
  const address = document.getElementById('address').value.trim();
  const details = document.getElementById('details').value.trim();
  if (!service || !address) return;

  const docRef = await addDoc(collection(db, 'tickets'), {
    clientId: currentUser.uid,
    service, address, details,
    status: 'open',
    createdAt: serverTimestamp()
  });
  document.getElementById('ticket-form').reset();
  openTicket(docRef.id);
});

// --- Загрузка списка тикетов ---
function loadTickets() {
  if (unsubscribeTickets) unsubscribeTickets();
  const q = query(collection(db, 'tickets'), where('clientId', '==', currentUser.uid), orderBy('createdAt', 'desc'));
  unsubscribeTickets = onSnapshot(q, (snap) => {
    const list = document.getElementById('ticket-list');
    list.innerHTML = '';
    if (snap.empty) {
      document.getElementById('ticket-list-section').style.display = 'none';
      return;
    }
    document.getElementById('ticket-list-section').style.display = 'block';
    snap.forEach(docSnap => {
      const t = docSnap.data();
      const li = document.createElement('li');
      li.className = 'ticket-item' + (docSnap.id === currentTicketId ? ' active' : '');
      li.dataset.id = docSnap.id;
      li.innerHTML = `<strong>${t.service}</strong> — ${t.address} <span class="status ${t.status}">${t.status === 'open' ? 'Открыта' : 'Закрыта'}</span>`;
      li.addEventListener('click', () => openTicket(docSnap.id));
      list.appendChild(li);
    });
  });
}

// --- Открытие тикета ---
function openTicket(ticketId) {
  currentTicketId = ticketId;
  document.getElementById('create-ticket-section').style.display = 'none';
  document.getElementById('ticket-detail-section').style.display = 'block';
  document.getElementById('ticket-list-section').style.display = 'block';

  // Подписка на сообщения
  if (unsubscribeMessages) unsubscribeMessages();
  const msgQuery = query(collection(db, `tickets/${ticketId}/messages`), orderBy('createdAt'));
  unsubscribeMessages = onSnapshot(msgQuery, (snap) => {
    const chatBox = document.getElementById('chat-box');
    chatBox.innerHTML = '';
    snap.forEach(doc => {
      const m = doc.data();
      const div = document.createElement('div');
      div.className = `message ${m.senderRole}`;
      div.innerHTML = `<div class="meta">${m.senderRole === 'admin' ? 'Администратор' : 'Вы'} · ${m.createdAt?.toDate().toLocaleString() || ''}</div>${m.text}`;
      chatBox.appendChild(div);
    });
    chatBox.scrollTop = chatBox.scrollHeight;
  });

  // Статус и отзыв
  onSnapshot(doc(db, 'tickets', ticketId), (ticketDoc) => {
    const t = ticketDoc.data();
    document.getElementById('ticket-title').textContent = `${t.service} — ${t.address}`;
    document.getElementById('ticket-status').innerHTML = `Статус: <span class="status ${t.status}">${t.status === 'open' ? 'Открыта' : 'Закрыта'}</span>`;
    if (t.status === 'closed') {
      checkReview(ticketId);
    } else {
      document.getElementById('review-section').style.display = 'none';
    }
  });
}

// --- Отправка сообщения ---
document.getElementById('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text || !currentTicketId) return;
  await addDoc(collection(db, `tickets/${currentTicketId}/messages`), {
    senderId: currentUser.uid,
    senderRole: 'client',
    text,
    createdAt: serverTimestamp()
  });
  input.value = '';
});

// --- Система отзывов ---
async function checkReview(ticketId) {
  const reviewRef = doc(db, 'reviews', ticketId);
  const snap = await new Promise(res => {
    const unsub = onSnapshot(reviewRef, d => { unsub(); res(d); });
  });
  if (snap.exists()) {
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

// Звёзды
document.querySelectorAll('.star').forEach(star => {
  star.addEventListener('click', () => {
    selectedRating = parseInt(star.dataset.value);
    document.querySelectorAll('.star').forEach(s => {
      s.classList.toggle('selected', parseInt(s.dataset.value) <= selectedRating);
    });
    document.getElementById('submit-review').disabled = false;
  });
});

// Отправка отзыва (только один раз)
document.getElementById('submit-review').addEventListener('click', async () => {
  if (!currentTicketId || selectedRating === 0) return;
  const comment = document.getElementById('review-comment').value.trim();
  try {
    await addDoc(collection(db, 'reviews'), {
      ticketId: currentTicketId,
      clientId: currentUser.uid,
      rating: selectedRating,
      comment,
      createdAt: serverTimestamp(),
      isEdited: false
    });
    document.getElementById('review-section').style.display = 'none';
    document.getElementById('review-done').style.display = 'block';
  } catch (e) { alert('Ошибка: ' + e.message); }
});