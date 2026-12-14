# Где хранятся данные в «Гравитации»

14.12.2026 · [План](P1_PLAN.md) · [Движение данных](P1_FLOWS.md) · [Риски](P1_RISKS.md)

Проверена локальная схема ветки codex/release-2026-12-13. В пустой pg-mem выполнены миграции 001–028. Из information_schema.columns получены 39 таблиц и 269 полей. Значения из пилота не читались. Это описание возможностей схемы, наполнение таблиц и расхождения с VPS требуют отдельной сверки.

| Таблица | Назначение и ограничения | Поля |
|---|---|---|
| schema_migrations | Версии миграций. Служебная таблица без анкет. | version, name, applied_at |
| users | Вход, контакты, статус и последняя активность. Хеш пароля и состояние блокировки только для сервера. | id, email, password_hash, name, phone, role, failed_login_attempts, locked_until, created_at, approval_status, approved_at, approved_by, last_seen_at, phone_public |
| profiles | Опыт, интересы, фото, связь и отметка согласия. Различать контакт в каталоге и идентификатор для MAX. | user_id, experience, interests, telegram, is_mentor, consent, photo, city, updated_at, max_user_id, max_username |
| schools | Школа и её практики связаны с директором. Текст может упоминать третьих лиц. | user_id, name, address, students, teachers, type, building_count, useful_experience, want_to_know, updated_at |
| events | Организатор, выступление, описание. Удаление отмечается датой. | id, title, date, description, max_participants, creator_id, created_at, deleted_at, status, updated_at, speaker_requested, speaker_confirmed_at |
| event_registrations | Запись сотрудника на событие. Заявитель и записанный человек могут различаться. | id, event_id, employee_name, position, school_name, registered_by, registered_at, phone, city |
| extra_registrations | Запись на программу. Контакты ограничены, ФИО видят участники каталога. | id, category, event_id, employee_name, position, school_name, registered_by, registered_at, phone, city |
| ratings | Сумма баллов и выбор видимости. | user_id, total_score, is_public |
| rating_activities | История начислений и текстовые описания действий. | id, user_id, type, description, points, created_at |
| director_favorites | Частный список избранных коллег. | user_id, director_id, created_at |
| notifications | Текст уведомления может дублировать данные другого человека. | id, user_id, type, title, message, read, created_at, entity_id |
| password_reset_tokens | Восстановление доступа. Не экспортировать токены и хеши кодов. | id, user_id, token, expires_at, used, created_at, code_hash, attempts, channel |
| messages | Переписка двух участников, текст и прочтение. | id, from_user_id, to_user_id, text, read, created_at |
| profile_strengths | Самооценка сильных сторон. | id, user_id, name, value |
| profile_skills | Навыки и уровень подготовки. | id, user_id, name, level |
| profile_tags | Профессиональные метки профиля. | id, user_id, tag |
| director_search | Поисковая копия сведений анкеты. Учитывать при исправлении и удалении. | user_id, content |
| messages_archive | Архив личной переписки. Перенос через 90 дней сохраняет текст. | archive_id, message_id, from_user_id, to_user_id, text, read, created_at, archived_at |
| push_subscriptions | Связь с браузером. Защищать адрес подписки и ключевые параметры. | id, user_id, endpoint, p256dh, auth, user_agent, created_at, last_seen_at |
| seminar_materials | Материалы, автор и внешняя ссылка. Проверять адресата ссылки. | id, title, description, url, category, event_id, created_by, published, created_at, updated_at, material_type |
| announcements | Сообщение, автор и группа получателей. | id, title, message, audience, created_by, created_at, sent_at, recipient_count |
| max_link_tokens | Одноразовая привязка MAX. Закрытые служебные значения. | id, user_id, nonce, used, expires_at, created_at |
| analytics_events | Событие, автор и произвольные метаданные. Нужен список разрешённых полей. | id, user_id, type, meta, created_at |
| director_ai_profiles | Поисковый текст, хеш и вектор связаны с аккаунтом. | user_id, source_hash, source_text, embedding_json, updated_at, embedding_model, central_binding |
| ai_search_logs | Запрос, автор и список найденных директоров. | id, user_id, query, matched_director_ids, created_at |
| phone_visibility_requests | Кто запросил доступ к телефону и как ответил владелец. | id, requester_id, target_id, status, created_at, responded_at |
| ai_conversations | Заголовок диалога может содержать начало вопроса. | id, user_id, title, created_at, updated_at |
| ai_messages | Полный текст и копии карточек коллег в метаданных. | id, conversation_id, role, content, metadata_json, created_at |
| development_tracks | Индивидуальные цели и ожидаемые результаты. | id, user_id, title, focus_area, outcome, status, target_date, created_at, updated_at |
| development_actions | План действий и прогресс через ссылку на трек. | id, track_id, title, description, week_number, status, completed_at, created_at, updated_at |
| development_reflections | Личные размышления и привязка к действию. | id, track_id, user_id, action_id, content, created_at |
| registration_links | Приглашение и его создатель. Ссылку защищать как секрет. | id, token, created_by, created_at, revoked_at, max_registrations, verify_email |
| registration_applications | Заявка, решение администратора, контакты и хеш выбранного пароля. | id, link_id, name, email, status, user_id, reviewed_by, reviewed_at, delivery_status, delivery_started_at, credentials_sent_at, created_at, password_hash, uses_chosen_password, email_verified_at |
| registration_verifications | Проверка почты до создания аккаунта. Срок действия кода не означает удаления заявки. | id, link_id, name, email, password_hash, code_hash, expires_at, attempts |
| rating_awards | Учёт выданных баллов и ключ действия. | user_id, award_key, points |
| ai_control | Текущий набор функций, отпечаток конфигурации и номер редакции. | id, revision, binding, features |
| ai_control_log | Кто и когда менял настройки, версия и ссылка на основание. Не записывать ключи и текст запросов. | revision, actor_id, policy_version, basis_ref, features, changed_at |
| ai_exclusions | Индивидуальные исключения сохраняются при изменении централизованных настроек. | user_id, purpose, excluded_at |
| ai_permissions | Отдельное подтверждение для конкретной цели и версии условий. Хранится ссылка на основание и дата отзыва. | id, user_id, purpose, policy_version, evidence_ref, granted_at, revoked_at |

## За пределами таблиц

- Файлы фотографий лежат в public/uploads. В profiles хранится путь. Внешние учебные материалы представлены ссылками.
- В браузере остаются данные пользователя, настройки, счётчики и временный поисковый запрос при обновлении страницы. Проверять отдельно выход и смену аккаунта на одном устройстве.
- Сеанс, временные ограничения запросов, журналы приложения и прокси, подписки браузера и почтовые сообщения имеют собственный срок жизни. Проверить конфигурацию площадки и договоры по каждому каналу.
- Снимки PostgreSQL и uploads на сервере, копии развёртывания и локальный архив Windows требуют отдельных правил доступа и удаления.
- Данные могут относиться к незарегистрированным сотрудникам и детям в свободном тексте. Количество аккаунтов не определяет число людей, чьи сведения обрабатываются.

При каждой миграции сверять имена столбцов заново и указывать для новых данных цель, видимость, получателей, основание и срок. Утверждённых сроков по всем строкам нет.
