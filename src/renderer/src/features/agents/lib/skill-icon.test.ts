import { ChartColumn, FileText, GraduationCap, Presentation, Sheet } from 'lucide-react';
import { expect, it } from 'vitest';
import { skillIcon } from './skill-icon';

it.each([
  ['Create a chart', ChartColumn],
  ['Create slides', Presentation],
  ['Create a spreadsheet', Sheet],
  ['Create a document', FileText],
  // A word inside another one says nothing.
  ['Keep it stable', GraduationCap],
  ['Something else', GraduationCap],
])('%s has the icon of what it makes', (title, icon) => {
  expect(skillIcon({ title })).toBe(icon);
});
