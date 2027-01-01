import type {
  AdminAuditEntryDto,
  AdminLocaleTextDto,
  AdminPermissionsDto,
  AutomationControlDto,
  AutomationControlModeDto,
  CommunityAdminAuditResponseDto,
  CommunityAdminGrantSiteAdminRequestDto,
  CommunityAdminOverviewResponseDto,
  CommunityAdminReadinessResponseDto,
  CommunityAdminRevokeSiteAdminRequestDto,
  CommunityAdminRollbackControlRequestDto,
  CommunityAdminUpdateControlRequestDto,
  TechnicalGrantMemberDto,
} from '../../../packages/contracts/src/community-admin-http.ts';

export type CommunityAdminContext = Readonly<{ principalId: string; sessionId: string }>;

export type CommunityAdminAccessDecision =
  | Readonly<{
      allowed: true;
      accessRevision: string;
      actorRole: string;
      isSiteAdministrator: boolean;
      canManageAutomation: boolean;
      canGrantSiteAdmin: boolean;
      canViewAudit: boolean;
    }>
  | Readonly<{ allowed: false }>;

export interface CommunityAdminAccessPort {
  authorizeAdmin(context: CommunityAdminContext): Promise<CommunityAdminAccessDecision>;
}

export type AutomationControlDefinition = Readonly<{
  key: string;
  title: AdminLocaleTextDto;
  description: AdminLocaleTextDto;
  impact: AdminLocaleTextDto;
  mandatory: boolean;
  critical: boolean;
  defaultEnabled: boolean;
  defaultMode: AutomationControlModeDto;
  allowedModes: readonly AutomationControlModeDto[];
  dependsOn: readonly string[];
}>;

/**
 * Approved MAC-01–20 automation catalog derived strictly from PRODUCT.md (IF-01–IF-14, CR-02, MAC-06, MAC-08, MAC-16).
 */
