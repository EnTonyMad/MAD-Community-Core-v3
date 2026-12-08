# Эксплуатация, переносимость и преемственность

[Пакет](README.md) · [Порты](CORE.md) · Источники ограничений: [Infrastructure Limits](../../MAD-02.1.2-INFRASTRUCTURE-LIMITS.md), [Feasibility](../../MAD-02.1.5-FEASIBILITY.md), [stress review](../../MAD-00.6-ARCHITECTURE-STRESS-TEST.md). Ни один профиль не развёрнут и не признан выполнимым за $0.

## Profile A — Cloud, до выбора ADR 02.1.4

```mermaid
flowchart TB
  U[Browser] --> W[Workers: HTTP adapter + Core composition]
  T[Scheduled wake-up] --> W
  W --> D1[(Candidate D1)]
  W --> TU[(Candidate Turso)]
  W --> NE[(Candidate Neon)]
  W --> O[Object adapter: provider не выбран]
  W --> E[Approved integrations]
  G[Optional gateway process: только если доказано FG-02] --> W
  B[Independent backup + critical recovery store: не выбраны] -. export / reconciliation .-> W
```

D1/Turso/Neon — **альтернативы**, в эксплуатации выбирается одна primary, не три копии для распределения квот. Статический UI может обслуживаться подходящим static host; закрытые данные никогда не входят в bundle/Pages. Gateway-процесс для постоянного Discord connection допустим только при доказанной необходимости/безопасности/$0: Workers cron/webhook не объявляются полноценной заменой Gateway. Он адаптер того же Core, не владелец членства и не новая диспетчерская система.

| Кандидат | Специфическая замена/риск | Что необходимо до принятия |
|---|---|---|
| Workers + D1 | Binding adapter, SQLite-specific statements; short CPU allowance, account-shared quotas. Превышение любой дневной rows quota блокирует и reads, и writes до UTC reset | Протокол 02.1.3: bounded atomic batches/CAS, real metering и ресурс на backlog/recovery. Reset может быть позже RTO 4 ч; ожидание не считается успешным restore |
| Workers + Turso | libSQL network/client, tokens, transaction/collation semantics и monthly rows/storage/sync stops | Проверка native counters, сетевого пути, атомарности и независимой копии; monthly stop не заменяется дневной оценкой |
| Workers + Neon | PostgreSQL adapter, network/connection lifecycle, CU/egress, scale-to-zero/cold start, типы и изоляция | Conformance и методически равный benchmark, CPU приложения отдельно от DB compute, restore/export egress в бюджете |

Ни vendor PITR (окна 7 дней / 1 день / до 6 ч в исследованном тарифе), ни один snapshot не заменяют ежедневные независимые копии с хранением 30 дней. Квоты динамичны: здесь не повторяются тарифные цифры как вечная гарантия. Cloud runtime, БД, Raw Archive/прочие файлы, backup, domain и integrations оцениваются суммарно, включая других потребителей аккаунта.

## Profile B — Self-hosted, без допущений о сервере

```mermaid
flowchart TB
  NET[Internet / community domain] --> PX[Reverse proxy: TLS, limits]
  PX --> WEB[Static UI + standard server HTTP adapter]
  WEB --> CORE[Same Core / same contracts]
  CLOCK[OS timer / bounded executor] --> CORE
  CORE --> DB[(Selected local DB adapter)]
  CORE --> FILE[(Local object files / compatible object service)]
  CORE --> EXT[Same approved integrations]
  GW[Gateway adapter if needed] --> CORE
  DB -. encrypted export .-> OFF[Independent off-server backup + critical records]
  FILE -. manifest/checksum .-> OFF
```

