export type AutomationControlModeDto = 'enforced' | 'automatic' | 'manual_confirm' | 'manual_verified' | 'disabled';

export interface AdminLocaleTextDto {
  readonly ru: string;
  readonly uk: string;
  readonly en: string;
}

export interface AutomationControlDto {
  readonly key: string;
  readonly title: AdminLocaleTextDto;
  readonly description: AdminLocaleTextDto;
  readonly impact: AdminLocaleTextDto;
  readonly mandatory: boolean;
  readonly critical: boolean;
  readonly enabled: boolean;
  readonly mode: AutomationControlModeDto;
  readonly allowedModes: readonly AutomationControlModeDto[];
  readonly dependsOn: readonly string[];
  readonly revision: number;
  readonly canRollback: boolean;
  readonly updatedAt: string | null;
}

export interface TechnicalGrantMemberDto {
  readonly memberRef: string;
  readonly nickname: string;
  readonly organizationalRole: string;
  readonly hasSiteAdministrator: boolean;
  readonly grantedAt: string | null;
  readonly note: string | null;
}

export interface AdminPermissionsDto {
  readonly canManageAutomation: boolean;
  readonly canGrantSiteAdmin: boolean;
  readonly canViewAudit: boolean;
  readonly actorRole: string;
  readonly isSiteAdministrator: boolean;
}

export interface CommunityAdminOverviewResponseDto {
  readonly status: 'ready';
  readonly permissions: AdminPermissionsDto;
  readonly controls: readonly AutomationControlDto[];
  readonly technicalGrants: readonly TechnicalGrantMemberDto[];
}

export interface CommunityAdminUpdateControlRequestDto {
  readonly expectedRevision: number;
  readonly enabled: boolean;
  readonly mode: AutomationControlModeDto;
  readonly confirmCritical?: boolean;
  readonly reason?: string;
}

export interface CommunityAdminRollbackControlRequestDto {
  readonly expectedRevision: number;
  readonly confirmCritical?: boolean;
  readonly reason?: string;
}

export interface CommunityAdminControlMutationResponseDto {
  readonly status: 'updated' | 'rolled_back';
  readonly control: AutomationControlDto;
}

export interface CommunityAdminGrantSiteAdminRequestDto {
  readonly memberRef: string;
  readonly confirmCritical: boolean;
  readonly note?: string;
}

export interface CommunityAdminGrantSiteAdminResponseDto {
  readonly status: 'granted';
  readonly member: TechnicalGrantMemberDto;
}

export interface CommunityAdminRevokeSiteAdminRequestDto {
  readonly memberRef: string;
  readonly confirmCritical: boolean;
  readonly reason: string;
}

export interface CommunityAdminRevokeSiteAdminResponseDto {
  readonly status: 'revoked';
  readonly member: TechnicalGrantMemberDto;
}

export type AdminAuditSourceDto = 'automation_control' | 'technical_grant' | 'chronicle' | 'media_moderation' | 'achievements';

export interface AdminAuditEntryDto {
  readonly id: string;
  readonly source: AdminAuditSourceDto;
  readonly target: string;
  readonly action: string;
  readonly actorNickname: string;
  readonly previousState: string | null;
  readonly nextState: string;
  readonly reason: string | null;
  readonly recordedAt: string;
}

export interface CommunityAdminAuditResponseDto {
  readonly status: 'ready' | 'empty';
  readonly items: readonly AdminAuditEntryDto[];
}

export interface OperationalPolicyTargetsDto {
  readonly rtoTargetHours: number;
  readonly rpoTargetHours: number;
  readonly backupRetentionDays: number;
  readonly auditRetentionDays: number;
  readonly sessionMaxDays: number;
}

export interface OperationalDomainCountsDto {
  readonly activeRosterMembers: number;
  readonly canonicalMatches: number;
  readonly charterRevisions: number;
  readonly mediaItems: number;
  readonly assemblyThreads: number;
  readonly chronicleEntries: number;
  readonly achievements: number;
  readonly activeSiteAdministrators: number;
  readonly auditEntries: number;
}

export interface CommunityAdminReadinessResponseDto {
  readonly status: 'ready' | 'degraded';
  readonly schemaComplete: boolean;
  readonly presentTablesCount: number;
  readonly expectedTablesCount: number;
  readonly missingTables: readonly string[];
  readonly mandatoryGuardsEnforced: boolean;
  /** Evidence bound to the last successfully restored backup, not a latest-backup inventory. */
  readonly recoveryEvidence: Readonly<{
    status: 'verified' | 'unknown';
    backupCreatedAt: string | null;
  }>;
  readonly domainCounts: OperationalDomainCountsDto;
  readonly policyTargets: OperationalPolicyTargetsDto;
  readonly checkedAt: string;
}

export interface CommunityAdminErrorDto {
  readonly status: 'restricted' | 'invalid' | 'not_found' | 'conflict' | 'unavailable';
  readonly error: string;
}