export const AUTOMATION_CONTROL_CATALOG: readonly AutomationControlDefinition[] = Object.freeze([
  Object.freeze({
    key: 'security_access_revocation_guard',
    title: Object.freeze({
      ru: 'Обязательный отзыв доступа при выходе',
      uk: 'Обов’язкове відкликання доступу при виході',
      en: 'Mandatory access revocation guard',
    }),
    description: Object.freeze({
      ru: 'Неотключаемое правило безопасности (MAC-06, CR-02): прекращение членства немедленно отзывает сессии и создаёт обязательство внешнего отзыва.',
      uk: 'Невідключне правило безпеки (MAC-06, CR-02): припинення членства негайно відкликає сесії та створює зобов’язання зовнішнього відкликання.',
      en: 'Non-disableable security rule (MAC-06, CR-02): membership termination immediately revokes sessions and records mandatory external revocation.',
    }),
    impact: Object.freeze({
      ru: 'Защищает контур доступа MAD Core и не подлежит отключению.',
      uk: 'Захищає контур доступу MAD Core і не підлягає відключенню.',
      en: 'Protects the MAD Core access boundary and cannot be disabled.',
    }),
    mandatory: true,
    critical: true,
    defaultEnabled: true,
    defaultMode: 'enforced',
    allowedModes: Object.freeze(['enforced'] as const),
    dependsOn: Object.freeze([]),
  }),
  Object.freeze({
    key: 'security_audit_logging_guard',
    title: Object.freeze({
      ru: 'Неизменяемый журнал аудита (AUTH-07)',
      uk: 'Незмінний журнал аудиту (AUTH-07)',
      en: 'Immutable audit logging guard (AUTH-07)',
    }),
    description: Object.freeze({
      ru: 'Обязательная регистрация всех административных изменений, технических назначений и ошибок (MAC-06, MAC-10, IF-12).',
      uk: 'Обов’язкова реєстрація всіх адміністративних змін, технічних призначень і помилок (MAC-06, MAC-10, IF-12).',
      en: 'Mandatory recording of all administrative changes, technical grants, and errors (MAC-06, MAC-10, IF-12).',
    }),
    impact: Object.freeze({
      ru: 'Обеспечивает прослеживаемость действий и не подлежит отключению.',
      uk: 'Забезпечує простежуваність дій і не підлягає відключенню.',
      en: 'Guarantees action traceability and cannot be disabled.',
    }),
    mandatory: true,
    critical: true,
    defaultEnabled: true,
    defaultMode: 'enforced',
    allowedModes: Object.freeze(['enforced'] as const),
    dependsOn: Object.freeze([]),
  }),
  Object.freeze({
    key: 'cs2_match_publications',
    title: Object.freeze({
      ru: 'Публикация матчей CS2 (IF-01)',
      uk: 'Публікація матчів CS2 (IF-01)',
      en: 'CS2 match publications (IF-01)',
    }),
    description: Object.freeze({
      ru: 'Автоматическая или подтверждаемая публикация подтверждённых результатов матчей CS2 во внутренние каналы.',
      uk: 'Автоматична або підтверджувана публікація підтверджених результатів матчів CS2 у внутрішні канали.',
      en: 'Automatic or confirmed publication of verified CS2 match results to internal channels.',
    }),
    impact: Object.freeze({
      ru: 'Отключение публикаций НЕ останавливает канонический импорт и расчёт статистики (MAC-16).',
      uk: 'Вимкнення публікацій НЕ зупиняє канонічний імпорт і розрахунок статистики (MAC-16).',
      en: 'Disabling publications does NOT stop canonical match import or statistics calculation (MAC-16).',
    }),
    mandatory: false,
    critical: false,
    defaultEnabled: true,
    defaultMode: 'automatic',
    allowedModes: Object.freeze(['automatic', 'manual_confirm', 'disabled'] as const),
    dependsOn: Object.freeze([]),
  }),
  Object.freeze({
    key: 'cs2_daily_reports',
    title: Object.freeze({
      ru: 'Ежедневные отчёты CS2 (IF-11)',
      uk: 'Щоденні звіти CS2 (IF-11)',
      en: 'Daily CS2 reports (IF-11)',
    }),
    description: Object.freeze({
      ru: 'Формирование ежедневной сводки результатов при наличии подтверждённых матчей за период.',
      uk: 'Формування щоденного зведення результатів за наявності підтверджених матчів за період.',
      en: 'Generates a daily summary report when confirmed matches occurred during the period.',
    }),
    impact: Object.freeze({
      ru: 'Зависит от активного контура публикаций CS2 (MAC-08). Отключение не затрагивает архив матчей.',
      uk: 'Залежить від активного контуру публікацій CS2 (MAC-08). Вимкнення не зачіпає архів матчів.',
      en: 'Depends on active CS2 match publications (MAC-08). Disabling does not affect the match archive.',
    }),
    mandatory: false,
    critical: false,
    defaultEnabled: true,
    defaultMode: 'automatic',
    allowedModes: Object.freeze(['automatic', 'disabled'] as const),
    dependsOn: Object.freeze(['cs2_match_publications']),
  }),
  Object.freeze({
    key: 'calendar_event_announcements',
    title: Object.freeze({
      ru: 'Анонсы и напоминания календаря (IF-05)',
      uk: 'Анонси та нагадування календаря (IF-05)',
      en: 'Calendar announcements & reminders (IF-05)',
    }),
    description: Object.freeze({
      ru: 'Распространение анонсов и напоминаний о мероприятиях и тренировках сообщества.',
      uk: 'Поширення анонсів і нагадувань про заходи та тренування спільноти.',
      en: 'Distributes announcements and reminders for community events and practices.',
    }),
    impact: Object.freeze({
      ru: 'Отключение останавливает внешние анонсы, но сохраняет работу раздела Календарь.',
      uk: 'Вимкнення зупиняє зовнішні анонси, але зберігає роботу розділу Календар.',
      en: 'Disabling pauses external announcements while keeping the Calendar module active.',
    }),
    mandatory: false,
    critical: false,
    defaultEnabled: true,
    defaultMode: 'automatic',
    allowedModes: Object.freeze(['automatic', 'manual_confirm', 'disabled'] as const),
    dependsOn: Object.freeze([]),
  }),
  Object.freeze({
    key: 'media_highlight_moderation',
    title: Object.freeze({
      ru: 'Обработка медиа и хайлайтов (IF-07)',
      uk: 'Обробка медіа та хайлайтів (IF-07)',
      en: 'Media & highlights processing (IF-07)',
    }),
    description: Object.freeze({
      ru: 'Режим обработки предложенных ссылок из разрешённых источников: через модерацию или автоматически.',
      uk: 'Режим обробки запропонованих посилань із дозволених джерел: через модерацію або автоматично.',
      en: 'Processing mode for submitted links from permitted sources: moderated review or automatic.',
    }),
    impact: Object.freeze({
      ru: 'Сохраняет только ссылки и описания; несогласованное копирование медиафайлов запрещено.',
      uk: 'Зберігає лише посилання й описи; неузгоджене копіювання медіафайлів заборонено.',
      en: 'Stores links and descriptions only; unauthorized media copying remains prohibited.',
    }),
    mandatory: false,
    critical: false,
    defaultEnabled: true,
    defaultMode: 'manual_confirm',
    allowedModes: Object.freeze(['manual_confirm', 'automatic', 'disabled'] as const),
    dependsOn: Object.freeze([]),
  }),
  Object.freeze({
    key: 'membership_external_revocation_sync',
    title: Object.freeze({
      ru: 'Режим исполнения внешнего отзыва доступа (CR-02, IF-13)',
      uk: 'Режим виконання зовнішнього відкликання доступу (CR-02, IF-13)',
      en: 'External access revocation execution mode (CR-02, IF-13)',
    }),
    description: Object.freeze({
      ru: 'Выбор штатного автоматического или контролируемого ручного исполнения с проверкой фактического результата (MAC-20).',
      uk: 'Вибір штатного автоматичного або контрольованого ручного виконання з перевіркою фактичного результату (MAC-20).',
      en: 'Selects standard automatic execution or controlled manual execution with verified outcome check (MAC-20).',
    }),
    impact: Object.freeze({
      ru: 'Критическая настройка (MAC-09): обязательство отзыва сохраняется в любом режиме и не может быть отключено (CR-02, MAC-18).',
      uk: 'Критичне налаштування (MAC-09): зобов’язання відкликання зберігається в будь-якому режимі й не може бути вимкнено (CR-02, MAC-18).',
      en: 'Critical setting (MAC-09): revocation obligations persist in every mode and cannot be turned off (CR-02, MAC-18).',
    }),
    mandatory: false,
    critical: true,
    defaultEnabled: true,
    defaultMode: 'automatic',
    allowedModes: Object.freeze(['automatic', 'manual_verified'] as const),
    dependsOn: Object.freeze(['security_access_revocation_guard']),
  }),
  Object.freeze({
    key: 'technical_external_alerts',
    title: Object.freeze({
      ru: 'Внешние технические уведомления (IF-12)',
      uk: 'Зовнішні технічні сповіщення (IF-12)',
      en: 'External technical alerts (IF-12)',
    }),
    description: Object.freeze({
      ru: 'Отправка безопасных уведомлений об ошибках синхронизации в закрытый технический канал Discord.',
      uk: 'Надсилання безпечних сповіщень про помилки синхронізації у закритий технічний канал Discord.',
      en: 'Sends safe synchronization failure alerts to the private technical Discord channel.',
    }),
    impact: Object.freeze({
      ru: 'Отключение не останавливает внутреннюю регистрацию ошибок в журнале аудита (IF-12).',
      uk: 'Вимкнення не зупиняє внутрішню реєстрацію помилок у журналі аудиту (IF-12).',
      en: 'Disabling does not stop internal error recording in the audit log (IF-12).',
    }),
    mandatory: false,
    critical: false,
    defaultEnabled: true,
    defaultMode: 'automatic',
    allowedModes: Object.freeze(['automatic', 'disabled'] as const),
    dependsOn: Object.freeze(['security_audit_logging_guard']),
  }),
]);

