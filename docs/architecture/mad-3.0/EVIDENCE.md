# Источники и границы доказательств

[Пакет](README.md). Baseline `main`: `ca8959c112b356a60b83f644268b470789654e09`, получен из `origin/main` при чистом новом checkout целевого репозитория. Рабочая ветка создана от него. Соседний checkout MAD 2.2 не использовался как источник реализации/схемы или данных.

Финализация выполнена от проверенного HEAD `db493672bb3b966ec4bb2c8d7883fff22ac0cbeb` в прежней ветке и Draft PR #31. Владелец 8 декабря 2026 утвердил долговременное хранение разрешённых исходных матчевых данных при законной цели, подтверждённых правах и достаточном бюджете; это уточнение внесено в DP-03 и связанные положения пакета без повторного проектирования. Сообщённая содержательная проверка ChatGPT рекомендует подход к приёмке; окончательная архитектурная приёмка владельца ещё не объявлена.

## Актуальные редакции и история

Прочитаны актуальные корневые документы и применимые Markdown из `docs/`, включая шесть role-файлов, policies, исследования, documentary acceptance и Wave 01. Ниже закреплены Git blob SHA всех этих исходных документов на baseline; это индекс evidence, не новый реестр задач. Для применимости сверены `git log` по нормативным файлам и записи приёмки ROADMAP, а также метаданные PR #29/открытых PR. Исторические материалы не подменяют итоговые нормы.

| История | Применяемая редакция / значение |
|---|---|
| #5/#7/#10/#16/#17 | PRODUCT 1.4 (d1e2f5b), затем навигационное уточнение #18; прежние 1.0–1.3 только история |
| #6/#8/#11/#12/#14/#15 | ID-01–14, AUTH-01–14, Data & Privacy 1.0 и итоговая Access Policy с ACC-OBS; 66b5110 и последующая запись пакетной приёмки; OQ-02/03 продуктово решены, legal/mechanisms открыты |
| #19/#20 | Исследование зависимостей и stress review — свидетельства на их SHA, не стек ADR. Их слова о proposed CONSTITUTION superseded принятой фиксацией #23/#24 |
| #21/#22 | Design Standard Library v6 и Living Community v8.0 Library v11, полная визуальная приёмка; технические проверки ещё открыты |
| #23/#24 | AB-01–AB-16, документальные 01.3/01.5/01.6 и V-01–V-08; не исполненные тесты |
| #28/#27/#26/#25 | Wave 01 A/B/C/D интегрирована, итог 4c01af5: model/limits/UX приняты документально; 02.1.5 blocked |
| #29, ca8959c | Действующий main protocol 02.1.3 с приложением: seed 21011, одинаковый synthetic trace, S/M/L, N/P/D1–D4, 3 повтора, local/cloud раздельно, native counters и стоп-бюджеты; не изменён этим пакетом |
| Финализация 08.12.2026 после проверки db49367 | Действующий DP-03 разделяет долговременные разрешённые матчевые оригиналы и прочие исходные данные импорта (30 дней); законные provenance/processing versions сохраняются долговременно. Raw Archive / Canonical Database / Derived Data — логические категории. Прежняя общая формулировка о raw 30 дней в baseline/исторических исследованиях заменена этим решением только в соответствующей части; benchmark/исследования не переписываются, их блокеры остаются открыты |
| Исходное поручение 08.12.2026 | Новые owner decisions и отдельное разрешение предварительного skeleton параллельно benchmark. Не приёмка 02.6/выбор СУБД |

При проверке доступен Draft PR #30 `benchmark/mad-02.1.3-harness`; его код/замеры не используются как утверждённый итог. План в baseline ещё имеет исторический статус «на приёмку», в поручении он назван утверждённым. Это различие явно записано в README; самостоятельно менять benchmark status/протокол/WBS нельзя. Приёмка/результаты должны быть закреплены их ответственным в соответствующем ADR. PR #4 карты остаётся независимым; источник Markmap не менялся.

## Визуальные оригиналы

