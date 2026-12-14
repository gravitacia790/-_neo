export function renderExpertView() {
  var el = document.getElementById('expert');
  if (!el) return;
  el.innerHTML = '<h2 class="tab-title">Экспертное мнение</h2><p class="modal-hint">Публикаций пока нет.</p>';
}
