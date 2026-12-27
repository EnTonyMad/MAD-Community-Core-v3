import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_TARGET_ID, DEFAULT_TARGET_NAME, mergeExtendedMatchEnrichment, resolveEnrichmentPolicy } from '../tools/mad22-extended-enrichment-once.mjs';

test('writer pins exact authorized isolated D1 database target', () => {
  assert.equal(DEFAULT_TARGET_NAME, 'mad-30-data-isolated');
  assert.equal(DEFAULT_TARGET_ID, '50d2ebda-2d58-4552-96c6-2dd7442fca1d');
});

test('extended enrichment preserves confirmed primary components and team identity/evidence without fabricating missing values', () => {
  const entry = {
    sourceId: 'mad22',
    sourceRecordId: 'm-primary-1',
    participants: [
      {
        personId: 'person-en-tony',
        teamNumber: 1,
        teamAssignment: 'confirmed',
        teamId: 'team-mad-1',
        teamEvidenceRef: 'ev-team-1',
        statistics: {
          damage: 1576,
          roundsPlayed: 17,
          headshotKills: 5,
          shotsFired: 210,
          shotsHit: 48,
          kast: { numerator: 12, denominator: 17, method: 'exact' },
          accuracy: { numerator: 48, denominator: 210, method: 'provider-shots' },
        },
      },
    ],
  };
  const first = mergeExtendedMatchEnrichment(baseRecord, entry);
  assert.equal(first.changed, true);
  const p = first.nextRecord.participants[0];
  assert.equal(p.teamAssignment, 'confirmed');
  assert.equal(p.teamId, 'team-mad-1');
  assert.equal(p.teamEvidenceRef, 'ev-team-1');
  assert.equal(p.statistics.damage, 1576);
  assert.equal(p.statistics.roundsPlayed, 17);
  assert.equal(p.statistics.headshotKills, 5);
  assert.equal(p.statistics.shotsFired, 210);
  assert.equal(p.statistics.shotsHit, 48);
  assert.deepEqual(p.statistics.kast, { numerator: 12, denominator: 17, method: 'exact' });
  assert.deepEqual(p.statistics.accuracy, { numerator: 48, denominator: 210, method: 'provider-shots' });
  // S.ACC remains strictly absent unless explicitly verified
  assert.equal(p.statistics.sAccPercent, undefined);
  assert.equal(mergeExtendedMatchEnrichment(first.nextRecord, entry).changed, false);
});

const baseRecord = {
  matchId: 'match-vertigo-1',
  revision: 'sha256:kda-v1:old',
  outcome: 'unknown',
  completeness: 'incomplete',
  statisticalScope: 'unknown',
  participants: [
    {
      personId: 'person-en-tony',
      identityStatus: 'confirmed',
      membershipAtMatch: 'confirmed',
      statistics: { kills: 14, deaths: 8, assists: 6 },
    },
    {
      personId: 'person-dd',
      identityStatus: 'confirmed',
      membershipAtMatch: 'confirmed',
      statistics: { kills: 12, deaths: 10, assists: 6 },
    },
  ],
};

