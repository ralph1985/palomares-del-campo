import { describe, expect, it } from 'vitest';
import { format } from 'prettier';
import { editorialSnapshot, prepareEditorialDraft } from '../../scripts/email-editor/editorial.ts';
import { reviewedServiceDetails } from '../../scripts/email-editor/editorial-service-details.ts';
import { editorialSources } from '../fixtures/editorial-workspace.ts';

const services = `export const services = [${reviewedServiceDetails.map((entry) => `{id:${JSON.stringify(entry.id)},name:'Bar',summary:'Resumen.',status:'activo',source:{label:'Directorio',url:${JSON.stringify(entry.url)}}}`).join(',')},{id:'otro',name:'Otro',summary:'Sin verificar.',status:'documentado-provisional',source:{label:'Directorio',url:'https://example.test/otro'}}];`;
const sources = { ...editorialSources, 'src/data/services.ts': services };
const decision = (ids: string[] = reviewedServiceDetails.map((entry) => entry.id)) => ({
  action: 'ready',
  message: 'Mostrar detalles de las fuentes revisadas.',
  changes: ids.map((id) => ({
    fieldId: `service.${id}.sourceDetails`,
    expectedValue: 'not-shown',
    newValue: 'shown',
  })),
});
describe('operator-reviewed service details operation', () => {
  it('adds only reviewed data for the selected bars, preserving sources, statuses and other services', () => {
    const draft = prepareEditorialDraft(editorialSnapshot(sources), sources, decision());
    expect(draft.changedFiles).toEqual([
      'src/data/services.ts',
      'src/components/services/ServiceCard.astro',
      'tests/unit/services.test.ts',
      'tests/e2e/services-directory.spec.ts',
    ]);
    expect(draft.sources['src/data/services.ts']).toContain('C. Santo Cristo de la Paz, 9');
    expect(draft.sources['src/data/services.ts']).toContain('C. los Ladrillos, 1');
    expect(draft.sources['src/data/services.ts'].match(/hours:/g)).toHaveLength(1);
    expect(draft.sources['src/data/services.ts']).not.toContain('phone:');
    for (const entry of reviewedServiceDetails)
      expect(draft.sources['src/data/services.ts']).toContain(entry.url);
    expect(draft.sources['src/data/services.ts']).toContain(
      "{id:'otro',name:'Otro',summary:'Sin verificar.',status:'documentado-provisional',source:{label:'Directorio',url:'https://example.test/otro'}}",
    );
    expect(draft.sources['src/components/services/ServiceCard.astro']).toContain(
      "!['bar-los-arcos', 'pub-colins'].includes(service.id)",
    );
    expect(
      editorialSnapshot(draft.sources)
        .fields.filter((f) => f.kind === 'service-details')
        .every((f) => f.value === 'shown'),
    ).toBe(true);
  });
  it('retains the same meaning after the worktree formatter and can enable the second bar later', async () => {
    const first = prepareEditorialDraft(
      editorialSnapshot(sources),
      sources,
      decision(['bar-los-arcos']),
    );
    const formatted = {
      ...first.sources,
      'tests/e2e/services-directory.spec.ts': await format(
        first.sources['tests/e2e/services-directory.spec.ts'],
        { parser: 'typescript', singleQuote: true, printWidth: 100, trailingComma: 'all' },
      ),
      'tests/unit/services.test.ts': await format(first.sources['tests/unit/services.test.ts'], {
        parser: 'typescript',
        singleQuote: true,
        printWidth: 100,
        trailingComma: 'all',
      }),
      'src/data/services.ts': await format(first.sources['src/data/services.ts'], {
        parser: 'typescript',
        singleQuote: true,
        printWidth: 100,
      }),
      'src/components/services/ServiceCard.astro': await format(
        first.sources['src/components/services/ServiceCard.astro'],
        {
          parser: 'astro',
          singleQuote: true,
          printWidth: 100,
          plugins: [
            new URL('../../node_modules/prettier-plugin-astro/dist/index.js', import.meta.url).href,
          ],
        },
      ),
    };
    expect(
      editorialSnapshot(formatted).fields.find(
        (f) => f.id === 'service.bar-los-arcos.sourceDetails',
      )?.value,
    ).toBe('shown');
    const second = prepareEditorialDraft(
      editorialSnapshot(formatted),
      formatted,
      decision(['pub-colins']),
    );
    expect(
      editorialSnapshot(second.sources)
        .fields.filter((f) => f.kind === 'service-details')
        .every((f) => f.value === 'shown'),
    ).toBe(true);
  });
  it('refuses to rewrite assertions that have been weakened or edited manually', () => {
    const first = prepareEditorialDraft(
      editorialSnapshot(sources),
      sources,
      decision(['bar-los-arcos']),
    );
    const altered = {
      ...first.sources,
      'tests/unit/services.test.ts': first.sources['tests/unit/services.test.ts'].replace(
        'expect(service.phone).toBeUndefined();',
        'expect(true).toBe(true);',
      ),
    };
    expect(() =>
      prepareEditorialDraft(editorialSnapshot(altered), altered, decision(['pub-colins'])),
    ).toThrow('manually');
  });
  it.each(['source', 'status', 'component', 'manual-address', 'value', 'unreviewed'] as const)(
    'rejects mismatched %s without changing current sources',
    (kind) => {
      const current = { ...sources };
      const plan = decision(['bar-los-arcos']);
      if (kind === 'source')
        current['src/data/services.ts'] = services.replace(
          reviewedServiceDetails[0].url,
          'https://other.example/',
        );
      if (kind === 'status')
        current['src/data/services.ts'] = services.replace(
          "status:'activo'",
          "status:'documentado-provisional'",
        );
      if (kind === 'component')
        current['src/components/services/ServiceCard.astro'] = current[
          'src/components/services/ServiceCard.astro'
        ].replace('Estado de revisión', 'Texto manual');
      if (kind === 'manual-address')
        current['src/data/services.ts'] = services.replace(
          'id:"bar-los-arcos"',
          'address:\'Otra dirección\',id:"bar-los-arcos"',
        );
      if (kind === 'value') {
        const change = plan.changes[0];
        if (change) change.newValue = '<script>';
      }
      if (kind === 'unreviewed') {
        const change = plan.changes[0];
        if (change) change.fieldId = 'service.otro.sourceDetails';
      }
      expect(() => prepareEditorialDraft(editorialSnapshot(current), current, plan)).toThrow();
      expect(sources['src/data/services.ts']).toBe(services);
    },
  );
});
