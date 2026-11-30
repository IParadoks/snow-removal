import { sb, initAuth, escapeHtml } from './supabase.js';
import { enablePush, notifyTicket } from './push.js';

const $ = id => document.getElementById(id);
const SERVICE_LABELS = {car:'Чистка машины от снега',territory:'Уборка территории',parking:'Уборка парковки',courtyard:'Уборка двора',roof:'Очистка крыши',removal:'Вывоз снега'};
const STATUS_LABELS = {open:'Заявка отправлена', 'in-progress':'Обсуждаем детали', ordered:'Услуга заказана', completed:'Выполнено', closed:'Выполнено'};
let userId, ticket, channel, rating = 0;
const params = new URLSearchParams(location.search);

function rememberTicket(t) {
  try {
    const ids = JSON.parse(localStorage.getItem('snowkaz_tickets') || '[]');
    if (!ids.includes(String(t.id))) ids.unshift(String(t.id));
    localStorage.setItem('snowkaz_tickets', JSON.stringify(ids.slice(0, 30)));
    localStorage.setItem('snowkaz_last_ticket', String(t.id));
  } catch (_) {}
}
function showConversation(t) {
  ticket=t; rememberTicket(t); $('wizardPanel').classList.add('hidden'); $('conversationPanel').classList.remove('hidden');
  $('conversationTitle').textContent = `Заявка №${String(t.id).slice(-6)}`;
  $('conversationStatus').textContent = STATUS_LABELS[t.status] || 'В обработке';
  const closed = ['completed','closed'].includes(t.status);
  $('messageForm').classList.toggle('hidden',closed); $('closedNotice').classList.toggle('hidden',!closed);
  $('reviewAfterOrder').classList.toggle('hidden',!closed);
  if (closed) loadExistingReview();
  $('chatSubtitle').textContent = SERVICE_LABELS[t.service] || 'Переписка';
}
function addSystemMessage(text, time) { return `<div class="system-message"><span>${escapeHtml(text)}</span><time>${new Date(time).toLocaleString('ru-RU',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'short'})}</time></div>`; }
async function renderMessages(rows) {
  const list=$('messagesList');
  if(!rows?.length){list.innerHTML='<div class="chat-empty">Начните переписку — мы скоро ответим.</div>';return;}
  const signedRows = await Promise.all(rows.map(async m => {
    if (m.image_url && !/^https?:\/\//i.test(m.image_url)) {
      const { data } = await sb.storage.from('chat-attachments').createSignedUrl(m.image_url, 3600);
      return { ...m, signed_image_url: data?.signedUrl || '' };
    }
    return { ...m, signed_image_url: m.image_url || '' };
  }));
  list.innerHTML=signedRows.map(m=>{
    if(m.sender_role==='system' || m.message_type==='system') return addSystemMessage(m.text,m.created_at);
    const own = m.sender_role ? m.sender_role === 'client' : m.sender_id === userId;
    return `<article class="message-bubble ${own?'message-bubble--own':'message-bubble--other'}">${m.text?`<div>${escapeHtml(m.text).replace(/\n/g,'<br>')}</div>`:''}${m.signed_image_url?`<a href="${escapeHtml(m.signed_image_url)}" target="_blank" rel="noopener"><img class="message-image" src="${escapeHtml(m.signed_image_url)}" alt="Изображение из чата" loading="lazy"></a>`:''}<time>${new Date(m.created_at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})}</time></article>`;
  }).join('');
  list.scrollTop=list.scrollHeight;
}
async function loadMessages(){
  const {data,error}=await sb.from('messages').select('*').eq('ticket_id',ticket.id).order('created_at',{ascending:true});
  if(error){$('messagesList').innerHTML='<p class="chat-error">Не удалось загрузить сообщения. Обновите страницу.</p>';console.error(error);return;}
  renderMessages(data);
}
function subscribe(){
  if(channel)sb.removeChannel(channel);
  channel=sb.channel(`ticket-chat-${ticket.id}`).on('postgres_changes',{event:'*',schema:'public',table:'messages',filter:`ticket_id=eq.${ticket.id}`},loadMessages)
    .on('postgres_changes',{event:'UPDATE',schema:'public',table:'tickets',filter:`id=eq.${ticket.id}`},async payload=>{showConversation(payload.new);await loadMessages();}).subscribe();
}
async function openExisting(id){
  const {data,error}=await sb.from('tickets').select('*').eq('id',id).eq('client_id',userId).single();
  if(error||!data){$('wizardError').textContent='Заявка не найдена или у вас нет доступа к ней.';return;}
  showConversation(data);await loadMessages();subscribe();
}
$('requestWizard').addEventListener('submit',async e=>{
  e.preventDefault(); const btn=$('createTicketBtn'); if(btn.disabled)return;
  const form=new FormData(e.currentTarget); const service=form.get('service');
  if(!service){$('wizardError').textContent='Выберите тип услуги.';return;}
  btn.disabled=true;btn.textContent='Отправляем…';$('wizardError').textContent='';
  const payload={client_id:userId,service,address:String(form.get('address')).trim(),contact:String(form.get('contact')).trim(),preferred_time:String(form.get('preferredTime')).trim(),details:String(form.get('details')).trim()||null,status:'open'};
  const {data,error}=await sb.from('tickets').insert(payload).select().single();
  if(error){$('wizardError').textContent='Не удалось создать заявку: '+error.message;btn.disabled=false;btn.innerHTML='Отправить заявку <span>→</span>';return;}
  const formatted=`НОВАЯ ЗАЯВКА\nУслуга: ${SERVICE_LABELS[service]}\nКонтакт: ${payload.contact}\nАдрес: ${payload.address}\nКогда удобно: ${payload.preferred_time}\nДетали: ${payload.details||'Не указаны'}`;
  const msg=await sb.from('messages').insert({ticket_id:data.id,sender_id:userId,sender_role:'client',text:formatted}).select().single();
  if(msg.error){console.error('Заявка создана, но первое сообщение не сохранилось',msg.error);} else { notifyTicket(data.id, msg.data.id); }
  history.replaceState({},'',`chat.html?ticket=${encodeURIComponent(data.id)}`);showConversation(data);await loadMessages();subscribe();
});
$('messageForm').addEventListener('submit',async e=>{
  e.preventDefault();if(!ticket||['completed','closed'].includes(ticket.status))return;
  const input=$('messageText'),text=input.value.trim();if(!text)return;
  const btn=e.submitter;btn.disabled=true;
  const {data,error}=await sb.from('messages').insert({ticket_id:ticket.id,sender_id:userId,sender_role:'client',text}).select().single();
  if(error)alert('Не удалось отправить сообщение: '+error.message);else{input.value='';await loadMessages();notifyTicket(ticket.id,data.id);}
  btn.disabled=false;
});
$('imageInput').addEventListener('change',async e=>{
  const file=e.target.files?.[0];if(!file||!ticket)return;
  if(!file.type.startsWith('image/')){alert('Можно отправить только изображение.');return;}
  if(file.size>8*1024*1024){alert('Размер изображения не должен превышать 8 МБ.');e.target.value='';return;}
  const path=`${ticket.id}/${userId}/${crypto.randomUUID()}-${file.name.replace(/[^\w.-]/g,'_')}`;
  const {error:uploadError}=await sb.storage.from('chat-attachments').upload(path,file,{contentType:file.type,upsert:false});
  if(uploadError){alert('Не удалось загрузить фото. Проверьте настройки хранилища Supabase. '+uploadError.message);e.target.value='';return;}
  const {data,error}=await sb.from('messages').insert({ticket_id:ticket.id,sender_id:userId,sender_role:'client',text:'',image_url:path,message_type:'image'}).select().single();
  if(error)alert('Фото загружено, но не удалось добавить его в чат: '+error.message);else { await loadMessages(); notifyTicket(ticket.id,data.id); }
  e.target.value='';
});
$('messageText').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();$('messageForm').requestSubmit();}});
document.querySelectorAll('#chatStars button').forEach(b=>b.addEventListener('click',()=>{rating=Number(b.dataset.rating);document.querySelectorAll('#chatStars button').forEach(x=>x.classList.toggle('selected',Number(x.dataset.rating)<=rating));}));
async function loadExistingReview(){
  if(!ticket)return;
  const {data,error}=await sb.from('reviews').select('rating,comment').eq('ticket_id',ticket.id).maybeSingle();
  if(error)return;
  if(data){rating=Number(data.rating)||0;document.querySelectorAll('#chatStars button').forEach(x=>x.classList.toggle('selected',Number(x.dataset.rating)<=rating));$('chatReviewText').value=data.comment||'';$('chatReviewText').disabled=true;$('sendChatReview').disabled=true;$('sendChatReview').textContent='Оценка отправлена';$('reviewResult').textContent='Вы уже оценили эту работу. Спасибо!';}
}
$('sendChatReview').addEventListener('click',async()=>{
  if(!rating){$('reviewResult').textContent='Поставьте оценку.';return;}
  const {error}=await sb.from('reviews').insert({ticket_id:ticket.id,client_id:userId,rating,comment:$('chatReviewText').value.trim()||null,is_edited:false});
  $('reviewResult').textContent=error?'Не удалось отправить оценку: '+error.message:'Спасибо за отзыв!';
  if(!error)$('sendChatReview').disabled=true;
});


$('enableNotificationsBtn').addEventListener('click', async () => {
  const btn = $('enableNotificationsBtn'); btn.disabled = true;
  try { await enablePush({ role: 'client', ticketId: ticket?.id || null }); btn.textContent = '✓ Уведомления включены'; }
  catch (error) { alert(error.message || 'Не удалось включить уведомления.'); }
  finally { btn.disabled = false; }
});

async function init(){
  userId=await initAuth();if(!userId){$('wizardError').textContent='Не удалось подключиться. Обновите страницу.';return;}
  const id=params.get('ticket');
  if(id) await openExisting(id);
  else if(params.get('new') !== '1') {
    let last = null; try { last = localStorage.getItem('snowkaz_last_ticket'); } catch (_) {}
    if(last) await openExisting(last);
  }
}
init();
window.addEventListener('beforeunload',()=>{if(channel)sb.removeChannel(channel);});
