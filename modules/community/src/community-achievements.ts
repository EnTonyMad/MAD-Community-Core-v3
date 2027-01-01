import type {
  AchievementCategoryDto,
  AchievementDatePrecisionDto,
  AchievementHolderOptionDto,
  AchievementLocaleTextDto,
  AchievementStatusDto,
  CommunityAchievementCreateRequestDto,
  CommunityAchievementDto,
  CommunityAchievementUpdateRequestDto,
  CommunityAchievementsListResponseDto,
  CommunityAchievementsCandidateProgressDto,
} from '../../../packages/contracts/src/community-achievements-http.ts';

export type CommunityAchievementsContext = Readonly<{ principalId: string; sessionId: string }>;

export type CommunityAchievementsAccessDecision =
  | Readonly<{ allowed: true; accessRevision: string; canManage: boolean }>
  | Readonly<{ allowed: false }>;

export interface CommunityAchievementsAccessPort {
  authorizeAchievements(context: CommunityAchievementsContext): Promise<CommunityAchievementsAccessDecision>;
}

export type NormalizedAchievementCreate = Readonly<{
  category: AchievementCategoryDto;
  title: AchievementLocaleTextDto;
  description: AchievementLocaleTextDto;
  holderMemberRef: string | null;
  metricValue: string | null;
  evidenceNote: string;
  achievedDate: string | null;
  datePrecision: AchievementDatePrecisionDto;
}>;

export type NormalizedAchievementUpdate = Readonly<{
  expectedRevision: number;
  status?: AchievementStatusDto;
  metricValue?: string | null;
  evidenceNote?: string;
  reason: string | null;
}>;

export type AchievementCreateStoreResult =
  | Readonly<{ outcome: 'created'; item: CommunityAchievementDto }>
  | Readonly<{ outcome: 'conflict' }>
  | Readonly<{ outcome: 'holder_not_found' }>
  | Readonly<{ outcome: 'aborted' }>;

export type AchievementUpdateStoreResult =
  | Readonly<{ outcome: 'updated'; item: CommunityAchievementDto }>
  | Readonly<{ outcome: 'not_found' }>
  | Readonly<{ outcome: 'conflict' }>
  | Readonly<{ outcome: 'aborted' }>;

export interface CommunityAchievementsCandidateReadPort {
  /** Reads only the caller's protected canonical historical profile; never grants an award. */
  readOwnCandidateProgress(context: CommunityAchievementsContext): Promise<CommunityAchievementsCandidateProgressDto>;
}

