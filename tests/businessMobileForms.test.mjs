import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const businessPage = fs.readFileSync('src/app/(app)/businesses/[businessId]/page.jsx', 'utf8');
const teamPage = fs.readFileSync('src/app/(app)/businesses/[businessId]/team/page.jsx', 'utf8');
const styles = fs.readFileSync('src/app/globals.css', 'utf8');
const modalCount = (source) => source.split('<Modal open={Boolean(').length - 1;

test('les espaces entreprise conservent une largeur fluide et évitent les débordements des champs', () => {
  assert.match(businessPage, /business-workspace mx-auto w-full min-w-0 max-w-6xl/);
  assert.match(teamPage, /business-workspace mx-auto w-full min-w-0 max-w-4xl/);
  assert.match(styles, /\.business-workspace form input:not\(\[type='checkbox'\]\):not\(\[type='radio'\]\)/);
  assert.match(styles, /max-width: 100%;\s*min-width: 0;/);
});

test('les formulaires entreprise passent en une colonne sur les petits écrans', () => {
  assert.match(styles, /@media \(max-width: 479px\)[\s\S]*?\.business-workspace form \.grid-cols-2,[\s\S]*?grid-template-columns: minmax\(0, 1fr\) !important/);
  assert.match(styles, /\.business-workspace form \.grid-cols-3/);
});

test('les formulaires professionnels utilisent le Modal partagé dans Entreprise et Équipe', () => {
  assert.ok(businessPage.includes("import { Modal } from '@/components/ui/Modal';"));
  assert.ok(teamPage.includes("import {Modal} from '@/components/ui/Modal';"));
  assert.equal(modalCount(businessPage), 8);
  assert.equal(modalCount(teamPage), 2);
  assert.ok(styles.includes('.business-modal-body'));
  assert.ok(styles.includes('.business-modal-form > :last-child'));
  assert.match(styles, /position: sticky;/);
});

test('les fenêtres professionnelles restent scrollables dans les zones sûres d’Android', () => {
  assert.match(styles, /\.business-modal-body\s*\{[\s\S]*?max-height: calc\(100dvh - env\(safe-area-inset-top\) - env\(safe-area-inset-bottom\)\)/);
  assert.match(styles, /overscroll-behavior: contain;/);
  assert.ok(businessPage.includes('<Modal open={Boolean(showTransactionForm)}'));
  assert.ok(teamPage.includes('<Modal open={Boolean(inviteOpen)}'));
});
