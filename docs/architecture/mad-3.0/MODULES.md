# Карта взаимодействия F01–F22

[Пакет](README.md) · [Общие порты и безопасность](CORE.md) · [Data](DATA.md).

Функциональный модуль PRODUCT не обязательно отдельный package, таблица или процесс. Ни один из 22 не исключается; например, Junior — самостоятельное представление общих owner-контрактов. Имена owners ниже предложены для 02.3.3, а не утверждают физическую схему. Один owner может обслуживать несколько функций. Пустые технические модули заранее не создаются.

Общие возможности **S**: policy/session/audience C0–C4, version/CAS, audit, локализация/UI, errors/freshness. **J**: durable jobs/events/receipts/reconciliation. **P**: provenance, retention/deletion и пересчёт. Во всех строках S обязателен; J/P указаны дополнительно. Входы/выходы — логические контракты, wire schema требует 02.4/05.1. Ссылки F означают только опубликованные owner-контракты, не импорт internals.

Обозначения будущей независимости: **I** — разрабатывается по стабильным общим контрактам без реализации других функций; **M** — можно на mocks, интеграция зависит от producer; **B** — детальная реализация заблокирована конкретным внешним/методическим решением. Все классы сохраняют gate 02.6, 03.5, 04.3/05.1 и отдельное разрешение по ROADMAP; это не разрешение начать сейчас.