test('missing-only enrichment adds only provenance-complete absent metrics and reports a read-only plan', () => {
  assert.equal(resolveEnrichmentPolicy(undefined), 'legacy', 'existing invocations retain the full enrichment policy by default');
  assert.equal(resolveEnrichmentPolicy('missing-only'), 'missing-only', 'strict enrichment is explicitly selected');
  assert.throws(() => resolveEnrichmentPolicy('unsupported'), /MAD_ENRICHMENT_POLICY must be legacy or missing-only/);
  const provenance = (metric, value, confidence = 'confirmed') => ({
    source: 'synthetic-source.json', provider: 'synthetic-provider', sourceRecordId: `synthetic-${metric}`,
    evidenceRef: `synthetic-evidence-${metric}`, sourceReported: true, rawValue: value,
    kind: 'source-reported-rounded', method: `synthetic-${metric}-method`, precision: 'decimal-1', confidence,
  });
  const existing = {
    ...baseRecord,
    score: { status: 'confirmed', sides: [{ score: 13 }, { score: 4 }] },
    outcome: 'win', historicalEligibility: 'eligible', matchFormat: '5v5',
    participants: [
      { personId: 'person-en-tony', identityStatus: 'confirmed', result: 'win', statistics: {
        kills: 14, deaths: 8, assists: 6, adr: 0, hsPercent: null,
        rating: { value: 0, method: 'existing-method', version: 'existing-version' },
        metricProvenance: { adr: provenance('adr', 0) },
      } },
      { personId: 'person-dd', identityStatus: 'confirmed', statistics: {} },
    ],
  };
  const before = JSON.stringify(existing);
  const entry = {
    score: { status: 'confirmed', sides: [{ score: 7 }, { score: 13 }] },
    outcome: 'loss', historicalEligibility: 'excluded', matchFormat: '1v1',
    participants: [
      { personId: 'person-en-tony', result: 'loss', statistics: {
        kills: 99, adr: 92.7, hsPercent: 0, kastPercent: 71,
        rating: { value: 1.37, method: 'incoming-method', version: 'incoming-version' },
        accuracy: { numerator: 48, denominator: 210, method: 'generic-accuracy' },
        metricProvenance: {
          adr: provenance('adr', 92.7), hsPercent: provenance('hsPercent', 0),
          kast: provenance('kast', 71), rating: provenance('rating', 1.37),
        },
      } },
      { personId: 'person-dd', statistics: { metricProvenance: {
        rating: { kind: 'unknown', confidence: 'ambiguous', competingObservations: [
          provenance('rating', 1.1), provenance('rating', 1.2),
        ] },
        sAcc: provenance('sAcc', 24.5, 'unverified'),
      } } },
      { personId: 'person-unmatched', statistics: { adr: 55, metricProvenance: {
        adr: provenance('adr', 55), sAcc: provenance('sAcc', 24.5, 'unverified'),
      } } },
    ],
  };

  const merged = mergeExtendedMatchEnrichment(existing, entry, { missingOnly: true });
  assert.equal(JSON.stringify(existing), before, 'planning does not mutate the canonical input');
  assert.equal(merged.nextRecord.score.sides[0].score, 13, 'existing score is not overwritten');
  assert.equal(merged.nextRecord.outcome, 'win');
  assert.equal(merged.nextRecord.historicalEligibility, 'eligible');
  assert.equal(merged.nextRecord.matchFormat, '5v5');
  const enriched = merged.nextRecord.participants[0];
  assert.deepEqual({ kills: enriched.statistics.kills, deaths: enriched.statistics.deaths, assists: enriched.statistics.assists }, { kills: 14, deaths: 8, assists: 6 });
  assert.equal(enriched.result, 'win');
  assert.equal(enriched.statistics.adr, 0, 'a confirmed zero remains present and its provenance is retained');
  assert.deepEqual(enriched.statistics.metricProvenance.adr, existing.participants[0].statistics.metricProvenance.adr);
  assert.equal(enriched.statistics.hsPercent, 0, 'a verified missing metric may be filled with zero');
  assert.equal(enriched.statistics.kastPercent, 71, 'direct verified KAST percentage fills only its missing field');
  assert.deepEqual(enriched.statistics.rating, { value: 0, method: 'existing-method', version: 'existing-version' });
  assert.equal(enriched.statistics.sAccPercent, undefined, 'generic accuracy is never converted to S.ACC');
  assert.equal(merged.nextRecord.participants[1].statistics.rating, undefined, 'ambiguous rating stays held');
  assert.equal(entry.participants[1].statistics.metricProvenance.rating.rawValue, undefined, 'builder-shaped conflict has no scalar raw value');
  assert.equal(merged.nextRecord.participants[1].statistics.sAccPercent, undefined, 'provenance-only unverified S.ACC stays held');

  const plan = merged.stats.missingOnlyMetrics;
  assert.deepEqual(plan.adr, { baselinePresent: 1, candidateOnMissing: 0, verifiedRecoverable: 0, conflictHeld: 1, unmatched: 1, projectedAfter: 1, remaining: 1 });
  assert.deepEqual(plan.hsPercent, { baselinePresent: 0, candidateOnMissing: 1, verifiedRecoverable: 1, conflictHeld: 0, unmatched: 0, projectedAfter: 1, remaining: 1 });
  assert.deepEqual(plan.rating, { baselinePresent: 1, candidateOnMissing: 1, verifiedRecoverable: 0, conflictHeld: 2, unmatched: 0, projectedAfter: 1, remaining: 1 });
  assert.deepEqual(plan.kast, { baselinePresent: 0, candidateOnMissing: 1, verifiedRecoverable: 1, conflictHeld: 0, unmatched: 0, projectedAfter: 1, remaining: 1 });
  assert.deepEqual(plan.sAcc, { baselinePresent: 0, candidateOnMissing: 1, verifiedRecoverable: 0, conflictHeld: 1, unmatched: 1, projectedAfter: 0, remaining: 2 });
  assert.equal(merged.changed, true);
});

