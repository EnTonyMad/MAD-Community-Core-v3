# Walking Skeleton: логический data contract

**Статус: Draft для архитектурного review.** Основа: `6c076cbf83bfad96a05b76d56b3b310f5e0b708c`. Область: данные сценария «Матч MAD: от источника до профиля игрока» и проверяемые состояния V-01–V-08. Документ уточняет [PRODUCT.md §4 и 1.4](../../../PRODUCT.md), нормативные [DATA_MODEL.md](../../../DATA_MODEL.md) и [ROADMAP.md](../../../ROADMAP.md), а также [DATA](DATA.md), [CORE](CORE.md) и [DELIVERY](DELIVERY.md). Он не заменяет их, не принимает выбор СУБД, не меняет WBS/FG и не утверждает реализацию. Слова *receipt*, *revision*, *generation*, *source association* ниже описывают данные и инварианты, а не новые команды или события Backend.

## 1. Согласованный объём и категории хранения

PRODUCT 1.4 задаёт достоверную историю, несколько равноправных источников, один учёт матча и участника, происхождение каждого факта, явные unknown и запрет вымышленного результата. Для матча MAD требуется минимум два подтверждённых участника MAD в одной команде на момент игры. CS2 5×5 и капитуляция влияют на статистическую пригодность, а не на сохранность известной исторической части. Срез проходит через допущенный источник, нормализацию, identity и историческое членство, канонический матч, статистику и авторизованные профиль/матч API. V-01–V-08 остаются утверждёнными будущими критериями; примеры этого документа — ожидаемые состояния, не результаты исполнения.

Три категории логические, с прежними владельцами, без требования отдельных БД/сервисов:

| Категория | Содержимое и владелец состояния | Правило |
|---|---|---|
| **Raw Archive** | Ingestion: только допущенный исходный матчевый материал, его неизменяемый reference/digest, manifest, происхождение и необходимые версии обработки. Matches хранит ссылку на доказательства, не копию raw payload. | Долговременный допуск только при законной цели, подтверждённых правах и достаточном бюджете (DP-03). Ограничение доступа и replay/export проверяются заново; DP-06/07 имеют приоритет. Прочие исходные данные импорта — 30 дней после успешной обработки. Backup — отдельное скользящее окно 30 дней; оно не продлевается сроком primary archive. |
| **Canonical Database** | Community владеет Person, подтверждёнными внешними идентичностями, nickname и membership periods, организационными ролями. Ingestion владеет Source, receipt, observation, processing run и cursor. Matches владеет CanonicalMatch, ревизиями, составами, ассоциациями источников, доказательствами и исправлениями. Access владеет сессиями/grants и revision доступа. | Единственная авторитетная нормализованная история. Raw observation не переписывает принятый факт и не отменяет подтверждённую коррекцию. Владельцы меняют только своё состояние. |
| **Derived Data** | Statistics владеет contributions, агрегатами и публикацией ProjectionGeneration; профили читают ограниченную проекцию. | Восстанавливается из разрешённых canonical revisions, подтверждённой identity/membership истории и версий правил. Не является источником истины. Старое поколение помечается stale, не выдаётся за актуальное. |

Нельзя переносить факт в другую категорию, чтобы обойти срок или право доступа. Если оригинал законно удалён/не допущен, replay из него невозможен: это ограничение покрытия фиксируется, а отсутствующие данные не восстанавливаются догадкой.

## 2. Владельцы, ключи и связи

Все MAD ID — opaque, неизменяемые идентификаторы с типом/версией; внешние ID — строки в исходном представлении. Внешний ID не становится ID человека или матча. Любой уникальный ключ ниже локален своей семантике и версии; fingerprint сходства используется лишь для поиска кандидатов.