Стандартный поддерживаемый Node LTS — кандидат runtime для общего TypeScript Core; Hono/Web API adapter можно сохранить при подтверждённой совместимости. Контейнеры/Compose — вариант воспроизводимой упаковки малого числа процессов, без Kubernetes; system service с pinned release также допустим. Процесс executor может работать в том же приложении; отдельный процесс нужен только для длительного соединения/изоляции нагрузки. Один основной DB engine после выбора; локальный SQLite/libSQL или PostgreSQL оцениваются по выбранному cloud engine, конкурентности, durability и operational cost. Не запускать PostgreSQL лишь ради «портируемости», если выбранный сценарий этого не требует.

До выбора B подтвердить CPU/архитектуру, RAM, диск/IOPS/надёжность/fsync, объём и рост, OS support, сеть/TLS/DNS, публичную достижимость, электричество/UPS, права администратора, физическую безопасность, off-server backup, обслуживание и recovery второго лица. CS2 server требует отдельной проверки UDP, ресурсов и anti-DDoS и не предполагается на той же машине. Ни размеры сервера, ни производительность/стоимость этим документом не установлены.

Неизменны domain/use cases, owner/public contracts, идентичность, authorization policy, logical histories, eligibility/formula versions, UI и job state machine. Заменяются runtime composition, SQL mapping/driver/migrations, scheduler wake-up, файлы, secrets provider, TLS/proxy, telemetry и backup bindings. Интеграции сохраняют контракт, но callback URLs, egress/IP allowlists и секреты могут измениться.

## Полный перенос состояния и безопасный откат

Перенос — управляемый maintenance cutover с одним writer. Active-active, dual-write и CDC не вводятся без доказанной необходимости. Предварительная rehearsal на синтетике/разрешённой изолированной копии обязательна позднее; сейчас это план.

1. **Подготовить target.** Зафиксировать source release/engine/schema/migration lineage, API/event/rules versions, config schema, домен/TTL, redirects, integration callbacks/scopes и credential references. Проверить доступ обоих управляющих к target, off-server backup и ключам. Установить совместимый immutable release; target закрыт, schedules и исходящие эффекты выключены.
2. **Довести очереди до известного состояния.** Остановить admission команд/ingest, снять writer lease и запретить новые claims. Завершить либо классифицировать in-flight attempts как confirmed/unknown; зафиксировать operation high-water marks. Не помечать unknown завершённым. Входы во время паузы принимаются только в доказанно durable permitted buffer; иначе явный отказ и последующая допустимая сверка источника. Окно Telegram ≤24 ч может не покрыть весь downtime.
3. **Создать согласованный export bundle.** Release manifest; канонические факты и версии, histories, provenance/evidence, corrections, минимальные privacy restrictions/suppression records; operations/attempts/outbox/receipts, cursors/watermarks, config и аудит в пределах сроков; Raw Archive (необходимые разрешённые оригиналы, format/parser/processing versions, provenance) и прочие object manifests с правами/retention, encoding и checksums. Упакованные материалы проверяются и по восстановленным разрешённым байтам. Перенести разрешённые backups с исходными сроками, не продлевать их отсчёт. Sessions/grants переносятся с актуальностью, но cookie/token secrets допускают принудительный re-login; это безопасный отзыв, не восстановление прав. Presence старого окружения не переносить как текущую активность.
4. **Секреты и интеграции.** Значения C4 передать отдельным зашифрованным путём, не через Git/export публичного артефакта; проверить независимый доступ получателей. Где возможно выпустить target-scoped keys, затем отозвать старые. Перенести domain/DNS/TLS, webhook allowlists и callback URLs, проверить rate limits и target environment ID. Временное пересечение credential validity не разрешает два активных executor.
5. **Проверить эквивалентность.** Число записей по owner/type; canonical ordered JSON hashes без provider-specific полей/технического времени; точные ID/source association множества, historical periods/unknown precision, correction chain, raw available/deleted statuses, rights/deletions/обязательства, config versions и object byte hashes. Сверить агрегаты до округления и независимый permission allow/deny vector. Для нового engine проверить SQL null/type/collation/time/constraint/concurrency semantics, затем rebuild projections и сравнить. Один row count не доказательство эквивалентности.
6. **Переключить.** Подписанный operator checklist и maintenance acceptance → назначить новую environment epoch/writer lease, обновить DNS/proxy/callbacks, старый endpoint остаётся fenced/read-only. Старый executor лишён права внешних эффектов. Независимо перепроверить права/удаления, открыть API, затем bounded jobs и connectors с reconciliation unknown attempts. DNS TTL не гарантирует немедленный переход всех клиентов: старый endpoint отказывает в записи/перенаправляет безопасно.
7. **Период контроля.** Проверить source coverage, канонику, lag, permissions, quota, backup, alerts и отсутствие вызовов старого executor. Старые разрешённые snapshots удерживать только в действующем retention/защищённой аудитории; корректировки/удаления распространяются и на них по политике.

