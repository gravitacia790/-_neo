export function renderDirectorsView() {
  var el = document.getElementById('directors');
  if (!el) return;
  el.innerHTML =
    '<h2 class="tab-title">Директора школ</h2>' +
    '<div class="director-segments" id="directorSegments">' +
    '<button class="director-segment active" data-segment="all">Все</button>' +
    '<button class="director-segment" data-segment="mentors">Наставники</button>' +
    '<button class="director-segment" data-segment="favorites">Избранное</button>' +
    '<button class="director-segment" data-segment="ai">AI</button>' +
    '</div>' +
    '<div class="directors-hint" id="directorsHint"></div>' +
    '<div class="directors-sort-toolbar" id="directorsSortToolbar">' +
    '<label for="directorsSortSelect" class="directors-sort-toolbar__label">Сортировка:</label>' +
    '<select id="directorsSortSelect" class="directors-sort-toolbar__select">' +
    '<option value="name">По алфавиту</option>' +
    '<option value="recent">Недавно добавленные</option>' +
    '</select>' +
    '</div>' +
    '<div class="search-container" id="directorSearchContainer"><input type="text" id="directorSearchInput" class="search-input" placeholder="Поиск по имени, школе..."></div>' +
    '<div id="directorsList" class="directors-grid"></div>';
}

export function renderMentorsView() {}
