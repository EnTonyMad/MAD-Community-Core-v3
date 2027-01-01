import React, { useEffect, useRef, useState } from 'react';
import type { Locale } from './community-life-model.mjs';
import type {
  AdminAuditEntryDto,
  AdminAuditSourceDto,
  AutomationControlDto,
  AutomationControlModeDto,
  CommunityAdminOverviewResponseDto,
  CommunityAdminReadinessResponseDto,
} from '../../../../packages/contracts/src/community-admin-http.ts';
import {
  isCommunityAdminAuditResponse,
  isCommunityAdminOverviewResponse,
  isCommunityAdminReadinessResponse,
} from '../../../../modules/community/src/community-admin.ts';
import { InfoCell, InfoGrid } from '../info-cell.tsx';
import './community-life.css';

const ADMIN_OVERVIEW_PATH = '/api/admin/overview';
const ADMIN_AUDIT_PATH = '/api/admin/audit';
const ADMIN_READINESS_PATH = '/api/admin/readiness';

type Tab = 'automation' | 'grants' | 'audit' | 'operations';

const copy = {
  ru: {
    trigger: 'Админ',
    triggerAria: 'Открыть панель управления администратора',
    eyebrow: 'F11 · УПРАВЛЕНИЕ И АВТОМАТИЗАЦИЯ',
    title: 'Панель администратора MAD',
    subtitle: 'Контроль автоматизации (MAC-01–20), технические полномочия (AUTH-05) и неизменяемый аудит (AUTH-07). Не дублирует контекстное управление в разделах.',
    close: 'Закрыть',
    refresh: 'Обновить',
    tabAutomation: 'Автоматизация',
    tabGrants: 'Техдоступ',
    tabAudit: 'Журнал аудита',
    roleLabel: 'Ваша роль',
    siteAdminYes: 'Да (Site Administrator)',
    siteAdminNo: 'Нет',
    siteAdminLabel: 'Техполномочие',
    mandatoryBadge: 'Обязательная защита · MAC-06',
    criticalBadge: 'Критическая настройка · MAC-09',
    enabled: 'Включено',
    disabled: 'Выключено',
    modeLabel: 'Режим',
    revisionLabel: 'Ревизия',
    dependsLabel: 'Зависит от',
    impactLabel: 'Последствия',
    reasonPlaceholder: 'Причина изменения (для журнала аудита)',
    confirmCriticalLabel: 'Подтверждаю критическое изменение конфигурации (AUTH-06 / MAC-09)',
    applyButton: 'Применить',
    rollbackButton: 'Откатить',
    readOnlyAutomation: 'Изменение правил автоматизации доступно только MAD DAD и President (MAC-01).',
    grantsTitle: 'Назначение Site Administrator (AUTH-05)',
    grantsNote: 'Site Administrator — независимое техническое полномочие (Хроника, технический журнал, интеграции). Не предоставляет организационных прав по Хартии.',
    grantsActive: 'Действующий Site Administrator',
    grantsNone: 'Не назначен',
    grantTargetLabel: 'Активный участник MAD',
    grantNoteLabel: 'Основание назначения (необязательно)',
    grantConfirmLabel: 'Подтверждаю назначение технического полномочия Site Administrator (AUTH-06)',
    grantConfirmTargetLabel: 'Подтверждение будет применено к',
    grantButton: 'Назначить Site Administrator',
    noEligibleGrants: 'Нет доступных участников для назначения.',
    revokeReasonLabel: 'Причина отзыва', revokeConfirmLabel: 'Подтверждаю отзыв Site Administrator', revokeButton: 'Отозвать Site Administrator', revokedOk: 'Полномочие отозвано и записано в журнал аудита.',
    auditTitle: 'Неизменяемый технический журнал (AUTH-07)',
    auditNote: 'Записи журнала защищены от редактирования и удаления через панель управления.',
    auditFilter: 'Категория',
    auditAll: 'Все категории',
    auditEmpty: 'Записей аудита пока нет.',
    auditLoading: 'Загружаем журнал аудита…',
    auditUnavailable: 'Журнал аудита недоступен для текущей роли.',
    savedOk: 'Изменение сохранено и зафиксировано в журнале аудита.',
    rolledBackOk: 'Восстановлена предыдущая допустимая конфигурация (MAC-11).',
    grantedOk: 'Полномочие Site Administrator назначено и записано в журнал аудита.',
    conflictErr: 'Конфигурация изменилась параллельно (MAC-19). Обновите панель и повторите.',
    criticalErr: 'Требуется явное подтверждение критического изменения (MAC-09 / AUTH-06).',
    dependencyErr: 'Операция отклонена проверкой зависимостей автоматизаций (MAC-08).',
    genericErr: 'Не удалось выполнить операцию.',
    modes: {
      enforced: 'Обязательно (неотключаемо)',
      automatic: 'Автоматически',
      manual_confirm: 'С подтверждением',
      manual_verified: 'Ручной контроль с проверкой',
      disabled: 'Отключено',
    },
    sources: {
      automation_control: 'Автоматизация',
      technical_grant: 'Техдоступ',
      chronicle: 'Хроника',
      media_moderation: 'Медиа',
      achievements: 'Достижения',
    },
  },
  uk: {
    trigger: 'Адмін',
    triggerAria: 'Відкрити панель керування адміністратора',
    eyebrow: 'F11 · КЕРУВАННЯ ТА АВТОМАТИЗАЦІЯ',
    title: 'Панель адміністратора MAD',
    subtitle: 'Контроль автоматизації (MAC-01–20), технічні повноваження (AUTH-05) і незмінний аудит (AUTH-07). Не дублює контекстне керування в розділах.',
    close: 'Закрити',
    refresh: 'Оновити',
    tabAutomation: 'Автоматизація',
    tabGrants: 'Техдоступ',
    tabAudit: 'Журнал аудиту',
    roleLabel: 'Ваша роль',
    siteAdminYes: 'Так (Site Administrator)',
    siteAdminNo: 'Ні',
    siteAdminLabel: 'Техповноваження',
    mandatoryBadge: 'Обов’язковий захист · MAC-06',
    criticalBadge: 'Критичне налаштування · MAC-09',
    enabled: 'Увімкнено',
    disabled: 'Вимкнено',
    modeLabel: 'Режим',
    revisionLabel: 'Ревізія',
    dependsLabel: 'Залежить від',
    impactLabel: 'Наслідки',
    reasonPlaceholder: 'Причина зміни (для журналу аудиту)',
    confirmCriticalLabel: 'Підтверджую критичну зміну конфігурації (AUTH-06 / MAC-09)',
    applyButton: 'Застосувати',
    rollbackButton: 'Відкотити',
    readOnlyAutomation: 'Зміна правил автоматизації доступна лише MAD DAD та President (MAC-01).',
    grantsTitle: 'Призначення Site Administrator (AUTH-05)',
    grantsNote: 'Site Administrator — незалежне технічне повноваження (Хроніка, технічний журнал, інтеграції). Не надає організаційних прав за Хартією.',
    grantsActive: 'Чинний Site Administrator',
    grantsNone: 'Не призначено',
    grantTargetLabel: 'Активний учасник MAD',
    grantNoteLabel: 'Підстава призначення (необов’язково)',
    grantConfirmLabel: 'Підтверджую призначення технічного повноваження Site Administrator (AUTH-06)',
    grantConfirmTargetLabel: 'Підтвердження буде застосовано до',
    grantButton: 'Призначити Site Administrator',
    noEligibleGrants: 'Немає доступних учасників для призначення.',
    revokeReasonLabel: 'Причина відкликання', revokeConfirmLabel: 'Підтверджую відкликання Site Administrator', revokeButton: 'Відкликати Site Administrator', revokedOk: 'Повноваження відкликано та записано в журнал аудиту.',
    auditTitle: 'Незмінний технічний журнал (AUTH-07)',
    auditNote: 'Записи журналу захищені від редагування та видалення через панель керування.',
    auditFilter: 'Категорія',
    auditAll: 'Усі категорії',
    auditEmpty: 'Записів аудиту поки немає.',
    auditLoading: 'Завантажуємо журнал аудиту…',
    auditUnavailable: 'Журнал аудиту недоступний для поточної ролі.',
    savedOk: 'Зміну збережено та зафіксовано в журналі аудиту.',
    rolledBackOk: 'Відновлено попередню допустиму конфігурацію (MAC-11).',
    grantedOk: 'Повноваження Site Administrator призначено та записано в журнал аудиту.',
    conflictErr: 'Конфігурація змінилася паралельно (MAC-19). Оновіть панель і повторіть.',
    criticalErr: 'Потрібне явне підтвердження критичної зміни (MAC-09 / AUTH-06).',
    dependencyErr: 'Операцію відхилено перевіркою залежностей автоматизацій (MAC-08).',
    genericErr: 'Не вдалося виконати операцію.',
    modes: {
      enforced: 'Обов’язково (невідключно)',
      automatic: 'Автоматично',
      manual_confirm: 'З підтвердженням',
      manual_verified: 'Ручний контроль із перевіркою',
      disabled: 'Вимкнено',
    },
    sources: {
      automation_control: 'Автоматизація',
      technical_grant: 'Техдоступ',
      chronicle: 'Хроніка',
      media_moderation: 'Медіа',
      achievements: 'Досягнення',
    },
  },
  en: {
    trigger: 'Admin',
    triggerAria: 'Open administrator control panel',
    eyebrow: 'F11 · ADMINISTRATION & AUTOMATION',
    title: 'MAD Admin Panel',
    subtitle: 'Automation control (MAC-01–20), technical grants (AUTH-05), and immutable audit log (AUTH-07). Does not duplicate contextual content management.',
    close: 'Close',
    refresh: 'Refresh',
    tabAutomation: 'Automation',
    tabGrants: 'Technical Access',
    tabAudit: 'Audit Log',
    roleLabel: 'Your role',
    siteAdminYes: 'Yes (Site Administrator)',
    siteAdminNo: 'No',
    siteAdminLabel: 'Technical grant',
    mandatoryBadge: 'Mandatory security · MAC-06',
    criticalBadge: 'Critical control · MAC-09',
    enabled: 'Enabled',
    disabled: 'Disabled',
    modeLabel: 'Mode',
    revisionLabel: 'Revision',
    dependsLabel: 'Depends on',
    impactLabel: 'Impact',
    reasonPlaceholder: 'Change reason (recorded in audit log)',
    confirmCriticalLabel: 'I confirm this critical configuration change (AUTH-06 / MAC-09)',
    applyButton: 'Apply',
    rollbackButton: 'Roll back',
    readOnlyAutomation: 'Only MAD DAD and President can modify automation controls (MAC-01).',
    grantsTitle: 'Site Administrator Grants (AUTH-05)',
    grantsNote: 'Site Administrator is an independent technical grant (Chronicle, audit log, integrations). It does not confer organizational powers under the Charter.',
    grantsActive: 'Active Site Administrator',
    grantsNone: 'Not granted',
    grantTargetLabel: 'Active MAD member',
    grantNoteLabel: 'Basis / note (optional)',
    grantConfirmLabel: 'I confirm granting the Site Administrator technical privilege (AUTH-06)',
    grantConfirmTargetLabel: 'This confirmation applies to',
    grantButton: 'Grant Site Administrator',
    noEligibleGrants: 'No eligible members available to grant.',
    revokeReasonLabel: 'Revocation reason', revokeConfirmLabel: 'I confirm revoking Site Administrator access', revokeButton: 'Revoke Site Administrator', revokedOk: 'Access revoked and recorded in the audit log.',
    auditTitle: 'Immutable Technical Audit Log (AUTH-07)',
    auditNote: 'Audit entries cannot be edited or deleted through the control panel.',
    auditFilter: 'Category',
    auditAll: 'All categories',
    auditEmpty: 'No audit entries yet.',
    auditLoading: 'Loading audit log…',
    auditUnavailable: 'Audit log is not available for the current role.',
    savedOk: 'Configuration saved and recorded in the audit log.',
    rolledBackOk: 'Previous valid configuration restored (MAC-11).',
    grantedOk: 'Site Administrator grant recorded in the audit log.',
    conflictErr: 'Configuration changed concurrently (MAC-19). Refresh and retry.',
    criticalErr: 'Explicit confirmation is required for critical changes (MAC-09 / AUTH-06).',
    dependencyErr: 'Rejected by automation dependency check (MAC-08).',
    genericErr: 'Could not complete the operation.',
    modes: {
      enforced: 'Enforced (non-disableable)',
      automatic: 'Automatic',
      manual_confirm: 'Manual confirmation',
      manual_verified: 'Manual with verification',
      disabled: 'Disabled',
    },
    sources: {
      automation_control: 'Automation',
      technical_grant: 'Technical Grant',
      chronicle: 'Chronicle',
      media_moderation: 'Media',
      achievements: 'Achievements',
    },
  },
} as const;

