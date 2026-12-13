import type { EditorialDecision, EditorialSources } from '../../scripts/email-editor/editorial.ts';
import { readFileSync } from 'node:fs';
// Fixed pre-edit sources: published client changes must not rewrite this migration fixture.
export const serviceCardSource = readFileSync(
  new URL('./editorial-service-card.txt', import.meta.url),
  'utf8',
);
export const serviceTestSource = readFileSync(
  new URL('./editorial-services-unit.txt', import.meta.url),
  'utf8',
);
export const serviceBrowserTestSource = readFileSync(
  new URL('./editorial-services-browser.txt', import.meta.url),
  'utf8',
);

export const editorialSources: EditorialSources = {
  'src/components/services/ServiceCard.astro': serviceCardSource,
  'tests/unit/services.test.ts': serviceTestSource,
  'tests/e2e/services-directory.spec.ts': serviceBrowserTestSource,
  'src/layouts/BaseLayout.astro': '<html lang="es">\n    <MunicipalReviewNotice />\n</html>\n',
  'src/data/home.ts':
    "export const homeEditorialEntries = [{title: 'Pasear', description: 'Un paseo.', href: '/paisaje/'}];\n",
  'src/data/services.ts':
    "export const services = [{id: 'bar-test', name: 'Bar', summary: 'Estado sin verificar.'}];\n",
  'src/data/site-footer.ts':
    "export const municipalContact = {name: 'Municipio', phone: '123 456 789', phoneHref: '123456789'};\n",
};
export const editorialDecision: EditorialDecision = {
  action: 'ready',
  message: 'Propuesta de título.',
  changes: [{ fieldId: 'home.0.title', expectedValue: 'Pasear', newValue: 'Caminar' }],
};
