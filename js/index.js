import { sb, initAuth, escapeHtml } from './supabase.js';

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

// Smooth scroll
document.querySelectorAll('a[href^="#"]').forEach(a => {
  a.addEventListener('click', e => {
    const target = document.querySelector(a.getAttribute('href'));
    if (target) { e.preventDefault(); target.scrollIntoView({ behavior: 'smooth' }); }
  });
});

// Pre-select service from URL
const urlService = new URLSearchParams(location.search).get('service');
if (urlService && document.getElementById('service')) {
  document.getElementById('service').value = urlService;
}

// Order form
const form = document.getElementById('orderForm');
const successMsg = document.getElementById('orderSuccess');
const submitBtn = document.getElementById('submitBtn');

if (form) {
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (submitBtn.disabled) return;

    const service = document.getElementById('service').value;
    const address = document.getElementById('address').value.trim();
    const contact = document.getElementById('contact').value.trim();
    const preferredTime = document.getElementById('preferredTime').value.trim();
    const details = document.getElementById('details').value.trim();

    // Get user ID (already initialized by initAuth)
    const userId = await userIdReady;
    if (!userId) {
      alert('Не удалось авторизоваться. Обновите страницу.');
      return;
    }

    if (!service || !address || !contact || !userId) {
      alert('Пожалуйста, заполните все обязательные поля.');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Отправка…';

    try {
      const { data, error } = await sb.from('tickets').insert({
        client_id: userId,
        service,
        address,
        details: details || null,
        contact,
        preferred_time: preferredTime || null,
        status: 'open'
      }).select().single();

      if (error) {
        console.error(error);
        alert('Ошибка: ' + error.message);
        submitBtn.disabled = false;
        submitBtn.textContent = 'Отправить заявку';
        return;
      }

      form.classList.add('hidden');
      successMsg.classList.remove('hidden');
      successMsg.innerHTML = '✅ Заявка отправлена! Мы свяжемся с вами в ближайшее время.<br><a href="profile.html" class="btn btn--primary" style="margin-top:12px;">Перейти в кабинет</a>';
      window.scrollTo({ top: document.getElementById('order').offsetTop - 80, behavior: 'smooth' });
    } catch (err) {
      console.error(err);
      alert('Не удалось отправить заявку. Попробуйте ещё раз или напишите нам в Telegram.');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Отправить заявку';
    }
  });
}

// Initialize auth on load - store promise so form handler can wait
const userIdReady = initAuth();