import type { EditorialDecision, EditorialSources } from '../../scripts/email-editor/editorial.ts';

export const editorialSources: EditorialSources = {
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
