import { sb } from './supabase.js';

const carousel = document.getElementById('reviewsCarousel');
const ratingNumber = document.getElementById('ratingNumber');
const ratingCaption = document.getElementById('ratingCaption');
const dots = document.getElementById('reviewsDots');
let reviewCards = [];
let secretClicks = 0;
let secretTimer;

function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function renderReviews(rows) {
  reviewCards = rows || [];
  if (!reviewCards.length) {
    carousel.innerHTML = '<div class="review-placeholder">Пока нет опубликованных отзывов. Ваш отзыв может стать первым.</div>';
    ratingNumber.textContent = '—'; ratingCaption.textContent = 'Пока нет оценок'; dots.innerHTML = ''; document.getElementById('ratingStars').textContent = '☆☆☆☆☆';
    return;
  }
  const avg = reviewCards.reduce((sum, r) => sum + Number(r.rating || 0), 0) / reviewCards.length;
  document.getElementById('ratingStars').textContent = '★'.repeat(Math.round(avg)) + '☆'.repeat(5-Math.round(avg));
  document.getElementById('ratingStars').setAttribute('aria-label', `Средняя оценка ${avg.toFixed(1)} из 5`);
  ratingNumber.textContent = avg.toFixed(1).replace('.', ',');
  ratingCaption.textContent = `${reviewCards.length} ${plural(reviewCards.length, ['отзыв','отзыва','отзывов'])}`;
  carousel.innerHTML = reviewCards.map(r => `
    <article class="review-card">
      <div class="review-card-top"><span class="review-card-stars">${'★'.repeat(Math.max(0,Math.min(5,Number(r.rating)||0)))}${'☆'.repeat(5-Math.max(0,Math.min(5,Number(r.rating)||0)))}</span><time>${new Date(r.created_at).toLocaleDateString('ru-RU')}</time></div>
      <p>${escape(r.comment || 'Клиент оценил выполненную работу.')}</p>
      <div class="review-author">Клиент · Казань</div>
    </article>`).join('');
  dots.innerHTML = reviewCards.map((_,i)=>`<span class="carousel-dot ${i===0?'is-active':''}" data-index="${i}"></span>`).join('');
  updateDots();
}
function plural(n, forms) { const n10=n%10,n100=n%100; return forms[n100>=11&&n100<=19?2:n10===1?0:n10>=2&&n10<=4?1:2]; }
function updateDots() {
  if (!carousel || !reviewCards.length) return;
  const card = carousel.querySelector('.review-card'); if (!card) return;
  const index = Math.round(carousel.scrollLeft / (card.getBoundingClientRect().width + 18));
  dots.querySelectorAll('.carousel-dot').forEach((d,i)=>d.classList.toggle('is-active',i===index));
}
function moveCarousel(direction) {
  const card = carousel.querySelector('.review-card');
  if (!card) return;
  carousel.scrollBy({left: direction * (card.getBoundingClientRect().width + 18), behavior:'smooth'});
}
document.getElementById('reviewsPrev').addEventListener('click',()=>moveCarousel(-1));
document.getElementById('reviewsNext').addEventListener('click',()=>moveCarousel(1));
carousel.addEventListener('scroll',()=>requestAnimationFrame(updateDots));
dots.addEventListener('click',e=>{const d=e.target.closest('[data-index]');if(!d)return;const card=carousel.querySelector('.review-card');carousel.scrollTo({left:Number(d.dataset.index)*(card.getBoundingClientRect().width+18),behavior:'smooth'});});

async function loadReviews() {
  const { data, error } = await sb.from('reviews').select('rating,comment,created_at').order('created_at',{ascending:false}).limit(30);
  if (error) { ratingCaption.textContent = 'Не удалось загрузить отзывы'; console.error(error); return; }
  renderReviews(data);
}
loadReviews();
sb.channel('public-reviews').on('postgres_changes',{event:'*',schema:'public',table:'reviews'},loadReviews).subscribe();

// Скрытый вход: пять быстрых нажатий на маленькую точку в футере.
document.getElementById('adminSecretTrigger').addEventListener('click',()=>{
  secretClicks++; clearTimeout(secretTimer); secretTimer=setTimeout(()=>secretClicks=0,1800);
  if(secretClicks>=5){secretClicks=0;location.href='admin.html';}
});
