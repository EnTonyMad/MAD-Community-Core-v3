# Walking Skeleton и будущая параллельная разработка

[Пакет](README.md) · Единственные WBS/зависимости — [ROADMAP](../../../ROADMAP.md). План ниже уточняет поставку в существующих узлах, не запускает их. Микроэтапы не новые ID.

## Минимальный сквозной состав

Контролируемые synthetic adapters S1/S2 → Ingestion receipt → structural/semantic validation → нормализованный observation → confirmed identity/historical membership → dedupe/evidence → Matches commit → Statistics generation → authorized API → матч/профиль в UI. Исправление 18→17 и пересчёт, отказ, повтор, отзыв сессии и безопасное восстановление входят в минимальный состав, а не откладываются до production.

Raw Archive / Canonical Database / Derived Data остаются логическими категориями; synthetic оригинал и manifest проходят проверку checksum, versioned replay без дублей, запрет admission без прав/бюджета и suppression после удаления. Это уточнение доказательств прежних V-02/V-03/V-05–V-08, не изменение их критериев и не новый benchmark. Нужны owners Community/Access, Ingestion, Matches, Statistics; HTTP/web adapters, выбранный persistence adapter, durable ledger/outbox/receipts, bounded executor, clock/IDs и synthetic test principal. Нет реальных Steam/Discord/Telegram, production credentials или legacy imports. Тестовый principal позволяет проверить policy, но не доказывает Steam login/security production. Минимальный UI использует согласованное представление матча/профиля и correction внутри контекста; не создаёт отдельной админ-системы. Текущий dispatcher in-memory недостаточен для приёмки долговечности.

```mermaid
sequenceDiagram
  participant S as Synthetic source
  participant I as Ingestion
  participant C as Community / Access ports
  participant M as Matches
  participant D as Canonical DB
  participant X as Durable executor
  participant P as Statistics
  participant A as Authorized API
  participant U as Player UI
  S->>I: Source envelope + stable key + digest
  I->>D: T1 receipt + processing intent
  I->>C: Verified links / historical membership
  I->>M: Validated candidate + evidence + versions
  M->>D: T2 match revision + dedupe + audit + outbox
  D-->>I: Committed / duplicate / quarantine
  X->>D: Claim due event, lease/fencing
  X->>P: Recompute affected scope
  P->>D: T5 contributions + generation + receipt
  U->>A: Match / profile query with session
  A->>C: Current membership / policy / revocation
  A->>D: Bounded owner queries
  A-->>U: Match revision + projection watermark / unknown
  U->>A: Authorized correction, command ID, expected revision
  A->>M: Policy + step-up proof + correction
  M->>D: T3 correction + audit + invalidation
  A-->>U: Saved, recompute pending
  X->>P: Rebuild once for new revision
```

Контракты между слоями и T1–T6 определены в [Core](CORE.md) и [Data](DATA.md). Нельзя сокращать срез до health endpoint или напрямую кормить UI fixture в обход ingestion/каноники. Synthetic source и test principal — заменяемые adapters, production use cases остаются теми же.

## Последовательность после выполнения зависимостей и разрешения

| Существующий WBS | Предлагаемый результат и порядок | Стык для параллельной работы |
|---|---|---|
| 02.1.3 → 02.1.4, с 02.1.5 | Получить существующий benchmark evidence; принять ADR среды/ограничений и разрешить фундаментальные feasibility blockers | Этот пакет не меняет harness, seed 21011, сценарии/лимиты/схему или методику. Его модель не требование переписать benchmark |
| 02.2 и 02.3 | Принять owner/commit/event/recovery contract, identity/history/Match model; доказуемый commit/CAS/ledger для выбранного engine | Backend — события/операции; Data Core — состояние/ownership; совместно только atomic commit/preconditions/restore |
| 02.4 + уже документально принятая 02.5 → 02.6 | OpenAPI/errors/events, finite correction fields и fixtures; resolve UX data/interaction dependencies; принять архитектурные контракты | Frontend/QA сверяют DTO и unknown/stale/correction states; gate не обойти mocks |
| 03.1.1–03.1.4 | Owned migrations Community/Match/operations/projections, adapter conformance, deterministic synthetic fixtures | Data Core один отвечает за миграционную последовательность, Backend не добавляет параллельные чужие таблицы |
| 03.2.1–03.2.3 | Чистые правила, ingestion pipeline на synthetic adapter, канонизация/исправление/статистика, authorized API на fake ports | Доменная часть параллельна persistence и 03.3 после 02.6; Collector консультирует normalized envelope, не запускает live collector |
| 03.3.1–03.3.2 | Согласованные представления на mock API, общий UI source и RU/UA/EN states | Можно параллельно 03.1/03.2, только по принятому contract revision |
| 03.2.4 → 03.3.3 → 03.3.4 | Интегрировать persistence/API, затем UI, затем mobile/keyboard/a11y | QA готовит независимый expected set по утверждённым fixtures, не копирует oracle из реализации |
| 03.4.1–03.4.3 → 03.5 | Сквозные V-01–V-08, integrity/security evidence, демонстрация и приёмка с точным SHA/CI | Ни один synthetic результат не объявляется FG-03/05/06/07 PASS |
| 04.1/04.2 → 04.3 | Изолированные разрешённые среды, backup/restore и операции второго администратора; runbook и release procedure | После 03.5, не создавать окружения в этом поручении |
| 05.1 → 05.2/05.3/05.4/05.6 → 05.5 | Детальные контракты и подключение остальных модулей | Сохраняются все внешние зависимости каждой строки ROADMAP, включая 03.5 и 04.3 для 05.1 |

