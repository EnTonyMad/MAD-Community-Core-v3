# ADR — MAD 3.0 Architecture Skeleton

**Статус: Proposed.** 8 декабря 2026. [Единый пакет](../architecture/mad-3.0/README.md), baseline `ca8959c112b356a60b83f644268b470789654e09`. Это не ADR выбора СУБД MAD-02.1.4 и не приёмка WBS/FG. Область отдельно разрешена владельцем в текущем поручении. Финализация от проверенного HEAD `db493672bb3b966ec4bb2c8d7883fff22ac0cbeb` применяет утверждённое владельцем уточнение DP-03 о долговременном хранении разрешённых исходных матчевых данных; архитектурный подход не пересматривался. Решения владельца о переносимости, преемственности, историчности и автономности записаны в README пакета; предлагаемые технические механизмы требуют архитектурной приёмки.

## Контекст и выбор

Для финального продукта F01–F22 нужен один долговременный фундамент с переносом на неизвестный пока сервер и эксплуатацией назначенными администраторами. Приняты AB-01–AB-16, Product 1.4, ID/AUTH/DP, IF/CR Revision 2; Wave 01 не подтвердила общую реализуемость. Производительность кандидатов и юридический допуск источников нельзя вывести из структуры каркаса.

Предлагается **Modular Monolith + Clean/Hexagonal boundaries + Contract First/Spec Driven**. Hexagonal здесь обозначает порты persistence/runtime/integrations по реальной необходимости, а не дополнительный слой над каждым вызовом. DDD используется как единый предметный язык и явные owners/агрегаты инвариантов; не вводятся сложные DDD-framework, universal domain bus или обязательный repository для каждой таблицы. Синхронные owner query/commands предпочтительны для коротких локальных сценариев. Durable события нужны для обязательств, пересчётов и внешних эффектов после canonical commit. Одна primary реляционная БД сохраняет локальную атомарность. История хранится как версии нормализованных фактов и решений, а не обязательный event sourcing всего продукта.

| Альтернатива | Решение и практическая причина |
|---|---|
| Микросервисы/БД на каждый F | Отклонить: больше секретов, deployment/backup, сетевых отказов и распределённых транзакций без измеренной необходимости |
| Отдельный брокер/Redis/event platform с первого дня | Не вводить: canonical DB ledger/outbox достаточен как проектный вариант; дополнительная граница возможна только при доказанной неспособности обеспечить лимиты/надёжность/безопасность |
| Только sync handlers / in-memory queue | Недостаточно для AB-08: смерть процесса теряет обязательства; HTTP success не доказывает долговечность |
| Полный event sourcing/CQRS read DB | Не нужен: immutable versions + canonical state + перестраиваемые проекции в primary проще восстановить/мигрировать; events не единственное хранилище истории |
| Общая БД без owner boundaries | Отклонить: прямые чужие записи делают независимые срезы несовместимыми, ломают политику и перенос |
| Provider-first domain / перенос connection string | Отклонить: Workers/D1 API, dialect и isolation не должны определять бизнес-правила; adapter conformance обязателен |
| Универсальная двусторонняя sync всех данных | Отклонить: роль/членство авторитетны только в Core, формы только Discord, audience не симметричны |
| Отдельная CMS/admin service и dispatch platform | Отклонить: штатные действия в контексте, F11 для контроля/исключений, прежний ROADMAP/CI достаточны |
| Kubernetes/active-active/dual write | Не обоснованы ресурсами/масштабом/операторами; single-writer maintenance cutover проще и проверяем |

## Матрица существенных решений

AS-ID — локальные ссылки этого ADR, не новые требования/WBS. Каждое решение proposed, кроме прямо принятых ограничений из источников. Реализация не начата.