| Объект (owner) | Ключ / уникальность и версия | Связь и значимый инвариант |
|---|---|---|
| `Person` (Community) | Неизменяемый `person_id`. | Корень профиля; статистика связывается только после подтверждения identity. Участник, не разрешённый в Person, остаётся unknown participant. |
| `ExternalIdentity` (Community) | `identity_id`; доказанная уникальность `(provider, subject)` только на пересекающихся подтверждённых validity periods. Новое подтверждение/разрешение конфликта — отдельная версия решения. | Ссылка на Person и evidence/status/validity. SteamID64 хранится без потери точности. Спорная передача аккаунта или пересечение — quarantine. **Совпадение ника не подтверждает идентичность.** |
| `NickPeriod` (Community) | `nick_period_id`; версии факта и точность интервала. Ник может повторяться у разных Person. | Исторический alias для отображения/поиска, никогда не identity key и не auto-merge key. |
| `MembershipPeriod` (Community) | `membership_period_id`; Person + полуоткрытый интервал, когда границы точны; revision и evidence/precision. Повторное вступление — новый ID периода. | На время матча ссылка на оценку членства: `confirmed`, `not_member` или `unknown`, с исходной revision/evidence. Неизвестная дата не заполняется текущей. Исправление добавляет версию/аудит, не стирает историю. Пересечения/неточность требуют правил Community, не эвристического выбора. |
| `Source` (Ingestion) | `source_id` + версия approved descriptor/terms/scope. | Не является владельцем canonical матча и не получает приоритет по свежести. Источники допускаются индивидуально; два пригодных источника системно проверяются отдельно (FG-03), а не требуются на каждый матч. |
| `IngestionReceipt` (Ingestion) | Стабильный `receipt_id` для ключа из §2.1; digest проверяется отдельно. | Ссылка на immutable input/status и durable processing intent. Receipt подтверждает durable disposition, не канонизацию. Cursor продвигается только по непрерывной серии durable dispositions. |
| `Observation` / `ProcessingRun` (Ingestion) | Неизменяемый `observation_id`; ключ обработки в §2.1. | Результат нормализации с field-level provenance, confirmed/unknown, temporal precision и eligibility. Связан с receipt, проверенным материалом и возможной canonical association. Некорректный формат и допустимая неполнота различаются. |
| `CanonicalMatch` (Matches) | Неизменяемый `match_id`, созданный MAD; не вычисляется из fingerprint. | Один реальный матч, может иметь несколько источников и revisions. Series/map distinction явна. Подтверждённое соответствие иному разрешённому источнику ведёт к тому же ID; неподтверждённое остаётся отдельным кандидатом/quarantine. |
| `MatchRevision` (Matches) | `(match_id, revision)` монотонно возрастающая версия; включает authoring cause, parent revision и digest нормализованного состояния. | Содержит известный результат, карту, стороны, lineup/участия, время с precision, eligibility/completeness и provenance ссылок. Любое принятое каноническое изменение создаёт новую revision. |
| `SourceAssociation` (Matches) | `(source_id, source_record_id)` → максимум один активный `match_id`; история решений версионирована. | Exact association либо подтверждённое соответствие по upstream ID с известной семантикой или документированным match evidence. Переназначение, merge/split — явное audited решение с invalidation. |
| `MatchEvidence` (Matches) | `evidence_id` + revision/decision revision. | Связывает Observation/Raw reference digest, проверенные признаки соответствия, правило/version, actor и решение. Спорные свидетельства сохраняются отдельно от принятых фактов; newer source сам по себе не побеждает. |
| `Correction` (Matches) | `correction_id`, ожидаемая match revision, новая revision и audit reference. | Только разрешённое поле и actor с требуемым step-up/evidence; сохраняет прежний факт, delta и основание. Импорт/повтор парсинга не удаляет correction; конфликт требует явного решения. |
| `MethodVersion`, `Contribution`, `ProjectionGeneration` (Statistics) | Method immutable/versioned. Contribution idempotency key `(match_id, match_revision, person_id-or-unknown, metric_id, method_version)`. Generation — уникальный ID + scope, input cutoff/manifest и method version. | Contribution содержит eligibility и known/unknown, numerator/denominator до округления. Generation ссылается на все input revisions, identity/membership decisions и contribution set/hash. Публикуется целиком для согласованного scope после проверок; один correction создаёт одну новую published generation, не двойной вклад. |
| Access / operation records (Access и Operations) | Access revision / grant/session revision; operation ID и attempt IDs; receipts по стабильным event/handler IDs согласно CORE. | Membership/grant revoke инвалидирует доступ немедленно. Operation intent/attempt/receipt — долговечная обязанность и исполнение, не доменная статистика. Операции/права имеют owner, а не общий mutable log. |