| Модуль: назначение и граница | Владелец данных | Вход → выход; зависимости и Core | Внешнее, безопасность, поведение при отказе | Независимость / WBS |
|---|---|---|---|---|
| **F01 Главная**: композиция ленты/виджетов, без владения исходными фактами | Home: только перестраиваемая проекция/настройки общей редакции | Разрешённые карточки F02/04/07/08/09/20 → audience-filtered feed; S,J,P | Нет прямых connectors. Отказ блока — partial/stale, не пустая жизнь сообщества; не раскрывать внутреннее гостю | M; 05.1/05.2 |
| **F02 Ростер**: состав, роли, история членства | Community: person, external links, nick history, membership periods, role assignments; Access владеет техническими grants | ConfirmIdentity/RecordMembershipDecision(expected revision, основание) → current roster/history, MembershipChanged/RoleChanged; F10 S,J,P | Core→Discord роли/ростер, Telegram членство через общий delivery. Решение только по Хартии; локальный отзыв немедленный, внешние обязательства durable. Сбой проверки — deny, без потери истории | M; 02.3.1, 03.1.1, 05.2/05.6 |
| **F03 Профили**: профиль и игровая история; не второй identity owner | Profiles: разрешённые редактируемые поля; Community/Statistics владеют исходными данными | ProfileQuery(person ID), permitted edit → профиль + paged matches + stats watermark; F02/04/05, S,P | Steam subject только через F10. Без Steam профиль полноценен. Сбой stats — partial/stale, не 0; нет полного скана на каждый просмотр | M; 02.4, 03.2/03.3, 05.2 |
| **F04 Архив матчей**: канонические записи, соответствие источников, контекстные исправления | Matches: match/map/participation/facts/revisions/source associations/correction evidence | ValidatedCandidate от F12, CorrectMatch → canonical version/Conflict + MatchChanged; Community/Access, S,J,P | Только разрешённые источники через ingestion. Подтверждённое не перезаписывать спорным; неизвестное не 0. Outage сохраняет архив, correction CAS и step-up | M; 02.3.2–02.3.3, 02.4.1–02.4.2, 03.1–03.4 |
| **F05 Статистика CS2**: допуск и утверждённые показатели | Statistics: versioned contributions, build generation и aggregates; Matches остаётся истиной | MatchChanged/IdentityHistoryChanged → replayable recompute, StatsQuery → versioned DTO; F02/04, S,J,P | Нет прямого match API. 5×5, историческое членство, капитуляция исключена; unknown не участвует как 0. Ошибка сборки — last valid stale; не портит матчи | M; 02.3/02.4, 03.2, 05.2 |
| **F06 Достижения и рекорды**: квалификация по принятым правилам | Achievements: definitions approved, derived awards/records/input version | StatsChanged + approved criteria → awards/records; F04/05, S,J,P | IF-02 разрешённые публикации через delivery. Коррекция отзывает устаревший вывод; отсутствие методики блокирует вычисление, не выдумывает награду | M; 05.1/05.2 |
| **F07 Хроника**: редакционная история MAD | Chronicle: записи, версии и аудитории | Approved community events/authorized editorial command → chronicle feed/event; F02/09/16/22, S,J,P | IF-06/08; Telegram только согласованные публикации. Конфликт версии — review; сбой media — placeholder, закрытое не становится публичным | I для editor, M для авто-потоков; 05.2/05.6 |
| **F08 Discord Online**: текущее разрешённое voice-состояние | Presence: только текущий snapshot с временем/статусом связи | Scoped Discord update/snapshot → CurrentPresenceQuery; Access, S | IF-09, DP-04. Нет истории присутствия в БД, backup, audit payload или метриках. Reconnect — заново snapshot; disconnected отличается от nobody online | B runtime/scopes; 05.4, FG-02 |
| **F09 Календарь и тренировки**: события, участие | Calendar: canonical event/revisions/RSVP, external mapping | Authorized create/edit/RSVP, permitted Discord change → event/query + CalendarChanged; Community/Access, S,J,P | IF-05 Core↔Discord, разрешённые объявления в Telegram. Expected revision + source mapping, конфликт в review. Outage не теряет событие, delivery отдельно | I/M; 05.2/05.6 |
| **F10 Авторизация и права**: вход и единая policy, не организационные решения вместо F02 | Access: sessions, credentials, technical grants, access epochs; Community — идентичность/организационные назначения | VerifiedSubject + confirmed link → session; authorize/revoke → decision/current revision; F02, S,J,P | Steam primary; индивидуальный alternate после подтверждения. Нет автоматических прав из ролей Discord; ≤90 дней, немедленный отзыв; source/policy failure — deny | M; 02.4.3, 03.2.3, 05.2 |
| **F11 Панель администратора**: исключения, автоматизация/интеграции, состояние операций | Automation Control: versioned configuration; Admin UI не владеет чужими данными | Authorized config/retry/resolve commands → preview/operation status; F10/12/13 и owner endpoints, S,J | Не отдельная CMS; критические команды с подтверждением, без редактирования audit. Нельзя выключить safety/обязательства; partial/unknown не completed | I/M; 02.2.3–02.2.4, 05.2 |
| **F12 Автоматическое обновление**: единый ingestion, курсоры, контроль получения | Ingestion: source descriptors, Raw Archive manifest/raw refs/processing versions по DP-03, receipts, cursors, normalization status/quarantine; Matches владеет каноникой | Scheduled wake/manual authorized input → validated candidate/receipt/status; F02/04/10, S,J,P | Match adapters и долговременный Raw Archive только после допуска по правам/бюджету; replay тем же pipeline без дублей и отмены correction. Cursor не минует незафиксированный вход; quarantine durable disposition, semantic replay отдельно. Ошибка одного источника изолирована. Не устанавливает ПО | M на synthetic, B live; 02.2/02.3, 03.2, 05.3 |
| **F13 Автономная эксплуатация**: диагностика, backup/restore, ресурсный и release control | Operations: jobs/backup manifests/release approval/health; delivery ledger инфраструктурный, audit owner явен | Metrics, due jobs, authorized release/restore → health, safe bundle, incident/operation status; все owners, S,J,P | IF-12. Backup/restore/перенос необходимого разрешённого Raw Archive с проверкой manifest/checksums и роста бюджета. Проверка обновлений auto, установка по approval. Нельзя считать копию той же DB независимой; отказ квоты требует safe stop, не ложный success | I для runbook, B для подтверждения среды; 04.1–04.3, FG-05–07 |
| **F14 MAD Radio**: очередь/подборки и разрешённый внешний плеер | Radio: queue/revisions и ссылки с правами | Authorized enqueue/reorder/collection → queue/player availability; F10, S,J,P | Нет скачивания/ретрансляции без основания. Недоступность embed не уничтожает очередь; ошибки не блокируют Core. Музыкальные права и $0 открыты | B provider/rights, I queue после контракта; 05.1.1/05.2 |
| **F15 Хартия MAD**: достоверный текст, история/сравнение | Charter: утверждённые immutable revisions/hash/source и current pointer | Confirmed official revision → document/history/diff; Access, S,P | Нет автоматического изменения полномочий от текста и голосования. Непроверенную редакцию не назначать актуальной; prior approved version с явным статусом | I после официального источника; 05.1.2/05.2 |
| **F16 Медиа**: галерея, публикация и модерация | Media: metadata, provenance, audience, moderation, object refs/rights lifecycle | Authorized submission/permitted material → moderated publication/object access; F10/07, S,J,P | IF-07: link+description default, бинарный архив лишь по допуску. Изоляция upload, проверка типа/размера/вредного контента до выдачи. Неизвестные права — quarantine; object outage — placeholder | B legal/storage, I metadata по контракту; 05.1.3/05.2/05.6 |
| **F17 MAD Junior**: собственное представление ростера/статистики/активности общего ядра | Junior не дублирует person/membership/stats; только собственная редакция раздела при необходимости | Scoped queries F02/03/05/09 → junior view; S,P | DP-08: никакого закрытого Telegram до отдельного решения. Fail-closed audience; отказ общей stats обозначен частичностью | M; 05.1.4/05.2 |
| **F18 MAD Server**: управление, мониторинг и подключение | GameServer: approved config refs, command intent/outcome, latest status | Authorized command + telemetry → confirmed/unknown status/connect info; Access, S,J | Отдельный игровой runtime оправдан CS2, не отдельный Core. Никакого shell из UI, только allowlist действий. Timeout → reconcile, не повтор start blindly. $0 и характеристики не доказаны | B hosting/security; 05.1.5/05.2 |
| **F19 MAD Assembly**: предложения/обсуждения, без голосования | Assembly: proposal/discussion/moderation/audience | Authorized discussion + allowed Discord forms по IF-10 → proposal/thread/status; F10/15, S,J,P | Не общий форум/мессенджер и не ballot engine. Канал подачи форм не расширяется; Telegram не формы. Outage сохраняет записанное предложение и статус доставки | I после scope/аудитории, M forms; 05.1.6/05.2/05.6 |
| **F20 MAD Lobby**: намерение играть, состав, приглашения | Lobby: intent/current group/invitation outcome/expiry | Authorized play intent/withdraw/accept → current composition, notifications; F02/10, S,J | Не история Discord Online. TTL/поля и аудитория до сбора; проверка членства при отправке/принятии; failed invite не считается delivered | I после lifecycle, M notifications; 05.1.7/05.2 |
| **F21 MAD Chemistry**: пары/составы по достоверным матчам | Chemistry: derived period/method/input revisions | Eligible versioned inputs F04/05 → pair/team analytics; S,J,P | Методика не выбрана; не выводить причинность из неполноты. Rebuild bounded; ошибка/недостаточная выборка — unknown/stale, без синхронного скана истории | B method, M inputs; 05.1.8/05.2 |
| **F22 MAD Wrapped**: персональные/общие месячные и годовые итоги | Wrapped: period snapshots, rule/input versions, audience | Period due + approved facts F02/05/06/07/16 → summary/query/invalidation; S,J,P | Personal доступ проверяется отдельно; collective не означает public. Коррекции/удаления инвалидируют snapshot; незавершённый пересчёт не final | B fields/method, M inputs; 05.1.9/05.2 |

