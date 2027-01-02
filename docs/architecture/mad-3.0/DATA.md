# Data Core: логический фундамент

[Пакет](README.md) · Нормативная политика — [DATA_MODEL](../../../DATA_MODEL.md). Ниже логические сущности/связи, не SQL, миграции или выбранная СУБД. Владение из [Modules](MODULES.md).

## Три логические категории данных

| Категория | Назначение и владелец | Жизненный цикл |
|---|---|---|
| Raw Archive | Ingestion владеет разрешёнными исходными матчевыми материалами и manifest/provenance/processing history; Matches ссылается на доказательства | По уточнённому DP-03 долговременно только при сохранении законной цели, подтверждённых правах и достаточном бюджете; ограниченный доступ, пересмотр оснований и DP-06/07 |
| Canonical Database | Достоверные нормализованные матчи, identity/membership history и исправления у прежних owners | Каноническая истина; оригинал сам по себе не перезаписывает подтверждённое решение |
| Derived Data | Перестраиваемые Statistics/прочие проекции у прежних owners | Воспроизводятся из разрешённой каноники и версий методик; не заменяют оригиналы или канонику |

Это логические категории одного Core, не три обязательных физических хранилища, СУБД или сервиса. Сохраняется предпочтение одной основной БД; место байтов архива определяется позже через существующий storage port без выбора поставщика/движка. Повторная обработка Raw Archive обновляет Canonical Database через прежние validation/dedupe/correction contracts, затем перестраивает Derived Data. Резервные копии каждой категории подчиняются прежнему 30-дневному окну; долговременный primary-архив не меняет срок backup.

## Идентичность и отношения

Канонические ID непрозрачны, неизменяемы и генерируются MAD; внешний ID никогда не primary key человека/матча. Для обмена — строки с kind/version; числовые SteamID64 не преобразуются в JS number. Время хранится как UTC instant; историческая дата — отдельно значение/интервал, precision и evidence. Неизвестное не заменяется текущим временем. Интервалы членства задаются полуоткрытыми границами там, где даты точны; пересечение с неточным интервалом возвращает known/unknown, не угадывает членство.

```mermaid
erDiagram
  Person ||--o{ ExternalIdentity : confirmed_links
  Person ||--o{ NickPeriod : history
  Person ||--o{ MembershipPeriod : periods
  Person ||--o{ RoleAssignment : organizational
  Person ||--o{ TechnicalGrant : technical
  Person ||--o{ Session : sessions
  Source ||--o{ IngestionReceipt : supplies
  IngestionReceipt ||--o{ Observation : normalizes
  Observation }o--o| CanonicalMatch : evidence_link
  CanonicalMatch ||--|{ MatchRevision : revisions
  MatchRevision ||--o{ MapRecord : maps
  MapRecord ||--o{ TeamParticipation : sides
  TeamParticipation ||--o{ PlayerParticipation : lineup
  Person o|--o{ PlayerParticipation : confirmed_person
  MatchRevision ||--o{ Correction : changes
  Observation ||--o{ MatchEvidence : supports
  CanonicalMatch ||--o{ MatchEvidence : correspondence
  MatchRevision ||--o{ Contribution : inputs
  Contribution }o--|| ProjectionGeneration : builds
  CanonicalMatch ||--o{ OutboxEvent : changes
  OutboxEvent ||--o{ HandlerReceipt : delivery
  Operation ||--o{ Attempt : execution
```

ER-линии показывают логическую связь через ID и owner-контракт; они не предписывают cross-module FK. Строки неизвестного участника не создают автоматически Person. Состав содержит необходимые сведения всех сторон конкретного MAD-матча; самостоятельный сбор личной истории вне членства запрещён ID-11.

