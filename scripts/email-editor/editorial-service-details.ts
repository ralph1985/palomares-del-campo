import ts from 'typescript';
import { serviceReferenceContext } from './editorial-context.ts';
import type { EditorialField, EditorialSources } from './editorial.ts';
import {
  serviceTestFile,
  serviceBrowserTestFile,
  updateServiceDetailAssertions,
} from './editorial-service-tests.ts';
export { serviceTestFile, serviceBrowserTestFile } from './editorial-service-tests.ts';

const dataFile = 'src/data/services.ts';
export const serviceCardFile = 'src/components/services/ServiceCard.astro';
// Operator-reviewed directory data, authorized on 2026-12-13. No remote lookup or model-provided facts.
export const reviewedServiceDetails = [
  {
    id: 'bar-los-arcos',
    url: 'https://www.todobares.com/bar/bar-los-arcos-palomares-del-campo/',
    address: 'C. Santo Cristo de la Paz, 9, Palomares del Campo',
    hours: 'Según TodoBares: martes a domingo, 7:00–1:00; lunes cerrado.',
  },
  {
    id: 'pub-colins',
    url: 'https://es.restaurantguru.com/Pub-Colins-Palomares-del-Campo',
    address: 'C. los Ladrillos, 1, Palomares del Campo',
  },
] as const;
const statusBlock = '    <span>Estado de revisión</span>';
function renderStatus(ids: string[]): string {
  if (!ids.length) return statusBlock;
  return `    {!['${ids.join("', '")}'].includes(service.id) && <span>Estado de revisión</span>}`;
}
function statusRegion(text: string) {
  const ids: string[] = reviewedServiceDetails.map((entry) => entry.id);
  const matches = [[], [ids[0]], [ids[1]], ids].flatMap((set) => {
    const selected = set.filter((id): id is string => id !== undefined);
    const markup = renderStatus(selected);
    const start = text.indexOf(`\n${markup}`) + 1;
    if (start === 0) return [];
    if (text.indexOf(markup, start + 1) !== -1) throw new Error('Ambiguous service status markup.');
    return [{ ids: selected, start, end: start + markup.length }];
  });
  const match = matches[0];
  if (matches.length !== 1 || !match) throw new Error('Unsupported service status markup.');
  return match;
}
function property(object: ts.ObjectLiteralExpression, key: string) {
  const matches = object.properties.filter(
    (p) =>
      ts.isPropertyAssignment(p) &&
      (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
      p.name.text === key,
  );
  if (matches.length > 1) throw new Error('Duplicate service detail property.');
  const found = matches[0];
  return found && ts.isPropertyAssignment(found) ? found.initializer : undefined;
}
function serviceObjects(text: string) {
  const file = ts.createSourceFile(dataFile, text, ts.ScriptTarget.Latest, true);
  const objects = new Map<string, ts.ObjectLiteralExpression>();
  for (const statement of file.statements) {
    if (
      !ts.isVariableStatement(statement) ||
      !statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== 'services') continue;
      if (!declaration.initializer || !ts.isArrayLiteralExpression(declaration.initializer))
        throw new Error('Invalid services.');
      for (const item of declaration.initializer.elements) {
        if (!ts.isObjectLiteralExpression(item)) throw new Error('Invalid service.');
        const id = property(item, 'id');
        if (!id || !ts.isStringLiteral(id) || objects.has(id.text))
          throw new Error('Invalid service identity.');
        objects.set(id.text, item);
      }
    }
  }
  return { file, objects };
}
function eligible(sources: EditorialSources) {
  const references = serviceReferenceContext(sources[dataFile]);
  return reviewedServiceDetails.filter((entry) =>
    references.some(
      (r) => r.id === entry.id && r.status === 'activo' && r.source?.url === entry.url,
    ),
  );
}
function details(entry: (typeof reviewedServiceDetails)[number]): Record<string, string> {
  return { address: entry.address, ...('hours' in entry ? { hours: entry.hours } : {}) };
}
export function serviceDetailFields(sources: EditorialSources): EditorialField[] {
  const entries = eligible(sources);
  if (!entries.length) return [];
  const region = statusRegion(sources[serviceCardFile]);
  const { objects } = serviceObjects(sources[dataFile]);
  return entries.map((entry) => {
    const object = objects.get(entry.id);
    if (!object) throw new Error('Missing reviewed service.');
    const shown =
      region.ids.includes(entry.id) &&
      Object.entries(details(entry)).every(([key, value]) => {
        const current = property(object, key);
        return current && ts.isStringLiteral(current) && current.text === value;
      });
    return {
      id: `service.${entry.id}.sourceDetails`,
      kind: 'service-details',
      value: shown ? 'shown' : 'not-shown',
      label: `${entry.id}: operación revisada para mostrar ${JSON.stringify(details(entry))} en su ficha y retirar solo su rótulo de revisión. Conserva fuente, estado y demás fichas. Valor permitido: shown.`,
    };
  });
}
export function showReviewedServiceDetails(
  sources: EditorialSources,
  selected: string[],
): EditorialSources {
  if (!selected.length) return sources;
  const entries = eligible(sources).filter((entry) =>
    selected.includes(`service.${entry.id}.sourceDetails`),
  );
  if (entries.length !== selected.length) throw new Error('Unreviewed service details requested.');
  const region = statusRegion(sources[serviceCardFile]);
  const { objects } = serviceObjects(sources[dataFile]);
  const edits: { start: number; text: string }[] = [];
  for (const entry of entries) {
    const object = objects.get(entry.id);
    if (!object) throw new Error('Missing service.');
    const missing: string[] = [];
    for (const [key, value] of Object.entries(details(entry))) {
      const existing = property(object, key);
      if (existing) {
        if (!ts.isStringLiteral(existing) || existing.text !== value)
          throw new Error('Manual service detail conflict.');
      } else missing.push(`    ${key}: ${JSON.stringify(value)},`);
    }
    if (missing.length) {
      const last = object.properties.at(-1);
      if (!last) throw new Error('Empty service.');
      const end = last.getEnd();
      // Only insert after the last existing property; no removal, replacement or reordered code.
      const tail = sources[dataFile].slice(end, object.getEnd());
      if (!/^,?\s*}$/.test(tail)) throw new Error('Unsupported service detail insertion.');
      const start = tail.startsWith(',') ? end + 1 : end;
      edits.push({ start, text: `${tail.startsWith(',') ? '' : ','}\n${missing.join('\n')}` });
    }
  }
  let data = sources[dataFile];
  for (const edit of edits.sort((a, b) => b.start - a.start))
    data = data.slice(0, edit.start) + edit.text + data.slice(edit.start);
  const ids = reviewedServiceDetails
    .map((entry) => entry.id)
    .filter((id) => region.ids.includes(id) || entries.some((entry) => entry.id === id));
  const expected = (selected: string[]) =>
    Object.fromEntries<{ address: string; hours?: string }>(
      reviewedServiceDetails
        .filter((entry) => selected.includes(entry.id))
        .map((entry) => [
          entry.id,
          { address: entry.address, ...('hours' in entry ? { hours: entry.hours } : {}) },
        ]),
    );
  return {
    ...sources,
    [serviceBrowserTestFile]: updateServiceDetailAssertions(
      sources[serviceBrowserTestFile],
      expected(region.ids),
      expected(ids),
      true,
    ),
    [serviceTestFile]: updateServiceDetailAssertions(
      sources[serviceTestFile],
      expected(region.ids),
      expected(ids),
    ),
    [dataFile]: data,
    [serviceCardFile]:
      sources[serviceCardFile].slice(0, region.start) +
      renderStatus(ids) +
      sources[serviceCardFile].slice(region.end),
  };
}
