// The home page: the bar's line once scrolled, sections appearing on scroll.
document.documentElement.classList.add('js');
const bar = document.getElementById('bar');
addEventListener('scroll', () => bar.classList.toggle('scrolled', scrollY > 8), {passive: true});
const seen = new IntersectionObserver(es => es.forEach(e => {
  if(e.isIntersecting) {
    e.target.classList.add('in');
    seen.unobserve(e.target);
  }
}), {rootMargin: '0px 0px -8% 0px'});
document.querySelectorAll('.reveal').forEach(e => seen.observe(e));