`/workspace/library-files` пуст; оригиналов в репозитории нет. Прямое получение обеих указанных Library-ссылок 8 декабря 2026 вернуло HTTP 403. Точные HTML не прочитаны, не отрисованы и не реконструированы. Использованы утверждённые правила DESIGN_SYSTEM.md и атрибутированные ограничения UX-контракта; чужая сверка Dot не выдаётся за собственный просмотр. Никаких browser/device/visual regression проверок в этом PR не проводилось.

| Оригинал | Ожидаемый SHA-256 из DESIGN_SYSTEM, не измеренный здесь |
|---|---|
| libfile_8495de9c46d48191b19c1709512b97de, v6 | eb16158888ec00f59b7bfc2af32f9096b9ef70f5ae1b7435773572a4577a50b1 |
| libfile_c5789103f8808191927a5bd656c6db7d, v11 | 7babaeabe003ee8a34ea71961b08f95a02f65ddcb88c1e5fd27aff9c11d62e14 |

## Индекс исходной документации на baseline (исторический pin, не финальная редакция DP-03)

| Файл | Git blob SHA |
|---|---|
| [AGENTS.md](../../../AGENTS.md) | `9694d20e5694132d7bf6a7e360baaac454a997a1` |
| [ARCHITECTURE.md](../../../ARCHITECTURE.md) | `4b67657627f247981c715385dd105de8f528e323` |
| [CONSTITUTION.md](../../../CONSTITUTION.md) | `ee257ed688f6608ba0def77338fcb5239d11d8aa` |
| [DATA_MODEL.md](../../../DATA_MODEL.md) | `f2fd0645e5456741e430b629d2bcbcee4d53379d` |
| [DESIGN_SYSTEM.md](../../../DESIGN_SYSTEM.md) | `e76d7154988a3e4b6a115c23dd8a93cc1e315988` |
| [PRODUCT.md](../../../PRODUCT.md) | `5d58941f850c2f6592065a74b8a3ffaf2eaa94af` |
| [README.md](../../../README.md) | `53a31c1e520a48a43e7de043e548fee0ea560496` |
| [ROADMAP.md](../../../ROADMAP.md) | `e232259346b52a4a87cdd8e4dee439675f844793` |
| [docs/EXTERNAL_DEPENDENCIES_RESEARCH.md](../../../docs/EXTERNAL_DEPENDENCIES_RESEARCH.md) | `205b24eb4fa5caebf5dd3766a04011a86c4b10d1` |
| [docs/INDEPENDENCE_REVIEW.md](../../../docs/INDEPENDENCE_REVIEW.md) | `6a90a1b6bdf2b49fcff725dc2d35e9f782a82cf7` |
| [docs/MAD-00.6-ARCHITECTURE-STRESS-TEST.md](../../../docs/MAD-00.6-ARCHITECTURE-STRESS-TEST.md) | `e6c08d6f59c158b52857c826ac692dc5fef7d22e` |
| [docs/MAD-01.6-DOCUMENTARY-ACCEPTANCE.md](../../../docs/MAD-01.6-DOCUMENTARY-ACCEPTANCE.md) | `cb702e7dae5a0fce0ea385b70984f4a928ff7c50` |
| [docs/MAD-02.1.1-ACCESS-PATTERNS.md](../../../docs/MAD-02.1.1-ACCESS-PATTERNS.md) | `f7f1d1913f250588cb33af5c28fa703471a0cd0a` |
| [docs/MAD-02.1.2-INFRASTRUCTURE-LIMITS.md](../../../docs/MAD-02.1.2-INFRASTRUCTURE-LIMITS.md) | `3f087fd784f18cfa6b9cc951c07d3ccbca0cbdb2` |
| [docs/MAD-02.1.3-BENCHMARK-PLAN.md](../../../docs/MAD-02.1.3-BENCHMARK-PLAN.md) | `97f7311e3b68eba5caf7a74a29ec7f4af847c8ba` |
| [docs/MAD-02.1.5-FEASIBILITY.md](../../../docs/MAD-02.1.5-FEASIBILITY.md) | `aec1a134921e6b1e1a70617a871024e757740d0a` |
| [docs/MAD-02.5-UX-CONTRACTS.md](../../../docs/MAD-02.5-UX-CONTRACTS.md) | `c2d3b586ad793fd5da072d4440b1b721a8166414` |
| [docs/MINDMAP.md](../../../docs/MINDMAP.md) | `6e9be73d48630896b5357a308bdb97732620461a` |
| [docs/PUBLICATION_REVIEW.md](../../../docs/PUBLICATION_REVIEW.md) | `1cd4946497a86fbd37ecfbab33f650ee44bd82f7` |
| [docs/roles/Backend.md](../../../docs/roles/Backend.md) | `55b789d9aab1aba7945239abe51be5b5b8179e70` |
| [docs/roles/Collector.md](../../../docs/roles/Collector.md) | `03608aaf266dd10d5aca6e21dd9c73ed2449a265` |
| [docs/roles/Data-Core.md](../../../docs/roles/Data-Core.md) | `236321e23879bbdaef6bb731cae3c1a462f1f676` |
| [docs/roles/Discord.md](../../../docs/roles/Discord.md) | `d562811e7b1d702601516687297298cab8140dd3` |
| [docs/roles/Frontend.md](../../../docs/roles/Frontend.md) | `dba8c93a29124306e5e9fd95772905588b577f41` |
| [docs/roles/QA-DevOps.md](../../../docs/roles/QA-DevOps.md) | `c7a234467b10c8293c6cc1900e8cc7318ab2abf4` |