Между владельцами хранятся opaque IDs и проверяются owner ports/consistency contracts; cross-owner foreign key не предполагается. Одна БД может обеспечить общую транзакцию, но это свойство выбранного адаптера предстоит доказать. Не вводятся команды/события или поля их envelope: необходимые command/event IDs, expected revisions, receipts и outbox следуют уже определённому CORE и остаются его контрактом.

### 2.1 Общий контракт идентичности и повторной обработки

| Contract | Logical key | Invariant |
|---|---|---|
| Source record / active SourceAssociation | `(source_id, source_record_id)` | At most one active `match_id` for an accepted pair. A different source revision, digest, archive copy or parser does not move it. Only an explicit authorized, audited reassignment/merge/split can change the association; retain decision history. |
| IngestionReceipt | `(source_id, source_record_id, revision_selector)` | `revision_selector = ("version", source_record_version)` when the descriptor provides a reliable upstream revision; otherwise `("digest", payload_digest)`. Tag the two cases so they cannot collide. Digest is separately stored and verified in both cases. |
| ProcessingRun | `(receipt_id, payload_digest, format_version, schema_version, parser_version, normalizer_version, semantic_inputs_version)` | Use the receipt for the verified immutable input, not a storage URI, transfer copy, attempt ID or timestamp. Pin source format and input schema separately (neither is the envelope/manifest version). Pin the relevant identity/membership/classification/rule inputs in `semantic_inputs_version`; a changed key creates a new run, not a new match or an automatic canonical change. A retry of the same run reuses its result/checkpoint. |

`payload_digest` is the algorithm plus digest of the exact received bytes before decoding or repackaging. Same receipt key + same verified digest returns the recorded disposition. Same receipt key + different verified digest is a conflict: preserve the original receipt and reference, record the conflicting delivery durably in quarantine under existing rights/retention limits, and do not create a second accepted receipt, processing run or canonical effect for it. In digest mode changed bytes give a distinct receipt candidate for the **same** source record, not proof of a new match or of fresher truth. Digest equality alone proves neither match identity nor permission. Replay reconstructs the selector recorded at admission; a later descriptor change does not rewrite it. Returning an existing disposition still requires current authorization. Unknown T1 outcomes require authoritative lookup, not a replacement key.

Raw Archive and transfer manifests preserve the source pair, the upstream version or explicit absence, the verified digest and receipt reference; processing history records each run key, inputs and result. A restore/copy keeps these logical identities. Replay rechecks current rights, suppression/deletion and expected owner revisions, then uses that same verified input and pinned versions; missing or inadmissible material blocks replay. These are logical contracts, not physical storage or schema choices.

## 3. Состояния неизвестного и пригодности

Для каждого факта различать как минимум: `confirmed(value, evidence, precision)`, `unknown(reason, provenance)` и `conflicted(candidate values, evidence refs)`. Отсутствующее значение не равно нулю, пустой строке, текущей дате или ничьей. Полнота матча и пригодность для конкретной метрики — независимые признаки.

- Результат: `win`, `draw`, `loss`, `unknown` либо `split/conflicted` с происхождением. Не выводить результат из счёта, если этого не разрешает утверждённая методика; капитуляция не становится обычным игровым исходом.
- Участие: подтверждённая ссылка на Person и оценка membership на время игры либо unknown participant; строка имени сама по себе Person не создаёт.
- Статистика: известные значения могут участвовать в метрике, только если выполняются её утверждённые eligibility rules. Неизвестное значение остаётся unknown и не добавляет нулевой contribution. Неполная история сохраняет подтверждённую часть.
- Профиль: всегда отвечает с canonical revision и projection generation/watermark; `stale`, `recalculating`, `partial`, `unknown` различимы. Empty допустим только после успешного запроса.

## 4. Revision preconditions и атомарные состояния T1–T6