| ID / предлагаемое решение | Связанные требования и действующий документ | Модули / существующий WBS | Следствие / обязательное доказательство |
|---|---|---|---|
| AS-01 Одно логическое модульное ядро, одна primary | AB-01/05/06/16, CONSTITUTION; ARCHITECTURE | F01–F22; 02.2/02.3/02.6 | Owner-only mutations, inward imports; отдельный Gateway/CS2 runtime лишь по необходимости |
| AS-02 Чистый домен, infrastructure ports | AB-02/15, P0; новые решения переносимости; AGENTS | Все; 02.3.3, 03.1–03.2, 04.3 | Общие use cases в A/B, engine-specific adapters; conformance, запрет legacy code/schema |
| AS-03 Contract/spec first, версии и совместимость | AB-03/04/14, PRODUCT §6/10, ROADMAP | Все; 02.4/02.6, 03.4.1 | OpenAPI/events/errors/fixtures до реализации; checks alias/bare/dynamic/relative imports при добавлении границ |
| AS-04 Минимальные bounded synchronous owner reads; durable after-commit events | AB-08/09, ML-14–20, MAC-16–20; Access Patterns, stress review | F02–F13/19–F22; 02.2.1–02.2.4 | T1–T6, local atomic outbox/effect+receipt, bounded leases/retries/reconciliation; FG-04 не закрыт |
| AS-05 Community identity/history едины, Access отдельно от организационных решений | ID-01–14, AUTH-01–14, ML; DATA_MODEL | F02/03/10/17 и все consumers; 02.3.1/02.4.3 | Постоянный Person ID, подтверждённые links, точность дат, membership-at-match; nick не identity |
| AS-06 Единая canonical match/evidence model, общий ingestion | AB-07, PRODUCT §4, IF-01, I-01–10; 02.1.5 | F03–F06/12/21/22; 02.3.2–02.3.3, 05.3 | Exact/source-proof dedupe, heuristic только кандидаты; два источника системно, не на каждый матч; quarantine и no unknown→0 |
| AS-07 Raw Archive / Canonical Database / Derived Data, versioned replay и projections | Утверждённое уточнение DP-03 от 08.12, ID-14, DP-06/07, PRODUCT §4; UX contracts | F03–F06/12/13/21/22; 02.3.3, 03.2/03.4, 04.2 | Разрешённые матчевые оригиналы долговременно по правам/цели/бюджету, прочие raw 30 дней; provenance/processing versions при законном основании; checksum, bounded lossless compression, replay без дублей, защищённый доступ/delete/suppression, перенос/restore и growth budget. Категории логические, не три физических хранилища; остальные сроки неизменны |
| AS-08 Server-side policy/session revocation на каждом protected path | AB-10, AUTH-03/04/06/10–14, Access Policy/ACC-OBS | Все; 02.4.3, 03.2.3/03.4.3 | Текущая membership/grant revision, deny on unknown; нет доверия external roles, step-up и дополнительная CAS-проверка |
| AS-09 IF allowlist и target-state reconciliation | IF-01–14/CR-01–05, PK-09, MAC-17–20, DP-05/08 | F02/07–F12/16/17/19/20; 02.2.4, 05.4/05.6 | Origin/external mapping + versions/causation, scope/audience, echo suppression, unknown outcome не blind retry |
| AS-10 Общий UI/API и навигация без admin duplication | AB-11, PROD-EXT-06/07, PRODUCT §5, DESIGN_SYSTEM, UX | Все; 02.4/02.5, 03.3/03.4, 05.2 | Один UI source, RU/UA/EN, unknown/stale/recalc, keyboard/mobile и WCAG проверки; без нового маршрута карточки |
| AS-11 Cloud A / Self-host B и export equivalence | Решение владельца 08.12; AB-12/16; Infrastructure Limits | Все; 02.1.4/02.3.3, 04.2–04.3, 07.1 | Неизменный Core, одна writer epoch; экспорт включает операции/права/файлы/config/secrets/domain/integrations; новый engine проверяется отдельно |
| AS-12 Независимые backup и critical recovery protection | AB-08/12, DP-06/07, ACC-OBS01, FG-05; stress review | Все, особенно F02/10/13; 02.2–02.4, 04.2 | High-water/intents и protection protocol вне primary failure; gap/freshness proof, fail-closed restore; цена/механизм открыты |
| AS-13 Два равноправных управляющих всех активов | Решение владельца 08.12, AUTH-09, PROD-EXT-08/10 | F10/11/13; 02.4.3, 04.3, 06–07 | Личные MFA/recovery, преемственность без основателя, передача ботов/domain; вето и процедуры Хартии сохранены |
| AS-14 Ресурсное admission/degradation и управляемые релизы | AB-09/13, MAC-06/18, PRODUCT §6, FG-06/07; 02.1.1/2/3 | Все; 02.1.4, 04.1–04.3, 05.5 | Bounded steps/queries, no acknowledge on failed durability, независимый outage signal; approval перед установкой, CI без deploy |

## Последствия и приёмка

Фундамент локализует смену провайдера и даёт всем модулям общие semantics ID, доступа, истории и операций. Цена простоты — primary остаётся общей точкой отказа; безопасная деградация может означать отказ новых операций и закрытый доступ. Одна БД не отменяет независимые recovery-копии и не гарантирует RTO при quota hard stop.

Наибольшая незавершённая часть — доказуемая critical recovery protection без единственного аккаунта и в пределах $0. Предложенный witness protocol добавляет минимальную необходимую сложность для DP-07, но без конкретного проверенного адаптера остаётся проектом. Также открыты источники/права/Server/Radio/Media и ресурсы. Их нельзя закрыть ADR или перенести в production как «известный риск».

Для принятия пакета проверить [матрицу модулей](../architecture/mad-3.0/MODULES.md), [Walking Skeleton/открытые решения](../architecture/mad-3.0/DELIVERY.md) и [evidence](../architecture/mad-3.0/EVIDENCE.md). Принятие предварительного архитектурного предложения не означает запуска/закрытия WBS или FG. После benchmark решения 02.1.4 и формальные 02.2–02.6 должны проверить применимость пакета на фактическом engine/budget; отменённое решение оформляется superseding ADR, а не незаметной сменой semantics.
