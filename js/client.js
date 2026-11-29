import { sb, initAuth, escapeHtml } from './supabase.js';
const labels={car:'Чистка машины от снега',territory:'Уборка территории',parking:'Уборка парковки',courtyard:'Уборка двора',roof:'Очистка крыши',removal:'Вывоз снега'};
const statuses={open:'Заявка отправлена','in-progress':'Обсуждаем детали',ordered:'Услуга заказана',completed:'Выполнено',closed:'Выполнено'};
const styles={open:'status-new','in-progress':'status-progress',ordered:'status-ordered',completed:'status-done',closed:'status-done'};
async function init(){
 const userId=await initAuth();const root=document.getElementById('ticketsList');
 if(!userId){root.innerHTML='<div class="empty-state">Не удалось подключиться к серверу. Обновите страницу.</div>';return;}
 async function load(){
  const {data,error}=await sb.from('tickets').select('*').eq('client_id',userId).order('created_at',{ascending:false});
  if(error){root.innerHTML=`<div class="empty-state">Ошибка загрузки: ${escapeHtml(error.message)}</div>`;return;}
  if(!data?.length){root.innerHTML='<div class="empty-state"><div class="empty-icon">✳</div><h2>Заявок пока нет</h2><p>Когда вы отправите заявку, она появится здесь.</p></div>';return;}
  root.innerHTML=data.map(t=>{ if(t.status==='closed') t.status='completed'; return `<a class="account-ticket" href="chat.html?ticket=${encodeURIComponent(t.id)}"><div class="account-ticket-icon">${t.service==='car'?'🚘':'❄'}</div><div class="account-ticket-main"><strong>${labels[t.service]||'Уборка снега'}</strong><span>${escapeHtml(t.address||'Адрес не указан')}</span><small>Заявка №${String(t.id).slice(-6)} · ${new Date(t.created_at).toLocaleDateString('ru-RU')}</small></div><span class="ticket-status ${styles[t.status]||'status-new'}">${statuses[t.status]||t.status}</span><span class="ticket-chevron">›</span></a>`; }).join('');
 }
 await load();
 sb.channel('my-ticket-list').on('postgres_changes',{event:'*',schema:'public',table:'tickets',filter:`client_id=eq.${userId}`},load).subscribe();
}
init();