## Минимальная техническая приёмка

Использовать полные [V-01–V-08](../../MAD-01.6-DOCUMENTARY-ACCEPTANCE.md), не заменяя их краткими названиями ниже. Таблица описывает необходимые артефакты к ним, а не новую редакцию критериев.

| Критерий | Что предъявить на точном release SHA |
|---|---|
| V-01 полный путь | Source input digest → receipt/normalization → match ID/revision 13:9/W → aggregate 18/12/4 → authorized API → UI profile; неизвестные не выдуманы |
| V-02 неизвестное/неподходящее | Баланс входов I-02–I-05, I-07–I-08 по accepted/incomplete/ineligible/quarantine, preserved known facts и отсутствие ложной статистики |
| V-03 повтор и два источника | До/после exact canonical/source association множеств и агрегатов; один match ID, два разрешённых synthetic свидетельства, без повторного эффекта |
| V-04 доступ | UI и прямой API: guest/Candidate/VISA только визитка; сессия после revoke не получает данные; внешняя роль не повышает права; denial без побочной записи |
| V-05 correction | Authorized 18→17 с step-up/version/evidence/audit, одна invalidation и итоговый вклад 17; forbidden command без изменений; pending и completed recalculation различимы |
| V-06 отказ | Outage и schema mismatch не стирают архив/unknown interval; recovery/retry без дублей, cursor и freshness честны |
| V-07 restore | Снимок старше revoke/delete/обязательства, сохранённый независимый critical trace и high-water evidence; доступ закрыт до сверки, права/удалённое не возвращены, обязательство не потеряно. Нет evidence — отказ приёмки |
| V-08 пределы | Воспроизводимые команды, версии input/schema/rules/adapters, ожидаемые/фактические hashes и permission vector, CI/ограничения. Нет заявлений о live latency, $0, готовности интеграций или автономности |

Дополнительно необходимые инженерные условия этих сценариев: atomicity/idempotency при timeout и конкурентных командах, потеря процесса до/после commit и истечение lease, per-handler failure isolation; новая/предыдущая migration path/checksum; bounded profile/archive queries; RU/UA/EN, desktop/mobile/keyboard/reduced motion и стандартизированные unknown/stale. Полная WCAG/физические устройства и визуальные сравнения проводятся по прежним WBS. Отчёт отмечает фактическое покрытие, не выдаёт тестовый principal за production authentication.

FG-04 (≥1000 операций/≥20 прерываний), FG-05 (≥3 restore, RTO/RPO), FG-06 (7 суток, двойная нагрузка, ≥30% запас), FG-07 (30 дней) остаются отдельными утверждёнными проверками; не запускать их здесь и не подменять локальным npm test. FG-01/02/03 также остаются открытыми.

## Критический путь и распределение ролей

Логический путь без оценок длительности: **02.1.3 + разрешение блокеров 02.1.5 → 02.1.4/02.1 → max(02.2, 02.3) → 02.4 → 02.6 при выполненной 02.5 → max(03.1, доменная 03.2, mock 03.3) → 03.2.4 → 03.3.3/03.3.4 → 03.4 → 03.5**. Это dependency path, не рассчитанный календарный CPM. Реальные длительности/ресурсы не известны; ROADMAP dependencies не изменены. Параллельная подготовка данного skeleton разрешена отдельно и не делает blocked узлы ready.

