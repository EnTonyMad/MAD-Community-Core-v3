# MAD 3.0 Data Model

Status: provisional technical model. The approved product rules below do not approve a technical model for product entities.

## Rules

- Domain entities are not inferred from legacy tables.
- Every table must have exactly one owner module recorded in `modules/<name>/module.json` and its migration directory.
- Cross-module foreign keys are discouraged: use stable opaque identifiers and owner contracts to avoid shared-schema coupling.
- Migrations are immutable, sequential SQL files, named `NNNN_description.sql`. Apply only in local/test environments until an owner-approved release procedure exists.
- Migration ledger: `schema_migrations(version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`; a previously applied version with a different checksum is an error.
- Each migration must be tested from an empty database and, where relevant, from the immediately preceding schema. Production data is never used by prototype checks.
- Data retention, deletion, personal data classification, backup, and import rules remain unresolved.

## Prototype tables

`event_receipts` is an infrastructure-owned demonstration table (not product data): `(event_id, handler_id)` composite primary key, payload checksum and completion timestamp. Production shape and transaction strategy remain open.

## MAD-01.2.1 — Идентичность и периоды членства

**Редакция:** 1.0  
**Статус:** утверждено владельцем 6 декабря 2026 года.

Правила фиксируют политику идентичности и членства в рамках [PRODUCT.md 1.0](PRODUCT.md). Наличие членства и профиля без Steam не меняет утверждённые требования к авторизации и не определяет способ входа. Техническая реализация и детальная матрица прав не входят в эту спецификацию.

- **ID-01.** Человек является первичной сущностью с постоянным внутренним ID, независимым от ника и SteamID64.
- **ID-02.** Сохраняется история всех подтверждённых игровых ников.
- **ID-03.** Допускается несколько Steam-аккаунтов после подтверждения их принадлежности администратором.
- **ID-04.** При смене основного Steam-аккаунта сохраняются исторические связи. Подтверждённая статистика объединяется в едином профиле без повторного учёта.
- **ID-05.** Допускается полноценное членство и профиль без Steam и игровой статистики.
- **ID-06.** При выходе из MAD профиль архивируется с сохранением истории.
- **ID-07.** При повторном вступлении восстанавливается существующий профиль и создаётся новый период членства.
- **ID-08.** Сохраняются все периоды вступления и выхода.
- **ID-09.** Неизвестные даты обозначаются как неизвестные или приблизительные с указанием точности.
- **ID-10.** Принадлежность к MAD на момент матча определяется по историческим периодам членства. При недостатке сведений фиксируется неопределённость.
- **ID-11.** Личная статистика вне членства не собирается, не хранится как самостоятельная история и не включается в статистику участника MAD. Необходимые сведения в составе исторических матчей MAD сохраняются.
- **ID-12.** Совпадение ников не является основанием для объединения профилей. Требуется подтверждение идентичности.
- **ID-13.** Подтверждённые сведения сохраняются, спорные привязки передаются администратору. Свежесть записи сама по себе не определяет достоверность.
- **ID-14.** Допускаются подтверждённые исторические исправления с сохранением истории изменений и пересчётом затронутых данных.