«Атомарно» означает единое подтверждаемое локальное состояние описанного owner commit; внешние file store/API не включены в транзакцию primary DB. До коммита ошибка не оставляет подтверждённый эффект. Если ответ потерян после коммита, lookup/retry производится по прежнему стабильному operation/command key и возвращает прежний результат. Неопределённый commit остаётся `unknown` до сверки. Ниже перечислены условия к данным; это не переименование или спецификация backend-команд.

| Граница | Атомарно сохраняемое состояние | Revision preconditions и безопасный повтор |
|---|---|---|
| **T1 Приём входа** | Receipt + digest/reference и disposition, processing intent/checkpoint, audit/provenance; cursor position только при непрерывном диапазоне принятых durable dispositions. Если объект загружен заранее, commit допускается лишь после чтения назад и проверки digest/manifest; orphan подлежит cleanup. | Approved source descriptor/terms version должны быть актуальны. Идемпотентный ключ/digest уже известен — повтор возвращает прежний receipt. Тот же ключ receipt с другим проверенным digest фиксируется как конфликтная доставка в quarantine по §2.1; исходный receipt не заменяется. Не сдвигать cursor через gap или неизвестный исход записи. |
| **T2 Канонизация** | Проверка actor/policy и expected Community/Match revisions; idempotency result; новый MatchRevision либо доказательство no-op; SourceAssociation/MatchEvidence; audit и обязательство/outbox; результат receipt, связанный с принятым решением. Эти эффекты фиксируются одним согласованным canonical commit. | Записать только если `expected_match_revision` и все необходимые identity/membership decision revisions совпали с актуальными. Уникальность source association проверяется атомарно. Exact duplicate без semantic change не создаёт новую match revision/event/contribution. Conflict не затирает принятую истину. |
| **T3 Коррекция** | Текущая полномочность + step-up binding, correction/evidence/delta, новая MatchRevision, audit, одно invalidation/rebuild intent и idempotency result. API после commit показывает новую канонику и отдельный stale/recalculating projection state. | `expected_match_revision` обязателен; target field разрешён конечным контрактом, evidence связано с fact. Повтор того же command key/digest возвращает прежний commit; тот же key с другим digest — conflict. Устаревшая ревизия не применяется поверх новой. |
| **T4 Membership/grant revoke** | Законное решение Community/Access, закрытие membership/grant периода или новая policy revision, access revision increment, затронутые session invalidations, audit и durable obligation для внешних отзывов. | Ожидаемая Community/Access revision и цель периода/grant совпадают. Закрывать конкретный период, а не «самое новое членство» по nickname. Запоздавший revoke предыдущего периода не отзывает новое членство; старый grant не может его восстановить. Внешнее подтверждение позднее не откатывает локальный revoke. |
| **T5 Consumer/rebuild chunk** | Для chunk: input revision/cutoff, contributions и checkpoint/progress/handler receipt (если consumer) коммитятся вместе; generation scope и expected generation revision проверяются. | Snapshot manifest неизменен и все input revisions совпадают с целевым набором; ключ contribution уникален. При изменившемся input chunk устаревает, не публикуется и планируется повторный scope. Published pointer переключается атомарно лишь после complete/hash/parity проверки всей generation. |
| **T6 Внешняя попытка** | До сети — durable intent + attempt ID, lease/fencing token и current target/policy revision. После сети — отдельное confirmed/retryable/permanent/unknown outcome с безопасным redacted evidence и checkpoint. | Claim обновляется CAS по текущей lease/revision; executor с истёкшей lease не может commit. До отправки перепроверить актуальную policy/membership/audience и target version. Таймаут не доказывает отсутствие эффекта: reconcile перед допустимым повтором. Сетевая операция не атомарна с MAD. |

Требования к replay/restore общие для T1–T6:

1. Replay input включает допустимый material reference/digest, source descriptor/terms version, формат/schema/parser/normalizer versions, полученное/опубликованное время с precision или явный unknown, receipt disposition, receipt ID и точный ключ ProcessingRun из §2.1, actor/decision provenance, correlation/causation refs, expected owner revisions, outcome/checkpoint и manifest. Не сохранять лишние payload в audit/log ради трассировки.
2. Replay выполняется тем же validation → identity/membership → dedupe/evidence → canonical correction-aware pipeline. Повтор run того же input и тех же версий не создаёт новый CanonicalMatch, MatchRevision, event effect, contribution или generation. Новая parser/method revision — новый проверяемый run, не overwrite исходного.
3. Зафиксировать replay cutoff, policy/rights/deletion snapshot, code/rule artifact version и входной manifest до chunk processing. Новые входы после cutoff становятся последующим delta; частичный rebuild не публикуется как полный.
4. Для восстановления взять backup и сверить независимый critical trace/high-water evidence, все операции/обязательства, актуальные Access/Community revisions, delete/restriction/suppression records, object manifests/checksums и published projection manifest. DP-07 gate держит внутренний доступ закрытым до успешной сверки.
5. Restore не воспроизводит устаревшие grants/sessions и не resurrect удалённые payload/производные строки. Текущие revoke/delete/restriction решения накладываются на backup до открытия. Suppression record минимален и сам проверяется на правовое основание/retention. Если доказательства полноты или удаления нет — закрытый режим, фиксация gap и непройденная приёмка; не считать неполный restore успехом.
6. Старые технические receipts могут истекать только по принятому сроку; доказуемая semantic uniqueness/source association и suppression не должны истекать раньше окна допустимого replay. Точный срок и достаточный independent trace остаются открытыми для контрактного решения и проверки DP-06/07.

## 5. Синтетические входы и oracle состояний

Только синтетические значения. `S1`, `S2`, `P-A`, `P-B`, `M-1` — условные IDs; ни один не соответствует реальному пользователю или источнику. Пример является минимальным oracle data contract, не заменой полной таблицы I-01–I-08/V-01–V-08.

### 5.1 Два свидетельства → один матч (V-01/V-03)

Условия теста: два source descriptor синтетические и помечены разрешёнными для теста; обе записи имеют достоверное общее upstream match reference с известной семантикой `fixture-match-0001`. Это прямое достаточное evidence; совпадение nickname/time/map без него не склеило бы записи.

| Синтетический факт | S1 / receipt R1 | S2 / receipt R2 |
|---|---|---|
| Source record/version | `s1-match-0001 / v1` | `s2-record-77 / v3` |
| Upstream match reference | `fixture-match-0001` | `fixture-match-0001` |
| Published time | `2026-04-10T18:00:00Z` | `2026-04-10T18:00:00Z` |
| Map / score / result | `de_mirage`, `13:9`, `W` для MAD | `de_mirage`, `13:9`, `W` для MAD |
| Player A contribution | `18 kills, 12 deaths, 4 assists` | те же подтверждённые значения |
| Identity/membership | `player-A` ↔ `P-A` confirmed; membership confirmed at match | то же identity/evidence reference |
| Другой MAD teammate | `P-B` подтверждён в той же команде | то же |
| Raw reference | `raw-a` / `sha256:0d4c6b74aca0b1ad1012fc115b0bf8c457da24f0c796eb32f122f92a8fff0579` | `raw-b` / `sha256:3f8d90512f1443164cbdba919fb7a11a31e455091d20ad2799ba25aef31408b6` |

Иллюстрация воспроизводимых входов: байты UTF-8 каждой строки без BOM и завершающего перевода строки. Общий вектор версий для `run-a1` и `run-b1`: `json-utf8-v1 / match-input-v1 / parser-v1 / normalizer-v1 / semantic-v1`. Время публикации и ссылки на подтверждённое членство поступают из синтетического envelope/evidence, а не вычисляются из checksum.

```jsonl
{"record":"s1-match-0001","upstream":"fixture-match-0001","map":"de_mirage","score":[13,9],"result":"W","player":"player-A","teammate":"player-B","kda":[18,12,4]}
{"record":"s2-record-77","upstream":"fixture-match-0001","map":"de_mirage","score":[13,9],"result":"W","player":"player-A","teammate":"player-B","kda":[18,12,4]}
```

