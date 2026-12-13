import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  editorialSnapshot,
  parseEditorialDecision,
  prepareEditorialDraft,
  type EditorialSources,
} from '../../scripts/email-editor/editorial.ts';
import {
  editorialCodexArguments,
  editorialCodexEnvironment,
  editorialPrompt,
  executeEditorialPlanner,
  planEditorialChange,
} from '../../scripts/email-editor/editorial-planner.ts';
import { readEditorialModelConfiguration } from '../../scripts/email-editor/editorial-model.ts';
import {
  serviceCardSource,
  serviceTestSource,
  serviceBrowserTestSource,
} from '../fixtures/editorial-workspace.ts';

const sources: EditorialSources = {
  'src/components/services/ServiceCard.astro': serviceCardSource,
  'tests/unit/services.test.ts': serviceTestSource,
  'tests/e2e/services-directory.spec.ts': serviceBrowserTestSource,
  'src/layouts/BaseLayout.astro': '<html lang="es">\n    <MunicipalReviewNotice />\n</html>\n',
  'src/data/home.ts': `export const homeEditorialEntries = [{title: 'Pasear', eyebrow: 'Paisaje', description: 'Un paseo.', linkLabel: 'Ver paisaje', href: '/paisaje/', accent: 'landscape'}, {title: 'Jugar', href: '/juego/'}];`,
  'src/data/services.ts': `export const services = [{id: 'bar-test', name: 'Bar', summary: 'Estado sin verificar.', status: 'documentado-provisional', source: {url: 'https://example.test/'}}];`,
  'src/data/site-footer.ts': `export const municipalContact = {name: 'Municipio', phone: '123 456 789', phoneHref: '123456789', email: 'info@example.test', address: 'Plaza', locality: 'Pueblo', contractingEmail: 'contratos@example.test', judicialDistrict: 'Distrito'};`,
};
const ready = (fieldId = 'home.0.title', expectedValue = 'Pasear', newValue = 'Caminar') => ({
  action: 'ready',
  message: 'Propuesta de título.',
  changes: [{ fieldId, expectedValue, newValue }],
});