test('missing-only enrichment preserves metrics derivable from primary components and holds conflicting candidates', () => {
  const provenance = (metric, value) => ({
    source: 'synthetic-source.json', provider: 'synthetic-provider', sourceRecordId: `synthetic-${metric}`,
    evidenceRef: `synthetic-evidence-${metric}`, sourceReported: true, rawValue: value,
    kind: 'source-reported-rounded', method: `synthetic-${metric}-method`, precision: 'decimal-2', confidence: 'confirmed',
  });
  const existing = {
    ...baseRecord,
    participants: [
      {
        personId: 'person-en-tony',
        identityStatus: 'confirmed',
        statistics: {
          kills: 14,
          deaths: 8,
          assists: 6,
          damage: 1600,
          roundsPlayed: 20, // ADR = 80
          headshotKills: 7, // HS% = 50
          kast: { numerator: 15, denominator: 20, method: 'exact' }, // KAST% = 75
        },
      },
      {
        personId: 'person-dd',
        identityStatus: 'confirmed',
        statistics: {
          kills: 0,
          deaths: 10,
          assists: 2,
          damage: 0,
          roundsPlayed: 0, // denominator 0 -> ADR not derivable
          headshotKills: 0, // kills 0 -> HS% not derivable
          kast: { numerator: 0, denominator: 0, method: 'exact' }, // denominator 0 -> KAST% not derivable
        },
      },
    ],
  };
  const entry = {
    participants: [
      {
        personId: 'person-en-tony',
        statistics: {
          adr: 70, // conflicts with component-derived 80
          hsPercent: 50, // matches component-derived 50 (no write, no conflict)
          kastPercent: 60, // conflicts with component-derived 75
          rating: { value: 1.25, method: 'hltv-rating', version: null }, // genuinely missing
          metricProvenance: {
            adr: provenance('adr', 70),
            hsPercent: provenance('hsPercent', 50),
            kast: provenance('kast', 60),
            rating: provenance('rating', 1.25),
          },
        },
      },
      {
        personId: 'person-dd',
        statistics: {
          adr: 45.5, // allowed because roundsPlayed === 0 cannot derive ADR
          metricProvenance: { adr: provenance('adr', 45.5) },
        },
      },
    ],
  };

  const merged = mergeExtendedMatchEnrichment(existing, entry, { missingOnly: true });
  assert.equal(merged.changed, true);
  const tony = merged.nextRecord.participants[0].statistics;
  assert.equal(tony.adr, undefined, 'incoming conflicting ADR must not override damage/roundsPlayed');
  assert.equal(tony.hsPercent, undefined, 'matching HS% already derived from headshotKills/kills must not be duplicated');
  assert.equal(tony.kastPercent, undefined, 'incoming conflicting KAST% must not override kast numerator/denominator');
  assert.equal(tony.rating?.value, 1.25, 'genuinely missing rating is still filled');
  assert.equal(merged.nextRecord.participants[1].statistics.adr, 45.5, 'zero-denominator components remain missing and fillable');

  const plan = merged.stats.missingOnlyMetrics;
  assert.deepEqual(plan.adr, { baselinePresent: 1, candidateOnMissing: 1, verifiedRecoverable: 1, conflictHeld: 1, unmatched: 0, projectedAfter: 2, remaining: 0 });
  assert.deepEqual(plan.hsPercent, { baselinePresent: 1, candidateOnMissing: 0, verifiedRecoverable: 0, conflictHeld: 0, unmatched: 0, projectedAfter: 1, remaining: 1 });
  assert.deepEqual(plan.kast, { baselinePresent: 1, candidateOnMissing: 0, verifiedRecoverable: 0, conflictHeld: 1, unmatched: 0, projectedAfter: 1, remaining: 1 });
  assert.deepEqual(plan.rating, { baselinePresent: 0, candidateOnMissing: 1, verifiedRecoverable: 1, conflictHeld: 0, unmatched: 0, projectedAfter: 1, remaining: 1 });
});

test('extended enrichment preserves existing K/D/A, adds source-reported metrics without fabricating components, and is idempotent', () => {
  const entry = {
    sourceId: 'EnTonyMad/MAD-Community-Core@11fa8732',
    sourceRecordId: 'cstracker:73759741',
    score: { status: 'confirmed', sides: [{ score: 13 }, { score: 4 }] },
    outcome: 'win',
    matchFormat: '5v5',
    historicalEligibility: 'eligible',
    participants: [
      {
        personId: 'person-en-tony',
        matchNickname: 'En_Tony',
        result: 'win',
        teamNumber: 1,
        statistics: {
          adr: 92.7,
          hsPercent: 36,
          kastPercent: 71,
          rating: { value: 1.37, method: 'hltv-rating', version: null },
          sAccPercent: 21.5,
          metricProvenance: {
            adr: { source: 'cstracker-normalized', kind: 'source-reported-rounded', rawValue: 92.7, sourceReported: true, confidence: 'confirmed' },
            sAcc: { source: 'csstats', kind: 'source-reported-rounded', rawValue: 21.5, sourceReported: true, confidence: 'unverified' },
          },
        },
      },
    ],
  };

  const first = mergeExtendedMatchEnrichment(baseRecord, entry);
  assert.equal(first.changed, true);
  assert.equal(first.nextRecord.score.sides[0].score, 13);
  assert.equal(first.nextRecord.score.sides[1].score, 4);
  assert.equal(first.nextRecord.outcome, 'win');
  assert.equal(first.stats.sAccBlockedUnverified, 1);

  const enTony = first.nextRecord.participants[0];
  assert.deepEqual({ k: enTony.statistics.kills, d: enTony.statistics.deaths, a: enTony.statistics.assists }, { k: 14, d: 8, a: 6 });
  assert.equal(enTony.statistics.adr, 92.7);
  assert.equal(enTony.statistics.hsPercent, 36);
  assert.equal(enTony.statistics.kastPercent, 71);
  assert.equal(enTony.statistics.rating.value, 1.37);
  assert.equal(enTony.statistics.rating.version, undefined);
  assert.equal(enTony.statistics.damage, undefined);
  assert.equal(enTony.statistics.headshotKills, undefined);
  assert.equal(enTony.statistics.sAccPercent, undefined);

  // Replay must be idempotent
  const second = mergeExtendedMatchEnrichment(first.nextRecord, entry);
  assert.equal(second.changed, false);
  assert.equal(second.newRevision, first.newRevision);
});