export const AUTOMATION_CATALOG_BY_KEY: ReadonlyMap<string, AutomationControlDefinition> = new Map(
  AUTOMATION_CONTROL_CATALOG.map(def => [def.key, def]),
);

/** DATA_MODEL.md MAD-01.2.2 §4 & PRODUCT.md MAC-01/MAC-07 */
export const AUTOMATION_MANAGER_ROLES: ReadonlySet<string> = new Set(['MAD DAD', 'President']);
/** DATA_MODEL.md MAD-01.2.2 §4 & AUTH-05 */
export const SITE_ADMIN_GRANTOR_ROLES: ReadonlySet<string> = new Set(['MAD DAD', 'President', 'Vice-President']);
/** DATA_MODEL.md MAD-01.2.2 §4 & AUTH-07 */
export const AUDIT_VIEWER_ROLES: ReadonlySet<string> = new Set(['MAD DAD', 'President']);

export type StoredAutomationRow = Readonly<{
  controlKey: string;
  enabled: boolean;
  mode: AutomationControlModeDto;
  revision: number;
  previousEnabled: boolean | null;
  previousMode: AutomationControlModeDto | null;
  updatedAt: number | null;
}>;

export type ControlMutationStoreResult =
  | Readonly<{ outcome: 'updated'; row: StoredAutomationRow }>
  | Readonly<{ outcome: 'conflict' }>
  | Readonly<{ outcome: 'no_previous' }>
  | Readonly<{ outcome: 'aborted' }>;