function createIdempotencyKey(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `${prefix}-${Date.now()}-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

export function AdminPanelControl({ locale }: { locale: Locale }) {
  const t = copy[locale];
  const [overview, setOverview] = useState<CommunityAdminOverviewResponseDto | null>(null);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('automation');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);
  const [draftModes, setDraftModes] = useState<Record<string, AutomationControlModeDto>>({});
  const [draftReasons, setDraftReasons] = useState<Record<string, string>>({});
  const [criticalChecks, setCriticalChecks] = useState<Record<string, boolean>>({});
  const [selectedMemberRef, setSelectedMemberRef] = useState('');
  const [grantNote, setGrantNote] = useState('');
  const [grantConfirmFor, setGrantConfirmFor] = useState('');
  const [revokeReasons, setRevokeReasons] = useState<Record<string, string>>({});
  const [revokeConfirmFor, setRevokeConfirmFor] = useState('');
  const [auditState, setAuditState] = useState<'idle' | 'loading' | 'ready' | 'empty' | 'error'>('idle');
  const [auditItems, setAuditItems] = useState<readonly AdminAuditEntryDto[]>([]);
  const [auditFilter, setAuditFilter] = useState<'all' | AdminAuditSourceDto>('all');
  const [readinessState, setReadinessState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [readinessData, setReadinessData] = useState<CommunityAdminReadinessResponseDto | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const overviewController = useRef<AbortController | null>(null);
  const accessEpoch = useRef(0);

  const clearProtectedAdminState = () => {
    accessEpoch.current += 1;
    overviewController.current?.abort();
    overviewController.current = null;
    setOverview(null);
    setOverviewLoading(false);
    setOpen(false);
    setBusy(false);
    setDraftModes({});
    setDraftReasons({});
    setCriticalChecks({});
    setSelectedMemberRef('');
    setGrantNote('');
    setGrantConfirmFor('');
    setRevokeReasons({});
    setRevokeConfirmFor('');
    setAuditItems([]);
    setAuditState('idle');
    setReadinessData(null);
    setReadinessState('idle');
    setFeedback(null);
  };

  useEffect(() => {
    const epoch = accessEpoch.current;
    if (document.querySelector('.public-preview-banner')) {
      setOverviewLoading(false);
      setOverview(null);
      return;
    }
    const controller = new AbortController();
    overviewController.current = controller;
    setOverviewLoading(true);
    void (async () => {
      try {
        const res = await fetch(ADMIN_OVERVIEW_PATH, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (controller.signal.aborted || epoch !== accessEpoch.current) return;
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) clearProtectedAdminState();
          else {
            setGrantConfirmFor('');
            setOverview(null);
            setOverviewLoading(false);
          }
          return;
        }
        const body: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || epoch !== accessEpoch.current) return;
        if (isCommunityAdminOverviewResponse(body)) {
          setOverview(body);
          setGrantConfirmFor('');
          const nextModes: Record<string, AutomationControlModeDto> = {};
          for (const ctrl of body.controls) nextModes[ctrl.key] = ctrl.mode;
          setDraftModes(nextModes);
          const eligible = body.technicalGrants.filter(m => !m.hasSiteAdministrator);
          const firstCandidate = eligible[0];
          setSelectedMemberRef(current => eligible.some(member => member.memberRef === current)
            ? current : firstCandidate?.memberRef || '');
        } else {
          setGrantConfirmFor('');
          setOverview(null);
        }
      } catch {
        if (!controller.signal.aborted && epoch === accessEpoch.current) {
          setGrantConfirmFor('');
          setOverview(null);
        }
      } finally {
        if (!controller.signal.aborted && epoch === accessEpoch.current) setOverviewLoading(false);
        if (overviewController.current === controller) overviewController.current = null;
      }
    })();
    return () => {
      controller.abort();
      if (overviewController.current === controller) overviewController.current = null;
    };
  }, [attempt]);

  const handleRevokeSiteAdmin = async (memberRef: string) => {
    const epoch = accessEpoch.current;
    const reason = (revokeReasons[memberRef] ?? '').trim();
    if (busy || !overview?.permissions.canGrantSiteAdmin || revokeConfirmFor !== memberRef || !reason) return;
    setBusy(true); setFeedback(null);
    try {
      const res = await fetch('/api/admin/technical-grants/site-administrator/revoke', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Idempotency-Key': createIdempotencyKey('revoke-site-admin') }, body: JSON.stringify({ memberRef, confirmCritical: true, reason }) });
      if (epoch !== accessEpoch.current) return;
      if (res.status === 401 || res.status === 403) { clearProtectedAdminState(); return; }
      if (res.status === 409) { setFeedback({ kind: 'error', message: t.conflictErr }); setAttempt(n => n + 1); return; }
      if (!res.ok) { setFeedback({ kind: 'error', message: t.genericErr }); return; }
      setRevokeReasons(current => { const next = { ...current }; delete next[memberRef]; return next; }); setRevokeConfirmFor(''); setFeedback({ kind: 'ok', message: t.revokedOk }); setAttempt(n => n + 1);
    } catch { if (epoch === accessEpoch.current) setFeedback({ kind: 'error', message: t.genericErr }); }
    finally { if (epoch === accessEpoch.current) setBusy(false); }
  };

  useEffect(() => {
    if (!open) return;
    let active = document.visibilityState === 'visible';
    let queued = false;
    let timer: number | undefined;
    const revalidate = () => {
      if (document.visibilityState !== 'visible') { active = false; return; }
      if (active) return;
      active = true;
      if (queued) return;
      queued = true;
      timer = window.setTimeout(() => {
        queued = false;
        if (active) setAttempt(value => value + 1);
      }, 0);
    };
    const onBlur = () => { active = false; };
    const onHashChange = () => setOpen(false);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', revalidate);
    window.addEventListener('hashchange', onHashChange);
    document.addEventListener('visibilitychange', revalidate);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', revalidate);
      window.removeEventListener('hashchange', onHashChange);
      document.removeEventListener('visibilitychange', revalidate);
    };
  }, [open]);

  useEffect(() => {
    if (!open || tab !== 'audit' || !overview?.permissions.canViewAudit) return;
    const epoch = accessEpoch.current;
    const controller = new AbortController();
    setAuditState('loading');
    void (async () => {
      try {
        const res = await fetch(ADMIN_AUDIT_PATH, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (controller.signal.aborted || epoch !== accessEpoch.current) return;
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) clearProtectedAdminState();
          else setAuditState('error');
          return;
        }
        const body: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || epoch !== accessEpoch.current) return;
        if (!isCommunityAdminAuditResponse(body)) { setAuditState('error'); return; }
        setAuditItems(body.items);
        setAuditState(body.status);
      } catch {
        if (!controller.signal.aborted && epoch === accessEpoch.current) setAuditState('error');
      }
    })();
    return () => controller.abort();
  }, [open, tab, overview, attempt]);

  useEffect(() => {
    if (!open || tab !== 'operations' || !overview?.permissions.canViewAudit) return;
    const epoch = accessEpoch.current;
    const controller = new AbortController();
    setReadinessState('loading');
    void (async () => {
      try {
        const res = await fetch(ADMIN_READINESS_PATH, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (controller.signal.aborted || epoch !== accessEpoch.current) return;
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) clearProtectedAdminState();
          else setReadinessState('error');
          return;
        }
        const body: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted || epoch !== accessEpoch.current) return;
        if (!isCommunityAdminReadinessResponse(body)) { setReadinessState('error'); return; }
        setReadinessData(body);
        setReadinessState('ready');
      } catch {
        if (!controller.signal.aborted && epoch === accessEpoch.current) setReadinessState('error');
      }
    })();
    return () => controller.abort();
  }, [open, tab, overview, attempt]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  if (!overview) return null;

  const handleApplyControl = async (ctrl: AutomationControlDto) => {
    if (busy || !overview.permissions.canManageAutomation || ctrl.mandatory) return;
    const epoch = accessEpoch.current;
    const mode = draftModes[ctrl.key] ?? ctrl.mode;
    const enabled = mode !== 'disabled';
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/automation/${encodeURIComponent(ctrl.key)}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          expectedRevision: ctrl.revision,
          enabled,
          mode,
          confirmCritical: ctrl.critical ? Boolean(criticalChecks[ctrl.key]) : undefined,
          reason: draftReasons[ctrl.key]?.trim() || undefined,
        }),
      });
      if (epoch !== accessEpoch.current) return;
      if (res.status === 401 || res.status === 403) {
        clearProtectedAdminState();
        return;
      }
      const body = await res.json().catch(() => ({} as Record<string, unknown>)) as Record<string, unknown>;
      if (epoch !== accessEpoch.current) return;
      if (res.status === 409) {
        setFeedback({ kind: 'error', message: t.conflictErr });
      } else if (res.status === 400 && body.error === 'critical_confirmation_required') {
        setFeedback({ kind: 'error', message: t.criticalErr });
      } else if (res.status === 400 && (String(body.error ?? '').startsWith('dependency_') || String(body.error ?? '').startsWith('dependent_'))) {
        setFeedback({ kind: 'error', message: t.dependencyErr });
      } else if (!res.ok) {
        setFeedback({ kind: 'error', message: t.genericErr });
      } else {
        setCriticalChecks(prev => ({ ...prev, [ctrl.key]: false }));
        setDraftReasons(prev => ({ ...prev, [ctrl.key]: '' }));
        setFeedback({ kind: 'ok', message: t.savedOk });
        setAttempt(n => n + 1);
      }
    } catch {
      if (epoch === accessEpoch.current) setFeedback({ kind: 'error', message: t.genericErr });
    } finally {
      if (epoch === accessEpoch.current) setBusy(false);
    }
  };

  const handleRollbackControl = async (ctrl: AutomationControlDto) => {
    if (busy || !overview.permissions.canManageAutomation || ctrl.mandatory || !ctrl.canRollback) return;
    const epoch = accessEpoch.current;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/automation/${encodeURIComponent(ctrl.key)}/rollback`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          expectedRevision: ctrl.revision,
          confirmCritical: ctrl.critical ? Boolean(criticalChecks[ctrl.key]) : undefined,
          reason: draftReasons[ctrl.key]?.trim() || undefined,
        }),
      });
      if (epoch !== accessEpoch.current) return;
      if (res.status === 401 || res.status === 403) {
        clearProtectedAdminState();
        return;
      }
      const body = await res.json().catch(() => ({} as Record<string, unknown>)) as Record<string, unknown>;
      if (epoch !== accessEpoch.current) return;
      if (res.status === 409) {
        setCriticalChecks(prev => ({ ...prev, [ctrl.key]: false }));
        setFeedback({ kind: 'error', message: t.conflictErr });
        setOverviewLoading(true);
        setAttempt(n => n + 1);
      } else if (res.status === 400 && body.error === 'critical_confirmation_required') {
        setFeedback({ kind: 'error', message: t.criticalErr });
      } else if (res.status === 400 && (String(body.error ?? '').startsWith('dependency_') || String(body.error ?? '').startsWith('dependent_'))) {
        setFeedback({ kind: 'error', message: t.dependencyErr });
      } else if (!res.ok) {
        setFeedback({ kind: 'error', message: t.genericErr });
      } else {
        setCriticalChecks(prev => ({ ...prev, [ctrl.key]: false }));
        setFeedback({ kind: 'ok', message: t.rolledBackOk });
        setAttempt(n => n + 1);
      }
    } catch {
      if (epoch === accessEpoch.current) setFeedback({ kind: 'error', message: t.genericErr });
    } finally {
      if (epoch === accessEpoch.current) setBusy(false);
    }
  };

  const handleGrantSiteAdmin = async (event: React.FormEvent) => {
    event.preventDefault();
    const targetMemberRef = selectedMemberRef;
    const epoch = accessEpoch.current;
    if (busy || !overview.permissions.canGrantSiteAdmin || !targetMemberRef || grantConfirmFor !== targetMemberRef) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/technical-grants/site-administrator', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Idempotency-Key': createIdempotencyKey('grant-site-admin'),
        },
        body: JSON.stringify({
          memberRef: targetMemberRef,
          confirmCritical: true,
          note: grantNote.trim() || undefined,
        }),
      });
      if (epoch !== accessEpoch.current) return;
      if (res.status === 401 || res.status === 403) {
        clearProtectedAdminState();
        return;
      }
      const body = await res.json().catch(() => ({} as Record<string, unknown>)) as Record<string, unknown>;
      if (epoch !== accessEpoch.current) return;
      if (res.status === 400 && body.error === 'critical_confirmation_required') {
        setFeedback({ kind: 'error', message: t.criticalErr });
      } else if (res.status === 401 || res.status === 403) {
        clearProtectedAdminState();
      } else if (!res.ok) {
        setGrantConfirmFor('');
        setFeedback({ kind: 'error', message: t.genericErr });
      } else {
        setGrantNote('');
        setGrantConfirmFor('');
        setSelectedMemberRef('');
        setFeedback({ kind: 'ok', message: t.grantedOk });
        setAttempt(n => n + 1);
      }
    } catch {
      if (epoch === accessEpoch.current) {
        setGrantConfirmFor('');
        setFeedback({ kind: 'error', message: t.genericErr });
      }
    } finally {
      if (epoch === accessEpoch.current) setBusy(false);
    }
  };

  const eligibleMembers = overview.technicalGrants.filter(m => !m.hasSiteAdministrator);
  const selectedGrantMember = eligibleMembers.find(member => member.memberRef === selectedMemberRef);
  const filteredAudit = auditFilter === 'all' ? auditItems : auditItems.filter(a => a.source === auditFilter);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="button quiet cl-admin-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t.triggerAria}
        onClick={() => { setFeedback(null); setOpen(v => !v); }}
      >
        {t.trigger}
      </button>

      {open && (
        <div className="cl-modal-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget) setOpen(false); }}>
          <section className="cl-modal-panel" role="dialog" aria-modal="true" aria-labelledby="admin-panel-title">
            <div className="cl-page-head">
              <div>
                <span className="cl-eyebrow">{t.eyebrow}</span>
                <h2 id="admin-panel-title">{t.title}</h2>
                <p className="cl-subtitle">{t.subtitle}</p>
              </div>
              <div className="cl-head-actions">
                <button type="button" className="button quiet" disabled={busy || overviewLoading} onClick={() => setAttempt(n => n + 1)}>{t.refresh}</button>
                <button type="button" className="button quiet" onClick={() => { setOpen(false); triggerRef.current?.focus(); }}>{t.close}</button>
              </div>
            </div>

            <InfoGrid columns={2}>
              <InfoCell label={t.roleLabel} value={overview.permissions.actorRole} unknownLabel="—" />
              <InfoCell label={t.siteAdminLabel} value={overview.permissions.isSiteAdministrator ? t.siteAdminYes : t.siteAdminNo} unknownLabel="—" />
            </InfoGrid>

            <div className="cl-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={tab === 'automation'} className={`button ${tab === 'automation' ? 'primary' : 'quiet'}`} onClick={() => setTab('automation')}>
                {t.tabAutomation}
              </button>
              {(overview.permissions.canGrantSiteAdmin || overview.permissions.canManageAutomation) && (
                <button type="button" role="tab" aria-selected={tab === 'grants'} className={`button ${tab === 'grants' ? 'primary' : 'quiet'}`} onClick={() => setTab('grants')}>
                  {t.tabGrants}
                </button>
              )}
              {overview.permissions.canViewAudit && (
                <button type="button" role="tab" aria-selected={tab === 'audit'} className={`button ${tab === 'audit' ? 'primary' : 'quiet'}`} onClick={() => setTab('audit')}>
                  {t.tabAudit}
                </button>
              )}
              {overview.permissions.canViewAudit && (
                <button type="button" role="tab" aria-selected={tab === 'operations'} className={`button ${tab === 'operations' ? 'primary' : 'quiet'}`} onClick={() => setTab('operations')}>
                  {locale === 'ru' ? 'Эксплуатация · F13' : locale === 'uk' ? 'Експлуатація · F13' : 'Operations · F13'}
                </button>
              )}
            </div>

            {feedback && (
              <div className={`cl-feedback ${feedback.kind === 'error' ? 'is-error' : 'is-ok'}`} role={feedback.kind === 'error' ? 'alert' : 'status'}>
                {feedback.message}
              </div>
            )}

            {tab === 'automation' && (
              <div className="cl-admin-section">
                {!overview.permissions.canManageAutomation && (
                  <p className="cl-note">{t.readOnlyAutomation}</p>
                )}
                <div className="cl-card-list">
                  {overview.controls.map(ctrl => {
                    const selectedMode = draftModes[ctrl.key] ?? ctrl.mode;
                    return (
                      <article key={ctrl.key} className="cl-item-card">
                        <div className="cl-item-head">
                          <div>
                            <span className="cl-meta-line">
                              {ctrl.enabled ? t.enabled : t.disabled} · {t.modes[ctrl.mode]} · {t.revisionLabel} #{ctrl.revision}
                              {ctrl.mandatory ? ` · ${t.mandatoryBadge}` : ctrl.critical ? ` · ${t.criticalBadge}` : ''}
                            </span>
                            <h3>{ctrl.title[locale]}</h3>
                          </div>
                        </div>
                        <p className="cl-item-body">{ctrl.description[locale]}</p>
                        <p className="cl-note"><strong>{t.impactLabel}:</strong> {ctrl.impact[locale]}</p>
                        {ctrl.dependsOn.length > 0 && (
                          <p className="cl-note"><strong>{t.dependsLabel}:</strong> {ctrl.dependsOn.join(', ')}</p>
                        )}
                        {overview.permissions.canManageAutomation && !ctrl.mandatory && (
                          <div className="cl-admin-control-bar">
                            <label className="cl-field">
                              <span>{t.modeLabel}</span>
                              <select
                                value={selectedMode}
                                disabled={busy || overviewLoading}
                                onChange={e => setDraftModes(prev => ({ ...prev, [ctrl.key]: e.target.value as AutomationControlModeDto }))}
                              >
                                {ctrl.allowedModes.map(m => (
                                  <option key={m} value={m}>{t.modes[m]}</option>
                                ))}
                              </select>
                            </label>
                            <label className="cl-field cl-field-grow">
                              <span>{t.reasonPlaceholder}</span>
                              <input
                                type="text"
                                maxLength={300}
                                value={draftReasons[ctrl.key] ?? ''}
                                disabled={busy || overviewLoading}
                                placeholder={t.reasonPlaceholder}
                                onChange={e => setDraftReasons(prev => ({ ...prev, [ctrl.key]: e.target.value }))}
                              />
                            </label>
                            {ctrl.critical && (
                              <label className="cl-checkbox">
                                <input
                                  type="checkbox"
                                  checked={Boolean(criticalChecks[ctrl.key])}
                                  disabled={busy || overviewLoading}
                                  onChange={e => setCriticalChecks(prev => ({ ...prev, [ctrl.key]: e.target.checked }))}
                                />
                                <span>{t.confirmCriticalLabel}</span>
                              </label>
                            )}
                            <div className="cl-form-actions">
                              <button type="button" className="button primary" disabled={busy || overviewLoading} onClick={() => void handleApplyControl(ctrl)}>
                                {t.applyButton}
                              </button>
                              {ctrl.canRollback && (
                                <button type="button" className="button quiet" disabled={busy || overviewLoading} onClick={() => void handleRollbackControl(ctrl)}>
                                  {t.rollbackButton}
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </div>
            )}

            {tab === 'grants' && (
              <div className="cl-admin-section">
                <h3>{t.grantsTitle}</h3>
                <p className="cl-note">{t.grantsNote}</p>

                {overview.permissions.canGrantSiteAdmin && (
                  eligibleMembers.length > 0 ? (
                    <form className="cl-form-card" onSubmit={handleGrantSiteAdmin}>
                      <div className="cl-form-row">
                        <label className="cl-field">
                          <span>{t.grantTargetLabel}</span>
                          <select value={selectedMemberRef} onChange={e => { setSelectedMemberRef(e.target.value); setGrantConfirmFor(''); }} required disabled={busy}>
                            {eligibleMembers.map(m => (
                              <option key={m.memberRef} value={m.memberRef}>{m.nickname} ({m.organizationalRole})</option>
                            ))}
                          </select>
                        </label>
                        <label className="cl-field cl-field-grow">
                          <span>{t.grantNoteLabel}</span>
                          <input type="text" maxLength={240} value={grantNote} onChange={e => setGrantNote(e.target.value)} disabled={busy} />
                        </label>
                      </div>
                      <label className="cl-checkbox">
                        <input type="checkbox" checked={Boolean(selectedMemberRef) && grantConfirmFor === selectedMemberRef}
                          onChange={e => setGrantConfirmFor(e.target.checked ? selectedMemberRef : '')} disabled={busy} />
                        <span>{t.grantConfirmLabel}</span>
                      </label>
                      {selectedGrantMember && <p className="cl-note" role="note">
                        {t.grantConfirmTargetLabel}: <strong>{selectedGrantMember.nickname}</strong>
                        {' · '}{selectedGrantMember.organizationalRole}
                      </p>}
                      <div className="cl-form-actions">
                        <button type="submit" className="button primary" disabled={busy || !selectedMemberRef || grantConfirmFor !== selectedMemberRef}>
                          {t.grantButton}
                        </button>
                      </div>
                    </form>
                  ) : <p className="cl-state">{t.noEligibleGrants}</p>
                )}

                <div className="cl-card-list">
                  {overview.technicalGrants.map(member => (
                    <article key={member.memberRef} className="cl-item-card">
                      <div className="cl-item-head">
                        <div>
                          <span className="cl-meta-line">{member.organizationalRole} · {member.hasSiteAdministrator ? t.grantsActive : t.grantsNone}</span>
                          <h4>{member.nickname}</h4>
                        </div>
                      </div>
                      {member.note && <p className="cl-note">{member.note}</p>}
                      {member.hasSiteAdministrator && overview.permissions.canGrantSiteAdmin && <div className="cl-form-actions">
                        <label className="cl-field cl-field-grow"><span>{t.revokeReasonLabel}</span><input type="text" maxLength={300} value={revokeReasons[member.memberRef] ?? ''} onChange={e => setRevokeReasons(current => ({ ...current, [member.memberRef]: e.target.value }))} disabled={busy} /></label>
                        <label className="cl-checkbox"><input type="checkbox" checked={revokeConfirmFor === member.memberRef} onChange={e => setRevokeConfirmFor(e.target.checked ? member.memberRef : '')} disabled={busy} /><span>{t.revokeConfirmLabel}</span></label>
                        <button type="button" className="button primary" disabled={busy || !(revokeReasons[member.memberRef] ?? '').trim() || revokeConfirmFor !== member.memberRef} onClick={() => void handleRevokeSiteAdmin(member.memberRef)}>{t.revokeButton}</button>
                      </div>}
                    </article>
                  ))}
                </div>
              </div>
            )}

            {tab === 'audit' && (
              <div className="cl-admin-section">
                <h3>{t.auditTitle}</h3>
                <p className="cl-note">{t.auditNote}</p>
                {!overview.permissions.canViewAudit ? (
                  <p className="cl-state">{t.auditUnavailable}</p>
                ) : (
                  <>
                    <div className="cl-toolbar">
                      <label className="cl-field">
                        <span>{t.auditFilter}</span>
                        <select value={auditFilter} onChange={e => setAuditFilter(e.target.value as 'all' | AdminAuditSourceDto)}>
                          <option value="all">{t.auditAll}</option>
                          <option value="automation_control">{t.sources.automation_control}</option>
                          <option value="technical_grant">{t.sources.technical_grant}</option>
                          <option value="chronicle">{t.sources.chronicle}</option>
                          <option value="media_moderation">{t.sources.media_moderation}</option>
                          <option value="achievements">{t.sources.achievements}</option>
                        </select>
                      </label>
                    </div>
                    {auditState === 'loading' && <p className="cl-state" role="status">{t.auditLoading}</p>}
                    {auditState === 'empty' && <p className="cl-state">{t.auditEmpty}</p>}
                    {auditState === 'ready' && (
                      <div className="cl-card-list">
                        {filteredAudit.length === 0 ? <p className="cl-state">{t.auditEmpty}</p> : filteredAudit.map(row => (
                          <article key={row.id} className="cl-item-card">
                            <span className="cl-meta-line">
                              {t.sources[row.source]} · <strong>{row.action}</strong> · {row.actorNickname} · {row.recordedAt}
                            </span>
                            <p className="cl-item-body">
                              {row.target}: {row.previousState ?? '—'} → {row.nextState}
                              {row.reason ? ` (${row.reason})` : ''}
                            </p>
                          </article>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {tab === 'operations' && (
              <div className="cl-admin-section">
                <h3>{locale === 'ru' ? 'Автономная эксплуатация и готовность D1 (F13)' : locale === 'uk' ? 'Автономна експлуатація та готовність D1 (F13)' : 'Autonomous Operations & D1 Readiness (F13)'}</h3>
                <p className="cl-note">
                  {locale === 'ru'
                    ? 'Проверка целостности схемы D1, неотключаемых защитных правил MAC-06 и нормативов DP-03 / RTO / RPO. Резервное копирование и безопасное восстановление выполняются через tools/d1-operational-recovery.mjs.'
                    : locale === 'uk'
                      ? 'Перевірка цілісності схеми D1, невідключних захисних правил MAC-06 і нормативів DP-03 / RTO / RPO. Резервне копіювання та безпечне відновлення виконуються через tools/d1-operational-recovery.mjs.'
                      : 'Verifies D1 schema completeness, mandatory MAC-06 security guards, and DP-03 / RTO / RPO operational targets. Full backup and safe session-revoking restore are executed via tools/d1-operational-recovery.mjs.'}
                </p>
                {readinessState === 'loading' && <p className="cl-state" role="status">{t.auditLoading}</p>}
                {readinessState === 'error' && <p className="cl-state" role="alert">{t.genericErr}</p>}
                {readinessState === 'ready' && readinessData && (
                  <>
                    <InfoGrid columns={3}>
                      <InfoCell
                        label={locale === 'ru' ? 'Схема D1' : locale === 'uk' ? 'Схема D1' : 'D1 Schema'}
                        value={`${readinessData.presentTablesCount} / ${readinessData.expectedTablesCount}`}
                        numeric
                        unknownLabel="—"
                      />
                      <InfoCell
                        label={locale === 'ru' ? 'Защита MAC-06' : locale === 'uk' ? 'Захист MAC-06' : 'MAC-06 Guards'}
                        value={readinessData.mandatoryGuardsEnforced ? t.enabled : t.disabled}
                        unknownLabel="—"
                      />
                      <InfoCell
                        label={locale === 'ru' ? 'Нормативы RTO / RPO' : locale === 'uk' ? 'Нормативи RTO / RPO' : 'RTO / RPO Targets'}
                        value={`≤ ${readinessData.policyTargets.rtoTargetHours}h / ≤ ${readinessData.policyTargets.rpoTargetHours}h`}
                        unknownLabel="—"
                      />
                    </InfoGrid>
                    {readinessData.missingTables.length > 0 && (
                      <div className="cl-feedback is-error" role="alert">
                        {locale === 'ru' ? 'Отсутствующие таблицы D1: ' : locale === 'uk' ? 'Відсутні таблиці D1: ' : 'Missing D1 tables: '}
                        {readinessData.missingTables.join(', ')}
                      </div>
                    )}
                    <InfoGrid columns={3}>
                      <InfoCell label={locale === 'ru' ? 'Активный ростер' : locale === 'uk' ? 'Активний ростер' : 'Active roster'} value={String(readinessData.domainCounts.activeRosterMembers)} numeric unknownLabel="—" />
                      <InfoCell label={locale === 'ru' ? 'Канонические матчи' : locale === 'uk' ? 'Канонічні матчі' : 'Canonical matches'} value={String(readinessData.domainCounts.canonicalMatches)} numeric unknownLabel="—" />
                      <InfoCell label={locale === 'ru' ? 'Редакции Хартии' : locale === 'uk' ? 'Редакції Хартії' : 'Charter revisions'} value={String(readinessData.domainCounts.charterRevisions)} numeric unknownLabel="—" />
                      <InfoCell label={locale === 'ru' ? 'Записи Хроники' : locale === 'uk' ? 'Записи Хроніки' : 'Chronicle entries'} value={String(readinessData.domainCounts.chronicleEntries)} numeric unknownLabel="—" />
                      <InfoCell label={locale === 'ru' ? 'Темы Assembly' : locale === 'uk' ? 'Теми Assembly' : 'Assembly threads'} value={String(readinessData.domainCounts.assemblyThreads)} numeric unknownLabel="—" />
                      <InfoCell label={locale === 'ru' ? 'Медиаматериалы' : locale === 'uk' ? 'Медіаматеріали' : 'Media items'} value={String(readinessData.domainCounts.mediaItems)} numeric unknownLabel="—" />
                      <InfoCell label={locale === 'ru' ? 'Достижения' : locale === 'uk' ? 'Досягнення' : 'Achievements'} value={String(readinessData.domainCounts.achievements)} numeric unknownLabel="—" />
                      <InfoCell label="Site Administrator" value={String(readinessData.domainCounts.activeSiteAdministrators)} numeric unknownLabel="—" />
                      <InfoCell label={locale === 'ru' ? 'Записи аудита' : locale === 'uk' ? 'Записи аудиту' : 'Audit entries'} value={String(readinessData.domainCounts.auditEntries)} numeric unknownLabel="—" />
                    </InfoGrid>
                    <p className="cl-note" role="status">
                      {locale === 'ru' ? 'Копия, использованная при последнем подтверждённом восстановлении' : locale === 'uk' ? 'Копія, використана під час останнього підтвердженого відновлення' : 'Backup used by the last confirmed restore'}: {' '}
                      {readinessData.recoveryEvidence.status === 'verified' && readinessData.recoveryEvidence.backupCreatedAt
                        ? new Date(readinessData.recoveryEvidence.backupCreatedAt).toLocaleString(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB', { timeZone: 'UTC', timeZoneName: 'short' })
                        : locale === 'ru' ? 'неизвестно — запись о проверенной копии отсутствует' : locale === 'uk' ? 'невідомо — запис перевіреної копії відсутній' : 'unknown — no verified backup record'}
                    </p>
                    <p className="cl-note">
                      {locale === 'ru' ? 'Обычные локальные манифесты резервных копий не входят в состояние D1.' : locale === 'uk' ? 'Звичайні локальні маніфести резервних копій не входять до стану D1.' : 'Ordinary local backup manifests are not part of D1 state.'}
                    </p>
                    <p className="cl-note">
                      DP-03: {locale === 'ru'
                        ? `бэкапы ${readinessData.policyTargets.backupRetentionDays} дн. · аудит ${readinessData.policyTargets.auditRetentionDays} дн. · сессии ≤ ${readinessData.policyTargets.sessionMaxDays} дн.`
                        : locale === 'uk'
                          ? `бекапи ${readinessData.policyTargets.backupRetentionDays} дн. · аудит ${readinessData.policyTargets.auditRetentionDays} дн. · сесії ≤ ${readinessData.policyTargets.sessionMaxDays} дн.`
                          : `backups ${readinessData.policyTargets.backupRetentionDays}d · audit ${readinessData.policyTargets.auditRetentionDays}d · sessions ≤ ${readinessData.policyTargets.sessionMaxDays}d`}
                    </p>
                  </>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