test('extended enrichment keeps MAD-vs-MAD opposing results separate without global win/loss', () => {
  const entry = {
    sourceId: 'mad22',
    sourceRecordId: 'm-civil-war',
    opposingResults: true,
    outcome: 'win',
    participants: [
      { personId: 'person-en-tony', result: 'win', teamNumber: 1 },
      { personId: 'person-dd', result: 'loss', teamNumber: 2 },
    ],
  };
  const merged = mergeExtendedMatchEnrichment(baseRecord, entry);
  assert.equal(merged.changed, true);
  assert.equal(merged.nextRecord.opposingResults, true);
  assert.equal(merged.nextRecord.outcome, 'unknown');
  assert.equal(merged.nextRecord.participants[0].result, 'win');
  assert.equal(merged.nextRecord.participants[1].result, 'loss');
});

test('end-to-end: real CSTracker matches + CSStats + snapshot build deterministic entries accepted by writer', async () => {
  const { buildExtendedEnrichmentPayload, PINNED_SOURCE_ID } = await import('../tools/build-mad22-extended-enrichment-payload.mjs');
  assert.equal(
    PINNED_SOURCE_ID,
    'EnTonyMad/MAD-Community-Core@11fa8732999ce740c31ab9695f6e232713368242/snapshots/dev-d1/20261130T035922Z-46350353773/snapshot.json',
  );
  const snapshotTables = {
    matches: [{ id: 'snap-m-vertigo', map_name: 'de_vertigo', started_at: '2026-11-23T23:19:13.000Z', score_a: 13, score_b: 4, mode: 'mad' }],
    match_participants: [
      { match_id: 'snap-m-vertigo', member_id: 'legacy-tony', steam_id64: '76561198000000001', kills: 14, deaths: 8, assists: 6, result: 'win', team_number: 1 },
      { match_id: 'snap-m-vertigo', member_id: 'legacy-dd', steam_id64: '76561198000000002', kills: 12, deaths: 10, assists: 6, result: 'win', team_number: 1 },
      { match_id: 'snap-m-vertigo', member_id: 'legacy-koval', steam_id64: '76561198000000003', kills: 12, deaths: 6, assists: 1, result: 'win', team_number: 1 },
      { match_id: 'snap-m-vertigo', member_id: 'legacy-thrillz', steam_id64: '76561198000000004', kills: 11, deaths: 11, assists: 6, result: 'win', team_number: 1 },
    ],
    match_source_refs: [
      { match_id: 'snap-m-vertigo', provider: 'cstracker', provider_match_id: '73759741' },
      { match_id: 'snap-m-vertigo', provider: 'csstats', provider_match_id: 'cs-999' },
    ],
  };
  const providerSources = [
    {
      path: 'data/cstracker/2026-11-26/normalized.json',
      data: {
        provider: 'cstracker',
        matches: [
          {
            provider_match_id: '73759741',
            map: 'de_vertigo',
            format: '5v5',
            players: [
              { steam_id64: '76561198000000002', member_id: 'legacy-dd', observed_nick: 'DD', kills: 12, deaths: 10, assists: 6, adr: 76.5, hs_pct: 50, kast_pct: 76, rating: 1.20 },
              { steam_id64: '76561198000000001', member_id: 'legacy-tony', observed_nick: 'En_Tony', kills: 14, deaths: 8, assists: 6, adr: 92.7, hs_pct: 36, kast_pct: 71, rating: 1.37 },
              { steam_id64: '76561198000000003', member_id: 'legacy-koval', observed_nick: 'Koval', kills: 12, deaths: 6, assists: 1, adr: 62.3, hs_pct: 42, kast_pct: 94, rating: 1.38 },
              { steam_id64: '76561198000000004', member_id: 'legacy-thrillz', observed_nick: 'Thrillz', kills: 11, deaths: 11, assists: 6, adr: 83.3, hs_pct: 73, kast_pct: 76, rating: 1.15 },
            ],
          },
        ],
      },
    },
    {
      path: 'data/csstats/history.json',
      data: {
        provider: 'csstats',
        matches: [
          {
            provider_match_id: 'cs-999',
            players: [
              // No SteamID64 and no member_id -> MUST be rejected (no K/D/A-only identity!)
              { name: 'En_Tony', K: 14, D: 8, A: 6, SACC: 21.5 },
            ],
          },
        ],
      },
    },
  ];
  const input = {
    snapshotTables,
    providerSources,
    sourceId: PINNED_SOURCE_ID,
  };
  const run1 = buildExtendedEnrichmentPayload(input);
  const run2 = buildExtendedEnrichmentPayload(input);
  assert.equal(run1.payloadSha256, run2.payloadSha256, 'payload SHA-256 must be deterministic');
  assert.equal(run1.payload.entries.length, 1);
  assert.equal(run1.payload.entries[0].sourceId, PINNED_SOURCE_ID);
  assert.equal(run1.summary.identityMethods.bySteamId, 4);
  assert.equal(run1.summary.identityMethods.rejectedNoIdentity, 4, 'K/D/A-only CSStats row must be rejected for all 4 participants');
  assert.deepEqual(run1.summary.coverage, {
    adr: 4,
    hsPercent: 4,
    kastPercent: 4,
    rating: 4,
    sAccConfirmed: 0,
    sAccUnverified: 0,
  });
  assert.equal(run1.summary.controlMatch.found, true);
  assert.equal(run1.summary.controlMatch.score, '13:4');
  assert.equal(run1.summary.controlMatch.format, '5v5');
  assert.equal(run1.summary.controlMatch.outcome, 'win');
  assert.equal(run1.summary.controlMatch.participants, 4);
  assert.equal(run1.summary.controlMatch.adrPresent, 4);
  assert.equal(run1.summary.controlMatch.hsPresent, 4);
  assert.equal(run1.summary.controlMatch.kastPresent, 4);
  assert.equal(run1.summary.controlMatch.ratingPresent, 4);
  assert.equal(run1.summary.controlMatch.sAccPresent, 0);
  assert.equal(run1.summary.controlMatch.expectedValuesVerified, true);
  assert.deepEqual(run1.summary.controlMatch.observationDiagnostics.adr.providers, ['cstracker']);
  assert.deepEqual(run1.summary.controlMatch.observationDiagnostics.kast.providers, ['cstracker']);

  const merged = mergeExtendedMatchEnrichment(baseRecord, run1.payload.entries[0], {
    personRefBySteamId: new Map([
      ['76561198000000001', 'person-en-tony'],
      ['76561198000000002', 'person-dd'],
      ['76561198000000003', 'person-koval'],
      ['76561198000000004', 'person-thrillz'],
    ]),
  });
  assert.equal(merged.changed, true);
  assert.deepEqual(merged.nextRecord.score, { status: 'confirmed', sides: [{ score: 13 }, { score: 4 }] });
  assert.equal(merged.nextRecord.outcome, 'win');
  assert.equal(merged.nextRecord.matchFormat, '5v5');
  assert.equal(merged.nextRecord.historicalEligibility, 'eligible');
  const tony = merged.nextRecord.participants.find(p => p.personId === 'person-en-tony');
  assert.equal(tony.statistics.kills, 14);
  assert.equal(tony.statistics.adr, 92.7);
  assert.equal(tony.statistics.hsPercent, 36);
  assert.equal(tony.statistics.kastPercent, 71);
  assert.equal(tony.statistics.rating.value, 1.37);
  assert.equal(tony.statistics.sAccPercent, undefined, 'unverified S.ACC must stay blocked');
  assert.equal(tony.statistics.damage, undefined, 'must not fabricate damage');
  assert.equal(tony.statistics.headshotKills, undefined, 'must not fabricate headshotKills');
  const replay = mergeExtendedMatchEnrichment(merged.nextRecord, run1.payload.entries[0], {
    personRefBySteamId: new Map([
      ['76561198000000001', 'person-en-tony'],
      ['76561198000000002', 'person-dd'],
      ['76561198000000003', 'person-koval'],
      ['76561198000000004', 'person-thrillz'],
    ]),
  });
  assert.equal(replay.changed, false, 'replay must be idempotent');
});