- Повтор S1/v1 с теми же байтами возвращает R1 и не создаёт второй `run-a1`. Для отрицательной ветки заменить в первой строке только `[18,12,4]` на `[19,12,4]`; digest `sha256:ac47e935207bdac8c750230bd61d92b845dd35e01b8ab57b658e8c5fc07ac99e`. При прежнем S1/v1 доставка уходит в quarantine, R1 и `raw-a` остаются неизменными, канонического изменения нет.
- Replay `raw-a` с `parser-v2` вместо `parser-v1` даёт отдельный run. При том же содержательном результате он не меняет связь S1 → M-1 и не создаёт новую ревизию/вклад. После T3 replay не откатывает утверждённую коррекцию.

Ожидаемое состояние после R1: один `M-1` revision 1, association S1, evidence E1, match 13:9 W, `P-A` contribution 18/12/4; неизвестные не добавлены. После повторной доставки R1/v1: те же IDs/revisions и тот же агрегат, новых effect/contribution нет. После R2: тот же `M-1`, revision остаётся 1 при отсутствии нового canonical fact, две принятые source associations и два evidence refs; `M-2` не возникает. Профиль показывает один вклад 18/12/4 и generation G1. Два независимых источника для каждого продового матча этим не требуются.

### 5.2 Ник не подтверждает identity; неизвестный результат (V-02)

Вход R3 от синтетического S1: map `de_ancient`, дата с неизвестной точностью, nickname `Echo`, score отсутствует, result absent; нет подтверждённого SteamID/external identity для участника. Ник `Echo` также встречается в двух исторических nickname periods разных Person.

Ожидаемое состояние: receipt R3 и допустимое incomplete observation сохранены; время/результат/identity остаются `unknown` с provenance; обе nickname associations остаются неоднозначными. Никакая Person link, membership confirmation, match result, `0:0`, draw или нулевой вклад не создаются. Если прочие доказательства позволяют сохранить матч, он получает отдельный match ID или явно unresolved candidate по правилам review; в статистике результат и неизвестные поля не дают вклада. При недостаточном evidence merge — quarantine, не fuzzy auto-merge. Исправить можно лишь новыми подтверждёнными evidence/revisions.

### 5.3 Коррекция → одно новое поколение (V-05)

Исходное состояние — `M-1@1`, S1/S2 associations, `P-A kills=18`, опубликованная G1 с одним eligible contribution для этого матча. Уполномоченный синтетический администратор с действующим step-up/evidence исправляет kills `18 → 17`, command key `C-CORR-1`, ожидаемая revision 1.

Ожидаемое состояние после T3: одна `Correction K1`, `M-1@2`, прежнее значение и delta сохранены; G1 помечена stale, ровно один rebuild intent привязан к `M-1@2`. Повтор C-CORR-1 с тем же digest возвращает тот же результат, revision 2 не дублируется. После завершения T5 опубликована ровно одна следующая generation G2 для того же согласованного scope; G2 содержит 17 kills, не 35 и не 18+17; в G2 ровно один вклад от матча. G1 остаётся историческим поколением, но API сообщает G2. Неавторизованная коррекция или старая expected revision не меняют состояние.

### 5.4 Восстановление после revoke и delete (V-07)

Снимок B0 содержит активную сессию/grant пользователя Q, разрешённую запись `P-Q` с материалом `raw-q`, generation G0 и незавершённую обязательную операцию `O-1`. После B0 до сбоя произошли: T4 revoke Q (новая Access/Community revision), правомерное DP-06 удаление/ограничение `P-Q` и `raw-q` с зависимой invalidation, а также новое состояние O-1 (например, ожидает reconciliation).

Независимая recovery evidence после B0 подтверждает high-water revisions, deletion/suppression reference без удалённого payload и состояние обязательства/его operation ID. Ожидаемое восстановление: B0 загружен в закрытом режиме; старые session/grant не действуют; актуальные revoke и delete/restriction применены до любых профильных запросов/replay; `raw-q`, P-Q персональные payload и их производные значения отсутствуют либо законно ограничены/обезличены согласно решению, G0 помечена непригодной и rebuild не включает удалённый факт; O-1 восстановлена как незавершённое обязательство и проходит reconciliation без слепого внешнего повтора. Только после проверки целостности и этих условий доступ может открыться. При недоступной/неполной recovery evidence доступ остаётся закрытым, restore не PASS. Сам синтетический trace не доказывает независимость реального recovery-пути.

