import { sb } from './supabase.js';

// После генерации VAPID-ключей вставьте сюда VAPID PUBLIC KEY.
// Приватный ключ хранится ТОЛЬКО в Supabase Edge Function Secrets.
const VAPID_PUBLIC_KEY = 'BJeclqr2rvPCN-mmjA2bIcPJXc54iJVvXkU8EBdPCiDZP0TCza9FYg3Mcv1I-h1-pSwUUNShie1HMeSzI4Duf-4';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map(ch => ch.charCodeAt(0)));
}

export async function enablePush({ role, ticketId = null }) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('Этот браузер не поддерживает push-уведомления.');
  }
  if (!VAPID_PUBLIC_KEY || VAPID_PUBLIC_KEY.includes('PASTE_')) {
    throw new Error('Сначала настройте VAPID-ключ в js/push.js (инструкция в README).');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Разрешение на уведомления не выдано.');
  const { data: { session } } = await sb.auth.getSession();
  if (!session?.user?.id) throw new Error('Не найдена сессия пользователя. Обновите страницу.');

  const swUrl = new URL('../sw.js', import.meta.url);
  const scope = new URL('../', import.meta.url).pathname;
  const registration = await navigator.serviceWorker.register(swUrl, { scope });
  await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
    });
  }
  const json = subscription.toJSON();
  const record = {
    user_id: session.user.id,
    role,
    ticket_id: ticketId,
    endpoint: json.endpoint,
    p256dh: json.keys?.p256dh,
    auth: json.keys?.auth
  };
  let existingQuery = sb.from('push_subscriptions').select('id').eq('endpoint', json.endpoint).eq('role', role);
  existingQuery = ticketId ? existingQuery.eq('ticket_id', ticketId) : existingQuery.is('ticket_id', null);
  const { data: existing, error: lookupError } = await existingQuery.limit(1);
  if (lookupError) throw lookupError;
  const result = existing?.length
    ? await sb.from('push_subscriptions').update(record).eq('id', existing[0].id)
    : await sb.from('push_subscriptions').insert(record);
  if (result.error) throw result.error;
  return true;
}

export async function notifyTicket(ticketId, messageId) {
  try {
    const { error } = await sb.functions.invoke('send-chat-push', {
      body: { ticket_id: ticketId, message_id: messageId }
    });
    if (error) console.warn('[push] Notification request failed:', error.message);
  } catch (error) {
    console.warn('[push] Notification request failed:', error);
  }
}