export interface CommunityAchievementsStorePort {
  listAchievements(includeArchived: boolean): Promise<readonly CommunityAchievementDto[]>;
  listHolderOptions(): Promise<readonly AchievementHolderOptionDto[]>;
  createAchievement(
    actorRef: string,
    idempotencyKey: string,
    input: NormalizedAchievementCreate,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<AchievementCreateStoreResult>;
  updateAchievement(
    achievementId: string,
    actorRef: string,
    input: NormalizedAchievementUpdate,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<AchievementUpdateStoreResult>;
}

export type CommunityAchievementsReadResult =
  | Readonly<{
      status: 'ready' | 'empty';
      items: readonly CommunityAchievementDto[];
      permissions: { readonly canManage: boolean };
      holders?: readonly AchievementHolderOptionDto[];
      candidateProgress: CommunityAchievementsCandidateProgressDto;
    }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityAchievementCreateResult =
  | Readonly<{ status: 'created'; item: CommunityAchievementDto }>
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityAchievementUpdateResult =
  | Readonly<{ status: 'updated'; item: CommunityAchievementDto }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

/** Strict leadership-only verification/recording (MAD DAD & President); zero invented role grants. */
export const ACHIEVEMENTS_MANAGER_ROLES: ReadonlySet<string> = new Set(['MAD DAD', 'President']);

type MadLegacyLocaleText = Readonly<{ ru: string; uk: string; en: string }>;
type MadLegacyEvidenceState = 'individual-unknown' | 'aggregate-only' | 'blocked' | 'manual-decision' | 'inactive';
type MadLegacyDefinition = Readonly<{
  id: string;
  name: MadLegacyLocaleText;
  criteria: MadLegacyLocaleText;
  tiers: readonly number[];
  evidenceState: MadLegacyEvidenceState;
}>;
type MadLegacyDefinitionGroup = Readonly<{ family: 'PATH' | 'SIGNS' | 'HONOR' | 'MADNESS' | 'GLORY'; definitions: readonly MadLegacyDefinition[] }>;

/** Themes and forms are approved orthogonal dimensions, not per-definition assignments. */
export const MAD_LEGACY_CATALOG_DIMENSIONS = Object.freeze({
  themes: Object.freeze(['LEGACY', 'COMBAT', 'BROTHERHOOD', 'SERVICE', 'JUNIOR', 'CULTURE', 'COMPETITION']),
  forms: Object.freeze(['Medal', 'Insignia', 'Order', 'Title', 'Trophy']),
  rarityAssignment: 'not-specified-per-definition',
});

/** Approved definition catalogue only: no persisted IDs, evidence, eligibility decisions, or grants. */
export const MAD_LEGACY_DEFINITION_CATALOG: readonly MadLegacyDefinitionGroup[] = Object.freeze([
  Object.freeze({ family: 'PATH', definitions: Object.freeze<readonly MadLegacyDefinition[]>([
    { id: 'P01', name: { ru: 'Стаж участия', uk: 'Тривалість участі', en: 'Membership time' }, criteria: { ru: 'Подтверждённые месяцы участия; оценка отключена до сверки наследуемых периодов. Предложенное округление не применяется.', uk: 'Підтверджені місяці участі; оцінювання вимкнено до звірки успадкованих періодів. Запропоноване округлення не застосовується.', en: 'Verified months of membership; evaluation is disabled until legacy periods are reconciled. The proposed rounding is not applied.' }, tiers: [3, 6, 12, 18, 24, 36, 60, 96, 120], evidenceState: 'blocked' },
    { id: 'P02', name: { ru: 'Матчи', uk: 'Матчі', en: 'Matches' }, criteria: { ru: 'Количество подтверждённых матчей.', uk: 'Кількість підтверджених матчів.', en: 'Count of verified matches.' }, tiers: [10, 50, 150, 300, 600], evidenceState: 'aggregate-only' },
    { id: 'P03', name: { ru: 'Победы', uk: 'Перемоги', en: 'Wins' }, criteria: { ru: 'Количество подтверждённых побед.', uk: 'Кількість підтверджених перемог.', en: 'Count of verified wins.' }, tiers: [5, 25, 75, 150, 300], evidenceState: 'aggregate-only' },
    { id: 'P04', name: { ru: 'Разные товарищи по команде', uk: 'Різні товариші по команді', en: 'Distinct teammates' }, criteria: { ru: 'Количество разных подтверждённых товарищей по команде.', uk: 'Кількість різних підтверджених товаришів по команді.', en: 'Count of distinct confirmed teammates.' }, tiers: [3, 5, 10, 15, 25], evidenceState: 'individual-unknown' },
    { id: 'P05', name: { ru: 'Матчи с одним товарищем', uk: 'Матчі з одним товаришем', en: 'Matches with one teammate' }, criteria: { ru: 'Подтверждённые матчи с одним и тем же товарищем по команде.', uk: 'Підтверджені матчі з тим самим товаришем по команді.', en: 'Verified matches with the same teammate.' }, tiers: [10, 30, 75, 150, 300], evidenceState: 'individual-unknown' },
    { id: 'P06', name: { ru: 'Командная связка MAD', uk: 'Командна зв’язка MAD', en: 'MAD team games' }, criteria: { ru: 'Матчи, где в одной команде играют не менее трёх участников MAD, включая обладателя.', uk: 'Матчі, де в одній команді грають щонайменше троє учасників MAD, включно з власником.', en: 'Matches with at least three MAD members on the same team, including the holder.' }, tiers: [10, 25, 50, 100, 200], evidenceState: 'individual-unknown' },
    { id: 'P07', name: { ru: 'Полная пятёрка MAD', uk: 'Повна п’ятірка MAD', en: 'Full MAD five' }, criteria: { ru: 'Подтверждённые матчи полной пятёрки MAD.', uk: 'Підтверджені матчі повної п’ятірки MAD.', en: 'Verified matches played by a full MAD five.' }, tiers: [1, 10, 25, 50, 100], evidenceState: 'individual-unknown' },
    { id: 'P08', name: { ru: 'Серия побед', uk: 'Серія перемог', en: 'Consecutive wins' }, criteria: { ru: 'Подтверждённые победы подряд; неизвестный исход прерывает последовательность.', uk: 'Підтверджені перемоги поспіль; невідомий результат перериває послідовність.', en: 'Verified consecutive wins; an unknown outcome breaks the sequence.' }, tiers: [3, 5, 7, 10, 15], evidenceState: 'individual-unknown' },
    { id: 'P09', name: { ru: 'Разные официальные карты', uk: 'Різні офіційні мапи', en: 'Distinct official maps' }, criteria: { ru: 'Разные официальные карты, на которых подтверждена победа.', uk: 'Різні офіційні мапи, на яких підтверджено перемогу.', en: 'Distinct official maps with a verified win.' }, tiers: [3, 5, 7], evidenceState: 'individual-unknown' },
    { id: 'P10', name: { ru: 'Принятые вклады', uk: 'Прийняті внески', en: 'Accepted contributions' }, criteria: { ru: 'Разные вклады, отдельно принятые уполномоченным решением.', uk: 'Різні внески, окремо прийняті уповноваженим рішенням.', en: 'Distinct contributions separately accepted by an authorized decision.' }, tiers: [1, 3, 5, 10], evidenceState: 'manual-decision' },
  ]) }),
  Object.freeze({ family: 'SIGNS', definitions: Object.freeze<readonly MadLegacyDefinition[]>([
    { id: 'S01', name: { ru: 'Основание сообщества', uk: 'Заснування спільноти', en: 'Community founding' }, criteria: { ru: 'Подтверждённая дата основания: 2018-06-17.', uk: 'Підтверджена дата заснування: 2018-06-17.', en: 'Verified founding date: 2018-06-17.' }, tiers: [], evidenceState: 'individual-unknown' },
    { id: 'S02', name: { ru: 'Старая школа', uk: 'Стара школа', en: 'Old school' }, criteria: { ru: 'Подтверждённое участие или активность в эпоху CS:S; границы эпохи не утверждены, определение неактивно.', uk: 'Підтверджена участь або активність в епоху CS:S; межі епохи не затверджені, визначення неактивне.', en: 'Verified membership or activity in the CS:S era; era bounds are unapproved, so this definition is inactive.' }, tiers: [], evidenceState: 'inactive' },
    { id: 'S03', name: { ru: 'Первый дуэльный турнир', uk: 'Перший дуельний турнір', en: 'First duel tournament' }, criteria: { ru: 'Первый подтверждённый участник турнира 1v1.', uk: 'Перший підтверджений учасник турніру 1v1.', en: 'First verified participant in a 1v1 tournament.' }, tiers: [], evidenceState: 'individual-unknown' },
    { id: 'S04', name: { ru: 'Первое поколение Junior', uk: 'Перше покоління Junior', en: 'First Junior generation' }, criteria: { ru: 'Подтверждённое поколение Junior от декабря 2018 года.', uk: 'Підтверджене покоління Junior від грудня 2018 року.', en: 'Verified Junior generation from December 2018.' }, tiers: [], evidenceState: 'individual-unknown' },
    { id: 'S05', name: { ru: 'Совместный отчёт', uk: 'Спільний звіт', en: 'Joint game report' }, criteria: { ru: 'Подтверждённый совместный игровой отчёт от 2019-01-27.', uk: 'Підтверджений спільний ігровий звіт від 2019-01-27.', en: 'Verified joint game report dated 2019-01-27.' }, tiers: [], evidenceState: 'individual-unknown' },
    { id: 'S06', name: { ru: 'Повышение Junior', uk: 'Підвищення Junior', en: 'Junior promotion' }, criteria: { ru: 'Официальное подтверждённое повышение участника Junior.', uk: 'Офіційне підтверджене підвищення учасника Junior.', en: 'An officially verified Junior promotion.' }, tiers: [], evidenceState: 'individual-unknown' },
    { id: 'S07', name: { ru: 'Убийства за матч', uk: 'Вбивства за матч', en: 'Kills per match' }, criteria: { ru: 'Убийства в одном подтверждённом матче.', uk: 'Вбивства в одному підтвердженому матчі.', en: 'Kills in one verified match.' }, tiers: [30, 40, 50], evidenceState: 'aggregate-only' },
    { id: 'S08', name: { ru: 'Подтверждённое возвращение', uk: 'Підтверджене повернення', en: 'Verified rejoin' }, criteria: { ru: 'Официальное возвращение после перерыва в участии не менее 180 дней.', uk: 'Офіційне повернення після перерви в участі щонайменше 180 днів.', en: 'An official rejoin after a membership gap of at least 180 days.' }, tiers: [], evidenceState: 'individual-unknown' },
  ]) }),
  Object.freeze({ family: 'HONOR', definitions: Object.freeze<readonly MadLegacyDefinition[]>([
    { id: 'H01', name: { ru: 'Орден MAD', uk: 'Орден MAD', en: 'Order of MAD' }, criteria: { ru: 'Высший знак за исключительный вклад; только мотивированное решение уполномоченного лица.', uk: 'Найвища відзнака за винятковий внесок; лише вмотивоване рішення уповноваженої особи.', en: 'Highest honor for exceptional contribution; requires a reasoned authorized decision.' }, tiers: [], evidenceState: 'manual-decision' },
    { id: 'H02', name: { ru: 'Верность', uk: 'Вірність', en: 'Loyalty' }, criteria: { ru: 'Требуются подтверждённые основания и мотивированное решение уполномоченного лица.', uk: 'Потрібні підтверджені підстави та вмотивоване рішення уповноваженої особи.', en: 'Requires verified evidence and a reasoned authorized decision.' }, tiers: [], evidenceState: 'manual-decision' },
    { id: 'H03', name: { ru: 'Созидание', uk: 'Творення', en: 'Creation' }, criteria: { ru: 'Требуются подтверждённые основания и мотивированное решение уполномоченного лица.', uk: 'Потрібні підтверджені підстави та вмотивоване рішення уповноваженої особи.', en: 'Requires verified evidence and a reasoned authorized decision.' }, tiers: [], evidenceState: 'manual-decision' },
    { id: 'H04', name: { ru: 'Братство', uk: 'Братерство', en: 'Brotherhood' }, criteria: { ru: 'Требуются подтверждённые основания и мотивированное решение уполномоченного лица.', uk: 'Потрібні підтверджені підстави та вмотивоване рішення уповноваженої особи.', en: 'Requires verified evidence and a reasoned authorized decision.' }, tiers: [], evidenceState: 'manual-decision' },
    { id: 'H05', name: { ru: 'Наставничество', uk: 'Наставництво', en: 'Mentorship' }, criteria: { ru: 'Успешное наставничество с подтверждённым результатом; нужно мотивированное решение уполномоченного лица.', uk: 'Успішне наставництво з підтвердженим результатом; потрібне вмотивоване рішення уповноваженої особи.', en: 'Successful mentorship with a verified outcome; requires a reasoned authorized decision.' }, tiers: [], evidenceState: 'manual-decision' },
  ]) }),
  Object.freeze({ family: 'MADNESS', definitions: Object.freeze<readonly MadLegacyDefinition[]>([
    { id: 'M01', name: { ru: 'Мемолог', uk: 'Мемолог', en: 'Memologist' }, criteria: { ru: 'Оригинальный признанный мем; нужны подтверждённое основание и уполномоченное решение.', uk: 'Оригінальний визнаний мем; потрібні підтверджена підстава та уповноважене рішення.', en: 'An original recognized meme; requires verified evidence and an authorized decision.' }, tiers: [], evidenceState: 'manual-decision' },
    { id: 'M02', name: { ru: 'Цитата сообщества', uk: 'Цитата спільноти', en: 'Community quote' }, criteria: { ru: 'Признанная фраза; нужны подтверждённое основание и уполномоченное решение.', uk: 'Визнана фраза; потрібні підтверджена підстава та уповноважене рішення.', en: 'A recognized phrase; requires verified evidence and an authorized decision.' }, tiers: [], evidenceState: 'manual-decision' },
    { id: 'M03', name: { ru: 'Знаковое событие', uk: 'Знакова подія', en: 'Iconic event' }, criteria: { ru: 'Необычное знаковое событие; нужны подтверждённое основание и уполномоченное решение.', uk: 'Незвична знакова подія; потрібні підтверджена підстава та уповноважене рішення.', en: 'An iconic unusual event; requires verified evidence and an authorized decision.' }, tiers: [], evidenceState: 'manual-decision' },
    { id: 'M04', name: { ru: 'Закрытое определение M04', uk: 'Закрите визначення M04', en: 'Restricted definition M04' }, criteria: { ru: 'Неактивно; критерии не опубликованы.', uk: 'Неактивно; критерії не оприлюднені.', en: 'Inactive; criteria are not published.' }, tiers: [], evidenceState: 'inactive' },
    { id: 'M05', name: { ru: 'Закрытое определение M05', uk: 'Закрите визначення M05', en: 'Restricted definition M05' }, criteria: { ru: 'Неактивно; критерии не опубликованы.', uk: 'Неактивно; критерії не оприлюднені.', en: 'Inactive; criteria are not published.' }, tiers: [], evidenceState: 'inactive' },
  ]) }),
  Object.freeze({ family: 'GLORY', definitions: Object.freeze<readonly MadLegacyDefinition[]>([
    { id: 'G01', name: { ru: 'Победа в турнире', uk: 'Перемога в турнірі', en: 'Tournament winner' }, criteria: { ru: 'Подтверждённая победа в официальном турнире.', uk: 'Підтверджена перемога в офіційному турнірі.', en: 'A verified win in an official tournament.' }, tiers: [], evidenceState: 'individual-unknown' },
    { id: 'G02', name: { ru: 'Лауреат года MAD', uk: 'Лауреат року MAD', en: 'MAD Award laureate' }, criteria: { ru: 'Утверждённая годовая награда MAD; повторно — только за отдельное событие и номинацию. Исторические лауреаты требуют подтверждения.', uk: 'Затверджена річна нагорода MAD; повторно — лише за окрему подію та номінацію. Історичні лауреати потребують підтвердження.', en: 'An approved annual MAD award; repeat only for a distinct event and nomination. Historical recipients require evidence.' }, tiers: [], evidenceState: 'manual-decision' },
  ]) }),
]);

const CATEGORIES: ReadonlySet<string> = new Set(['record', 'milestone', 'community_award']);
const DATE_PRECISIONS: ReadonlySet<string> = new Set(['day', 'month', 'year', 'unknown']);
const STATUSES: ReadonlySet<string> = new Set(['verified', 'archived']);
const ACHIEVEMENT_ID_PATTERN = /^ach-[a-z0-9-]{4,80}$/;
const HOLDER_REF_PATTERN = /^ach-member-[a-f0-9]{16,64}$/;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

function cleanOptionalText(value: unknown, maxLength: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) return undefined;
  return trimmed;
}

function validateLocaleText(value: unknown, maxLength: number): AchievementLocaleTextDto | null {
  if (!isRecord(value)) return null;
  const ru = cleanText(value.ru, maxLength);
  const uk = cleanText(value.uk, maxLength);
  const en = cleanText(value.en, maxLength);
  if (!ru || !uk || !en) return null;
  return Object.freeze({ ru, uk, en });
}

function isValidDateForPrecision(date: string | null, precision: AchievementDatePrecisionDto): boolean {
  if (precision === 'unknown') return date === null;
  if (typeof date !== 'string') return false;
  if (precision === 'year') {
    if (!/^\d{4}$/.test(date)) return false;
    const y = Number(date);
    return y >= 2018 && y <= 2100;
  }
  if (precision === 'month') {
    if (!/^\d{4}-\d{2}$/.test(date)) return false;
    const y = Number(date.slice(0, 4));
    const m = Number(date.slice(5, 7));
    return y >= 2018 && y <= 2100 && m >= 1 && m <= 12;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  if (y < 2018 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

export function validateAchievementCreate(
  input: unknown,
): { ok: true; value: NormalizedAchievementCreate } | { ok: false; reason: string } {
  if (!isRecord(input)) return { ok: false, reason: 'invalid_payload' };
  const raw = input as Partial<CommunityAchievementCreateRequestDto>;
  if (typeof raw.category !== 'string' || !CATEGORIES.has(raw.category)) {
    return { ok: false, reason: 'invalid_category' };
  }
  const title = validateLocaleText(raw.title, 120);
  if (!title) return { ok: false, reason: 'invalid_title' };
  const description = validateLocaleText(raw.description, 1000);
  if (!description) return { ok: false, reason: 'invalid_description' };
  const evidenceNote = cleanText(raw.evidenceNote, 240);
  if (!evidenceNote) return { ok: false, reason: 'evidence_required' };

  let holderMemberRef: string | null = null;
  if (raw.holderMemberRef !== undefined && raw.holderMemberRef !== null && raw.holderMemberRef !== '') {
    if (typeof raw.holderMemberRef !== 'string' || !HOLDER_REF_PATTERN.test(raw.holderMemberRef)) {
      return { ok: false, reason: 'invalid_holder_ref' };
    }
    holderMemberRef = raw.holderMemberRef;
  }

  const metricValue = raw.metricValue === undefined ? null : cleanOptionalText(raw.metricValue, 80);
  if (metricValue === undefined) return { ok: false, reason: 'invalid_metric_value' };

  if (typeof raw.datePrecision !== 'string' || !DATE_PRECISIONS.has(raw.datePrecision)) {
    return { ok: false, reason: 'invalid_date_precision' };
  }
  const datePrecision = raw.datePrecision as AchievementDatePrecisionDto;
  const achievedDate = raw.achievedDate === undefined || raw.achievedDate === null || raw.achievedDate === ''
    ? null
    : typeof raw.achievedDate === 'string'
      ? raw.achievedDate.trim()
      : '__invalid__';
  if (achievedDate === '__invalid__' || !isValidDateForPrecision(achievedDate, datePrecision)) {
    return { ok: false, reason: 'invalid_achieved_date' };
  }

  return {
    ok: true,
    value: Object.freeze({
      category: raw.category as AchievementCategoryDto,
      title,
      description,
      holderMemberRef,
      metricValue,
      evidenceNote,
      achievedDate,
      datePrecision,
    }),
  };
}

export function validateAchievementUpdate(
  input: unknown,
): { ok: true; value: NormalizedAchievementUpdate } | { ok: false; reason: string } {
  if (!isRecord(input)) return { ok: false, reason: 'invalid_payload' };
  const raw = input as Partial<CommunityAchievementUpdateRequestDto>;
  if (!Number.isSafeInteger(raw.expectedRevision) || (raw.expectedRevision as number) < 1) {
    return { ok: false, reason: 'invalid_expected_revision' };
  }
  let status: AchievementStatusDto | undefined;
  if (raw.status !== undefined) {
    if (typeof raw.status !== 'string' || !STATUSES.has(raw.status)) return { ok: false, reason: 'invalid_status' };
    status = raw.status as AchievementStatusDto;
  }
  let metricValue: string | null | undefined;
  if (raw.metricValue !== undefined) {
    const cleaned = cleanOptionalText(raw.metricValue, 80);
    if (cleaned === undefined) return { ok: false, reason: 'invalid_metric_value' };
    metricValue = cleaned;
  }
  let evidenceNote: string | undefined;
  if (raw.evidenceNote !== undefined) {
    const cleaned = cleanText(raw.evidenceNote, 240);
    if (!cleaned) return { ok: false, reason: 'evidence_required' };
    evidenceNote = cleaned;
  }
  const reason = raw.reason === undefined ? null : cleanOptionalText(raw.reason, 300);
  if (reason === undefined) return { ok: false, reason: 'invalid_reason' };

  if (status === undefined && metricValue === undefined && evidenceNote === undefined) {
    return { ok: false, reason: 'empty_update' };
  }

  return {
    ok: true,
    value: Object.freeze({
      expectedRevision: raw.expectedRevision as number,
      ...(status !== undefined ? { status } : {}),
      ...(metricValue !== undefined ? { metricValue } : {}),
      ...(evidenceNote !== undefined ? { evidenceNote } : {}),
      reason,
    }),
  };
}

export function isCommunityAchievementsListResponse(value: unknown): value is CommunityAchievementsListResponseDto {
  if (!isRecord(value)) return false;
  if (value.status !== 'ready' && value.status !== 'empty') return false;
  if (!Array.isArray(value.items)) return false;
  if (value.status === 'empty' && value.items.length !== 0) return false;
  if (value.status === 'ready' && value.items.length === 0) return false;
  if (!isRecord(value.permissions) || typeof value.permissions.canManage !== 'boolean') return false;
  const progress = value.candidateProgress;
  if (progress === undefined) return true;
  if (!isRecord(progress) || !['available', 'unknown'].includes(String(progress.status)) || progress.scope !== 'historical') return false;
  for (const key of ['p02Matches', 'p03Wins', 'p08LongestWinStreak', 's07MaximumObservedKills'] as const) {
    const metric = progress[key];
    if (!isRecord(metric) || !['observed', 'unknown'].includes(String(metric.status))) return false;
    for (const field of ['value', 'knownMatches', 'totalMatches'] as const) {
      const number = metric[field];
      if (number !== null && (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0)) return false;
    }
    if (metric.status === 'unknown' && (metric.value !== null || metric.knownMatches !== null || metric.totalMatches !== null)) return false;
    if (metric.status === 'observed' && (typeof metric.value !== 'number' || typeof metric.knownMatches !== 'number' || typeof metric.totalMatches !== 'number' || metric.knownMatches > metric.totalMatches)) return false;
  }
  const p03 = progress.p03Wins as Record<string, unknown>;
  if (p03.status === 'observed' && (typeof p03.value !== 'number' || typeof p03.knownMatches !== 'number' || p03.value > p03.knownMatches)) return false;
  const p08 = progress.p08LongestWinStreak as Record<string, unknown>;
  if (p08.status === 'observed' && (typeof p08.value !== 'number' || typeof p08.knownMatches !== 'number' || p08.value > p08.knownMatches)) return false;
  return true;
}

export function unknownCandidateProgress(): CommunityAchievementsCandidateProgressDto {
  const unknown = Object.freeze({ status: 'unknown' as const, value: null, knownMatches: null, totalMatches: null });
  return Object.freeze({ status: 'unknown', scope: 'historical', p02Matches: unknown, p03Wins: unknown, p08LongestWinStreak: unknown, s07MaximumObservedKills: unknown });
}

export class CommunityAchievementsApplication {
  private readonly access: CommunityAchievementsAccessPort;
  private readonly store: CommunityAchievementsStorePort;
  private readonly now: () => number;
  private readonly candidateRead: CommunityAchievementsCandidateReadPort | undefined;

  constructor(
    access: CommunityAchievementsAccessPort,
    store: CommunityAchievementsStorePort,
    now: () => number = Date.now,
    candidateRead?: CommunityAchievementsCandidateReadPort,
  ) {
    if (!access?.authorizeAchievements || !store?.listAchievements || !store?.listHolderOptions
      || !store?.createAchievement || !store?.updateAchievement) {
      throw new TypeError('Community Achievements requires trusted access and store ports');
    }
    this.access = access;
    this.store = store;
    this.now = now;
    this.candidateRead = candidateRead;
  }

  async list(context: CommunityAchievementsContext): Promise<CommunityAchievementsReadResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted' };
    try {
      const items = await this.store.listAchievements(before.canManage);
      const holders = before.canManage ? await this.store.listHolderOptions() : undefined;
      const candidateProgress = this.candidateRead
        ? await this.candidateRead.readOwnCandidateProgress(context)
        : unknownCandidateProgress();
      const after = await this.authorize(context);
      if (!after || after.accessRevision !== before.accessRevision || after.canManage !== before.canManage) {
        return { status: 'restricted' };
      }
      return {
        status: items.length === 0 ? 'empty' : 'ready',
        items,
        permissions: Object.freeze({ canManage: before.canManage }),
        ...(holders !== undefined ? { holders } : {}),
        candidateProgress,
      };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async create(
    context: CommunityAchievementsContext,
    idempotencyKey: string,
    input: unknown,
  ): Promise<CommunityAchievementCreateResult> {
    const before = await this.authorize(context);
    if (!before || !before.canManage) return { status: 'restricted' };
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_PATTERN.test(idempotencyKey)) {
      return { status: 'invalid', reason: 'invalid_idempotency_key' };
    }
    const validated = validateAchievementCreate(input);
    if (!validated.ok) return { status: 'invalid', reason: validated.reason };
    try {
      const result = await this.store.createAchievement(
        context.principalId,
        idempotencyKey,
        validated.value,
        this.now(),
        async () => {
          const check = await this.authorize(context);
          return !!check && check.canManage && check.accessRevision === before.accessRevision;
        },
      );
      if (result.outcome === 'aborted') return { status: 'restricted' };
      if (result.outcome === 'holder_not_found') return { status: 'not_found' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      const after = await this.authorize(context);
      if (!after || !after.canManage || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      return { status: 'created', item: result.item };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async update(
    context: CommunityAchievementsContext,
    achievementId: string,
    input: unknown,
  ): Promise<CommunityAchievementUpdateResult> {
    const before = await this.authorize(context);
    if (!before || !before.canManage) return { status: 'restricted' };
    if (typeof achievementId !== 'string' || !ACHIEVEMENT_ID_PATTERN.test(achievementId)) {
      return { status: 'invalid', reason: 'invalid_achievement_id' };
    }
    const validated = validateAchievementUpdate(input);
    if (!validated.ok) return { status: 'invalid', reason: validated.reason };
    try {
      const result = await this.store.updateAchievement(
        achievementId,
        context.principalId,
        validated.value,
        this.now(),
        async () => {
          const check = await this.authorize(context);
          return !!check && check.canManage && check.accessRevision === before.accessRevision;
        },
      );
      if (result.outcome === 'aborted') return { status: 'restricted' };
      if (result.outcome === 'not_found') return { status: 'not_found' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      const after = await this.authorize(context);
      if (!after || !after.canManage || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      return { status: 'updated', item: result.item };
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async authorize(
    context: CommunityAchievementsContext,
  ): Promise<Extract<CommunityAchievementsAccessDecision, { allowed: true }> | null> {
    if (!context?.principalId || !context.sessionId) return null;
    try {
      const decision = await this.access.authorizeAchievements(context);
      return decision.allowed && decision.accessRevision ? decision : null;
    } catch {
      return null;
    }
  }
}