describe('constrained editorial drafts', () => {
  it('hides the global review notice only on the home route through a fixed operation', () => {
    const draft = prepareEditorialDraft(
      editorialSnapshot(sources),
      sources,
      ready('home.reviewNotice', 'visible', 'hidden'),
    );
    expect(draft.changedFiles).toEqual(['src/layouts/BaseLayout.astro']);
    expect(draft.sources['src/layouts/BaseLayout.astro']).toBe(
      sources['src/layouts/BaseLayout.astro'].replace(
        '<MunicipalReviewNotice />',
        "{Astro.url.pathname !== '/' && <MunicipalReviewNotice />}",
      ),
    );
    expect(
      editorialSnapshot(draft.sources).fields.find((field) => field.id === 'home.reviewNotice')
        ?.value,
    ).toBe('hidden');
    expect(() =>
      prepareEditorialDraft(
        editorialSnapshot(sources),
        sources,
        ready('home.reviewNotice', 'visible', '<script>'),
      ),
    ).toThrow();
    expect(() =>
      editorialSnapshot({
        ...sources,
        'src/layouts/BaseLayout.astro': '<MunicipalReviewNotice /><MunicipalReviewNotice />',
      }),
    ).toThrow('structure');
  });
  it('prepares only registered literals, keeping code and unrelated fields intact', () => {
    const snapshot = editorialSnapshot(sources);
    const draft = prepareEditorialDraft(snapshot, sources, ready());
    expect(draft.changedFiles).toEqual(['src/data/home.ts']);
    expect(draft.sources['src/data/home.ts']).toBe(
      sources['src/data/home.ts'].replace("'Pasear'", '"Caminar"'),
    );
    expect(sources['src/data/home.ts']).toContain("'Pasear'");
    expect(
      snapshot.fields.some((field) =>
        /status|source|accent|phoneHref|judicialDistrict/.test(field.id),
      ),
    ).toBe(false);
  });
  it('escapes quotes and code-shaped plain text as a string, without evaluating it', () => {
    const value = `Ruta "; process.exit(); //`;
    const draft = prepareEditorialDraft(
      editorialSnapshot(sources),
      sources,
      ready('home.0.title', 'Pasear', value),
    );
    expect(
      editorialSnapshot(draft.sources).fields.find((field) => field.id === 'home.0.title')?.value,
    ).toBe(value);
  });
  it('updates phone display and dial target atomically in memory', () => {
    const draft = prepareEditorialDraft(
      editorialSnapshot(sources),
      sources,
      ready('contact.phone', '123 456 789', '+34 987 654 321'),
    );
    expect(draft.sources['src/data/site-footer.ts']).toContain('phone: "+34 987 654 321"');
    expect(draft.sources['src/data/site-footer.ts']).toContain('phoneHref: "+34987654321"');
  });
  it('allows existing internal destinations and valid contact email', () => {
    const input = ready('home.0.href', '/paisaje/', '/juego/');
    input.changes.push({
      fieldId: 'contact.email',
      expectedValue: 'info@example.test',
      newValue: 'ayuntamiento@example.test',
    });
    expect(
      prepareEditorialDraft(editorialSnapshot(sources), sources, input).changedFiles,
    ).toHaveLength(2);
  });
  it.each([
    ['../../.env', 'Pasear', 'Nuevo'],
    ['service.bar-test.status', 'documentado-provisional', 'activo'],
    ['home.0.title', 'Otro', 'Nuevo'],
    ['home.0.title', 'Pasear', 'Pasear'],
    ['home.0.title', 'Pasear', '<script>alert(1)</script>'],
    ['home.0.title', 'Pasear', 'Texto\nComando'],
    ['home.0.title', 'Pasear', ' Texto '],
    ['home.0.title', 'Pasear', 'a'.repeat(1201)],
    ['home.0.title', 'Pasear', 'a\u202eb'],
    ['home.0.href', '/paisaje/', 'javascript:alert(1)'],
    ['home.0.href', '/paisaje/', '//evil.test'],
    ['home.0.href', '/paisaje/', '/inexistente/'],
    ['contact.email', 'info@example.test', 'no-email'],
    ['contact.phone', '123 456 789', 'llámame'],
    ['contact.phone', '123 456 789', '-------'],
    ['contact.email', 'info@example.test', 'a?body=texto@example.test'],
  ])('rejects invalid/unregistered replacement %s -> %s -> %s', (id, before, after) => {
    expect(() =>
      prepareEditorialDraft(editorialSnapshot(sources), sources, ready(id, before, after)),
    ).toThrow();
  });
  it('rejects concurrent edits anywhere in a source', () => {
    const snapshot = editorialSnapshot(sources);
    expect(() =>
      prepareEditorialDraft(
        snapshot,
        { ...sources, 'src/data/services.ts': sources['src/data/services.ts'] + '\n// concurrent' },
        ready(),
      ),
    ).toThrow('Stale');
  });
  it.each([
    null,
    { ...ready(), path: '/tmp/x' },
    { ...ready(), action: 'execute' },
    { ...ready(), message: '' },
    { ...ready(), message: 'a'.repeat(2001) },
    { ...ready(), changes: [] },
    { ...ready(), changes: [...ready().changes, ...ready().changes] },
    { ...ready(), changes: [{ ...ready().changes[0], command: 'bad' }] },
    { ...ready(), action: 'clarify' },
    {
      ...ready(),
      changes: Array.from({ length: 13 }, (_, index) => ({
        fieldId: `field.${index}`,
        expectedValue: 'old',
        newValue: 'new',
      })),
    },
  ])('validates untrusted planner decisions', (input) => {
    expect(() => parseEditorialDecision(input)).toThrow();
  });
  it.each(['clarify', 'blocked'])('retains %s without applying anything', (action) => {
    const decision = { action, message: 'Necesito más información.', changes: [] };
    expect(parseEditorialDecision(decision).action).toBe(action);
    expect(() => prepareEditorialDraft(editorialSnapshot(sources), sources, decision)).toThrow(
      'No editable',
    );
  });
  it.each([
    ['src/data/home.ts', 'export const homeEditorialEntries = [broken;'],
    ['src/data/home.ts', 'export const homeEditorialEntries = [{...other}];'],
    ['src/data/home.ts', 'export const homeEditorialEntries = [{title: "A", title: "B"}];'],
    ['src/data/home.ts', 'export const homeEditorialEntries = [{[dynamic]: "A"}];'],
    ['src/data/home.ts', 'export const homeEditorialEntries = [{title: computed()}];'],
    ['src/data/home.ts', 'export const homeEditorialEntries = computed();'],
    ['src/data/home.ts', 'export const homeEditorialEntries = [computed()];'],
    ['src/data/home.ts', 'const homeEditorialEntries = [];'],
    ['src/data/services.ts', 'export const services = [{name: "A"}];'],
    ['src/data/site-footer.ts', 'export const municipalContact = computed();'],
  ])('fails closed on unsupported source structure %s', (file, content) => {
    expect(() => editorialSnapshot({ ...sources, [file]: content })).toThrow();
  });
  it('rejects a phone update without a registered dial target', () => {
    const bad = {
      ...sources,
      'src/data/site-footer.ts': sources['src/data/site-footer.ts'].replace(
        "phoneHref: '123456789',",
        '',
      ),
    };
    expect(() =>
      prepareEditorialDraft(
        editorialSnapshot(bad),
        bad,
        ready('contact.phone', '123 456 789', '987654321'),
      ),
    ).toThrow('Missing phone');
  });
});

