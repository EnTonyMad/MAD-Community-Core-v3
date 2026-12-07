# MAD 3.0 Constitution

Статус: владелец утвердил принципы AB-01–AB-16 с уточнениями ниже. Эта редакция фиксирует принципы, а не принятие технологического стека, схемы, физического размещения или реализуемости. MAD-00.6 и 00.6.1–00.6.3 приняты в документальном объёме на основании интегрированного [PR #23](https://github.com/EnTonyMad/MAD-Community-Core-v3/pull/23).

1. **Modular monolith.** One logical modular core, separated by business module. Deployment boundaries are provisional under AB-01 and AB-16. A module owns its domain, application use cases, ports, persistence mapping, and public contracts.
2. **Clean Architecture.** Domain and application code depend only inward. Frameworks, D1, queues, and UI are adapters.
3. **Events.** Cross-module notifications use versioned contracts and the event registry. A module must not call another module's internals.
4. **Contract first.** OpenAPI and event schemas are reviewed before implementation. Breaking API changes require an explicit versioning decision.
5. **Spec driven.** Product behavior is not implemented until approved in PRODUCT.md and related specifications.
6. **Database ownership.** Each table has one owning module. Other modules read via owner contracts or published events; no cross-module writes.
7. **Architecture as code.** Boundary, cycle, API, migration, idempotency, and architecture checks run in CI.
8. **Failure isolation.** Event handler failures are recorded per handler and do not prevent unrelated handlers from running.
9. **Safe migrations.** Append-only, ordered SQL migrations; no runtime DDL, destructive reset, or production migration in CI.
10. **No automatic deployment.** CI validates changes only.

Changes to these rules require an ADR and owner review.

## P0: Independence from MAD 2.2

Status: the data-only boundary is approved in PRODUCT.md 1.4; the approved principles are listed below; technical choices remain subject to stage 02.

1. MAD 3.0 is a new software implementation, designed independently of MAD 2.2.
2. Do not transfer MAD 2.2 source code, software modules, architecture components, or database schemas, even by selective reuse.
3. The only transferable assets are verified historical data, after separate authorization of the import and validation, normalization, deduplication, provenance and access controls.
4. Lessons and known defects may inform independently written MAD 3.0 specifications, rules and tests. Old tests or code are not evidence of v3 correctness.
5. Architecture checks must continue to block prohibited dependencies and module-boundary bypasses. Approved MAD 3.0 behavior takes precedence over legacy behavior.

This product decision supersedes earlier wording allowing individual legacy component reuse. Changes require an explicit new owner decision, not an exception inferred from an ADR or this PR.


## MAD-00.6 — утверждённые архитектурные принципы

Основание: решение владельца принять AB-01–AB-16 и уточнения о едином ядре, предпочтении одной основной базы, критических операциях, статусе стека и минимальной сложности. В таблице фиксируются эти принципы. При различии формулировок выше применяются уточнения владельца; сохраняются ограничения на миграции и deploy.

| ID | Принцип | Нормативная граница |
|---|---|---|
| AB-01 | Модульное ядро | Единое логическое модульное ядро; отдельные процессы только при доказанной необходимости. |
| AB-02 | Clean Architecture | Предметная логика и сценарии независимы от инфраструктуры; интерфейс, фреймворки и хранилище являются адаптерами. |
| AB-03 | Contract First | Согласовать контракты до реализации; версионировать API и события. |
| AB-04 | Spec Driven | Реализуются утверждённые требования; работа по неутверждённому контракту не начинается. |
| AB-05 | Единый источник истины | MAD Core хранит каноническое состояние сообщества; внешние данные применяются только по принятым границам доверия. |
| AB-06 | Владение данными | Одна сущность и один ответственный модуль; чужие данные изменяются через согласованные контракты, не прямой записью. Одна основная база предпочтительна; исключения только после обоснования. |
| AB-07 | Единый импорт | Один механизм импорта с адаптерами нескольких разрешённых источников; источник и способ доступа не выбираются этим принципом. |
| AB-08 | Надёжные события и операции | Критические события, операции и обязательства сохраняются долговечно, повторобезопасны и восстанавливаемы после сбоя. Подтверждение не заменяет долговечную фиксацию. |
| AB-09 | Изоляция отказов | Ошибка одного модуля или интеграции не останавливает независимые операции там, где безопасно продолжать; ограничения безопасности не ослабляются. |
| AB-10 | Единая безопасность | Общие правила идентичности, доступа, приватности и аудита применяются к сайту, API и интеграциям. |
| AB-11 | Сквозные компоненты | Общие уведомления, локализация и интерфейсные компоненты не дублируются по модулям. |
| AB-12 | Восстановимость | Бэкапы, миграции и восстановление должны быть проверяемыми; действующие ограничения безопасного восстановления обязательны. |
| AB-13 | Управляемые релизы | Обнаружение обновлений автоматическое; установка после одобрения уполномоченного администратора с проверкой совместимости и безопасным откатом. CI не выкладывает изменения сам. |
| AB-14 | Architecture as Code | Существующий CI проверяет архитектурные ограничения; факт записи принципа не означает, что все проверки реализованы. |
| AB-15 | Независимость | Не переносить исходники, модули, архитектурные компоненты или схемы MAD 2.2. Только проверенные исторические данные по отдельно разрешённому импорту. |
| AB-16 | Минимальная сложность | Усложнение, новые зависимости или сервисы только при доказанной пользе и необходимости. |

Предложенный стек остаётся кандидатом до технической проверки этапа 02 и отдельной приёмки. Оформление принципов не разрешает этап 02, импорт, deploy или прохождение какого-либо FG. Исследования [PR #19](https://github.com/EnTonyMad/MAD-Community-Core-v3/pull/19) и [PR #20](https://github.com/EnTonyMad/MAD-Community-Core-v3/pull/20) служат доказательствами и перечнем рисков, но не нормативными решениями.