| Группа и owner | Минимальная семантика | Инварианты / physical model requirements |
|---|---|---|
| Community | Person; confirmed external link с provider/subject и validity/evidence; nickname periods; membership periods; role assignment с основанием | Один человек и подтверждённая связь не дублируются по нику. Историческая эксклюзивность внешнего аккаунта проверяется на пересекающихся периодах; спорная передача в quarantine. Повторное вступление — новый период прежнего Person; исправление не стирает историю |
| Access | TechnicalGrant; Session; credential ref; access revision | Организационные роли не копируются как собственная истина Access. Session ≤90 дней, текущая policy+revision обязательны; привилегии от внешних ролей не выдаются |
| Ingestion | Source authorization descriptor; Raw Archive manifest/reference; receipt; format/parser/normalization versions и processing runs; cursor; observation; quarantine | Unique source+source record ID+source version/digest. Тот же key, другой digest — новая спорная версия, не silent overwrite. Source cursor отдельно от projection watermark |
| Matches | CanonicalMatch; MatchRevision; maps, team sides, player participations, verified fact status; source associations; evidence/correction | Один реальный матч — одна каноника. Match ID не fingerprint; series/map distinction явна. Unknown vs partial vs ineligible различны. Unique accepted source association; спор не лишает уже подтверждённой части |
| Statistics | Method version; eligible contribution keyed match revision/person/metric; ProjectionGeneration; aggregates | Полный deterministic rebuild из разрешённых фактов; известные числитель/знаменатель, coverage и rounding отдельно. Unknown не добавляет нулевой вклад; старое поколение не выдаётся за новое |
| Каждый content owner | Approved revisions, audience/class, author/source/rights ref; Media object manifest | Один owner; разрешённая публикация не делает все исходные поля C0. Срок/основание каждого типа до реальной обработки |
| Automation/Operations | Configuration version, Operation/Attempt, outbox/receipt, audit, backup/release manifest | Уникальные command/event/handler keys, CAS version, lease/fencing; critical obligation не удаляется как технический лог через 30 дней |
| Privacy / Security shared capability с явным owner Access | Restriction/deletion record, minimal suppression token, critical recovery record | Не хранить удалённый payload в audit/recovery. Suppression tokens тоже могут быть ПД; обоснование, keyed digest/rotation и минимальный срок отдельно проверяются юридически |

FK/unique/check constraints обязательны внутри owner там, где поддерживаются. Между owners — opaque ID, проверка через порт и тесты согласованности; запрет cross-owner writes сохраняется. Для security-critical решений одного предварительного чтения недостаточно: mutation проверяет ожидаемую access/community revision атомарно с записью через согласованный transaction coordinator. Owners предоставляют закрытый перечень transaction participants, orchestration не получает произвольный SQL или чужой репозиторий. Общая БД позволяет это без распределённой транзакции. При отсутствии такой проверки в конкретном адаптере команда отклоняется до изменения состояния.

## Канонизация и доказательства