test('real MAD 2.2 formats: preservation envelope {data}, phase2 players[].additional, cross-link by map+time+2-Steam, conflict hold, and member_id Steam mismatch rejection', async () => {
  const { buildExtendedEnrichmentPayload, MANDATORY_PROVIDER_SOURCES } = await import('../tools/build-mad22-extended-enrichment-payload.mjs');
  assert.equal(MANDATORY_PROVIDER_SOURCES[0].path, 'data/cstracker/2026-11-26/normalized.json');
  const snapshotTables = {
    matches: [{ id: 'm-nested', map_name: 'de_mirage', started_at: '2026-11-20T20:00:00.000Z', score_a: 13, score_b: 9 }],
    match_participants: [
      { match_id: 'm-nested', member_id: 'tony', steam_id64: '76561198000000001', kills: 14, deaths: 8, assists: 6, result: 'win', team_number: 1 },
      { match_id: 'm-nested', member_id: 'dd', steam_id64: '76561198000000002', kills: 12, deaths: 10, assists: 6, result: 'win', team_number: 1 },
    ],
    match_source_refs: [
      { match_id: 'm-nested', provider: 'cstracker', provider_match_id: '73759741' },
    ],
  };
  const providerSources = [
    // phase2/sources/*.json wrapped in { preservation_format, kind, original_sha256, data }
    {
      path: 'data/diagnostics/multi-source-recovery-2026-11-28/phase2/sources/cstracker-extra-scoreboard-73759741.json',
      data: {
        preservation_format: 'v1',
        kind: 'scoreboard',
        original_sha256: 'abc',
        data: {
          provider: 'cstracker',
          id: 'cstracker:73759741',
          teams: [
            {
              score: 13,
              players: [
                { steam_id64: '76561198000000001', member_id: 'tony', additional: { adr: 92.7, hs_pct: 36, kast_pct: 71, hltv_rating: 1.37 } },
                // Mismatched explicit steam_id64 on same member_id must be REJECTED
                { steam_id64: '76561198999999999', member_id: 'dd', additional: { adr: 50.0 } },
              ],
            },
          ],
        },
      },
    },
    // phase2/scope-detail-additions.jsonl cross-linked by map + timestamp + 2 shared SteamID64s
    {
      path: 'data/diagnostics/multi-source-recovery-2026-11-28/phase2/scope-detail-additions.jsonl',
      data: [
        {
          id: 'scope:123',
          source: 'scope',
          map: 'de_mirage',
          started_at: '2026-11-20T20:01:00.000Z',
          players: [
            { steam_id: '76561198000000001', additional: { adr: 92.7 } },
            { steam_id: '76561198000000002', additional: { adr: 76.5, hs_pct: 50 } },
          ],
        },
      ],
    },
  ];
  const res = buildExtendedEnrichmentPayload({ snapshotTables, providerSources, sourceId: 's' });
  const tony = res.payload.entries[0].participants.find(p => p.steamId === '76561198000000001');
  const dd = res.payload.entries[0].participants.find(p => p.steamId === '76561198000000002');
  assert.equal(tony.statistics.adr, 92.7);
  assert.equal(tony.statistics.hsPercent, 36);
  assert.equal(tony.statistics.kastPercent, 71);
  assert.equal(tony.statistics.rating.value, 1.37);
  assert.equal(dd.statistics.adr, 76.5, 'cross-linked scope additional extracted and mismatched member_id steam rejected');
  assert.equal(res.summary.identityMethods.rejectedSteamMismatch, 1);

  // Cross-provider/method disagreement prefers authoritative primary provider (cstracker) and retains alternateObservations
  const crossProviderSources = [
    ...providerSources,
    {
      path: 'data/diagnostics/multi-source-recovery-2026-11-28/phase2/leetify-detail-additions.jsonl',
      data: [
        {
          source_refs: ['cstracker:73759741'],
          players: [
            { steam_id: '76561198000000001', additional: { adr: 80.1, kast_pct: 71.4 } },
          ],
        },
      ],
    },
  ];
  const crossRes = buildExtendedEnrichmentPayload({ snapshotTables, providerSources: crossProviderSources, sourceId: 's' });
  const cp = crossRes.payload.entries[0].participants.find(p => p.steamId === '76561198000000001');
  assert.equal(cp.statistics.adr, 92.7, 'authoritative cstracker ADR preserved over different provider');
  assert.equal(cp.statistics.metricProvenance.adr.provider, 'cstracker');
  assert.equal(cp.statistics.metricProvenance.adr.alternateObservations[0].provider, 'leetify');
  assert.equal(cp.statistics.metricProvenance.adr.alternateObservations[0].rawValue, 80.1);
  assert.equal(cp.statistics.kastPercent, 71, 'rounding-equivalent 71 vs 71.4 preserves authoritative integer KAST');
  assert.equal(cp.statistics.metricProvenance.kast.alternateObservations[0].rawValue, 71.4);
  assert.equal(crossRes.summary.metricResolution.authoritativePreferred.adr, 1);
  assert.equal(crossRes.summary.metricResolution.roundingEquivalent.kast, 1);

  // True SAME-provider conflict beyond rounding equivalence MUST still fail closed (ambiguous)
  const sameProviderConflictSources = [
    ...providerSources,
    {
      path: 'data/diagnostics/multi-source-recovery-2026-11-28/phase2/sources/cstracker-alt-73759741.json',
      data: {
        provider: 'cstracker',
        id: 'cstracker:73759741',
        players: [
          { steam_id64: '76561198000000001', additional: { adr: 80.1 } },
        ],
      },
    },
  ];
  const conflictRes = buildExtendedEnrichmentPayload({ snapshotTables, providerSources: sameProviderConflictSources, sourceId: 's' });
  const held = conflictRes.payload.entries[0].participants.find(p => p.steamId === '76561198000000001');
  assert.equal(held.statistics.adr, undefined, 'same-provider true conflict ADR must be held (removed from scalar)');
  assert.equal(held.statistics.metricProvenance.adr.confidence, 'ambiguous');
  assert.equal(held.statistics.metricProvenance.adr.competingObservations.length, 3);
  assert.equal(conflictRes.summary.metricResolution.sameProviderConflict.adr, 1);

  // Rounding-equivalent same-provider values (92.7 vs 92.72) must NOT be held
  const roundingSameProviderSources = [
    ...providerSources,
    {
      path: 'data/diagnostics/multi-source-recovery-2026-11-28/phase2/sources/cstracker-fine-73759741.json',
      data: {
        provider: 'cstracker',
        id: 'cstracker:73759741',
        players: [
          { steam_id64: '76561198000000001', additional: { adr: 92.72 } },
        ],
      },
    },
  ];
  const roundRes = buildExtendedEnrichmentPayload({ snapshotTables, providerSources: roundingSameProviderSources, sourceId: 's' });
  const rp = roundRes.payload.entries[0].participants.find(p => p.steamId === '76561198000000001');
  assert.equal(rp.statistics.adr, 92.7);
  assert.equal(rp.statistics.metricProvenance.adr.confidence, 'confirmed');
  assert.equal(rp.statistics.metricProvenance.adr.alternateObservations[0].rawValue, 92.72);
});

