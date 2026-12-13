import { describe, expect, it } from 'vitest';
import { serviceReferenceContext } from '../../scripts/email-editor/editorial-context.ts';
import { editorialPrompt } from '../../scripts/email-editor/editorial-planner.ts';
import { editorialSnapshot, prepareEditorialDraft } from '../../scripts/email-editor/editorial.ts';
import { editorialSources } from '../fixtures/editorial-workspace.ts';

describe('read-only public service references', () => {
  const sources = {
    ...editorialSources,
    'src/data/services.ts':
      "export const services = [{id:'bar-test',name:'Bar',summary:'Resumen.',status:'activo',source:{label:'Directorio',url:'https://example.test/bar'}}];",
  };
  it('includes existing sources and status in the prompt without granting write permissions', () => {
    const snapshot = editorialSnapshot(sources);
    const prompt = editorialPrompt(snapshot, ['Las fuentes son las enlazadas.']);
    expect(prompt).toContain('https://example.test/bar');
    expect(prompt).toContain('"status":"activo"');
    expect(prompt).toContain('no vuelvas a pedírselos');
    expect(prompt).toContain('action=blocked');
    expect(snapshot.fields.some((f) => /source|status/.test(f.id))).toBe(false);
    expect(() =>
      prepareEditorialDraft(snapshot, sources, {
        action: 'ready',
        message: 'Cambio',
        changes: [
          { fieldId: 'service.bar-test.status', expectedValue: 'activo', newValue: 'cerrado' },
        ],
      }),
    ).toThrow();
  });
  it('represents omitted metadata explicitly without inventing a source or activity status', () => {
    expect(serviceReferenceContext(editorialSources['src/data/services.ts'])).toEqual([
      { id: 'bar-test', status: null, source: null },
    ]);
  });
  it.each([
    "source:fetch('https://example.test')",
    "source:{label:'Fuente',url:'javascript:alert(1)'}",
    "source:{label:'Fuente'}",
    'status:computeStatus()',
  ])('rejects malformed or executable metadata: %s', (extra) => {
    expect(() =>
      serviceReferenceContext(`export const services=[{id:'bar-test',${extra}}];`),
    ).toThrow();
  });
});
