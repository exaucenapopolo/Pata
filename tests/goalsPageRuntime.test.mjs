import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/(app)/goals/page.jsx', import.meta.url), 'utf8');

test('la fiche d’objectif importe et utilise le hook useEffect', () => {
  assert.ok(source.includes("import { useEffect, useState, useMemo } from 'react';"));
  assert.ok(source.includes('function GoalDetail('));
  assert.ok(source.includes('useEffect(() =>'));
  assert.ok(source.includes('<GoalDetail goal={selected}'));
});
