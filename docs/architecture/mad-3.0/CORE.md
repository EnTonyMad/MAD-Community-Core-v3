# MAD Core: компоненты и границы

[Пакет и статус](README.md) · [ADR](../../adr/ADR-MAD-3.0-SKELETON.md). Всё ниже — проект, не реализованные гарантии.

## Карта системы

```mermaid
flowchart TB
  UI[Web: семь разделов, Radio, контекстное управление]
  HTTP[HTTP adapter: OpenAPI, session, CSRF, DTO]
  EXT[Steam / Discord / Telegram / разрешённые матчевые источники]
  IN[Integration adapters: проверка происхождения, scope, envelope]
  APP[Application: команды, запросы, policy, orchestration]
  DOM[Domain: Community, Access, Match и правила модулей]
  PORT[Порты владельцев: чтение, commit, файлы, внешние эффекты]
  DB[(Одна каноническая реляционная БД)]
  JOB[Durable operations / outbox / receipts]
  RUN[Scheduler и executor: ограниченные шаги]
  OBJ[(Разрешённые объекты)]
  BACK[(Независимая recovery-копия и критические записи)]
  OPS[Operations: метрики, backup, restore, релизы]
  UI --> HTTP --> APP --> DOM
  EXT --> IN --> APP
  APP --> PORT
  PORT --> DB
  PORT --> OBJ
  APP --> JOB
  JOB --- DB
  RUN --> APP
  RUN --> JOB
  RUN --> IN
  IN --> EXT
  OPS --> PORT
  DB -. согласованный export .-> BACK
  OBJ -. manifest и checksum .-> BACK
```

Стрелки показывают взаимодействие, не импорты. Зависимости кода направлены внутрь: adapter → application → domain; application импортирует собственные порты и опубликованные DTO. База и драйвер реализуют порты. UI использует только HTTP API. Composition root связывает зависимости; он не содержит бизнес-правил. Восстановительная копия не принимает обычные команды и не является вторым каноническим Core.

## Семь областей одного ядра

Это аспекты системы, а не семь сервисов или семь общих абстрактных фреймворков.

| Область | Ответственность и компоненты | Запрещённое пересечение |
|---|---|---|
| Domain | Community: person, подтверждённые аккаунты, ники, периоды; Access: организационные и технические grants; Match: канонический матч, состав, исход, доказательства; Statistics: eligibility и утверждённые формулы | Нет SQL, HTTP, cron, provider ID как person ID; нет общей изменяемой модели для всех модулей |
| Data | Raw Archive / Canonical Database / Derived Data — логические категории без трёх обязательных хранилищ; репозитории владельцев, условные атомарные commit, миграционный ledger, история, provenance, проекции; [Data](DATA.md) | Нет универсального ORM/repository с произвольными запросами из модулей; нет cross-owner writes |
| Application | Явные use cases: принять вход, подтвердить идентичность, изменить членство, исправить матч, пересчитать период, прочитать профиль; команды/запросы и долговечные операции | Нет бизнес-решений в scheduler или HTTP handler; не использовать уведомление вместо фиксации обязательства |
| Integration | Общий pipeline допуска → получение → validate → normalize → identity → dedupe → canonical commit; adapters источников; delivery/reconciliation | Нет второго импорта «для админа», автоматического доверия роли Discord или универсальной двусторонней репликации |
| Security | Principal, server-side policy, sessions/revocation, аудит, data classification, audience, secrets/recovery | Техническое владение инфраструктурой не превращается в разрешение читать все C2-обращения через приложение |
| Presentation | API DTO, web shell, дизайн-компоненты, RU/UA/EN, общие состояния и контекстные команды | UI не источник полномочий; нет product data в static build; не вводить отдельную CMS/админ-систему |
| Operations | Наблюдаемость, ресурсные бюджеты, scheduler/executor, backups, restore gate, одобряемые релизы и runbooks | Не использовать AI, Actions schedule, `waitUntil` или домашний ПК как гарантированный runtime |

