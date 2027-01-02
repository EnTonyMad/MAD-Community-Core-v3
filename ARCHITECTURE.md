# MAD 3.0 Architecture

Статус: логические принципы утверждены владельцем и зафиксированы как [AB-01–AB-16](CONSTITUTION.md#mad-006--утверждённые-архитектурные-принципы). Приведённые ниже стек, физическая топология и компоненты прототипа остаются кандидатами до технической проверки и отдельной приёмки на этапе 02.

## Existing prototype shape (candidate, not a production baseline)

```text
apps/api (Hono on Workers) ── contracts ── modules/* (vertical business slices)
apps/web (React + Vite) ── OpenAPI ── API
packages/contracts (OpenAPI and event schemas)
packages/kernel (module registry, event dispatch, ports only)
packages/infra-cloudflare (D1, clock, event persistence adapters)
tools/builder (Python deterministic inventory/build helper)
```

Modules register through a composition root. Domain code does not import Hono, React, Cloudflare, or another module. A module exports a manifest, routes via an API adapter, event subscriptions, and migration ownership metadata.

MAD 3.0 is a completely new software implementation. Do not transfer MAD 2.2 source code, software modules, architecture components or database schemas, including selective reuse. Only verified historical data may be transferred via a separately authorized, validated and normalized import. Lessons and documented defects may inform new specifications; they are not implementation dependencies.

## Existing prototype choices (candidates, not approved stack)

| Choice | Reason | Boundary/constraint |
|---|---|---|
| TypeScript | Shared language for Worker, browser, contracts and tooling ecosystem | Strict mode; no `any` at module boundaries |
| Hono | Small Web-API-oriented router suited to Workers | HTTP adapter only |
| Cloudflare Workers | Matches proposed operating model and avoids a separately managed server | No deployment or paid resource in this prototype |
| D1 / SQLite | Relational consistency and local SQLite-compatible testing with minimal infrastructure | One primary database preferred; exceptions require evidence under AB-06. Prototype uses module-owned tables and SQL migrations. |
| React + Vite | Common component UI and fast static build | UI is an API client; no direct D1 access |
| Python builder | Explicitly requested lightweight inventory/build utility | Standard library only; no second runtime service |
| In-process event dispatcher | Demonstrates modular event contracts without adding a broker | Replaceable port; durable delivery/outbox is unresolved for production |

## Data and event flow

HTTP request → Hono adapter → module use case → module-owned repository port → D1 adapter. Use cases emit versioned events to the event port. The prototype dispatcher isolates handler errors and deduplicates event delivery by `(event_id, handler_id)` in an in-memory store. Production durability, retry policy, and transaction/outbox semantics require approval/design before launch.

## Open decisions

See ROADMAP.md: Workers/D1 operational limits, authentication, durable events, database ownership governance, deployment environments, and supported API versions.

## Границы будущих модулей F14–F22

[PRODUCT.md 1.4](PRODUCT.md) задаёт обязательный продуктовый состав, но не утверждает новый стек, сервис, инфраструктуру, схему или источник. Семь пунктов верхнего меню v8.0 и вложенные представления определяет [PRODUCT.md §5](PRODUCT.md#навигация-living-community-v80); они не определяют границы модулей. MAD Lobby на Главной; профили и MAD Junior в Ростере; матчи, статистика, MAD Server и MAD Chemistry в CS2; Медиа и MAD Wrapped в Хронике, персональный Wrapped также в профиле; Хартия MAD в MAD Assembly. Компактный MAD Radio с доступом к очереди — сквозное представление, не восьмой пункт меню. Все 22 модуля сохраняют общие контракты MAD Core и действующие проверки доступа; способ интеграции плеера не выбирается этим решением. Расширения подчиняются существующим границам домена, API, событий и владения данными; прямой доступ UI к базе, дублирование идентичности и неявный обход политики доступа не допускаются.

| Контракт будущего среза | Что предстоит проверить до реализации |
|---|---|
| F14 Radio, F16 Media | Происхождение и разрешения, аудитория, лицензии, хранение и удаление; внешние пути только по принятым IF/CR. |
| F15 Charter, F17 Junior, F19 Assembly | Источник актуальных правил и аудитории; Хартия и MAD Core сохраняют прежние полномочия. Assembly ограничен предложениями и обсуждениями без голосования; действующие организационные процедуры не меняются. DP-08 действует. |
| F18 Server | Изоляция игровых и продуктовых отказов, подтверждённый доступ, эксплуатация без участия основателя и бюджет $0/мес.; способ хостинга не выбран; управление и подключение требуют подтверждённой бесплатной эксплуатации. |
| F20 Lobby, F21 Chemistry, F22 Wrapped | Разделение с Discord Online и существующими модулями; подтверждённые входные данные, авторизация, происхождение производных данных и отзыв доступа. Алгоритмы не выбраны. |

Порядок по ROADMAP: функции F14–F22 определены PRODUCT.md 1.4. Полная визуальная приёмка 01.4 и закрытие gate 01.6 обязательны до этапа 02. Приёмка 00.6 ограничена принципами baseline, не утверждает окончательный стек или модель. В 02.1.5 оценить источники, риски и эксплуатационные ограничения; в 02.3.3 учесть последствия для общего владения данными и межмодульных связей. До 02.6 проверить общую авторизацию, API, события, данные, восстановление и границы интеграций. Открытый вопрос, способный изменить фундамент, блокирует его приёмку. Листья 05.1.1–05.1.9 описывают детальные контракты поверх принятых решений, не выбирают фундамент.

Для любого будущего эксплуатационного внешнего потока обязательны одобрение источника и границ конкретных операций по DP-05, минимальные права, повторобезопасность, проверяемое восстановление и отсутствие зависимости от постоянной работы компьютера основателя. Документированные разрешающие условия достаточны без отдельного письма, если оно не требуется; в принятом scope повторное ручное согласование не требуется. Технические admission/scoped grant и канонические проверки остаются обязательными. FG-01–07 не объявлены пройденными. Для FG-07 расширен только охват итоговых доказательств до F01–F22, не условия или эксплуатационные критерии.

## Архитектурные входы из PRODUCT.md 1.4

Принят первый сценарий «Матч MAD: от источника до профиля игрока», и его границы документально приняты в 01.6. Архитектурная приёмка 02.6 остаётся открытой; этап 02 требует отдельного разрешения. Спроектировать путь получения, нормализации, подтверждения идентичности, дедупликации, канонического хранения, статистики, API, доступа, профиля, контекстного исправления и пересчёта. Повторный импорт, отказ источника и восстановление входят в границы среза. До допуска к живому импорту использовать контролируемые тестовые данные либо законно полученные собственные материалы для конечной офлайн-проверки по DP-05; права хранения, публикации и запись в канонику проверяются отдельно.

Единый импорт с адаптерами равноправных разрешённых источников, круглосуточное обновление и отказоустойчивость — требования, не выбор реализации. Конкретные источники, границы адаптеров, инфраструктурные бюджеты, восстановление и совместимость версионированных API/интеграций проверяются в этапе 02. Проверка обновлений ПО автоматическая, установка после одобрения администратора; типовые сбои восстанавливаются автоматически, критические ошибки дополнительно сообщаются через согласованные внешние каналы. Ограничение второстепенных функций при приближении к лимитам не должно ослаблять права, безопасность или обязательные процессы.

Продуктовый допуск к параллельной реализации независимых модулей действует только после принятия архитектуры, обязательной проверки фундамента вертикальным срезом, выполнения зависимостей, приёмки необходимых контрактов и отдельного разрешения. Это не разрешение начать работы. Стек, топология, интеграции и физическая модель из этих требований не следуют автоматически.


## MAD-00.6 — последствия для технической проверки

[Исследование зависимостей](docs/EXTERNAL_DEPENDENCIES_RESEARCH.md) и [архитектурный стресс-тест](docs/MAD-00.6-ARCHITECTURE-STRESS-TEST.md) не являются решениями о стеке. Их выводы сопоставлены с существующими проверками в [пакете MAD-01.6](docs/MAD-01.6-DOCUMENTARY-ACCEPTANCE.md#mad-006--архитектурные-принципы). Не считать доказанными долгосрочный доступ к источникам, бюджет ресурсов, долговечность критических операций, независимое восстановление данных и прав, автономный runtime интеграций или реализуемость Server, Radio и Media. Не предполагать, что журнал, очередь и восстановление продолжат работать, если все используют одну исчерпанную квоту или повреждённую систему. Это сценарий проверки, не выбор отдельного хранилища или сервиса. FG-01–FG-07 не изменены.

## Предварительный Architecture Skeleton 08.12.2026

[Единый пакет MAD 3.0](docs/architecture/mad-3.0/README.md) и [proposed ADR](docs/adr/ADR-MAD-3.0-SKELETON.md) подготовлены по отдельному разрешению владельца. Они предлагают переносимый каркас всех F01–F22, два профиля эксплуатации и Walking Skeleton; не выбирают СУБД, не принимают 02.6 и не запускают/закрывают WBS или FG. Утверждённые принципы и требования выше сохраняются. При финализации по решению владельца от 08.12.2026 уточнён DP-03: разрешённые исходные матчевые материалы хранятся долговременно при законной цели, подтверждённых правах и достаточном бюджете; прочие исходные данные импорта — 30 дней. Raw Archive, Canonical Database и Derived Data разделены логически, без выбора трёх физических хранилищ; DP-06/07 и остальные сроки сохранены.