**Rollback до target writes:** вернуть маршрут на проверенный source, перепроверив critical records/access; target не активировать. **После target writes:** простой DNS rollback запрещён. Закрыть admission, остановить и fence target, экспортировать новые факты/обязательства/удаления, перенести в source совместимым проверенным mapping и провести ту же сверку. Если reverse transform несовместим — roll-forward на target либо безопасное восстановление с replay; не применять destructive down SQL. Один writer сохраняется в обоих случаях. Старые external attempts после cutover могут завершиться: current desired state/reconciliation обязательны, окружение само по себе не даёт защиты на чужом API.

## Безопасное восстановление: критические изменения

Ежедневная encrypted backup с rolling 30 дней должна покрывать Canonical Database, необходимые разрешённые Raw Archive материалы с manifest/provenance/format/parser/processing versions и checksums, прочие необходимые файлы, release/config и migration versions; ключи доступны обоим управляющим вне единственного хоста/аккаунта. Снимок согласован по cutoff, проверен checksum и восстановимостью. Provider PITR полезен дополнительно, но не независим от блокировки аккаунта. Backup store не служит вторым источником обычных доменных записей. Долговременный Raw Archive — отдельная логическая категория исходных материалов, не бесконечное продление 30-дневного backup; его физическое размещение не выбрано. Проверка restore охватывает целостность архива, права/удаления и возможность повторной обработки необходимого оригинала; Derived Data перестраиваются после сверки каноники, а не заменяют потерянный raw. DP-07 сохраняется без ослабления.

Для DP-07 предлагается минимальный **critical recovery journal/witness** вне отказа primary: членство/отзыв, удаления/ограничения, технические полномочия, законные обязательства и версии их подтверждённых результатов. Защита охватывает каждое зафиксированное обязательство, которое нельзя потерять при восстановлении; обычный матчевый RPO не распространяется автоматически на связанный обязательный внешний эффект. Хранить минимальные команды/решения и digest/sequence, без удаляемого payload. Не включать presence history. Это обоснованное исключение AB-06 только как восстановительное свидетельство, не отдельный продуктовый DB/service. Его provider, стоимость, retention, защита, атомарность и проверка полноты **не выбраны**; без доказательства этого механизма 02.6/FG-05 нельзя принять в соответствующей части.

Предлагаемый протокол для критических команд: сначала проверить полномочия, законное основание и дополнительное подтверждение; затем уникальный command ID → durable recovery intent с номером/decision evidence → primary commit атомарно с outbox/result → witness commit marker/result → признание операции recovery-protected. Локальный отзыв применяется сразу при primary commit и не ждёт внешних API; UI различает локальный результат и незавершённую protection/delivery. Нет распределённой атомарности: recovery-intent без primary result трактуется как pending/неопределённое и требует reconciliation. Повторы по прежнему ID. В restore неподтверждённый grant intent никогда не предоставляет доступ; неоднозначный revoke/delete intent сохраняет запрет раскрытия до авторизованной сверки. Пока protection не подтверждена, новые выдачи доступа и рискованные внешние действия заблокированы; уже принятые отзыв/удаление не откатываются. Удаления и подтверждения внешних результатов также защищаются, а неопределённость остаётся видимой. Предварительный intent не выполняет организационное решение дважды и не даёт прав.