## Граф владельцев и событий

```mermaid
flowchart LR
  C[Community F02] --> A[Access F10]
  A --> C
  I[Ingestion F12] --> M[Matches F04]
  C --> M
  M --> S[Statistics F05]
  C --> S
  C --> P[Profiles F03]
  S --> P
  S --> R[Achievements F06]
  S --> CH[Chemistry F21]
  S --> W[Wrapped F22]
  R --> W
  ME[Media F16] --> W
  ME --> CR[Chronicle F07]
  W --> CR
  CA[Calendar F09] --> CR
  C --> J[Junior F17]
  S --> J
  C --> L[Lobby F20]
  C --> SY[Integration delivery]
  CA --> SY
  CR --> SY
  SY --> EX[Discord / Telegram]
  EX --> PR[Presence F08]
  EX --> SY
  SY --> CA
  SY --> CR
  SY --> AS[Assembly F19]
  CT[Charter F15] --> AS
  PR --> H[Home F01]
  L --> H
  M --> H
  CR --> H
  CA --> H
  AD[Admin F11] --> AU[Automation Control]
  AU --> I
  AU --> SY
  OP[Operations F13] -. общие порты .-> SY
  RA[Radio F14] -. shared shell .-> H
  GS[GameServer F18] -. CS2 view .-> M
```

Это граф потребления/доставки, а не допускаемый граф package imports. Связь Community↔Access означает сценарии через публичные порты: Access читает назначения Community, Community проверяет разрешение команды. Чистая policy не вызывает Community command рекурсивно; orchestration получает immutable policy context и CAS preconditions. Нет циклической инициализации модулей/контрактов. Пунктир к CS2/Home обозначает совместное представление, без доменной зависимости Matches от GameServer или Home от плеера.

Для каждого нового среза manifest фиксирует owner, опубликованные query/commands/events и owned migrations. Contract fixtures включают доступ/запрет, unknown, повтор, failure, correction/delete и restore. Независимость разработки достигается согласованными fixtures и контрактами, а не отдельной БД или форком shared типов.
