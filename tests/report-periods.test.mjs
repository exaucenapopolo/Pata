import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPreviousReportRange, getMondayWeekStart } from '../src/lib/finance/reportPeriods.mjs';

test('un mois compare uniquement avec le mois civil précédent', () => {
  assert.deepEqual(buildPreviousReportRange('2026-12-01', '2026-12-31', 'month'), { start: '2026-11-01', end: '2026-11-30' });
});

test('une semaine compare avec les sept jours précédents', () => {
  assert.deepEqual(buildPreviousReportRange('2026-11-30', '2026-12-06', 'week'), { start: '2026-11-23', end: '2026-11-29' });
});

test('une journée compare avec la veille', () => {
  assert.deepEqual(buildPreviousReportRange('2026-12-03', '2026-12-03', 'day'), { start: '2026-12-02', end: '2026-12-02' });
});

test('une période personnalisée conserve sa durée', () => {
  assert.deepEqual(buildPreviousReportRange('2026-10-05', '2026-10-19', 'custom'), { start: '2026-09-20', end: '2026-10-04' });
});

test('le bilan hebdomadaire utilise le lundi de la semaine choisie', () => {
  assert.equal(getMondayWeekStart('2026-12-03'), '2026-11-30');
});
test('une enveloppe mensuelle ne calcule le reste que pour le mois entier', async () => {
  const { isReportMonthFullyCovered } = await import('../src/lib/finance/reportPeriods.mjs');
  assert.equal(isReportMonthFullyCovered('2026-12-01', '2026-12-31', '2026-12'), true);
  assert.equal(isReportMonthFullyCovered('2026-11-30', '2026-12-06', '2026-12'), false);
  assert.equal(isReportMonthFullyCovered('2026-12-10', '2026-12-31', '2026-12'), false);
});