1. Admission: есть descriptor разрешённого источника и конкретной операции, версия условий и аудитория; иначе reject соответствующей операции без сбора сверх допуска. Применяется уточнение [DP-05](../../../DATA_MODEL.md#dp-05--границы-источников-и-приватность): независимо допустимая конечная офлайн-нормализация законно полученного собственного материала не требует допуска к долговременному архиву; эксплуатационный допуск, scoped grant и транзакционные проверки сохраняются. Raw envelope фиксирует source ID, record ID, digest, received_at, published_at или явный unknown, content type/format/schema/parser versions, основание/ограничения хранения и правило retention/review. Для Raw Archive действует отдельный допуск по правам и бюджету; 30-дневный срок успешной обработки относится к прочим исходным данным импорта.
2. Structural/semantic validation → immutable нормализованное наблюдение. Сохранить необходимые первичные факты, точность дат, подтверждённость и пропуски, сведения о происхождении каждого спорного поля. Некорректное/неоднозначное получает причину и quarantine; размер ограничен. Неполный допустимый матч не равен ошибке парсинга.
3. Resolve identity и membership на время игры через Community. Проверить два подтверждённых участника MAD в одной команде; неопределённое не объявляется установленным. Проверить формат CS2 5×5, капитуляцию и статистическую пригодность отдельно от факта сохранения исторического матча.
4. Exact accepted source association даёт тот же match ID. Для другого источника использовать подтверждённое соответствие общему upstream match ID с известной семантикой либо доказанную комбинацию времени/карты/сторон/подтверждённых игровых ID/исхода. Эвристический fingerprint — индекс кандидатов для review, не доказательство объединения. Порог fuzzy matching не придумывается; случай без доказательства остаётся в карантине до решения администратора. Это допускает временный backlog, но не ложную склейку.
5. MatchEvidence хранит обе source refs/digests, версию правила, проверенные признаки соответствия, решение/actor и revision. Два независимых пригодных источника — системный критерий FG-03; **не** обязательные два свидетельства на каждый матч. Источник не получает приоритет только потому, что он новее.
6. Подтверждённая коррекция сохраняет прежнюю разрешённую версию, основание и delta; автоматический импорт не отменяет correction. Слияние/разделение ошибочной каноники — явная audited команда с alias/tombstone и invalidation всех производных ссылок, не смена ID молча.

## Транзакционные границы

| Граница | Что атомарно сохраняется | Что выполняется после commit |
|---|---|---|
| T1: приём партии/входа | Ingestion receipt + input reference/status + durable processing intent; cursor сдвигается только через непрерывный диапазон durable dispositions | Нормализация bounded steps; file upload может предшествовать commit с orphan cleanup. Нет DB+object-store атомарности: не ссылаться на непроверенный объект |
| T2: канонизация | Command result/idempotency + проверка expected revisions/уникальности + match revision/association/evidence + audit + outbox; receipt об принятом решении связан с результатом | Расчёт Statistics и доставка отдельных handler-ов. Source-specific duplicate не создаёт MatchChanged при отсутствии канонического изменения |
| T3: correction | Полномочие и step-up precondition, новая revision/коррекция, audit, invalidation intent/outbox и результат command | Recompute; API сразу показывает новую канонику, projection отдельно stale/recalculating |
| T4: membership/grant revoke | Законное решение Community/Access, новая revision, закрытие периода/полномочия, немедленная недействительность затронутых сессий, audit и обязательства внешнего отзыва | Подтверждение безопасной recovery-записи и внешнее исполнение; отсутствие внешнего ответа не отменяет локальный отзыв |
| T5: consumer/rebuild chunk | Input revisions, contributions/checkpoint и handler receipt или generation progress | Следующий chunk; при новом input revision текущий job перезапускает затронутый scope; stale job не затирает новое поколение |
| T6: внешняя попытка | До сети: durable intent + attempt identity/lease/current target version. После сети: confirmed outcome либо unknown отдельно | Reconcile/повтор по допустимой политике; нет общей транзакции MAD+Discord+Telegram |

Падение до commit — нет подтверждённого результата; после commit до ответа — lookup/retry по прежнему command ID. Receipt/checksum не заменяет запись намерения. Для идемпотентности локального эффекта unique+atomic CAS обязательны. После удаления технических receipts нельзя допустить повторного канонического учёта: остаются разрешённые canonical source associations/semantic keys и suppression policy; окно replay не длиннее доказуемого периода защиты. Очистка квитанций требует контрактного решения, не произвольного TTL.

## История и полный пересчёт

Нормализованное наблюдение — минимальная достаточная, но не просто итоговая сумма: значения, confirmed/unknown, карта/команды/состав, временная точность, identity links и membership evidence/revisions, provenance, eligibility/правило, коррекции. Точный обязательный набор определяется выбранными утверждёнными метриками; Raw Archive сохраняет допустимые оригиналы для исправления парсинга и повторной нормализации. Методика не может требовать отсутствующее/неразрешённое поле; новые метрики требуют утверждения, даже если оригинал содержит дополнительные сведения. Сохраняются версии расчётных правил/релизных артефактов и fixtures; audit 365 дней не используется как единственный источник многолетней match history. Долгосрочная correction history — доменные факты по законной цели, не переименование технических логов ради обхода retention.

Rebuild: выбрать input cutoff и версии membership/identity/method → immutable manifest разрешённых входов → чанками построить новое поколение contributions/aggregates → сверить counts, неизвестные, суммы до округления и canonical hashes → атомарно переключить published generation для согласованного scope. Конкурентные изменения после cutoff обрабатываются следующими delta jobs; до подтверждения watermark UI видит stale. Запрос профиля читает ограниченную проекцию, а не пересчитывает историю. Исправления идентичности/периодов/удаления инвалидируют все затронутые F03/05/06/21/22, не только цифры матча. «Полный пересчёт» после законного удаления строится из оставшегося разрешённого набора с явной coverage; удалённые данные не возвращаются.

Разрешённые исходные матчевые материалы Raw Archive хранятся долговременно по уточнённому DP-03 при сохранении законной цели, подтверждённых правах и достаточном бюджете. Прочие исходные данные импорта — 30 дней после успешной обработки. Unresolved conflicts пересматриваются, имеют ограниченный доступ; это не обход допуска к архиву. Необходимые сведения о происхождении и версиях обработки сохраняются долговременно при законном основании, не как технический лог с payload. Остальные сроки — исключительно DP-03; presence snapshot исключён из исторического экспорта и backup.

### Контракт Raw Archive

- **Допуск и минимизация.** До помещения в долговременный архив manifest фиксирует законную цель/основание, подтверждение прав хранения и повторной обработки, scope/ограничения источника, аудиторию и классификацию, подтверждённый бюджет и дату пересмотра. Само решение владельца не предоставляет права поставщика. Нет прав или бюджета — нет допуска к долговременному архиву; записываются безопасный reason/status, недоступные возможности и перечень затронутой истории без запрещённого payload. Временное хранение допустимо только по собственному законному основанию/сроку; без него материал не принимается. Не сохраняются лишние ПД, секреты и данные вне цели. Если оригинал содержит такие сведения, нужна допустимая минимизированная версия с явным статусом преобразования и границами воспроизводимости; она не выдаётся за точную копию полного оригинала.
- **Происхождение и целостность.** Manifest: opaque archive ID, source/record ID и версия, время получения, время публикации либо unknown, формат/schema version, размер и checksum algorithm/value (например, SHA-256), lawful basis/rights refs, ограничения/retention/review, связи canonical/evidence и processing versions. Проверка checksum при приёме, чтении для обработки, переносе и restore; периодическая проверка целостности ограниченными партиями. Несовпадение — изоляция повреждённой версии, явный статус и восстановление из проверенной копии, без тихой подмены. Digest доказывает совпадение байтов, а не правдивость источника.
- **Версии и повторная обработка.** Исходная принятая версия не перезаписывается новым ответом источника; новая допустимая версия получает свой digest/provenance. Processing run ссылается на archive ID/digest, версии формата, parser, normalizer, identity/membership и правил; сохраняются результат, связь с observation/canonical revision и причина изменения. Run key включает материал и версии обработки; повтор того же run не создаёт новый канонический эффект. Новый parser проходит validation и тот же pipeline T1–T3: source associations сохраняют match ID, конфликты в quarantine, подтверждённые correction не отменяются автоматически, затем controlled invalidation/rebuild Derived Data. Возврат к более старому parser не восстанавливает удалённое или отозванные права.
- **Контролируемое сжатие.** При необходимости только lossless encoding с зафиксированными codec/version, checksum/размером исходных разрешённых байтов и упакованного объекта; проверять round-trip. Лимиты распаковки по выходным байтам/времени защищают runtime. Удаление/замена представления допускается лишь после подтверждения целостности новой копии и recovery; ссылки manifest сохраняют логическую идентичность. Сжатие не отменяет retention/rights и не считается гарантированной экономией бюджета.
- **Доступ и удаление.** Сырой материал не публичный API и не часть browser bundle; доступ только через policy для уполномоченной обработки/диагностики, аудит без копии payload. Проверять ограничения и актуальные deletion/restriction records перед каждым replay/export. DP-06 удаляет/обезличивает затронутые версии, допустимые копии и производные представления, не оставляя удалённый payload в history/audit. Минимальные законные suppression records предотвращают повторное появление через новый parser, повторный сбор, перенос или backup. DP-07 закрывает доступ до сверки этих решений после restore. Долговременность не означает бессрочное хранение ПД или чужих материалов без прав.
- **Перенос и восстановление.** В bundle входят необходимые разрешённые материалы и manifest с версиями/правами/checksums, processing history и suppression/restriction records. Восстанавливаются разрешённый Raw Archive и каноника, затем производные данные; отсутствие необходимого оригинала явно ограничивает reparse и не маскируется успешным restore. Детали переноса/backup и ресурсного бюджета — [Operations](OPERATIONS.md); поставщик и физическое размещение не выбраны.

## Физическая модель и миграции

Предпочтительна одна primary реляционная БД. Индексы под owner queries: source association lookup, person/time history, match ordering/filter и participation lookup, due operations/leases, generation/scope keys. Всегда bounded pagination с уникальным tie-breaker; ограничить fan-out/пакеты. Индексы повышают write/storage cost — принять после измерений, не объявлять их бесплатными. Общие счётчики/полный COUNT не вычислять на каждую страницу без доказанного бюджета.

Переносимый смысл: явные timezone/precision, nullable unknown и status, строковые внешние ID, canonical сериализация, целочисленные счётчики и числитель/знаменатель дробей; engine-specific JSON/decimal/collation не определяют бизнес-семантику. Проверить integer bounds, boolean/null, сортировку Unicode/case, timestamps, constraints и locking. D1/SQLite, libSQL/Turso и PostgreSQL/Neon не обещают общий SQL dialect или одинаковую изоляцию. Смена движка требует отдельных физических migrations и adapter conformance, а не замены connection string.

Неизменяемые последовательные migrations с владельцем и checksum ledger сохраняются. Глобальный coordinator упорядочивает версии всех owners; миграция не передаёт ownership скрыто. Expand → совместимый код → backfill bounded/checkpoint → verify → contract только отдельным релизом. Тестировать empty и предшествующую версию на синтетике. DDL вне runtime/CI production; destructive down migration не штатный rollback. При смене движка native migration ledger хранится как source evidence, в target создаётся собственная lineage/ledger; чужой SQL не объявляется применённым.

## Безопасная подготовка исторических данных MAD 2.2

Можно подготовить параллельно выбору инфраструктуры **документально**, без обращения к старому коду/БД: словарь целевых фактов и required/optional/unknown, форму паспорта источника/прав, evidence identity и точности дат, правила допуска/конфликтов, категории reject/quarantine, баланс множеств, синтетические примеры I-01–I-10 и формат отчёта dry-run. Это не импорт и не запуск заблокированного пакета.

После отдельного разрешения данных: уполномоченный data custodian предоставляет разрешённый export в закрытой изолированной среде → mapping в новую логическую модель → validate/normalize → identity review/dedupe → отчёт с точными множествами и provenance → dry-run/repeat/restore → отдельный cutover. Не переносить старую схему/код; названия legacy-таблиц не определяют v3. Неизвестные членство/время/результат остаются неизвестными. Не складывать raw imports, персональные mapping или suppression keys в GitHub. Сейчас ни export, ни фактическая инвентаризация private данных, ни importer не создаются.
