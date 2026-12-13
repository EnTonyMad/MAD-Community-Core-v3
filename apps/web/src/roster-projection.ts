import type { RosterListResponseDto } from '../../../packages/contracts/src/roster-http.js';

// A presentation hint from the guest entry point. Only the API can grant access.
export function rosterUnavailable() {
  return document.getElementById('root')?.dataset.roster === 'unavailable';
}

export const rosterUnavailableText = {
  ru: 'Ростер не подключён в гостевом Preview.',
  uk: 'Ростер не підключено в гостьовому Preview.',
  en: 'The roster is not connected in the guest Preview.',
};

function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
export function isRosterList(value: unknown): value is RosterListResponseDto {
  return isRecord(value) && typeof value.projectionContext === 'string' && Array.isArray(value.items)
    && Object.keys(value).every(key => ['projectionContext', 'items'].includes(key))
    && value.items.every(row => isRecord(row) && Object.keys(row).every(key => ['profileRef', 'nickname', 'role'].includes(key))
      && (row.profileRef === undefined || (typeof row.profileRef === 'string' && row.profileRef.length > 0 && row.profileRef.length <= 128))
      && (row.nickname === undefined || row.nickname === null || typeof row.nickname === 'string')
      && (row.role === undefined || row.role === null || typeof row.role === 'string'));
}