test('control gate binds expected metric tuples 1-to-1 to snapshot participant evidence and rejects swapped tuples', async () => {
  const { buildExtendedEnrichmentPayload } = await import('../tools/build-mad22-extended-enrichment-payload.mjs');
  const snapshotTables = {
    matches: [{ id: 'snap-m-vertigo', map_name: 'de_vertigo', started_at: '2026-11-23T23:19:13.000Z', score_a: 13, score_b: 4, mode: 'mad', data_source: 'cstracker' }],
    match_participants: [
      { match_id: 'snap-m-vertigo', member_id: 'legacy-tony', steam_id64: '76561198000000001', kills: 14, deaths: 8, assists: 6, result: 'win', team_number: 1 },
      { match_id: 'snap-m-vertigo', member_id: 'legacy-dd', steam_id64: '76561198000000002', kills: 12, deaths: 10, assists: 6, result: 'win', team_number: 1 },
      { match_id: 'snap-m-vertigo', member_id: 'legacy-koval', steam_id64: '76561198000000003', kills: 12, deaths: 6, assists: 1, result: 'win', team_number: 1 },
      { match_id: 'snap-m-vertigo', member_id: 'legacy-thrillz', steam_id64: '76561198000000004', kills: 11, deaths: 11, assists: 6, result: 'win', team_number: 1 },
    ],
    match_source_refs: [{ match_id: 'snap-m-vertigo', provider: 'cstracker', provider_match_id: '73759741' }],
  };
  // Swap DD's and En_Tony's metric tuples: multiset matches, participant binding MUST FAIL!
  const swappedSources = [
    {
      path: 'data/cstracker/2026-11-26/normalized.json',
      data: {
        provider: 'cstracker',
        matches: [
          {
            provider_match_id: '73759741',
            map: 'de_vertigo',
            format: '5v5',
            players: [
              { steam_id64: '76561198000000002', member_id: 'legacy-dd', observed_nick: 'DD', kills: 12, deaths: 10, assists: 6, adr: 92.7, hs_pct: 36, kast_pct: 71, rating: 1.37 },
              { steam_id64: '76561198000000001', member_id: 'legacy-tony', observed_nick: 'En_Tony', kills: 14, deaths: 8, assists: 6, adr: 76.5, hs_pct: 50, kast_pct: 76, rating: 1.20 },
              { steam_id64: '76561198000000003', member_id: 'legacy-koval', observed_nick: 'Koval', kills: 12, deaths: 6, assists: 1, adr: 62.3, hs_pct: 42, kast_pct: 94, rating: 1.38 },
              { steam_id64: '76561198000000004', member_id: 'legacy-thrillz', observed_nick: 'Thrillz', kills: 11, deaths: 11, assists: 6, adr: 83.3, hs_pct: 73, kast_pct: 76, rating: 1.15 },
            ],
          },
        ],
      },
    },
  ];
  const swapped = buildExtendedEnrichmentPayload({ snapshotTables, providerSources: swappedSources, sourceId: 's' });
  assert.equal(swapped.summary.controlMatch.expectedValuesVerified, false, 'swapped control tuples must fail participant-bound verification');
  assert.equal(swapped.summary.controlMatch.controlGateDiagnostics.reasonCounts.numericMismatch, 2);
});