export type SiteAdminGrantStoreResult =
  | Readonly<{ outcome: 'granted'; member: TechnicalGrantMemberDto }>
  | Readonly<{ outcome: 'not_found' }>
  | Readonly<{ outcome: 'conflict' }>
  | Readonly<{ outcome: 'aborted' }>;

export type SiteAdminRevokeStoreResult =
  | Readonly<{ outcome: 'revoked'; member: TechnicalGrantMemberDto }>
  | Readonly<{ outcome: 'not_found' | 'conflict' | 'aborted' }>;

export interface CommunityAdminStorePort {
  readAutomationControls(): Promise<readonly StoredAutomationRow[]>;
  updateAutomationControl(
    controlKey: string,
    actorRef: string,
    next: Readonly<{ expectedRevision: number; enabled: boolean; mode: AutomationControlModeDto; reason: string | null }>,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<ControlMutationStoreResult>;
  rollbackAutomationControl(
    controlKey: string,
    actorRef: string,
    expectedRevision: number,
    reason: string | null,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<ControlMutationStoreResult>;
  listTechnicalGrantMembers(): Promise<readonly TechnicalGrantMemberDto[]>;
  grantSiteAdministrator(
    actorRef: string,
    memberRef: string,
    idempotencyKey: string,
    note: string | null,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<SiteAdminGrantStoreResult>;
  revokeSiteAdministrator(actorRef: string, memberRef: string, idempotencyKey: string, reason: string, now: number, canCommit: () => Promise<boolean>): Promise<SiteAdminRevokeStoreResult>;
  listAuditEntries(limit: number): Promise<readonly AdminAuditEntryDto[]>;
  readOperationalReadiness(now: number): Promise<CommunityAdminReadinessResponseDto>;
}

export type CommunityAdminOverviewResult =
  | Readonly<{
      status: 'ready';
      permissions: AdminPermissionsDto;
      controls: readonly AutomationControlDto[];
      technicalGrants: readonly TechnicalGrantMemberDto[];
    }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityAdminControlMutationResult =
  | Readonly<{ status: 'updated' | 'rolled_back'; control: AutomationControlDto }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'restricted'; reason?: string }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityAdminGrantResult =
  | Readonly<{ status: 'granted'; member: TechnicalGrantMemberDto }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityAdminRevokeResult =
  | Readonly<{ status: 'revoked'; member: TechnicalGrantMemberDto }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'not_found' | 'conflict' | 'restricted' | 'unavailable' }>;

export type CommunityAdminAuditResult =
  | Readonly<{ status: 'ready' | 'empty'; items: readonly AdminAuditEntryDto[] }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityAdminReadinessResult =
  | Readonly<{ status: 'ok'; readiness: CommunityAdminReadinessResponseDto }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const MEMBER_REF_PATTERN = /^adm-member-[a-f0-9]{16,64}$/;
const MAX_REASON_LENGTH = 300;
const MAX_NOTE_LENGTH = 240;

function mergeControls(stored: readonly StoredAutomationRow[]): readonly AutomationControlDto[] {
  const byKey = new Map(stored.map(row => [row.controlKey, row]));
  return Object.freeze(AUTOMATION_CONTROL_CATALOG.map(def => {
    const row = byKey.get(def.key);
    const enabled = def.mandatory ? true : (row ? row.enabled : def.defaultEnabled);
    const mode = def.mandatory ? def.defaultMode : (row ? row.mode : def.defaultMode);
    const revision = row ? row.revision : 1;
    const canRollback = !def.mandatory && !!row && row.previousEnabled !== null && row.previousMode !== null;
    return Object.freeze({
      key: def.key,
      title: def.title,
      description: def.description,
      impact: def.impact,
      mandatory: def.mandatory,
      critical: def.critical,
      enabled,
      mode,
      allowedModes: def.allowedModes,
      dependsOn: def.dependsOn,
      revision,
      canRollback,
      updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    });
  }));
}

function cleanOptionalText(value: unknown, maxLength: number): string | null | undefined {
  if (value === undefined) return null;
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) return undefined;
  return trimmed;
}