| Класс работ | Backend | Data Core | Frontend | Collector | Discord | QA & DevOps |
|---|---|---|---|---|---|---|
| Независимые от выбора engine: документальная подготовка | Error/event envelopes, use-case boundaries | Словарь фактов, логические invariants, export manifest | Разбор принятых UX states/локализации, без нового дизайна | Паспорт допуска источника, synthetic edge cases | Матрица IF directions/scopes и unknown outcomes | Матрица V/evidence, runbook/permission vector |
| Условно независимые после стабильного contract и нужного gate | Domain/commands на fake ports | Adapter и migrations | Mock UI и shared components | Synthetic adapter по одному normalized contract | Mock delivery/reconciliation на том же operation contract | Independent expected sets, negative/crash cases |
| Заблокированы архитектурной приёмкой | Production API и auth mechanisms | Production schema/ownership | Реальные API и correction flow | Канонический live pipeline | Sync/revocation implementation | Интеграционная приёмка фундамента |
| Заблокированы выбором/доказательствами инфраструктуры | Runtime adapter/limits | SQL/CAS/backup implementation | Hosting/private-cache policy | Частота и batch budget | Gateway runtime/free availability | Staging, resource/restore trials |
| Требуют решения/допуска владельца | Scope/credentials/critical recovery | Legal/retention exceptions и data access | Новые interaction/visual exceptions, если понадобятся | Разрешённые источники/архивные права | Каналы/permissions, DP-08 при расширении | Назначенные операторы/активы, ресурсы и deployment |

Для сокращения календарного времени: контрактный milestone один на стык, fixtures с версией один общий набор; Data Core владеет physical migrations, Backend — application/HTTP, Frontend — представлением, Collector — source normalization, Discord — platform adapter, QA — независимыми проверками/эксплуатацией. Пересекающиеся файлы изменяются одним ответственным; изменения контрактов сначала согласуются producer/consumer в том же PR. Не вести отдельный scheduler/team tracker, новые Issues или проценты. Начало каждой будущей работы только в существующей процедуре ROADMAP.

## Необходимые решения и риски, без повторного согласования принятых правил

| Вопрос | Кто и когда | Влияние / безопасное решение до ответа |
|---|---|---|
| Benchmark evidence + актуальный stack ADR | 02.1.4, владелец на основании Data/QA | Не выбирать СУБД; принять только engine-neutral skeleton. Итог benchmark не устранит legal/source blockers |
| Два пригодных разрешённых источника и архивные права, покрытие/свежесть | Владелец/поставщики/Collector, 02.1.5 до допуска live | Нет live ingestion; Leetify с текущим запретом архива не подходит без отдельного разрешения. Synthetic путь доступен только после нужных gates |
| Независимая critical recovery protection и backup, равное управление поставщиками, $0 | Владелец + Backend/Data/QA, до 02.6/04.3 по границам приёмки | Самая значимая невыбранная инфраструктурная возможность. Если бюджет/права/полнота не доказаны — не принимать фундамент как эксплуатационно готовый |
| Характеристики/обслуживание собственного сервера, DNS/domain и экономика | Владелец при планировании фактического Profile B | B остаётся переносимым контрактом; облачный выбор не основывать на вымышленных ресурсах |
| Правовые основания/ответственные/уведомления, права Radio/Media, постоянный бесплатный Server | Владелец с профильной проверкой, 02.1.5 и до реальной обработки/05.1 | Не собирать данные и не разрешать integrations; F14/F16/F18 не исключаются, техническая возможность не заменяет разрешение |
| Конкретные каналы/forms/scopes и передача bot ownership | Владелец и platform admins, до 05.3–05.6 | Только IF Revision 2; no privilege escalation, unknown audience blocks publication |
| Будущий Junior Telegram | Только если владелец хочет расширить допуск | Ответ сейчас не нужен для каркаса: DP-08 уже даёт безопасное поведение «не предоставлять» |
| Допуск конкретных материалов в Raw Archive | Решение владельца о долговременности принято; перед фактическим admission подтверждают права/законную цель и достаточный бюджет ответственные за источник и данные | Действует уточнённый DP-03: разрешённые матчевые оригиналы долговременно, прочие raw 30 дней. Нет подтверждения — нет долговременного admission, ограничения повторной обработки явны; DP-06/07 и source blockers сохраняются |
| Детали методик Chemistry/Wrapped, Lobby lifecycle, Charter source, Assembly scope | Владельцы соответствующих 05.1.1–05.1.9; фундаментальные последствия до 02.6 | Общие версии/provenance/privacy порты определены; численные алгоритмы и новые поля не изобретать. Не переносить способный изменить фундамент вопрос в этап 05 |

Не требуется заново выбирать AB-01–AB-16, 22 модуля, навигацию, retention, организационные права или автономные критерии. Реализуемость всего продукта остаётся BLOCKED по принятой 02.1.5; определённость архитектурных контрактов не означает снятия блокеров.