Минимальный shared kernel: opaque IDs, контракт времени/точности дат, типизированные ошибки, event envelope, port clocks/IDs, module registry. Он не владеет матчами или членством. DDD применяется к языку, инвариантам и владельцам, без отдельного «enterprise domain framework». CQRS ограничен разделением методов команд/запросов и производными таблицами в той же БД; event sourcing канонического состояния не вводится.

## Контракты заменяемых компонентов

Имена операций — логические спецификации будущих портов, не созданный TypeScript API. До реализации они конкретизируются в 02.4; численные бюджеты определяются после 02.1.3/02.1.4.

| Порт | Минимальный вход → выход | Обязательная семантика и проверка замены |
|---|---|---|
| OwnerQuery | actor context, ID/filter, bounded page/cursor → разрешённый DTO, version/freshness | Нельзя вернуть чужие защищённые поля; детерминированный порядок с ID tie-breaker; profile не читает весь архив |
| OwnerCommit | command ID, expected revisions, permitted change → committed version или conflict/rejected/unavailable/unknown | Изменение, audit, idempotency result и outbox атомарны в одной БД; одинаковый ключ/разный digest — конфликт. Timeout требует сверки результата |
| Snapshot reader | список owner IDs/revisions → immutable calculation inputs | Указывает версии/границы snapshot; смешанные поколения не считаются согласованным результатом |
| OperationStore | schedule/claim/checkpoint/confirm → lease token, next step, result | CAS, ограниченная аренда, fencing, receipts; повторный claim не даёт права повторить неизвестный внешний эффект |
| Scheduler | текущее UTC-время → wake-up исполнительного цикла | Пропуск/дубль wake-up безопасен: due tasks и курсоры в БД; scheduler не хранит единственную копию задания |
| MatchSource | approved source descriptor, cursor, bounded budget → raw envelope + next cursor + published time/unknown | Источник не пишет в Match; parser version и digest; сохранение cursor лишь после durable disposition всей партии |
| ExternalEffect | operation ID, current policy, target version, minimal payload → confirmed/retryable/permanent/unknown | Уважает rate limits; неизвестное не «успех»; reconcile фактического состояния. Идемпотентность провайдера не предполагается |
| ObjectStore | opaque key, bytes/digest/class/rights/retention, format/encoding version → verified reference; get/delete/list manifest | Покрывает допустимый Raw Archive и разрешённые объекты без выбора физического хранилища; проверка checksum, policy/ограничения, bounded decode, перенос/restore и подтверждение удаления; нет provider URL в доменной идентичности |
| IdentityProvider | challenge/nonce, validated provider response → verified external subject | Steam подтверждает аккаунт, не членство. Не принимать browser-supplied SteamID без проверки |
| Clock / IdGenerator | UTC instant / новый opaque ID | Подмена в синтетических тестах; SteamID64 и внешние 64-bit ID передаются строкой без потери точности |
| Secrets / RuntimeConfig | logical name/version → runtime secret/config | Секреты не возвращаются домену/DTO; конфигурация валидируется, несекретные ссылки экспортируемы; rotation отдельно |
| Backup / Restore | cutoff + manifest → verified bundle / reconciliation report | Согласованность БД/объектов/версий, checksums, актуальные critical records и закрытый доступ до сверки |
| Telemetry / Alert | redacted operation status/resource counters → observation/delivery status | Отказ метрик не меняет бизнес-успех; независимость alert от отказавшей квоты требует доказательства |

OwnerCommit — доменная команда конкретного владельца с конечным набором операций, а не callback с произвольными SQL. При D1 может понадобиться заранее собранный атомарный batch с условными записями; при PostgreSQL — транзакция и row locking/CAS. Если адаптер не обеспечивает precondition и atomicity, он не совместим с портом: нельзя эмулировать атомарность несколькими HTTP-запросами. Тесты конкуренции и неопределённого commit обязательны после выбора.

## Команды, события и исполнение