Точный commit protocol должен доказать, что после потери primary можно установить полный непрерывный набор критических операций до incident fence; sequence/gap check нужен, но сам не доказывает актуальность последнего номера. Нужен независимо доступный подтверждённый high-water mark и журнал незавершённых intents. При недоступности witness admission критических команд прекращается до фиксации намерения; недоступность primary не допускает acknowledgement команды как выполненной. Без доказанной полноты нельзя открыть внутренний доступ даже после восстановления свежего backup. Никакой «RPO 24 ч» для правомерных удалений или отозванных прав не вводится.

Restore runbook: объявить incident/fence → закрыть internal access/egress → получить независимый backup/ключи/release → изолированно восстановить и проверить → применить подтверждённые critical records и разобрать pending, подавить удалённые данные → reconcile незавершённые внешние операции и нынешние grants → rebuild/verify affected projections → независимая проверка прав назначенным администратором → открыть доступ и due jobs. Неизвестные сессии отозвать, external audience не угадывать. При недоказанном состоянии остаться закрытым; это непройденная приёмка, а не успешная деградация в пределах RTO.

Таймер RTO включает доступ к аккаунтам/домену/ключам, provisioning, копирование, replay и проверку прав: ≤4 ч; RPO обычных обновлений ≤24 ч. FG-05 требует минимум три независимых восстановления; ежедневность/30 дней backup и FG-07 30 дней автономности подтверждаются отдельно. Сейчас restore drill не выполнялся.

## Равенство технического управления

Основатель и действующий President получают **личные независимые** MFA-учётные записи с равными достаточными control-plane правами и recovery для каждого актива. Одного shared login, двух устройств одного аккаунта или единственного email/телефона недостаточно. MFA предпочтительно phishing-resistant, отдельные recovery codes/ключи в защищённом escrow; конкретный vault/носитель не выбран. Ни основатель, ни AI не единственная сторона расшифровки. Если поставщик не поддерживает двух равноправных управляющих, это блокер выбора либо требование доказанной процедуры делегирования/передачи, а не обещание равенства.

| Актив | Что доступно обоим; доказательство поздней проверки |
|---|---|
| Repository / release artifacts | Org/repo management, protection/recovery и подписанные релизы; login/clone и разрешённая проверка управления отдельными аккаунтами |
| Cloud hosting / self-host server | Владение/администрирование, независимые SSH keys/MFA console, provisioning/recovery и billing safety; runbook вторым лицом без основателя |
| Primary DB / файлы | Console/export/restore и IAM; отдельные runtime service accounts с least privilege, не личный credential в приложении |
| Domain / DNS / TLS | Registrar ownership/delegation, renew/recover/zone export, защищённые независимые контакты; стоимость домена открыта |
| Backup / critical witness / decrypt keys | List/read/restore и восстановление ключей при потере основного аккаунта; отдельный failure domain |
| Discord / Telegram / Steam и прочие | Control plane приложения/бота, scopes/token rotation и передача; если платформа привязана к одному аккаунту, отдельно доказать succession, не обходить правила общим паролем |
| Recovery / alerts / vault | Два независимых контакта, доступ к runbook, emergency credentials и incident evidence без ChatGPT/Codex/Dot |

Смена президента: проверить законное назначение по Хартии → создать/проверить новый личный доступ ко всем активам и MFA/recovery → выполнить безопасное учебное восстановление доступа → передать инвентарь/ключи/контакты → отозвать полномочия уходящего President, его sessions/SSH/API keys по применимости → ротировать известные ему service/recovery secrets, не нарушая continuity → сверить остаточные права и audit. Основатель сохраняет независимый доступ и право вето; техническая передача не проводит голосование и не изменяет Хартии. Никакого обязательного двухчеловечного quorum для каждого recovery: это снова блокировало бы восстановление при потере одного лица. Критические действия требуют дополнительного подтверждения и аудита, но не общего личного аккаунта.