test('writer rejects matchKda fallback identity when no approved personId or Steam crosswalk exists', () => {
  const entry = {
    sourceId: 'mad22',
    sourceRecordId: 'm-kda-only',
    participants: [
      {
        matchKda: { kills: 14, deaths: 8, assists: 6 },
        statistics: { adr: 92.7 },
      },
    ],
  };
  const res = mergeExtendedMatchEnrichment(baseRecord, entry);
  assert.equal(res.nextRecord.participants[0].statistics.adr, undefined, 'matchKda must NEVER resolve participant identity in writer');
});

test('control gate allows historical nickname alias on Steam-verified CSTracker control row and reports aggregate aliasDisagreement', async () => {
  const { buildExtendedEnrichmentPayload } = await import('../tools/build-mad22-extended-enrichment-payload.mjs');
  const snapshotTables = {
    matches: [{ id: 'snap-m-vertigo', map_name: 'de_vertigo', started_at: '2026-11-23T23:19:13.000Z', score_a: 13, score_b: 4, mode: 'mad', data_source: 'cstracker' }],
    match_participants: [
      { match_id: 'snap-m-vertigo', member_id: 'legacy-tony', steam_id64: '76561198000000001', kills: 14, deaths: 8, assists: 6, result: 'win', team_number: 1 },
      { match_id: 'snap-m-vertigo', member_id: 'legacy-dd', steam_id64: '76561198000000002', kills: 12, deaths: 10, assists: 6, result: 'win', team_number: 1 },
      { match_id: 'snap-m-vertigo', member_id: 'legacy-koval', steam_id64: '76561198000000003', kills: 12, deaths: 6, assists: 1, result: 'win', team_number: 1 },
      { match_id: 'snap-m-vertigo', member_id: 'legacy-thrillz', steam_id64: '76561198000000004', kills: 11, deaths: 11, assists: 6, result: 'win', team_number: 1 },
    ],
    match_source_refs: [{ match_id: 'snap-m-vertigo', provider: 'cstracker', provider_match_id: '73759741' }],
  };
  const aliasSources = [
    {
      path: 'data/cstracker/2026-11-26/normalized.json',
      data: {
        provider: 'cstracker',
        matches: [
          {
            provider_match_id: '73759741',
            map: 'de_vertigo',
            format: '5v5',
            players: [
              { steam_id64: '76561198000000002', member_id: 'legacy-dd', observed_nick: 'DD', kills: 12, deaths: 10, assists: 6, adr: 76.5, hs_pct: 50, kast_pct: 76, rating: 1.20 },
              { steam_id64: '76561198000000001', member_id: 'legacy-tony', observed_nick: 'En_Tony', kills: 14, deaths: 8, assists: 6, adr: 92.7, hs_pct: 36, kast_pct: 71, rating: 1.37 },
              { steam_id64: '76561198000000003', member_id: 'legacy-koval', observed_nick: 'Kovalenko_OldAlias', kills: 12, deaths: 6, assists: 1, adr: 62.3, hs_pct: 42, kast_pct: 94, rating: 1.38 },
              { steam_id64: '76561198000000004', member_id: 'legacy-thrillz', observed_nick: 'Thrillz', kills: 11, deaths: 11, assists: 6, adr: 83.3, hs_pct: 73, kast_pct: 76, rating: 1.15 },
            ],
          },
        ],
      },
    },
  ];
  const res = buildExtendedEnrichmentPayload({ snapshotTables, providerSources: aliasSources, sourceId: 's' });
  assert.equal(res.summary.controlMatch.expectedValuesVerified, true);
  assert.equal(res.summary.controlMatch.controlGateDiagnostics.exactValuesMatched, 16);
  assert.equal(res.summary.controlMatch.controlGateDiagnostics.reasonCounts.exactFullMatch, 4);
  assert.equal(res.summary.controlMatch.controlGateDiagnostics.reasonCounts.aliasDisagreement, 1);
  assert.equal(res.payload.entries[0].participants.some(p => 'matchKda' in p), false, 'builder must not emit matchKda fallback');
});