Команда содержит `command_id`, actor, target, expected revision, correlation ID, schema version и digest разрешённого payload; actor выводится из проверенной сессии/подписанного service context. Результаты: rejected (без эффекта), conflict (без эффекта), committed (есть canonical effect), unavailable или unknown (требуется lookup по command ID). Повторный lookup/ответ тоже проверяет права.

Event envelope: `event_id`, type, schema version, producer, aggregate ID/revision, occurred_at, correlation/causation IDs, audience/classification и минимальный payload/reference. Допускаются дубли и перестановка, не обещается exactly-once доставка. Consumers имеют стабильный handler ID; receipt уникален по event ID/handler ID. Consumer state и receipt фиксируются одной локальной транзакцией. Очерёдность там, где нужна, проверяется revision, а не временем доставки. Ранний сигнал не заменяет проверяемую актуальность доступа.

Долговечные операции: pending → leased → confirmed; при ошибке retry_at, blocked или unknown/reconciling. Состояние обязательства хранится отдельно от попыток; exhausted retries не удаляет обязательство. Шаг ограничен временем/строками/байтами, имеет checkpoint, lease expiry и fencing token; умерший процесс не владеет задачей навсегда. Старый исполнитель не может commit по истёкшей аренде. Для внешнего API fencing на стороне MAD не отменяет уже ушедшую команду: нужна сверка после таймаута и изменения членства. По умолчанию не добавлять брокер: durable ledger/outbox в канонической БД, scheduler только будит executor. Число попыток, backoff+jitter, приоритеты, лимит drain и время аренды — измеряемая конфигурация адаптера, ограниченная ресурсами; обязательства не теряются по TTL.

Синхронный owner query подходит для чтения небольших актуальных данных. Долговечное событие необходимо при пересчёте после commit, уведомлении, публикации и обязательном внешнем отзыве. Обычные вызовы чистых функций внутри модуля не превращаются в события.

## Безопасность и Presentation

Сессии — server-side записи с хешем непредсказуемого токена, сроком ≤90 дней, revoke/expiry и ссылкой на access revision. Secure/HttpOnly/SameSite cookie, защита CSRF для изменяющих запросов, проверка origin, rate limiting, защита от XSS и safe external links задаются HTTP adapter. Состояние доступа проверяется по актуальной канонике при каждом защищённом запросе/эффекте; положительный долгий кеш и self-contained JWT без актуального отзыва не удовлетворяют AUTH-03. Нет БД/достоверной политики — deny. Отзыв увеличивает access revision атомарно с прекращением членства/полномочия; уже начатые чувствительные операции проверяются снова перед commit. Ранее законно принятые обязательства остаются обязательствами Core.

Альтернативный вход — индивидуальная проверенная связь и отзываемый credential по AUTH-02, без публичной регистрации. Для критических команд требуется дополнительное подтверждение, привязанное к действию/версии и короткому сроку, без отмены организационных процедур. Метод credential/step-up должен пройти security contract review 02.4.3; MFA инфраструктуры из Operations обязателен независимо от способа входа в продукт.

API versioned; breaking change только явно, с матрицей совместимости. DTO включают подтверждённое значение или явное unknown с причиной/точностью, полноту, canonical revision, rules version и projection watermark. Ошибки имеют стабильный код, correlation ID, retry hint без секретов и закрытых деталей. Запись коррекции подтверждена отдельно от её пересчёта. Internal responses не кешируются публично; при revoke web очищает защищённое состояние, но защита обеспечивается сервером, а не очисткой браузера.

Web shell сохраняет семь разделов и вложенность PRODUCT §5; F11 — контроль исключений, обычные команды рядом с данными. Одна shared UI library, offline font/icons с лицензиями, RU/UA/EN каталоги сообщений и форматирования. Общие состояния: loading, empty только после успешного ответа, error, restricted без утечек, partial, unknown, stale, recalculating. Модель соответствует [UX-контрактам](../../MAD-02.5-UX-CONTRACTS.md), включая inline disclosure; отдельный маршрут карточки этим пакетом не утверждается. Токены/поверхности/Button/MAD Line не меняются. WCAG 2.2 AA, keyboard/focus/reduced motion и mobile требуют будущих проверок, а не декларации соответствия.