Полный infra admin технически способен читать disk/backup, поэтому приложение не может криптографически обещать защиту C2 от root без отдельной модели ключей. Равенство управления не отменяет правил доступа/конфиденциальности: обращения читаются через приложение только по назначенной аудитории; emergency infra access минимизирован, журналируется и проверяется. Остаточный insider risk указан, не скрыт RBAC интерфейса.

## Наблюдаемость, лимиты и обновления

Метрики: last source publication/receive/commit/projection times, uncovered intervals, queue age/attempts/unknown, lease expiry, quarantine/error counts, quota consumption и headroom по нативным единицам, DB/index/object growth, backup age/integrity, restore completeness и credential/domain expiry. Logs redacted с correlation ID; не хранить payload форм, токены или presence history. Retention по DP-03. Health не сканирует архив; readiness отражает доступность critical dependencies, не выдаёт секреты.

Приоритет выполнения: проверка безопасности/отзыв/удаления и фиксированные обязательства → canonical ingestion/основные чтения → обязательные backup → производные некритичные пересчёты/публикации. Реальный budget каждой категории и резерв определяются измерениями; один приоритет не гарантирует ёмкость. Ограничить admission/drain до hard stop, не выключать safety/audit. При невозможности durable commit вернуть отказ без внешнего эффекта. Нельзя обещать запись ошибки в ту же исчерпанную БД. Независимая проверка извне и alert channel необходимы для полного outage, но их независимость/$0 ещё доказать. Обычные ошибки в F11, критические дополнительно через согласованный Discord/Telegram; outage обоих каналов остаётся видимым риском и требует заранее проверенного operator path, без самовольного нового канала.

Обновления обнаруживаются автоматически; administrator видит compatibility/security summary, миграции и rollback plan. После approval устанавливается pinned verified artifact, smoke ограничен бюджетом, health/DB migration/release outcome учитываются отдельно. CI validation-only. Нет автоустановки пакетов на runtime, зависимости от AI subscription или ожидания команды Dot. Runbook должен исполняться назначенным администратором; существенная несовместимость внешнего API изолируется и эскалируется как обслуживание финального продукта.

### Рост Raw Archive и бюджет

До допуска материалов к долговременному архиву подтвердить отдельный вклад в совокупный бюджет: допустимые материалы/период × распределение размеров × срок/рост истории; версии источника и новые processing metadata считать отдельно, без умножения байтов оригинала на каждый parser run. Учитывать manifest/индексы, storage overhead, проверенное lossless-сжатие (коэффициент без измерений неизвестен), временное место распаковки/переноса, чтения для reparse/integrity checks, CPU/память, сеть/egress и независимые backup. Для daily backup с окном 30 дней оценивать фактическую схему копий: при полных копиях до 30 × размер защищаемого набора, при инкрементах baseline + deltas с проверяемым restore. Экономия от dedupe/compression/incremental backup не предполагается заранее.

Отдельно оценить возраст истории и backlog повторной обработки, worst-case размер и новые версии, остаток квот с учётом всех F01–F22 и других потребителей аккаунта. Не задавать неизвестные объёмы как факты и не изменять benchmark: формулы — вход последующего допуска/бюджета в существующих 02.1.4/02.3.3/04.2 и FG-06, не новый эксперимент. Архивные материалы, копии, перенесённый архив и reparse должны укладываться в ранее утверждённые ограничения, включая RTO/RPO и ресурсный резерв.