### 5.5 Минимальные наблюдаемые инварианты V-01–V-08

| Критерии | Проверяемое состояние модели |
|---|---|
| V-01 | Сквозная связь input digest → receipt → observation → match revision → contribution/generation → авторизованный API/profile; fixture ожидает 13:9 W и 18/12/4, и отсутствие не заданных метрик. |
| V-02 | Раздельные disposition accepted/incomplete/ineligible/quarantine; known facts сохранены; unknown не замещены. Полная сверка I-02–I-05/I-07/I-08 остаётся по официальному набору. |
| V-03 | Повтор и второй source дают один canonical match ID и один набор contributions; показать множества до/после. |
| V-04 | Guest/Candidate/VISA и revoked session не читают защищённые поля в UI и прямом API; внешний role не даёт grant; отказ не оставляет side effects. |
| V-05 | Expected revision + step-up/evidence; одна новая match revision, одна invalidation и ровно одна новая generation; запрещённая команда — без изменения. |
| V-06 | Outage/schema mismatch не удаляют принятую канонику; coverage/freshness интервал unknown; retry не дублирует receipt effect. |
| V-07 | Снимок старше revoke/delete/обязательства; fail-closed до сверки; нет возврата прав/payload; obligation сохранена. |
| V-08 | Отчёт фиксирует baseline/release SHA, версии входа/schema/rules/adapters, ожидаемые и фактические IDs/hashes, permission vector, команды и ограничения; синтетика не заявляется как latency/$0/integration/autonomy proof. |

## 6. Свойства для доказательства на выбранной СУБД/адаптерах

Этот список — план доказательств, не заявление о возможностях какой-либо СУБД.

1. **Atomic commit и CAS:** T2/T3/T4 и operation/receipt/outbox state действительно commit/rollback совместно; expected revision не допускает lost update при конкурентной записи. Проверить timeout после commit, до commit и неясный результат.
2. **Unique constraints под конкуренцией:** receipt/source association/contribution/handler receipt защищены от двух параллельных идентичных insert; конфликт одинакового key с другим digest обнаруживается, не заменяет данные.
3. **Isolation и deadlock/retry:** порядок чтения policy/revisions и записи даёт сериализуемую для инвариантов семантику или доказанный эквивалент; ретраи не создают двойной эффект и не обходят авторизацию.
4. **Cross-owner atomicity:** выбранный transaction coordinator реально включает закрытый набор owners/participants в одну транзакцию либо сценарий безопасно отклоняется. Нельзя эмулировать через серию API calls.
5. **Durable operation ledger:** intent не теряется при crash; lease expiry/fencing блокируют старый worker; receipt/checkpoint и локальный consumer effect атомарны; внешнее unknown не повторяется вслепую.
6. **Cursor/receipt recovery:** после crash любой cursor можно восстановить только из непрерывных durable dispositions; gaps, poison input и повторные страницы имеют определённое состояние.
7. **Generation publication:** согласованный cutoff/manifest, атомарная смена published pointer, предотвращение публикации старого job поверх нового, bounded resumable chunks и parity/hash на больших наборах.
8. **Raw object integrity:** DB reference не может считаться готовым до подтверждения object existence/digest; orphan detection/cleanup, bounded decode/compression, перенос и удаление могут быть завершены и сверены без скрытого источника истины.
9. **Backup/restore consistency:** snapshot согласует canonical rows, разрешённые objects, manifests, migrations/rules и независимый critical trace; показаны high-water/gap detection, DP-06 suppression поверх backup, fail-closed gate и фактическое соблюдение DP-07/FG-05.
10. **Retention/delete:** удаление применяется ко всем копиям/проекциям в пределах контроля; последующий import/reparse/restore не восстанавливает запрещённое. Доказать правомерный срок минимальных suppression/receipt/recovery records; backup window остаётся 30 дней.
11. **Precision and unknown representation:** выбранные типы/кодеки без потерь хранят external IDs, UTC instants, неизвестные даты/точность, большие значения счёта и digest; сортировка/pagination стабильны.
12. **Bounded resource behavior:** профильный запрос и replay имеют ограниченные страницы/chunks, предсказуемые индексы/стоимость, не вычисляют всю историю на каждый read; доказать бюджет для backup/archive growth по существующим gate, не предполагать бесплатность индексов/сжатия.
13. **Export/migration portability:** логический export сохраняет IDs, revisions, provenance, deletion/revoke high-water, pending obligations, generations/manifest и object checksums; adapter conformance и round-trip verify до cutover.