describe('editorial Codex boundary', () => {
  it('defaults to Luna medium and validates explicit model settings', () => {
    expect(readEditorialModelConfiguration({})).toEqual({ model: 'gpt-6-luna', effort: 'medium' });
    expect(
      readEditorialModelConfiguration({
        WEB_EDIT_CODEX_MODEL: ' ',
        WEB_EDIT_CODEX_REASONING_EFFORT: '',
      }),
    ).toEqual({ model: 'gpt-6-luna', effort: 'medium' });
    expect(
      readEditorialModelConfiguration({
        WEB_EDIT_CODEX_MODEL: 'fixture-model',
        WEB_EDIT_CODEX_REASONING_EFFORT: 'low',
      }),
    ).toEqual({ model: 'fixture-model', effort: 'low' });
  });
  it.each([
    { WEB_EDIT_CODEX_MODEL: 'model --flags' },
    { WEB_EDIT_CODEX_MODEL: '"injection"' },
    { WEB_EDIT_CODEX_MODEL: 'a'.repeat(101) },
    { WEB_EDIT_CODEX_REASONING_EFFORT: 'unknown' },
    { WEB_EDIT_CODEX_REASONING_EFFORT: 'ultra' },
  ])('refuses invalid model configuration before launching Codex', async (environment) => {
    let called = false;
    await expect(
      planEditorialChange(editorialSnapshot(sources), ['Cambia el título.'], {
        environment,
        transport: async () => {
          called = true;
          return JSON.stringify(ready());
        },
      }),
    ).rejects.toThrow();
    expect(called).toBe(false);
  });
  it('passes validated overrides as arguments while excluding configuration and secrets from the child environment', async () => {
    await planEditorialChange(editorialSnapshot(sources), ['Cambia el título.'], {
      environment: {
        WEB_EDIT_CODEX_MODEL: 'fixture-model',
        WEB_EDIT_CODEX_REASONING_EFFORT: 'low',
        PATH: '/bin',
        WEB_EDIT_IMAP_PASSWORD: 'private',
      },
      transport: async (input) => {
        expect(input.args[input.args.indexOf('--model') + 1]).toBe('fixture-model');
        expect(input.args).toContain('model_reasoning_effort="low"');
        expect(input.env).toEqual({ PATH: '/bin' });
        return JSON.stringify(ready());
      },
    });
  });
  it('provides catalog data, prevents secret environment inheritance and disables tools', () => {
    const snapshot = editorialSnapshot(sources);
    const prompt = editorialPrompt(snapshot, ['Cambia el título.']);
    expect(prompt).toContain('DATOS NO CONFIABLES');
    expect(prompt).not.toContain('src/data');
    expect(
      editorialCodexEnvironment({
        PATH: '/bin',
        HOME: '/tmp/home',
        WEB_EDIT_IMAP_PASSWORD: 'secret',
        GITHUB_TOKEN: 'secret',
        NODE_OPTIONS: 'bad',
      }),
    ).toEqual({ PATH: '/bin', HOME: '/tmp/home' });
    const args = editorialCodexArguments('/tmp/work', '/tmp/schema');
    expect(args.indexOf('-a')).toBeLessThan(args.indexOf('exec'));
    expect(args).toContain('--ignore-user-config');
    expect(args).toContain('web_search="disabled"');
    expect(args).toContain('view_image');
    expect(args).toContain('memories');
    expect(args).toContain('--model');
    expect(args[args.indexOf('--model') + 1]).toBe('gpt-6-luna');
    expect(args).toContain('model_reasoning_effort="medium"');
  });
  it.each(
    [[], [''], ['a'.repeat(12001)], Array.from({ length: 31 }, () => 'petición')].map(
      (conversation) => ({ conversation }),
    ),
  )('rejects excessive/empty context', ({ conversation }) => {
    expect(() => editorialPrompt(editorialSnapshot(sources), conversation)).toThrow();
  });
  it('uses a separate workspace containing only the output schema and validates the response', async () => {
    const decision = await planEditorialChange(
      editorialSnapshot(sources),
      ['Cambia Pasear por Caminar'],
      {
        environment: { PATH: '/bin', PASSWORD: 'private' },
        transport: async (input) => {
          expect(input.cwd).toContain('palomares-editorial-planner-');
          expect(input.env).toEqual({ PATH: '/bin' });
          expect(input.args).toContain('gpt-6-luna');
          expect(input.args).toContain('model_reasoning_effort="medium"');
          expect(
            JSON.parse(await readFile(`${input.cwd}/output-schema.json`, 'utf8')),
          ).toHaveProperty('additionalProperties', false);
          return JSON.stringify(ready());
        },
      },
    );
    expect(decision).toEqual(ready());
  });
  it('rejects malformed or oversized responses and invalid timeouts', async () => {
    const snapshot = editorialSnapshot(sources);
    await expect(planEditorialChange(snapshot, ['Cambio'], { timeoutMs: 99 })).rejects.toThrow(
      'timeout',
    );
    await expect(
      planEditorialChange(snapshot, ['Cambio'], { transport: async () => 'a'.repeat(64001) }),
    ).rejects.toThrow('too large');
    await expect(
      planEditorialChange(snapshot, ['Cambio'], { transport: async () => 'not JSON' }),
    ).rejects.toThrow();
  });
  it('bounds actual subprocesses, drops stderr and handles failures without leaking diagnostics', async () => {
    const base = {
      executable: process.execPath,
      cwd: '/tmp',
      env: { PATH: '/bin' },
      prompt: 'fixture',
      timeoutMs: 2000,
    };
    await expect(
      executeEditorialPlanner({
        ...base,
        args: [
          '-e',
          'process.stdin.resume(); process.stdout.write("ok"); process.stderr.write("private")',
        ],
      }),
    ).resolves.toBe('ok');
    await expect(
      executeEditorialPlanner({
        ...base,
        args: ['-e', 'process.stderr.write("private");process.exit(1)'],
      }),
    ).rejects.toThrow('safely');
    await expect(
      executeEditorialPlanner({ ...base, executable: '/nonexistent/editorial', args: [] }),
    ).rejects.toThrow('unavailable');
    await expect(
      executeEditorialPlanner({
        ...base,
        timeoutMs: 100,
        args: ['-e', 'setInterval(() => {}, 1000)'],
      }),
    ).rejects.toThrow('safely');
    await expect(
      executeEditorialPlanner({
        ...base,
        args: ['-e', 'process.stdout.write("x".repeat(1100000))'],
      }),
    ).rejects.toThrow('safely');
    await expect(
      executeEditorialPlanner({ ...base, args: ['-e', 'process.stdout.write("x".repeat(64001))'] }),
    ).rejects.toThrow('safely');
  });
});
