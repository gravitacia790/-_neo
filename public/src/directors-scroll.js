export function syncDirectorsScrollButton() {
  var button = document.getElementById('directorsToTopBtn');
  var app = document.getElementById('app');
  var main = document.getElementById('mainContent');
  var directors = document.getElementById('directors');
  if (!button || !app || !main || !directors) return;
  var scrollTop = Math.max(window.scrollY || 0, main.scrollTop || 0);
  button.hidden =
    app.getAttribute('data-app-state') !== 'app' ||
    main.getAttribute('data-active-tab') !== 'directors' ||
    directors.classList.contains('ai-page') ||
    scrollTop < 480;
}

export function scrollDirectorsToTop() {
  var main = document.getElementById('mainContent');
  var behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  if (main) main.scrollTo({ top: 0, behavior: behavior });
  window.scrollTo({ top: 0, behavior: behavior });
}