export function validateControlDependencyTransition(
  controls: readonly AutomationControlDto[],
  targetKey: string,
  nextEnabled: boolean,
): string | null {
  const byKey = new Map(controls.map(c => [c.key, c]));
  const target = byKey.get(targetKey);
  if (!target) return 'unknown_control';
  if (nextEnabled) {
    for (const depKey of target.dependsOn) {
      const dep = byKey.get(depKey);
      if (!dep || !dep.enabled) return `dependency_disabled:${depKey}`;
    }
  } else {
    for (const candidate of controls) {
      if (candidate.key !== targetKey && candidate.enabled && candidate.dependsOn.includes(targetKey)) {
        return `dependent_control_active:${candidate.key}`;
      }
    }
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isCommunityAdminOverviewResponse(value: unknown): value is CommunityAdminOverviewResponseDto {
  if (!isRecord(value) || value.status !== 'ready') return false;
  if (!isRecord(value.permissions)) return false;
  const p = value.permissions;
  if (typeof p.canManageAutomation !== 'boolean'
    || typeof p.canGrantSiteAdmin !== 'boolean'
    || typeof p.canViewAudit !== 'boolean'
    || typeof p.actorRole !== 'string'
    || typeof p.isSiteAdministrator !== 'boolean') return false;
  if (!Array.isArray(value.controls) || !Array.isArray(value.technicalGrants)) return false;
  return true;
}

export function isCommunityAdminAuditResponse(value: unknown): value is CommunityAdminAuditResponseDto {
  if (!isRecord(value) || (value.status !== 'ready' && value.status !== 'empty')) return false;
  if (!Array.isArray(value.items)) return false;
  if (value.status === 'empty' && value.items.length !== 0) return false;
  if (value.status === 'ready' && value.items.length === 0) return false;
  return true;
}

export function isCommunityAdminReadinessResponse(value: unknown): value is CommunityAdminReadinessResponseDto {
  if (!isRecord(value) || (value.status !== 'ready' && value.status !== 'degraded')) return false;
  const recoveryEvidence = value.recoveryEvidence;
  if (!isRecord(recoveryEvidence)
    || (recoveryEvidence.status !== 'verified' && recoveryEvidence.status !== 'unknown')) return false;
  if (recoveryEvidence.status === 'unknown') {
    if (recoveryEvidence.backupCreatedAt !== null) return false;
  } else {
    if (typeof recoveryEvidence.backupCreatedAt !== 'string') return false;
    const timestamp = Date.parse(recoveryEvidence.backupCreatedAt);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== recoveryEvidence.backupCreatedAt) return false;
  }
  if (typeof value.schemaComplete !== 'boolean'
    || !Number.isSafeInteger(value.presentTablesCount)
    || !Number.isSafeInteger(value.expectedTablesCount)
    || !Array.isArray(value.missingTables)
    || typeof value.mandatoryGuardsEnforced !== 'boolean'
    || !isRecord(value.domainCounts)
    || !isRecord(value.policyTargets)
    || typeof value.checkedAt !== 'string') return false;
  return true;
}

export class CommunityAdminApplication {
  private readonly access: CommunityAdminAccessPort;
  private readonly store: CommunityAdminStorePort;
  private readonly now: () => number;

  constructor(access: CommunityAdminAccessPort, store: CommunityAdminStorePort, now: () => number = Date.now) {
    if (!access?.authorizeAdmin || !store?.readAutomationControls || !store?.updateAutomationControl
      || !store?.rollbackAutomationControl || !store?.listTechnicalGrantMembers
      || !store?.grantSiteAdministrator || !store?.revokeSiteAdministrator || !store?.listAuditEntries || !store?.readOperationalReadiness) {
      throw new TypeError('Community Admin requires trusted access and store ports');
    }
    this.access = access;
    this.store = store;
    this.now = now;
  }

  async overview(context: CommunityAdminContext): Promise<CommunityAdminOverviewResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted' };
    try {
      const storedControls = await this.store.readAutomationControls();
      const controls = mergeControls(storedControls);
      const technicalGrants = before.canGrantSiteAdmin || before.canManageAutomation
        ? await this.store.listTechnicalGrantMembers()
        : Object.freeze([]);
      const after = await this.authorize(context);
      if (!after || after.accessRevision !== before.accessRevision) return { status: 'restricted' };
      return {
        status: 'ready',
        permissions: Object.freeze({
          canManageAutomation: before.canManageAutomation,
          canGrantSiteAdmin: before.canGrantSiteAdmin,
          canViewAudit: before.canViewAudit,
          actorRole: before.actorRole,
          isSiteAdministrator: before.isSiteAdministrator,
        }),
        controls,
        technicalGrants,
      };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async updateControl(
    context: CommunityAdminContext,
    controlKey: string,
    input: unknown,
  ): Promise<CommunityAdminControlMutationResult> {
    const before = await this.authorize(context);
    if (!before || !before.canManageAutomation) return { status: 'restricted' };

    const def = AUTOMATION_CATALOG_BY_KEY.get(controlKey);
    if (!def) return { status: 'not_found' };
    if (def.mandatory) return { status: 'restricted', reason: 'mandatory_security_control' };

    if (!isRecord(input)) return { status: 'invalid', reason: 'invalid_payload' };
    const raw = input as Partial<CommunityAdminUpdateControlRequestDto>;
    if (!Number.isSafeInteger(raw.expectedRevision) || (raw.expectedRevision as number) < 1) {
      return { status: 'invalid', reason: 'invalid_expected_revision' };
    }
    if (typeof raw.enabled !== 'boolean') return { status: 'invalid', reason: 'invalid_enabled' };
    if (typeof raw.mode !== 'string' || !def.allowedModes.includes(raw.mode as AutomationControlModeDto)) {
      return { status: 'invalid', reason: 'invalid_mode' };
    }
    if (raw.enabled && raw.mode === 'disabled') {
      return { status: 'invalid', reason: 'mode_enabled_mismatch' };
    }
    if (!raw.enabled && def.allowedModes.includes('disabled') && raw.mode !== 'disabled') {
      return { status: 'invalid', reason: 'mode_enabled_mismatch' };
    }
    if (!raw.enabled && !def.allowedModes.includes('disabled')) {
      return { status: 'restricted', reason: 'control_cannot_be_disabled' };
    }
    if (def.critical && raw.confirmCritical !== true) {
      return { status: 'invalid', reason: 'critical_confirmation_required' };
    }
    const reason = cleanOptionalText(raw.reason, MAX_REASON_LENGTH);
    if (reason === undefined) return { status: 'invalid', reason: 'invalid_reason' };

    try {
      const currentControls = mergeControls(await this.store.readAutomationControls());
      const depError = validateControlDependencyTransition(currentControls, controlKey, raw.enabled);
      if (depError) return { status: 'invalid', reason: depError };

      const result = await this.store.updateAutomationControl(
        controlKey,
        context.principalId,
        { expectedRevision: raw.expectedRevision as number, enabled: raw.enabled, mode: raw.mode as AutomationControlModeDto, reason },
        this.now(),
        async () => {
          const check = await this.authorize(context);
          return !!check && check.canManageAutomation && check.accessRevision === before.accessRevision;
        },
      );
      if (result.outcome === 'aborted') return { status: 'restricted' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      if (result.outcome !== 'updated') return { status: 'invalid', reason: 'unexpected_outcome' };
      const after = await this.authorize(context);
      if (!after || !after.canManageAutomation || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      const merged = mergeControls([result.row]).find(c => c.key === controlKey)!;
      return { status: 'updated', control: merged };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async rollbackControl(
    context: CommunityAdminContext,
    controlKey: string,
    input: unknown,
  ): Promise<CommunityAdminControlMutationResult> {
    const before = await this.authorize(context);
    if (!before || !before.canManageAutomation) return { status: 'restricted' };

    const def = AUTOMATION_CATALOG_BY_KEY.get(controlKey);
    if (!def) return { status: 'not_found' };
    if (def.mandatory) return { status: 'restricted', reason: 'mandatory_security_control' };

    if (!isRecord(input)) return { status: 'invalid', reason: 'invalid_payload' };
    const raw = input as Partial<CommunityAdminRollbackControlRequestDto>;
    if (!Number.isSafeInteger(raw.expectedRevision) || (raw.expectedRevision as number) < 1) {
      return { status: 'invalid', reason: 'invalid_expected_revision' };
    }
    if (def.critical && raw.confirmCritical !== true) {
      return { status: 'invalid', reason: 'critical_confirmation_required' };
    }
    const reason = cleanOptionalText(raw.reason, MAX_REASON_LENGTH);
    if (reason === undefined) return { status: 'invalid', reason: 'invalid_reason' };

    try {
      const stored = await this.store.readAutomationControls();
      const targetRow = stored.find(r => r.controlKey === controlKey);
      if (!targetRow || targetRow.previousEnabled === null || targetRow.previousMode === null) {
        return { status: 'invalid', reason: 'no_previous_configuration' };
      }
      const currentControls = mergeControls(stored);
      const depError = validateControlDependencyTransition(currentControls, controlKey, targetRow.previousEnabled);
      if (depError) return { status: 'invalid', reason: depError };

      const result = await this.store.rollbackAutomationControl(
        controlKey,
        context.principalId,
        raw.expectedRevision as number,
        reason,
        this.now(),
        async () => {
          const check = await this.authorize(context);
          return !!check && check.canManageAutomation && check.accessRevision === before.accessRevision;
        },
      );
      if (result.outcome === 'aborted') return { status: 'restricted' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      if (result.outcome === 'no_previous') return { status: 'invalid', reason: 'no_previous_configuration' };
      const after = await this.authorize(context);
      if (!after || !after.canManageAutomation || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      const merged = mergeControls([result.row]).find(c => c.key === controlKey)!;
      return { status: 'rolled_back', control: merged };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async grantSiteAdmin(
    context: CommunityAdminContext,
    idempotencyKey: string,
    input: unknown,
  ): Promise<CommunityAdminGrantResult> {
    const before = await this.authorize(context);
    if (!before || !before.canGrantSiteAdmin) return { status: 'restricted' };
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_PATTERN.test(idempotencyKey)) {
      return { status: 'invalid', reason: 'invalid_idempotency_key' };
    }
    if (!isRecord(input)) return { status: 'invalid', reason: 'invalid_payload' };
    const raw = input as Partial<CommunityAdminGrantSiteAdminRequestDto>;
    if (typeof raw.memberRef !== 'string' || !MEMBER_REF_PATTERN.test(raw.memberRef)) {
      return { status: 'invalid', reason: 'invalid_member_ref' };
    }
    if (raw.confirmCritical !== true) {
      return { status: 'invalid', reason: 'critical_confirmation_required' };
    }
    const note = cleanOptionalText(raw.note, MAX_NOTE_LENGTH);
    if (note === undefined) return { status: 'invalid', reason: 'invalid_note' };

    try {
      const result = await this.store.grantSiteAdministrator(
        context.principalId,
        raw.memberRef,
        idempotencyKey,
        note,
        this.now(),
        async () => {
          const check = await this.authorize(context);
          return !!check && check.canGrantSiteAdmin && check.accessRevision === before.accessRevision;
        },
      );
      if (result.outcome === 'aborted') return { status: 'restricted' };
      if (result.outcome === 'not_found') return { status: 'not_found' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      const after = await this.authorize(context);
      if (!after || !after.canGrantSiteAdmin || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      return { status: 'granted', member: result.member };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async revokeSiteAdmin(context: CommunityAdminContext, idempotencyKey: string, input: unknown): Promise<CommunityAdminRevokeResult> {
    const before = await this.authorize(context);
    if (!before || !SITE_ADMIN_GRANTOR_ROLES.has(before.actorRole)) return { status: 'restricted' };
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_PATTERN.test(idempotencyKey)) return { status: 'invalid', reason: 'invalid_idempotency_key' };
    if (!isRecord(input)) return { status: 'invalid', reason: 'invalid_payload' };
    const raw = input as Partial<CommunityAdminRevokeSiteAdminRequestDto>;
    if (typeof raw.memberRef !== 'string' || !MEMBER_REF_PATTERN.test(raw.memberRef)) return { status: 'invalid', reason: 'invalid_member_ref' };
    if (raw.confirmCritical !== true) return { status: 'invalid', reason: 'critical_confirmation_required' };
    const reason = cleanOptionalText(raw.reason, MAX_REASON_LENGTH);
    if (!reason) return { status: 'invalid', reason: 'reason_required' };
    try {
      const result = await this.store.revokeSiteAdministrator(context.principalId, raw.memberRef, idempotencyKey, reason, this.now(), async () => {
        const check = await this.authorize(context);
        return !!check && SITE_ADMIN_GRANTOR_ROLES.has(check.actorRole) && check.accessRevision === before.accessRevision;
      });
      if (result.outcome === 'aborted') return { status: 'restricted' };
      if (result.outcome === 'not_found') return { status: 'not_found' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      if (result.outcome !== 'revoked') return { status: 'unavailable' };
      const after = await this.authorize(context);
      if (!after || !SITE_ADMIN_GRANTOR_ROLES.has(after.actorRole) || after.accessRevision !== before.accessRevision) return { status: 'restricted' };
      return { status: 'revoked', member: result.member };
    } catch { return { status: 'unavailable' }; }
  }

  async listAudit(context: CommunityAdminContext): Promise<CommunityAdminAuditResult> {
    const before = await this.authorize(context);
    if (!before || !before.canViewAudit) return { status: 'restricted' };
    try {
      const items = await this.store.listAuditEntries(100);
      const after = await this.authorize(context);
      if (!after || !after.canViewAudit || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      return { status: items.length === 0 ? 'empty' : 'ready', items };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async readiness(context: CommunityAdminContext): Promise<CommunityAdminReadinessResult> {
    const before = await this.authorize(context);
    if (!before || !before.canViewAudit) return { status: 'restricted' };
    try {
      const readiness = await this.store.readOperationalReadiness(this.now());
      const after = await this.authorize(context);
      if (!after || !after.canViewAudit || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      return { status: 'ok', readiness };
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async authorize(
    context: CommunityAdminContext,
  ): Promise<Extract<CommunityAdminAccessDecision, { allowed: true }> | null> {
    if (!context?.principalId || !context.sessionId) return null;
    try {
      const decision = await this.access.authorizeAdmin(context);
      return decision.allowed && decision.accessRevision ? decision : null;
    } catch {
      return null;
    }
  }
}
