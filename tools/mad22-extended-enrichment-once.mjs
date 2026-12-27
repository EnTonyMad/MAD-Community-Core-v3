import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_TARGET_NAME = 'mad-30-data-isolated';
export const DEFAULT_TARGET_ID = '50d2ebda-2d58-4552-96c6-2dd7442fca1d';
const sha256 = value => createHash('sha256').update(value).digest('hex');

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

export function resolveEnrichmentPolicy(value) {
  const policy = value === undefined ? 'legacy' : (typeof value === 'string' ? value.trim().toLowerCase() : '');
  ensure(policy === 'legacy' || policy === 'missing-only', 'MAD_ENRICHMENT_POLICY must be legacy or missing-only');
  return policy;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonNegInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function nonNegReal(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function percentReal(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;
}

function validOutcome(value) {
  return value === 'win' || value === 'draw' || value === 'loss' || value === 'unknown' ? value : undefined;
}

function validEligibility(value) {
  return value === 'eligible' || value === 'excluded' || value === 'unknown' ? value : undefined;
}

function isSAccAllowed(provenance) {
  if (!provenance || typeof provenance !== 'object') return true;
  const entry = provenance.sAcc;
  if (!entry || typeof entry !== 'object') return true;
  return entry.confidence !== 'unverified' && entry.confidence !== 'ambiguous' && entry.kind !== 'excluded';
}

function sanitizeProvenanceEntry(entry) {
  if (!isPlainObject(entry)) return undefined;
  const allowedKinds = new Set(['exact', 'source-reported-rounded', 'computed', 'unknown', 'excluded']);
  const kind = allowedKinds.has(entry.kind) ? entry.kind : 'unknown';
  const allowedConfidence = new Set(['confirmed', 'ambiguous', 'unverified', 'unknown']);
  const out = { kind };
  if (typeof entry.source === 'string' && entry.source.length > 0) out.source = entry.source;
  if (typeof entry.provider === 'string' && entry.provider.length > 0) out.provider = entry.provider;
  if (typeof entry.sourceRecordId === 'string' && entry.sourceRecordId.length > 0) out.sourceRecordId = entry.sourceRecordId;
  if (typeof entry.evidenceRef === 'string' && entry.evidenceRef.length > 0) out.evidenceRef = entry.evidenceRef;
  if (typeof entry.rawValue === 'number' || typeof entry.rawValue === 'string' || entry.rawValue === null) out.rawValue = entry.rawValue;
  if (typeof entry.sourceReported === 'boolean') out.sourceReported = entry.sourceReported;
  if (typeof entry.method === 'string' && entry.method.length > 0) out.method = entry.method;
  if (entry.version === null || (typeof entry.version === 'string' && entry.version.length > 0)) out.version = entry.version;
  if (typeof entry.precision === 'string' && entry.precision.length > 0) out.precision = entry.precision;
  if (allowedConfidence.has(entry.confidence)) out.confidence = entry.confidence;
  if (Array.isArray(entry.competingObservations) && entry.competingObservations.length > 0) {
    out.competingObservations = entry.competingObservations
      .map(sanitizeProvenanceEntry)
      .filter(Boolean);
  }
  return out;
}

function sanitizeMetricProvenance(input) {
  if (!isPlainObject(input)) return undefined;
  const allowedKeys = ['kda', 'adr', 'hsPercent', 'kast', 'rating', 'accuracy', 'sAcc'];
  const out = {};
  for (const key of allowedKeys) {
    const entry = sanitizeProvenanceEntry(input[key]);
    if (entry) out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const MISSING_ONLY_METRICS = Object.freeze([
  Object.freeze({ key: 'adr', statField: 'adr', provenanceKey: 'adr' }),
  Object.freeze({ key: 'hsPercent', statField: 'hsPercent', provenanceKey: 'hsPercent' }),
  Object.freeze({ key: 'rating', statField: 'rating', provenanceKey: 'rating' }),
  Object.freeze({ key: 'kast', statField: 'kastPercent', provenanceKey: 'kast' }),
  Object.freeze({ key: 'sAcc', statField: 'sAccPercent', provenanceKey: 'sAcc' }),
]);

function emptyMissingOnlyMetrics() {
  return Object.fromEntries(MISSING_ONLY_METRICS.map(({ key }) => [key, {
    baselinePresent: 0,
    candidateOnMissing: 0,
    verifiedRecoverable: 0,
    conflictHeld: 0,
    unmatched: 0,
    projectedAfter: 0,
    remaining: 0,
  }]));
}

function hasMetricValue(value) {
  if (value === undefined || value === null) return false;
  return !(isPlainObject(value) && value.status === 'unknown' && Object.keys(value).length === 1);
}

function metricCandidate(statistics, metric) {
  if (!isPlainObject(statistics)) return undefined;
  if (metric.key === 'adr') return nonNegReal(statistics.adr);
  if (metric.key === 'hsPercent') return percentReal(statistics.hsPercent);
  if (metric.key === 'rating') return isPlainObject(statistics.rating) ? nonNegReal(statistics.rating.value) : undefined;
  if (metric.key === 'kast') return percentReal(statistics.kastPercent);
  if (metric.key === 'sAcc') return percentReal(statistics.sAccPercent);
  return undefined;
}

function metricValueFromProvenance(provenance, metric) {
  const values = [provenance?.rawValue,
    ...(Array.isArray(provenance?.competingObservations)
      ? provenance.competingObservations.map(observation => observation?.rawValue)
      : [])];
  const validate = metric.key === 'adr' || metric.key === 'rating'
    ? nonNegReal
    : metric.key === 'hsPercent' || metric.key === 'kast' || metric.key === 'sAcc'
      ? percentReal
      : null;
  if (!validate) return undefined;
  return values.map(validate).find(value => value !== undefined);
}

function metricCurrentValue(statistics, metric) {
  if (!isPlainObject(statistics)) return undefined;
  const value = statistics[metric.statField];
  if (metric.key === 'rating') {
    return isPlainObject(value) ? nonNegReal(value.value) : nonNegReal(value);
  }
  if (metric.key === 'adr') {
    const explicit = nonNegReal(value);
    if (explicit !== undefined) return explicit;
    const damage = nonNegInt(statistics.damage);
    const roundsPlayed = nonNegInt(statistics.roundsPlayed);
    return damage !== undefined && roundsPlayed !== undefined && roundsPlayed > 0
      ? Number((damage / roundsPlayed).toFixed(2))
      : undefined;
  }
  if (metric.key === 'hsPercent') {
    const explicit = percentReal(value);
    if (explicit !== undefined) return explicit;
    const headshotKills = nonNegInt(statistics.headshotKills);
    const kills = nonNegInt(statistics.kills);
    return headshotKills !== undefined && kills !== undefined && kills > 0
      ? percentReal(Number(((headshotKills / kills) * 100).toFixed(2)))
      : undefined;
  }
  if (metric.key === 'kast') {
    const explicit = percentReal(value);
    if (explicit !== undefined) return explicit;
    const kastNumerator = nonNegInt(statistics.kast?.numerator);
    const kastDenominator = nonNegInt(statistics.kast?.denominator);
    return kastNumerator !== undefined && kastDenominator !== undefined && kastDenominator > 0
      ? percentReal(Number(((kastNumerator / kastDenominator) * 100).toFixed(2)))
      : undefined;
  }
  if (metric.key === 'sAcc') {
    return percentReal(value);
  }
  return value;
}

function verifiedMetricProvenance(provenance, metric, candidate) {
  if (!isPlainObject(provenance) || provenance.confidence !== 'confirmed'
    || provenance.sourceReported !== true || !['source', 'provider', 'sourceRecordId', 'evidenceRef'].every(key => typeof provenance[key] === 'string' && provenance[key].length > 0)
    || provenance.rawValue !== candidate) return false;
  return typeof provenance.method === 'string' && provenance.method.length > 0
    && typeof provenance.precision === 'string' && provenance.precision.length > 0;
}

/**
 * Pure merge of one approved extended historical match enrichment entry onto an existing
 * canonical match record. Never overwrites already-confirmed K/D/A, never fabricates
 * primary numerators/denominators from rounded percentages, never admits unverified S.ACC,
 * and never collapses MAD-vs-MAD opposing results into a single global win/loss.
 */
export function mergeExtendedMatchEnrichment(existingRecord, entry, options = {}) {
  ensure(isPlainObject(existingRecord), 'existing canonical record invalid');
  ensure(isPlainObject(entry), 'enrichment entry invalid');

  let changed = false;
  let participantsEnriched = 0;
  let sAccBlockedUnverified = 0;
  let kdaPreserved = 0;
  const missingOnly = options?.missingOnly === true;
  const missingOnlyMetrics = missingOnly ? emptyMissingOnlyMetrics() : undefined;
  const next = { ...existingRecord };

  // Strict missing-only mode is intentionally limited to the five approved secondary metrics.
  // Score, result, eligibility, identity and every other existing projection remain byte-for-byte unchanged.
  if (!missingOnly) {
  // Match-level optional fields
  if (isPlainObject(entry.score) && entry.score.status === 'confirmed' && Array.isArray(entry.score.sides) && entry.score.sides.length === 2) {
    const s0 = nonNegInt(entry.score.sides[0]?.score);
    const s1 = nonNegInt(entry.score.sides[1]?.score);
    if (s0 !== undefined && s1 !== undefined) {
      const nextScore = {
        status: 'confirmed',
        sides: [{ score: s0 }, { score: s1 }],
        ...(entry.score.madSide === 0 || entry.score.madSide === 1 ? { madSide: entry.score.madSide } : {}),
      };
      if (JSON.stringify(next.score) !== JSON.stringify(nextScore)) {
        next.score = nextScore;
        changed = true;
      }
    }
  }

  if (isPlainObject(entry.teams) && entry.teams.status === 'confirmed' && Array.isArray(entry.teams.value) && entry.teams.value.length === 2) {
    if (JSON.stringify(next.teams) !== JSON.stringify(entry.teams)) {
      next.teams = entry.teams;
      changed = true;
    }
  }

  const nextOpposing = entry.opposingResults === true;
  if (nextOpposing && next.opposingResults !== true) {
    next.opposingResults = true;
    changed = true;
  }

  const nextOutcome = validOutcome(entry.outcome);
  if (nextOutcome && !nextOpposing && !next.opposingResults && nextOutcome !== next.outcome) {
    next.outcome = nextOutcome;
    changed = true;
  } else if ((nextOpposing || next.opposingResults) && next.outcome !== 'unknown') {
    next.outcome = 'unknown';
    changed = true;
  }

  const nextHistoricalEligibility = validEligibility(entry.historicalEligibility);
  if (nextHistoricalEligibility && nextHistoricalEligibility !== next.historicalEligibility) {
    next.historicalEligibility = nextHistoricalEligibility;
    changed = true;
  }

  if (typeof entry.mode === 'string' && entry.mode.length > 0 && entry.mode !== next.mode) {
    next.mode = entry.mode;
    changed = true;
  }
  if (typeof entry.platform === 'string' && entry.platform.length > 0 && entry.platform !== next.platform) {
    next.platform = entry.platform;
    changed = true;
  }
  if (typeof entry.matchFormat === 'string' && entry.matchFormat.length > 0 && entry.matchFormat !== next.matchFormat) {
    next.matchFormat = entry.matchFormat;
    changed = true;
  }
  const roundsCount = nonNegInt(entry.roundsCount);
  if (roundsCount !== undefined && roundsCount !== next.roundsCount) {
    next.roundsCount = roundsCount;
    changed = true;
  }
  const durationSeconds = nonNegInt(entry.durationSeconds);
  if (durationSeconds !== undefined && durationSeconds !== next.durationSeconds) {
    next.durationSeconds = durationSeconds;
    changed = true;
  }
  }

  // Participant-level enrichment matched ONLY against existing confirmed personIds on this match
  const byPerson = new Map();
  const bySteamFallback = [];
  if (Array.isArray(entry.participants)) {
    for (const p of entry.participants) {
      if (!isPlainObject(p)) continue;
      if (typeof p.personId === 'string' && p.personId) {
        if (byPerson.has(p.personId)) {
          // Ambiguous duplicate entry for same person in one match: fail closed.
          byPerson.set(p.personId, null);
          continue;
        }
        byPerson.set(p.personId, p);
      } else if (typeof p.steamId === 'string' && p.steamId) {
        bySteamFallback.push(p);
      }
    }
  }

  const steamMap = options?.personRefBySteamId instanceof Map ? options.personRefBySteamId : new Map();
  for (const p of bySteamFallback) {
    const resolved = typeof p.steamId === 'string' ? steamMap.get(p.steamId) ?? null : null;
    if (!resolved) continue;
    if (byPerson.has(resolved)) {
      byPerson.set(resolved, null);
    } else {
      byPerson.set(resolved, p);
    }
  }

  const missingOnlyWrites = new Map();
  if (missingOnly) {
    const existingByPerson = new Map();
    const ambiguousExistingPeople = new Set();
    for (const existing of existingRecord.participants ?? []) {
      if (!isPlainObject(existing) || existing.identityStatus !== 'confirmed' || typeof existing.personId !== 'string') continue;
      // Duplicate canonical identity rows are not safe targets for an enrichment candidate.
      if (existingByPerson.has(existing.personId)) {
        existingByPerson.set(existing.personId, null);
        ambiguousExistingPeople.add(existing.personId);
        continue;
      }
      existingByPerson.set(existing.personId, existing);
    }
    for (const existing of existingByPerson.values()) {
      if (!existing) continue;
      for (const metric of MISSING_ONLY_METRICS) {
        if (hasMetricValue(metricCurrentValue(existing.statistics, metric))) missingOnlyMetrics[metric.key].baselinePresent += 1;
      }
    }
    const confirmedPeopleCount = [...existingByPerson.values()].filter(Boolean).length;
    const candidateRowsByPerson = new Map();
    for (const candidate of (Array.isArray(entry.participants) ? entry.participants : [])) {
      if (!isPlainObject(candidate)) continue;
      const personId = typeof candidate.personId === 'string' && candidate.personId
        ? candidate.personId
        : (typeof candidate.steamId === 'string' ? steamMap.get(candidate.steamId) : null);
      const stats = isPlainObject(candidate.statistics) ? candidate.statistics : null;
      if (!stats) continue;
      if (!personId) {
        const provenance = sanitizeMetricProvenance(stats.metricProvenance) ?? {};
        for (const metric of MISSING_ONLY_METRICS) {
          if (metricCandidate(stats, metric) !== undefined
            || metricValueFromProvenance(provenance[metric.provenanceKey], metric) !== undefined) {
            missingOnlyMetrics[metric.key].unmatched += 1;
          }
        }
        continue;
      }
      const rows = candidateRowsByPerson.get(personId) ?? [];
      rows.push(candidate);
      candidateRowsByPerson.set(personId, rows);
    }
    for (const [personId, rows] of candidateRowsByPerson) {
      const target = existingByPerson.get(personId);
      if (!target) {
        for (const candidate of rows) {
          const provenance = sanitizeMetricProvenance(candidate.statistics?.metricProvenance) ?? {};
          for (const metric of MISSING_ONLY_METRICS) {
            if (metricCandidate(candidate.statistics, metric) !== undefined
              || metricValueFromProvenance(provenance[metric.provenanceKey], metric) !== undefined) {
              missingOnlyMetrics[metric.key][ambiguousExistingPeople.has(personId) ? 'conflictHeld' : 'unmatched'] += 1;
            }
          }
        }
        continue;
      }
      if (rows.length !== 1) {
        for (const metric of MISSING_ONLY_METRICS) {
          if (rows.some(candidate => {
            const provenance = sanitizeMetricProvenance(candidate.statistics?.metricProvenance) ?? {};
            return metricCandidate(candidate.statistics, metric) !== undefined
              || metricValueFromProvenance(provenance[metric.provenanceKey], metric) !== undefined;
          })) missingOnlyMetrics[metric.key].conflictHeld += 1;
        }
        continue;
      }
      const candidate = rows[0];
      const stats = isPlainObject(candidate.statistics) ? candidate.statistics : null;
      if (!stats) continue;
      const incomingProvenance = sanitizeMetricProvenance(stats.metricProvenance) ?? {};
      const existingProvenance = isPlainObject(target.statistics?.metricProvenance) ? target.statistics.metricProvenance : {};
      const writes = {};
      const provenanceWrites = {};
      for (const metric of MISSING_ONLY_METRICS) {
        const value = metricCandidate(stats, metric);
        const provenance = incomingProvenance[metric.provenanceKey];
        if (value === undefined) {
          const provenanceOnlyValue = metricValueFromProvenance(provenance, metric);
          if (provenanceOnlyValue !== undefined) {
            const current = metricCurrentValue(target.statistics, metric);
            if (!hasMetricValue(current)) missingOnlyMetrics[metric.key].candidateOnMissing += 1;
            missingOnlyMetrics[metric.key].conflictHeld += 1;
          }
          continue;
        }
        const current = metricCurrentValue(target.statistics, metric);
        if (hasMetricValue(current)) {
          if (current !== value) missingOnlyMetrics[metric.key].conflictHeld += 1;
          continue;
        }
        missingOnlyMetrics[metric.key].candidateOnMissing += 1;
        const allowed = verifiedMetricProvenance(provenance, metric, value)
          && existingProvenance[metric.provenanceKey] === undefined
          && (metric.key !== 'sAcc' || isSAccAllowed(incomingProvenance));
        if (!allowed) {
          missingOnlyMetrics[metric.key].conflictHeld += 1;
          continue;
        }
        missingOnlyMetrics[metric.key].verifiedRecoverable += 1;
        writes[metric.statField] = metric.key === 'rating'
          ? {
            value,
            method: stats.rating.method,
            ...(typeof stats.rating.version === 'string' && stats.rating.version.length > 0 ? { version: stats.rating.version } : {}),
          }
          : value;
        provenanceWrites[metric.provenanceKey] = provenance;
      }
      if (Object.keys(writes).length > 0) missingOnlyWrites.set(personId, { writes, provenanceWrites });
    }
    for (const metric of MISSING_ONLY_METRICS) {
      const summary = missingOnlyMetrics[metric.key];
      summary.projectedAfter = summary.baselinePresent + summary.verifiedRecoverable;
      summary.remaining = Math.max(0, confirmedPeopleCount - summary.projectedAfter);
    }
  }

  const nextParticipants = (existingRecord.participants ?? []).map(existing => {
    if (!isPlainObject(existing) || existing.identityStatus !== 'confirmed' || typeof existing.personId !== 'string') {
      return existing;
    }
    const patch = byPerson.get(existing.personId);
    if (!patch) return existing;

    let partChanged = false;
    const out = { ...existing };

    if (!missingOnly && typeof patch.matchNickname === 'string' && patch.matchNickname.trim().length > 0) {
      const nextNick = { status: 'confirmed', value: patch.matchNickname.trim() };
      if (JSON.stringify(out.matchNickname) !== JSON.stringify(nextNick)) {
        out.matchNickname = nextNick;
        partChanged = true;
      }
    }

    const pResult = validOutcome(patch.result);
    if (!missingOnly && pResult && pResult !== out.result) {
      out.result = pResult;
      partChanged = true;
    }

    if (!missingOnly && (patch.teamNumber === 1 || patch.teamNumber === 2) && patch.teamNumber !== out.teamNumber) {
      out.teamNumber = patch.teamNumber;
      partChanged = true;
    }

    if (!missingOnly && (patch.teamAssignment === 'confirmed' || patch.teamAssignment === 'unknown') && patch.teamAssignment !== out.teamAssignment) {
      out.teamAssignment = patch.teamAssignment;
      partChanged = true;
    }

    if (!missingOnly && typeof patch.teamId === 'string' && patch.teamId.length > 0 && patch.teamId !== out.teamId) {
      out.teamId = patch.teamId;
      partChanged = true;
    }

    if (!missingOnly && typeof patch.teamEvidenceRef === 'string' && patch.teamEvidenceRef.length > 0 && patch.teamEvidenceRef !== out.teamEvidenceRef) {
      out.teamEvidenceRef = patch.teamEvidenceRef;
      partChanged = true;
    }

    if (isPlainObject(patch.statistics)) {
      const currentStats = isPlainObject(out.statistics) ? out.statistics : {};
      const nextStats = { ...currentStats };
      if (missingOnly) {
        const plan = missingOnlyWrites.get(existing.personId);
        for (const [field, value] of Object.entries(plan?.writes ?? {})) {
          nextStats[field] = value;
          partChanged = true;
        }
        if (Object.keys(plan?.provenanceWrites ?? {}).length > 0) {
          nextStats.metricProvenance = {
            ...(isPlainObject(currentStats.metricProvenance) ? currentStats.metricProvenance : {}),
            ...plan.provenanceWrites,
          };
          partChanged = true;
        }
        if (percentReal(patch.statistics.sAccPercent) !== undefined
          && !plan?.writes?.sAccPercent) sAccBlockedUnverified += 1;
      } else {
      const incoming = patch.statistics;
      const provenance = sanitizeMetricProvenance(incoming.metricProvenance);

      // Preserve existing confirmed K/D/A — never overwrite/repeat prior K/D/A import.
      for (const kdaField of ['kills', 'deaths', 'assists']) {
        if (nonNegInt(currentStats[kdaField]) !== undefined) {
          kdaPreserved += 1;
        }
      }

      // Preserve explicitly provided confirmed primary components (never fabricated from percentages).
      for (const intField of ['damage', 'roundsPlayed', 'headshotKills', 'shotsFired', 'shotsHit']) {
        const val = nonNegInt(incoming[intField]);
        if (val !== undefined && nextStats[intField] !== val) {
          nextStats[intField] = val;
          partChanged = true;
        }
      }

      if (isPlainObject(incoming.kast)) {
        const num = nonNegInt(incoming.kast.numerator);
        const den = nonNegInt(incoming.kast.denominator);
        if (num !== undefined && den !== undefined && den > 0) {
          const nextKast = {
            numerator: num,
            denominator: den,
            ...(typeof incoming.kast.method === 'string' && incoming.kast.method.length > 0 ? { method: incoming.kast.method } : {}),
          };
          if (JSON.stringify(nextStats.kast) !== JSON.stringify(nextKast)) {
            nextStats.kast = nextKast;
            partChanged = true;
          }
        }
      }

      if (isPlainObject(incoming.accuracy)) {
        const num = nonNegInt(incoming.accuracy.numerator);
        const den = nonNegInt(incoming.accuracy.denominator);
        if (num !== undefined && den !== undefined && den > 0) {
          const nextAcc = {
            numerator: num,
            denominator: den,
            ...(typeof incoming.accuracy.method === 'string' && incoming.accuracy.method.length > 0 ? { method: incoming.accuracy.method } : {}),
          };
          if (JSON.stringify(nextStats.accuracy) !== JSON.stringify(nextAcc)) {
            nextStats.accuracy = nextAcc;
            partChanged = true;
          }
        }
      }

      // Direct source-reported values (do NOT fabricate damage/roundsPlayed/headshotKills/kast.numerator).
      const adr = nonNegReal(incoming.adr);
      if (adr !== undefined && nextStats.adr !== adr) {
        nextStats.adr = adr;
        partChanged = true;
      }

      const hsPercent = percentReal(incoming.hsPercent);
      if (hsPercent !== undefined && nextStats.hsPercent !== hsPercent) {
        nextStats.hsPercent = hsPercent;
        partChanged = true;
      }

      const kastPercent = percentReal(incoming.kastPercent);
      if (kastPercent !== undefined && nextStats.kastPercent !== kastPercent) {
        nextStats.kastPercent = kastPercent;
        partChanged = true;
      }

      if (isPlainObject(incoming.rating)) {
        const ratingVal = nonNegReal(incoming.rating.value);
        if (ratingVal !== undefined) {
          const ratingVersion = typeof incoming.rating.version === 'string' && incoming.rating.version.length > 0
            ? incoming.rating.version
            : null;
          const nextRating = {
            value: ratingVal,
            method: typeof incoming.rating.method === 'string' && incoming.rating.method.length > 0
              ? incoming.rating.method
              : 'source-reported',
            ...(ratingVersion !== null ? { version: ratingVersion } : {}),
          };
          if (JSON.stringify(nextStats.rating) !== JSON.stringify(nextRating)) {
            nextStats.rating = nextRating;
            partChanged = true;
          }
          if (ratingVersion !== null && nextStats.ratingVersion !== ratingVersion) {
            nextStats.ratingVersion = ratingVersion;
            partChanged = true;
          }
        }
      }

      // S.ACC: strictly fail closed when unverified/ambiguous/excluded; never equated to generic accuracy.
      if (incoming.sAccPercent !== undefined) {
        const sAcc = percentReal(incoming.sAccPercent);
        if (sAcc !== undefined && isSAccAllowed(provenance)) {
          if (nextStats.sAccPercent !== sAcc) {
            nextStats.sAccPercent = sAcc;
            partChanged = true;
          }
        } else {
          sAccBlockedUnverified += 1;
        }
      }

      if (provenance) {
        const mergedProv = {
          ...(isPlainObject(nextStats.metricProvenance) ? nextStats.metricProvenance : {}),
          ...provenance,
        };
        if (JSON.stringify(nextStats.metricProvenance) !== JSON.stringify(mergedProv)) {
          nextStats.metricProvenance = mergedProv;
          partChanged = true;
        }
      }
      }

      if (partChanged) {
        out.statistics = nextStats;
      }
    }

    if (partChanged) {
      changed = true;
      participantsEnriched += 1;
    }
    return out;
  });

  if (nextParticipants.some((p, i) => p !== existingRecord.participants?.[i])) {
    next.participants = nextParticipants;
  }

  // Deterministic revision hash independent of object key insertion order
  const canonicalFingerprint = sha256(JSON.stringify({
    score: next.score ?? null,
    outcome: next.outcome ?? null,
    opposingResults: next.opposingResults ?? false,
    historicalEligibility: next.historicalEligibility ?? null,
    mode: next.mode ?? null,
    platform: next.platform ?? null,
    matchFormat: next.matchFormat ?? null,
    roundsCount: next.roundsCount ?? null,
    durationSeconds: next.durationSeconds ?? null,
    participants: (next.participants ?? [])
      .filter(p => p?.identityStatus === 'confirmed' && p?.personId)
      .map(p => ({
        personId: p.personId,
        matchNickname: p.matchNickname ?? null,
        result: p.result ?? null,
        teamNumber: p.teamNumber ?? null,
        teamAssignment: p.teamAssignment ?? null,
        teamId: p.teamId ?? null,
        teamEvidenceRef: p.teamEvidenceRef ?? null,
        damage: p.statistics?.damage ?? null,
        roundsPlayed: p.statistics?.roundsPlayed ?? null,
        headshotKills: p.statistics?.headshotKills ?? null,
        shotsFired: p.statistics?.shotsFired ?? null,
        shotsHit: p.statistics?.shotsHit ?? null,
        kast: p.statistics?.kast ?? null,
        accuracy: p.statistics?.accuracy ?? null,
        adr: p.statistics?.adr ?? null,
        hsPercent: p.statistics?.hsPercent ?? null,
        kastPercent: p.statistics?.kastPercent ?? null,
        rating: p.statistics?.rating ?? null,
        sAccPercent: p.statistics?.sAccPercent ?? null,
        metricProvenance: p.statistics?.metricProvenance ?? null,
      }))
      .sort((a, b) => String(a.personId).localeCompare(String(b.personId))),
  }));
  const newRevision = `sha256:ext-v1:${canonicalFingerprint}`;
  if (changed && existingRecord.revision !== newRevision) {
    next.revision = newRevision;
  } else {
    changed = false;
  }

  return {
    changed,
    newRevision,
    nextRecord: next,
    stats: { participantsEnriched, sAccBlockedUnverified, kdaPreserved, ...(missingOnly ? { missingOnlyMetrics } : {}) },
  };
}

async function loadValidatedPayload(filePath, expectedSha256) {
  ensure(typeof filePath === 'string' && filePath.length > 0, 'MAD_ENRICHMENT_PAYLOAD_FILE missing');
  ensure(/^[a-f0-9]{64}$/i.test(expectedSha256 ?? ''), 'MAD_ENRICHMENT_PAYLOAD_SHA256 invalid');
  const resolved = resolve(filePath);
  const tempRoot = resolve(process.env.RUNNER_TEMP || tmpdir());
  const rel = relative(tempRoot, resolved);
  ensure(!rel.startsWith('..') && !isAbsolute(rel), 'payload path must be inside RUNNER_TEMP');
  const info = await stat(resolved);
  ensure(info.isFile() && (info.mode & 0o077) === 0, 'payload file permissions must be 0600');
  const bytes = await readFile(resolved);
  const actualSha = sha256(bytes);
  ensure(actualSha.toLowerCase() === expectedSha256.toLowerCase(), 'payload sha256 mismatch');
  const parsed = JSON.parse(bytes.toString('utf8'));
  ensure(isPlainObject(parsed) && Array.isArray(parsed.entries), 'payload must contain entries array');
  return { payloadSha256: actualSha, entries: parsed.entries, sourceId: typeof parsed.sourceId === 'string' ? parsed.sourceId : null };
}

async function main() {
  const mode = (process.env.MAD_ENRICHMENT_MODE || 'dry-run').trim().toLowerCase();
  ensure(mode === 'dry-run' || mode === 'apply', 'MAD_ENRICHMENT_MODE must be dry-run or apply');
  const enrichmentPolicy = resolveEnrichmentPolicy(process.env.MAD_ENRICHMENT_POLICY);

  const payload = await loadValidatedPayload(
    process.env.MAD_ENRICHMENT_PAYLOAD_FILE,
    process.env.MAD_ENRICHMENT_PAYLOAD_SHA256,
  );

  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const targetName = process.env.MAD_TARGET_D1_NAME || DEFAULT_TARGET_NAME;
  const targetId = process.env.MAD_TARGET_D1_ID || DEFAULT_TARGET_ID;
  ensure(targetName === DEFAULT_TARGET_NAME && targetId === DEFAULT_TARGET_ID, 'only isolated D1 target is allowed');
  ensure(typeof token === 'string' && token.length > 0 && /^[a-f0-9]{32}$/i.test(accountId ?? ''), 'cloudflare env missing');

  const targetRes = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database?name=${targetName}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  ensure(targetRes.ok, 'cloudflare target verification failed');
  const targetBody = await targetRes.json();
  const targets = Array.isArray(targetBody?.result) ? targetBody.result.filter(r => r?.name === targetName) : [];
  ensure(targetBody?.success === true && targets.length === 1 && targets[0]?.uuid === targetId, 'cloudflare target mismatch');

  const directory = await mkdtemp(join(tmpdir(), 'mad-ext-enrichment-'));
  let platform;
  try {
    await writeFile(join(directory, 'operator-stub.mjs'), 'export default { fetch: () => new Response("disabled", { status: 404 }) };\n', { mode: 0o600 });
    await writeFile(join(directory, 'wrangler.toml'),
      `name = "mad-ext-enrichment-local"\nmain = "operator-stub.mjs"\ncompatibility_date = "2026-12-01"\naccount_id = "${accountId}"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${targetName}"\ndatabase_id = "${targetId}"\nremote = true\n`,
      { mode: 0o600 });
    const require = createRequire(new URL('../package.json', import.meta.url));
    const wrangler = require('wrangler');
    platform = await wrangler.getPlatformProxy({ configPath: join(directory, 'wrangler.toml'), remoteBindings: true, envFiles: [] });
    const db = platform?.env?.DB;
    ensure(db && typeof db.prepare === 'function' && typeof db.batch === 'function', 'd1 binding unavailable');

    // Recovery gate check (fail closed)
    const gateRow = await db.prepare("SELECT state FROM community_recovery_gate WHERE gate_id = 'primary'").first();
    ensure(gateRow?.state === 'open', 'recovery gate closed');

    // Build source_association lookup: (source_id, source_record_id) -> match_id
    const assocRes = await db.prepare('SELECT source_id, source_record_id, match_id FROM match_source_associations').all();
    const matchBySourceKey = new Map();
    for (const r of assocRes?.results ?? []) {
      matchBySourceKey.set(`${r.source_id}\u0000${r.source_record_id}`, r.match_id);
    }

    if (mode === 'apply') {
      const applyMatchIds = new Set();
      for (const entry of payload.entries) {
        const sourceId = typeof entry?.sourceId === 'string' ? entry.sourceId : payload.sourceId;
        const sourceRecordId = typeof entry?.sourceRecordId === 'string' ? entry.sourceRecordId : null;
        const matchId = sourceId && sourceRecordId
          ? matchBySourceKey.get(`${sourceId}\u0000${sourceRecordId}`)
          : null;
        if (!matchId) continue;
        ensure(!applyMatchIds.has(matchId), 'duplicate canonical match in apply payload is not allowed');
        applyMatchIds.add(matchId);
      }
    }

    // Read-only lookup of confirmed Steam links for entries without offline personId crosswalk
    const linkRes = await db.prepare(
      "SELECT subject, person_ref FROM community_external_account_links WHERE provider = 'steam' AND status = 'confirmed'",
    ).all();
    const personRefBySteamId = new Map();
    const steamConflicts = new Set();
    for (const r of linkRes?.results ?? []) {
      if (!r?.subject || !r?.person_ref) continue;
      if (steamConflicts.has(r.subject)) continue;
      const prev = personRefBySteamId.get(r.subject);
      if (prev && prev !== r.person_ref) {
        personRefBySteamId.delete(r.subject);
        steamConflicts.add(r.subject);
        continue;
      }
      personRefBySteamId.set(r.subject, r.person_ref);
    }

    const summary = {
      mode,
      enrichmentPolicy,
      ...(enrichmentPolicy === 'missing-only' ? {
        missingOnlyMetricsScope: 'distinct canonical match IDs and confirmed participant rows encountered in this payload; not global D1 coverage',
      } : {}),
      payloadSha256: payload.payloadSha256,
      entriesTotal: payload.entries.length,
      matchedByAssociation: 0,
      skippedNoAssociation: 0,
      skippedMissingCanonical: 0,
      alreadyUpToDate: 0,
      wouldUpdateMatches: 0,
      updatedMatches: 0,
      participantsEnriched: 0,
      kdaPreserved: 0,
      sAccBlockedUnverified: 0,
      writes: 0,
      ...(enrichmentPolicy === 'missing-only' ? { missingOnlyMetrics: emptyMissingOnlyMetrics() } : {}),
    };

    const BATCH_PAIRS = 20;
    let pendingStatements = [];
    let pendingCount = 0;
    const summarizedMatchIds = new Set();
    const summarizedUnmatchedSourceKeys = new Set();

    const countUnmatchedCandidateMetrics = entry => {
      if (enrichmentPolicy !== 'missing-only') return;
      for (const participant of (Array.isArray(entry?.participants) ? entry.participants : [])) {
        const provenance = sanitizeMetricProvenance(participant?.statistics?.metricProvenance) ?? {};
        for (const metric of MISSING_ONLY_METRICS) {
          if (metricCandidate(participant?.statistics, metric) !== undefined
            || metricValueFromProvenance(provenance[metric.provenanceKey], metric) !== undefined) {
            summary.missingOnlyMetrics[metric.key].unmatched += 1;
          }
        }
      }
    };

    const flush = async () => {
      if (!pendingStatements.length) return;
      const results = await db.batch(pendingStatements);
      for (let i = 2; i < results.length; i += 4) {
        // Trigger match_read_state_update makes meta.changes >= 1 (often 2).
        if (Number(results[i]?.meta?.changes ?? 0) >= 1) {
          summary.updatedMatches += 1;
          summary.writes += 1;
        }
      }
      pendingStatements = [];
      pendingCount = 0;
    };

    for (const entry of payload.entries) {
      const sourceId = typeof entry?.sourceId === 'string' ? entry.sourceId : payload.sourceId;
      const sourceRecordId = typeof entry?.sourceRecordId === 'string' ? entry.sourceRecordId : null;
      const matchId = sourceId && sourceRecordId
        ? matchBySourceKey.get(`${sourceId}\u0000${sourceRecordId}`)
        : null;
      if (!matchId) {
        summary.skippedNoAssociation += 1;
        const sourceKey = sourceId && sourceRecordId ? `${sourceId}\u0000${sourceRecordId}` : null;
        if (!sourceKey || !summarizedUnmatchedSourceKeys.has(sourceKey)) {
          countUnmatchedCandidateMetrics(entry);
          if (sourceKey) summarizedUnmatchedSourceKeys.add(sourceKey);
        }
        continue;
      }
      summary.matchedByAssociation += 1;

      const row = await db.prepare('SELECT match_id, revision, record_json FROM match_canonical_records WHERE match_id = ?')
        .bind(matchId).first();
      if (!row?.record_json) {
        summary.skippedMissingCanonical += 1;
        if (!summarizedUnmatchedSourceKeys.has(matchId)) {
          countUnmatchedCandidateMetrics(entry);
          summarizedUnmatchedSourceKeys.add(matchId);
        }
        continue;
      }
      const existing = JSON.parse(row.record_json);
      const merged = mergeExtendedMatchEnrichment(existing, entry, {
        personRefBySteamId,
        ...(enrichmentPolicy === 'missing-only' ? { missingOnly: true } : {}),
      });
      summary.kdaPreserved += merged.stats.kdaPreserved;
      summary.sAccBlockedUnverified += merged.stats.sAccBlockedUnverified;
      if (enrichmentPolicy === 'missing-only' && !summarizedMatchIds.has(matchId)) {
        for (const [metric, counts] of Object.entries(merged.stats.missingOnlyMetrics ?? {})) {
          for (const [field, value] of Object.entries(counts)) summary.missingOnlyMetrics[metric][field] += value;
        }
        summarizedMatchIds.add(matchId);
      }

      if (!merged.changed) {
        summary.alreadyUpToDate += 1;
        continue;
      }
      summary.wouldUpdateMatches += 1;
      summary.participantsEnriched += merged.stats.participantsEnriched;

      if (mode !== 'apply') continue;

      const evidenceRef = typeof entry.evidenceRef === 'string' && entry.evidenceRef.length > 0
        ? entry.evidenceRef
        : `ext-v1:${payload.payloadSha256.slice(0, 12)}:${sourceRecordId}`;
      const nextJson = JSON.stringify(merged.nextRecord);
      const confirmedPeople = (merged.nextRecord.participants ?? [])
        .filter(p => p?.identityStatus === 'confirmed' && typeof p?.personId === 'string')
        .map(p => p.personId);
      const placeholders = confirmedPeople.length ? confirmedPeople.map(() => '?').join(', ') : null;

      pendingStatements.push(
        placeholders
          ? db.prepare(`
              INSERT INTO match_import_receipts(
                receipt_key, source_key, receipt_id, source_id, source_record_id, source_record_version,
                reliable_version, payload_digest, processing_key, disposition, result_json, source_position
              )
              SELECT '__processing_restriction_guard__', '__processing_restriction_guard__',
                '__processing_restriction_guard__', '__processing_restriction_guard__',
                '__processing_restriction_guard__', NULL, 0, '__processing_restriction_guard__',
                '__processing_restriction_guard__', 'processing-restricted', '{}', NULL
              WHERE EXISTS (
                SELECT 1 FROM community_processing_restrictions
                WHERE status = 'active' AND scope = 'all_non_essential'
                  AND subject_ref IN (${placeholders})
              )
            `).bind(...confirmedPeople)
          : db.prepare('SELECT 1'),
        db.prepare(`
          INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref)
          VALUES (?, ?, ?, ?, ?)
        `).bind(matchId, merged.newRevision, row.revision, nextJson, evidenceRef),
        db.prepare(`
          UPDATE match_canonical_records
             SET revision = ?, record_json = ?
           WHERE match_id = ? AND revision = ?
        `).bind(merged.newRevision, nextJson, matchId, row.revision),
        db.prepare(`
          INSERT INTO match_outbox(task_key, match_id, revision, payload_json, state)
          SELECT ?, ?, ?, ?, 'pending'
           WHERE EXISTS (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)
          ON CONFLICT(task_key) DO NOTHING
        `).bind(
          `statistics-rebuild:${matchId}:${merged.newRevision}`,
          matchId,
          merged.newRevision,
          JSON.stringify({ matchId, revision: merged.newRevision }),
          matchId,
          merged.newRevision,
        ),
      );
      pendingCount += 1;
      if (pendingCount >= BATCH_PAIRS) await flush();
    }
    if (mode === 'apply') await flush();

    process.stdout.write(`${JSON.stringify({ status: 'complete', ...summary }, null, 2)}\n`);
  } finally {
    try { await platform?.dispose(); } finally { await rm(directory, { recursive: true, force: true }); }
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().catch(error => {
    process.stderr.write(`extended_enrichment_failed=${error instanceof Error ? error.message.slice(0, 140) : 'unknown'}\n`);
    process.exitCode = 1;
  });
}