## Предлагаемая структура (не созданные каталоги реализации)

```text
apps/api/                       HTTP adapter + composition root (Workers candidate)
apps/web/                       approved shell/views, API client
apps/runtime-node/              future self-host composition root, only if selected
modules/community/              domain/, application/, ports/, public/
modules/access/                 same shape, access policy + sessions
modules/matches/                same shape, canonical records/corrections
modules/statistics/             same shape, formula policy/projections
modules/ingestion/              same shape, import receipts/cursors
modules/<approved-owner>/       remaining owners from MODULES, no empty scaffolds now
packages/contracts/             published DTO/events; OpenAPI remains root authority
packages/kernel/                minimal types, registry, clock/id/event ports
packages/ui/                    single accepted tokens/components/assets/locales
packages/infra-cloudflare/      runtime/D1 adapters when approved
packages/infra-libsql/          only if selected
packages/infra-postgres/        only if selected
packages/infra-local/           selected self-host files/runtime adapters
migrations/                    existing immutable global sequence + ownership manifest
  <future numbered SQL>        selected engine; ledger checksums preserved
  engines/<engine>/            only on actual second-engine support, own ledger lineage
specs/<owner>/                  approved contracts/fixtures after existing gates
ops/                           future runbooks/config templates, never secret values
```

Не дублировать `openapi.yaml` вторым источником схем. Текущие alpha/beta и receipt migration — доказательства прототипа, не продуктовый baseline: не переименовывать их в F-модули. Физически разносить migrations только после согласования с существующим checker; старые пути/ledger неизменяемы. Межмодульные импорты только через contracts и public owner ports; адаптеры собираются наверху. Новые границы должны получить существующие CI checks для alias/bare/dynamic/relative imports, cycles и ownership при реализации. Этот документационный PR не добавляет программных границ и не меняет checker.

## Разрешённые направления Integration Core

Источник и публикация разделены: inbound material не даёт право переслать его во все каналы. Registry содержит только IF-01–IF-14 с отдельными approved source/target scopes и аудиториями, не универсальный sync connector. Анонсы/мероприятия Core↔Discord; ростер/организационные роли только Core→Discord; presence только Discord→current snapshot; формы только разрешённый Discord→уполномоченные получатели Core. Telegram→Core только согласованные публикации/хайлайты/материалы; исходящие Telegram-потоки только по применимым IF, membership по IF-13 и notice об уходе по IF-14 после подтверждения отзыва. Telegram не источник форм/системных ролей. C2–C4 не отправляются в общие ленты; неизвестная аудитория блокирует публикацию, Junior закрытый Telegram не получает по DP-08.

External mapping имеет platform/scope/object ID, canonical object ID, accepted external revision/digest, canonical revision и последнюю outbound operation ID. Вход с тем же mapping/revision/digest — повтор; same key/different content — conflict. Собственное echo сверяется с сохранённым outbound mapping/digest и не порождает новое canonical change/event. Метки origin/causation полезны для трассировки, но не считаются доверенными только из входного payload. Конкурентные edits проверяют expected canonical/external revision; нельзя разрешать конфликт «последний timestamp побеждает». Внешние delete/edit применяются только как подтверждённые допустимые команды owner с аудитом/правами; при сомнении quarantine.

Каждый внешний эффект связан с canonical decision и действующей target version. Перед отправкой проверяются текущие membership, scope, audience и ограничения обработки; service principal исполняет ранее законно принятое обязательство, а не использует старую сессию инициатора. Для membership сериализовать эффекты по person/platform и периоду, после unknown/late completion сверять фактическое состояние против нового desired state. Устаревшая команда revoke из прежнего периода не должна незаметно лишить доступа вновь вступившего; старая grant не должна вернуть права исключённому. Не обещать внешнюю атомарность; неопределённость обнаруживается и передаётся уполномоченному администратору по CR-04.
