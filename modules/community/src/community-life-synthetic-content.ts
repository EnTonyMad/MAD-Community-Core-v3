import { composeCommunityLifeReadApplication, type CommunityLifeAccessPort, type CommunityLifeContentPort, type CommunityLifeReadApplication, type CommunityLifeSnapshot } from './community-life-application.ts';
import { CommunityLifeFreshnessFence, type CommunityLifeFreshnessPort } from './community-life-freshness.ts';

const text = (ru: string, uk: string, en: string) => ({ ru, uk, en });

/** Synthetic-only content adapter for local verification; production must inject an approved source. */
export function createSyntheticCommunityLifeContent(): CommunityLifeContentPort {
  const snapshot: CommunityLifeSnapshot = {
    chronicle: [
      { key: 'synthetic-chronicle-2026-a', date: '2026-12-03', event: text('Синтетическое событие MAD', 'Синтетична подія MAD', 'Synthetic MAD event'), description: text('Демо-запись для проверки Хроники.', 'Демо-запис для перевірки Хроніки.', 'Demo record for Chronicle checks.') },
      { key: 'synthetic-chronicle-2025-a', date: '2025-11-09', event: text('Синтетическая отметка хроники', 'Синтетична позначка хроніки', 'Synthetic Chronicle milestone'), description: text('Прошлый период показан только для проверки фильтра.', 'Минулий період наведено лише для перевірки фільтра.', 'Past period exists only to verify filtering.') },
    ],
    calendar: [
      { key: 'synthetic-calendar-2026-a', date: '2026-12-12', title: text('Синтетический игровой вечер', 'Синтетичний ігровий вечір', 'Synthetic game night'), description: text('Локальный пример события; записи и приглашения не отправляются.', 'Локальний приклад події; записи та запрошення не надсилаються.', 'Local event example; no RSVP or invitations are sent.'), time: { status: 'unknown' } },
      { key: 'synthetic-calendar-2027-a', date: '2027-01-08', title: text('Синтетическая встреча состава', 'Синтетична зустріч складу', 'Synthetic team gathering'), description: text('Пример перехода календаря к следующему периоду.', 'Приклад переходу календаря до наступного періоду.', 'Example for navigating to the next calendar period.'), time: { status: 'unknown' } },
    ],
    assembly: [
      { key: 'synthetic-assembly-calendar', title: text('Синтетическая тема о календаре', 'Синтетична тема про календар', 'Synthetic calendar topic'), summary: text('Пример чтения темы обсуждения.', 'Приклад читання теми обговорення.', 'Example of reading a discussion topic.'), discussion: [text('Синтетическая реплика участника A.', 'Синтетична відповідь учасника A.', 'Synthetic reply from member A.'), text('Синтетическая реплика участника B.', 'Синтетична відповідь учасника B.', 'Synthetic reply from member B.')] },
    ],
    lobby: { status: 'unavailable' },
  };
  return { async readSnapshot() { return { revision: 'synthetic-community-life-v1', value: snapshot }; } };
}

/** Local/test composition root: authorization remains an explicit injected dependency. */
export function composeSyntheticCommunityLifeReadApplication(access: CommunityLifeAccessPort, freshness: CommunityLifeFreshnessPort = new CommunityLifeFreshnessFence()): CommunityLifeReadApplication {
  return composeCommunityLifeReadApplication({ access, content: createSyntheticCommunityLifeContent(), freshness });
}
