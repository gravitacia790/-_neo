import { API } from './api.js';
import { bindDirectorActions } from './directors-actions.js';
import { renderDirectorCard } from './directors-ui.js';
import { confirmDialog, escapeHtml, notify } from './utils.js';
import { html, raw, setHtml } from './html.js';

var assistantRenderId = 0;

function scrollMessagesToBottom(container) {
  if (!container) return;
  container.scrollTop = container.scrollHeight;
  window.requestAnimationFrame(function () {
    container.scrollTop = container.scrollHeight;
  });
}

function formatInlineMarkdown(value) {
  return String(value || '')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(.+?)__/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

function formatAssistantText(value) {
  var lines = escapeHtml(value || '').split(/\r?\n/);
  var output = [];
  var paragraph = [];
  var listType = null;

  function closeList() {
    if (listType) {
      output.push('</' + listType + '>');
      listType = null;
    }
  }

  function flushParagraph() {
    if (!paragraph.length) return;
    output.push('<p>' + formatInlineMarkdown(paragraph.join('<br>')) + '</p>');
    paragraph = [];
  }

  lines.forEach(function (line) {
    var heading = line.match(/^#{1,4}\s+(.+)$/);
    var bullet = line.match(/^[-*]\s+(.+)$/);
    var numbered = line.match(/^\d+[.)]\s+(.+)$/);
    if (heading) {
      flushParagraph();
      closeList();
      output.push('<h4>' + formatInlineMarkdown(heading[1]) + '</h4>');
      return;
    }
    if (bullet || numbered) {
      flushParagraph();
      var nextType = bullet ? 'ul' : 'ol';
      if (listType !== nextType) {
        closeList();
        listType = nextType;
        output.push('<' + listType + '>');
      }
      output.push('<li>' + formatInlineMarkdown((bullet || numbered)[1]) + '</li>');
      return;
    }
    if (!line.trim()) {
      flushParagraph();
      closeList();
      return;
    }
    closeList();
    paragraph.push(line);
  });

  flushParagraph();
  closeList();
  return raw(output.join(''));
}

function appendMessage(container, role, content, matches) {
  if (!container) return;
  var cards = (matches || []).map(function (item) {
    return html`<div class="ai-assistant-match"><div class="ai-assistant-match__reason">${item.reason || 'Карточка из истории разговора.'}</div>${renderDirectorCard(item.director, { compact: true })}</div>`;
  });
  var message = html`<div class="ai-assistant-message ai-assistant-message--${role}">
    <div class="ai-assistant-message__label">${role === 'user' ? 'Вы' : 'Ассистент'}</div>
    <div class="ai-assistant-message__body">${formatAssistantText(content)}</div>
    ${cards.length ? html`<div class="ai-assistant-matches"><div class="ai-assistant-matches__title">Коллеги из каталога</div>${cards}</div>` : ''}
  </div>`;
  container.insertAdjacentHTML('beforeend', String(message));
  if (matches && matches.length) {
    // A new reply must not replace the earlier cards or bind their buttons twice.
    bindDirectorActions(container.lastElementChild, matches.map(function (item) { return item.director; }));
  }
  scrollMessagesToBottom(container);
}

function renderWelcome(container) {
  var group = container.closest('.ai-assistant-panel').querySelector('.ai-modes');
  var welcome = group.dataset.welcome || (group.hidden
    ? 'Опишите ситуацию в школе — помогу разобраться и составить план действий.'
    : 'Опишите ситуацию в школе — помогу разобраться, составить план действий или найти коллегу с похожим опытом.');
  setHtml(
    container,
    html`<div class="ai-assistant-message ai-assistant-message--assistant">
      <div class="ai-assistant-message__label">Ассистент</div>
      <div class="ai-assistant-message__body">${welcome}</div>
    </div>`
  );
}

function showError(container, error) {
  appendMessage(container, 'assistant', error && error.message ? error.message : 'Не удалось получить ответ. Попробуйте ещё раз.', []);
}

function loadConversation(panel, conversationId, renderId) {
  var messages = panel.querySelector('#aiAssistantMessages');
  if (!messages || !conversationId) return Promise.resolve();
  messages.innerHTML = '<div class="list-state">Загружаю разговор...</div>';
  return API.getAiMessages(conversationId).then(function (data) {
    if (renderId !== assistantRenderId || !document.body.contains(panel)) return;
    messages.innerHTML = '';
    (data.messages || []).forEach(function (item) {
      appendMessage(messages, item.role, item.content, item.metadata && item.metadata.matches ? item.metadata.matches.map(function (director, i) { return { director: director, reason: item.metadata.reasons?.[i] }; }) : []);
    });
    if (!data.messages || !data.messages.length) renderWelcome(messages);
    var last = data.messages?.at(-1);
    if (last?.role === 'user' && last.metadata?.retryAdvice) {
      messages.lastElementChild.dataset.question = last.content;
    }
  });
}

export function renderAiAssistant(container) {
  if (!container) return;
  assistantRenderId += 1;
  var renderId = assistantRenderId;
  var panel = document.createElement('section');
  panel.className = 'ai-assistant-panel';
  panel.innerHTML = String(html`<div class="ai-assistant-header">
      <div><div class="ai-assistant-eyebrow">Персональный помощник</div><h3>Развиваем школу вместе</h3></div>
      <div class="ai-history">
        <select id="aiAssistantConversation" class="ai-assistant-conversations" aria-label="Разговор"><option value="">Новый разговор</option></select>
        <div class="ai-history-actions">
          <button type="button" id="deleteAiConversation" disabled>Удалить разговор</button>
          <button type="button" id="clearAiConversations" disabled>Очистить всю историю</button>
        </div>
      </div>
    </div>
    <div class="ai-assistant-intro ai-modes" role="radiogroup" aria-label="Режим ассистента" hidden>
      <label><input type="radio" name="aiMode" value="advice" checked> Получить совет</label>
      <label><input type="radio" name="aiMode" value="search"> Найти коллегу</label>
    </div>
    <div id="aiAssistantMessages" class="ai-assistant-messages" aria-live="polite"></div>
    <form id="aiAssistantForm" class="ai-assistant-form">
      <textarea id="aiAssistantInput" class="ai-assistant-input" rows="3" maxlength="4000" placeholder="Как снизить нагрузку на классных руководителей?"></textarea>
      <div class="ai-assistant-form__footer"><span>Запрос обрабатывает Яндекс. Не вводите ФИО, контакты и данные учеников.</span><button class="save-btn" type="submit">Отправить</button></div>
    </form>`);
  container.insertBefore(panel, container.firstChild);

  var messages = panel.querySelector('#aiAssistantMessages');
  var form = panel.querySelector('#aiAssistantForm');
  var modeGroup = panel.querySelector('.ai-modes');
  var input = panel.querySelector('#aiAssistantInput');
  var submit = form.querySelector('button[type="submit"]');
  var select = panel.querySelector('#aiAssistantConversation');
  var remove = panel.querySelector('#deleteAiConversation');
  var clear = panel.querySelector('#clearAiConversations');
  var retryText = '';
  function resetRetry() {
    if (retryText && input.value.trim() === retryText) input.value = '';
    retryText = '';
  }
  function current() {
    return renderId === assistantRenderId && panel.isConnected;
  }
  function busy(value) {
    select.disabled = submit.disabled = value;
    remove.disabled = value || !select.value;
    clear.disabled = value || select.options.length < 2;
  }
  async function refreshHistory(openLatest) {
    try {
      var data = await API.getAiConversations();
      if (!current()) return;
      if (openLatest) modeGroup.hidden = data.adviceOnly === true;
      if (openLatest && Array.isArray(data.modes)) {
        if (data.topicsOnly) {
          const reindex = container.querySelector('.ai-admin-tools');
          if (reindex) reindex.style.display = 'none';
          modeGroup.dataset.welcome = 'Даю общие советы по школьным темам. В Яндекс передаётся только типовая задача, без переписки и профиля.';
        }
        modeGroup.hidden = data.modes.length < 2;
        if (!data.modes.length) {
          modeGroup.dataset.welcome = 'ИИ выключен. История доступна, а коллег можно найти в каталоге.';
          form.style.display = 'none';
          input.disabled = true;
        } else if (data.modes[0] === 'search') {
          modeGroup.dataset.welcome = 'Опишите задачу, чтобы найти коллегу с подходящим опытом.';
          const search = modeGroup.querySelector('[value="search"]');
          search.checked = true;
          search.dispatchEvent(new Event('change'));
        }
      }
      var list = data.conversations || [];
      var id = openLatest ? list[0]?.id : select.value;
      select.replaceChildren(new Option('Новый разговор', ''));
      list.forEach(function (item) {
        select.add(new Option(item.title || 'Разговор', item.id));
      });
      select.value = id || '';
      if (select.selectedIndex < 0) {
        select.selectedIndex = 0;
        renderWelcome(messages);
      }
      if (openLatest && select.value) await loadConversation(panel, select.value, renderId);
      else if (openLatest) renderWelcome(messages);
    } catch (error) {
      if (!current()) return;
      if (openLatest) {
        select.selectedIndex = 0;
        renderWelcome(messages);
      }
      notify('Не удалось загрузить историю разговоров. Откройте AI ещё раз.');
    }
  }
  async function deleteHistory(all) {
    var id = select.value;
    var ok = await confirmDialog({
      title: all ? 'Очистить всю историю AI?' : 'Удалить разговор?',
      message: (all
        ? 'Будут удалены все ваши разговоры и сообщения, в том числе более ранние, которых нет в списке.'
        : 'Будут удалены разговор «' + select.selectedOptions[0].text + '» и все его сообщения.') +
        ' Восстановить их в приложении нельзя. Журнал поиска и резервные копии не изменятся.',
      confirmText: all ? 'Очистить историю' : 'Удалить',
    });
    if (!ok || !current() || select.disabled || select.value !== id) return;
    busy(true);
    try {
      if (all) await API.clearAiConversations();
      else await API.deleteAiConversation(id);
      if (!current()) return;
      resetRetry();
      if (all) select.length = 1;
      else select.selectedOptions[0].remove();
      select.selectedIndex = 0;
      renderWelcome(messages);
      notify(all ? 'История разговоров очищена' : 'Разговор удалён');
      if (!all) await refreshHistory(false);
    } catch (error) {
      if (current()) notify(error.message || 'Не удалось удалить историю');
    } finally {
      busy(false);
      if (current()) select.focus();
    }
  }
  remove.addEventListener('click', function () { deleteHistory(false); });
  clear.addEventListener('click', function () { deleteHistory(true); });
  var modes = panel.querySelectorAll('[name="aiMode"]');
  var advicePlaceholder = input.placeholder;
  input.setAttribute('aria-label', 'Сообщение ассистенту');
  modes.forEach(function (radio) {
    radio.addEventListener('change', function () {
      input.setCustomValidity('');
      input.placeholder = radio.value === 'search' ? 'Например, кто запускал инженерные классы?' : advicePlaceholder;
    });
  });
  input.addEventListener('input', function () { input.setCustomValidity(''); });
  busy(true);
  refreshHistory(true).finally(function () { busy(false); });

  select.addEventListener('change', async function () {
    resetRetry();
    busy(true);
    try {
      if (select.value) await loadConversation(panel, select.value, renderId);
      else renderWelcome(messages);
    } catch (error) {
      messages.replaceChildren();
      showError(messages, error);
    } finally {
      busy(false);
    }
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var content = input.value.trim();
    if (submit.disabled) return;
    var mode = panel.querySelector('[name="aiMode"]:checked').value;
    if (mode === 'search' && (content.length < 8 || content.length > 1000)) {
      input.setCustomValidity('Для поиска опишите задачу в пределах 8–1000 символов.');
      input.reportValidity();
      return;
    }
    if (content.length < 2) return;
    var last = messages.lastElementChild;
    var retry = mode === 'advice' && content.replace(/\s+/g, ' ') === last?.dataset.question;
    if (!retry) appendMessage(messages, 'user', content, []);
    retryText = '';
    input.value = '';
    input.disabled = true;
    busy(true);
    modes.forEach(function (radio) { radio.disabled = true; });
    submit.textContent = mode === 'search' ? 'Ищу...' : 'Думаю...';
    API.sendAiMessage(select.value, content, mode)
      .then(function (response) {
        if (!current()) return;
        appendMessage(messages, 'assistant', response.message.content, response.matches || []);
        if (response.conversation) {
          var conversation = response.conversation;
          if (!select.value) select.add(new Option(conversation.title, conversation.id), 1);
          select.value = conversation.id;
          return refreshHistory(false);
        }
      })
      .catch(function (error) {
        if (!current()) return;
        input.value = content;
        var id = error.data?.conversationId;
        if (id) {
          if (!select.value) select.add(new Option(content.slice(0, 80), id), 1);
          select.value = id;
          retryText = content;
          messages.lastElementChild.dataset.question = content.replace(/\s+/g, ' ');
          notify('Ответ не получен. Нажмите «Отправить», чтобы повторить вопрос в этом разговоре.');
        } else {
          if (!retry) messages.lastElementChild?.remove();
          if (retry) notify(error.message || 'Повторите попытку позже.');
          else showError(messages, error);
        }
      })
      .finally(function () {
        busy(false);
        modes.forEach(function (radio) { radio.disabled = false; });
        input.disabled = false;
        submit.textContent = 'Отправить';
        if (current()) input.focus();
      });
  });
}