## Проверки поставки

Проверки выполняются на документационном diff: `npm ci`, `npm run check`, `npm test`, `python tools/check-migrations.py`, `npx redocly lint openapi.yaml`. Тесты проверяют существующий прототип, не будущий Core. Результаты: architecture checks PASS; 4/4 tests PASS; одна неизменяемая миграция в isolated in-memory SQLite PASS; OpenAPI valid с двумя прежними warnings (нет license и localhost server). Это не созданная рабочая БД и не импорт. CI использует прежний validation-only workflow; его фактический итог для HEAD указывается в PR после запуска.

Статическая сверка: все 121 WBS ID и зависимости сохраняются побайтово вместе с ROADMAP; PRODUCT, CONSTITUTION, DESIGN_SYSTEM, MINDMAP и четыре Wave 01 документа/benchmark plan не менялись. В DATA_MODEL изменён исключительно раздел DP-03 по решению владельца; прочие строки сроков, DP-06/07 и весь текст вне DP-03 побайтово сохранены. Проверяются локальные ссылки пакета, баланс Markdown fences, 22 уникальные строки модулей, отсутствие diff в коде/API/миграциях/CI/benchmark, `git diff --check`. Mermaid-карты — документационные, без доказательства runtime topology. Mermaid syntax: 6/6 PASS через mermaid 11.17.2 в изолированном временном parser вне репозитория; рендер/дизайн-аудит не выполнялся. Локальные ссылки и fences PASS; 22/22 уникальных строк модулей; 121/121 WBS ID и неизменность остальных нормативных/Wave/benchmark файлов подтверждены. Противоречащие прежнему режиму удаления матчевого raw положения README/Data/Delivery/ADR заменены; Core/Modules/Operations согласованы с ними. Архитектурные границы, один Core/предпочтение одной БД, V/FG, DP-06/07 и открытые блокеры не изменены; новая категория хранения не выбирает физическую инфраструктуру. `git diff --check` PASS.

В PR перечислены финальные изменённые файлы, baseline/HEAD, локальные результаты, CI и ограничения. Не выполнялись production code, working DB, live integrations, импорт/доступ к реальным данным, дополнительные benchmark, provisioning/paid resources, deploy или merge. Исследования поставщиков не повторялись: актуальность тарифов и прав перед фактическим использованием подлежит повторной проверке ответственными в существующем WBS.