## 7. Нерешённые стыки и условия передачи

- **Backend contract:** DATA/CORE описывают command/event envelope, owner commit и receipts концептуально; этот файл не задаёт точные команды, события, схемы payload, event retention или lookup API. До 02.4 Backend и Data Core должны закрепить participant set, expected-revision coverage, unknown commit lookup и обработку исхода T2/T3. Любое расхождение решается в действующем контракте Backend, а не здесь.
- **Identity/membership evidence:** не выбраны допустимые evidence types, точные правила внешней identity exclusivity, границы неточного интервала и кто adjudicates конфликт передачи аккаунта. Community contract должен определить допустимые переходы; nickname не является fallback.
- **Cross-source match proof:** разрешённые providers, upstream match ID semantics и достаточные комбинации признаков не установлены для production. Fuzzy порог не задан; без доказательства — quarantine. Два подходящих разрешённых источника, покрытие, права, архивирование и ≤15 минут остаются 02.1.5/FG-03 блокерами.
- **Metric eligibility:** не конкретизированы утверждённые метрики, их eligibility для partial match/unknown identity/forfeit, знаменатели и округление. Не расширять продуктовые метрики этой моделью; зафиксировать конечный method version до fixtures.
- **Receipt/idempotency retention:** технический срок receipt и минимальная длительность semantic keys/suppression для допустимого replay не определены. Очистка не должна сделать повторный учёт возможным; retention не должна превращать suppression в скрытый архив персональных данных.
- **Restore authority/evidence:** независимый источник high-water/delete/rights/obligation evidence, его хранение/доступ, конфликт двух администраторов и утрата самой recovery evidence требуют архитектурного и операционного решения. Нет достаточного evidence — доступ закрыт; DP-07/FG-05 открыты.
- **Raw admission & deletion:** для каждого фактического источника перед admission нужны права/цель/бюджет, объектная гарантия удаления и план при отзыве права. DP-03 не снимает DP-06/07 и не даёт бессрочного права на личные данные.
- **Временные представления:** различие event instant, дата матча с неизвестной точностью, timezone источника и даты членства должно быть единообразно закреплено для нормализатора/Community/Matches.
- **API projection states:** точные DTO-коды freshness/partial/unknown/restricted и совместимость UI/API остаются 02.4/02.5; здесь описана только требуемая семантика.

## 8. Пределы и прослеживаемость

| Источник | Применение в этом контракте |
|---|---|
| PRODUCT.md 1.4 §§2–4, 6 | Все F01–F22 обязательны; F03/F04/F05/F12, общая история, несколько источников, один canonical match, provenance, неизвестные, CS2 5×5/forfeit и непрерывный профильный путь. |
| DATA_MODEL.md ID/AUTH/DP, особенно DP-03/06/07 | Подтверждённая identity, membership history, privacy/access, отдельные сроки primary/archive/backup, правомерное удаление и fail-closed restore. |
| ROADMAP.md 01.3/01.6, 02.2–02.6, 03.1–03.5, 04.2 | Synthetic oracle не импортирует legacy и не закрывает gate/WBS; V-01–V-08 остаются критериями будущей инженерной приёмки. |
| Architecture Skeleton DATA/CORE/DELIVERY | Owner boundaries, receipt/source association, revisions, atomic boundaries T1–T6, deterministic generation, outbox/receipt semantics, safe restore и limits из skeleton уточнены данными примера. |

Не меняются Backend commands/events, PRODUCT, DATA_MODEL, ROADMAP, WBS, benchmark, environments или FG statuses. Документ не содержит SQL, миграций, драйверов, физических схем, реальных данных или продуктового кода.