Наблюдать bytes по разрешённым версиям/источникам, прирост, число integrity failures, последние проверки, возраст backlog и headroom. При неподтверждённых правах/недостаточном бюджете запретить новый долговременный admission и показать покрытие/последствия; не удалять подтверждённую историю молча, не переходить на платное хранение и не отключать DP-06/07. Для уже принятых материалов нужен допустимый план сохранения/переноса либо правомерной обработки по DP; невозможность выполнить обязательства остаётся блокером. Само разрешение владельца не снимает неизвестные тарифы/права и не подтверждает стоимость $0.

## Матрица критических сценариев

Развивает существующий stress review только в части проектируемых механизмов; испытания не повторены. Все доказательства — будущие внутри прежних WBS/FG.

| Событие | Защита и безопасное поведение | Остаточный риск / необходимое решение и проверка |
|---|---|---|
| Смена хостинга | Порты + immutable release + maintenance single-writer перенос | Target resources/IP/callbacks неизвестны; 04.2–04.3 rehearsal и 07.1 cutover |
| Смена СУБД | Engine-specific migrations/mapping, canonical export, conformance/permission parity | SQL/изоляция/типы могут изменить эффект; отдельная приёмка, не обещание совместимости; 02.3.3/04.2 |
| Конец Free | Экспортируемый bundle, проверяемые копии/доступ, alert об изменении условий | Нет автоматического бесплатного преемника; при конфликте $0 решение владельца, FG-06 |
| Исчерпание квоты | Bounded queries/jobs, admission limits, reserve, safe stop без side effects | Shared quota может отключить и ledger/alerts; RTO reset не гарантирован. 02.1.4 и FG-06 должны отклонить непригодный профиль |
| Потеря доступа основателя | Второй равноправный управляющий + escrow и independent recovery | Provider control plane/один IdP могут блокировать обоих; подтвердить отдельные пути, 04.3/FG-07 |
| Смена президента | Передача всех активов до offboarding, rotation и сверка остатков | Bot/domain sole-owner limitation и insider copies; владельческие evidence/04.3 |
| Отказ матчевого источника | Изоляция adapter, cursor/coverage, сохранённая каноника, второй разрешённый источник и резервный ручной pipeline | Два пригодных источника пока не доказаны, ≤15 мин может нарушиться; 02.1.5/FG-03 |
| Изменение API формата | Version validation, quarantine, запрет silent partial commit, approved adapter update | Разрешённый Raw Archive позволяет versioned reparse без дублей; правомерно удалённый/непринятый оригинал не восстанавливается, ограничение отмечается; source/method review, 05.3/05.6 |
| Нет Discord/Telegram | Сайт продолжает безопасные независимые функции; jobs pending/unknown, presence stale; revoke не считается завершённым | Внешний закрытый доступ может сохраняться до восстановления API; FG-01/02 и CR-04 |
| Повреждение БД | Fence, independent snapshot, critical records replay, verify before open | Неполный witness или нет ключа — закрыто, FG-05 непройден; 04.2 |
| Многолетний рост | Bounded pages, indexed owner paths, generations, planned storage/backup growth | Конечные бесплатные ресурсы не бесконечны; не обрезать историю молча, 02.1.4/FG-06 |
| Повторный импорт | Stable source associations/command digests, evidence, suppression после delete | Нет общего upstream ID/сомнительная identity — quarantine; FG-03/04 |
| Пересчёт истории | Versioned normalized facts/methods, generation + cutoff + parity | Не воспроизводятся удалённые/неразрешённые факты и несохранённые новые метрики; DATA policy/03.4 |
| Потеря фоновой операции | Durable intent, leases/checkpoints/fencing, overdue scan | Total primary loss до independent protection остаётся неразрешённым, admission fence и FG-04/05 |
| Повторная доставка | Atomic consumer effect+receipt, semantic uniqueness, revision guard | Внешняя доставка без idempotency key требует reconciliation, не blind retry; FG-04 |
| Старый backup | Закрытый restore, independent critical high-water mark/intents, revoke sessions, suppression/reconcile | Если полнота после backup не доказана, доступ не открывается; RTO может быть нарушен, FG-05 |
