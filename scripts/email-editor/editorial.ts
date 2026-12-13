import { createHash } from 'node:crypto';
import ts from 'typescript';
import { address, unique } from './validation.ts';
import { parseEditorialDecision, type EditorialDecision } from './editorial-decision.ts';
import {
  serviceDetailFields,
  showReviewedServiceDetails,
  serviceCardFile,
  serviceTestFile,
  serviceBrowserTestFile,
} from './editorial-service-details.ts';
export {
  parseEditorialDecision,
  type EditorialDecision,
  type EditorialChange,
} from './editorial-decision.ts';

export const editorialFiles = [
  'src/data/home.ts',
  'src/data/services.ts',
  'src/data/site-footer.ts',
  'src/layouts/BaseLayout.astro',
  serviceCardFile,
  serviceTestFile,
  serviceBrowserTestFile,
] as const;
export type EditorialFile = (typeof editorialFiles)[number];
export type EditorialSources = Record<EditorialFile, string>;
type FieldKind = 'text' | 'link' | 'email' | 'phone' | 'visibility' | 'service-details';
const visibleNotice = '<MunicipalReviewNotice />';
const hiddenHomeNotice = "{Astro.url.pathname !== '/' && <MunicipalReviewNotice />}";
export interface EditorialField {
  id: string;
  label: string;
  value: string;
  kind: FieldKind;
}
interface LocatedField extends EditorialField {
  file: EditorialFile;
  start: number;
  end: number;
}
export interface EditorialSnapshot {
  sources: EditorialSources;
  digest: string;
  fields: EditorialField[];
}

function properties(node: ts.ObjectLiteralExpression): Map<string, ts.Expression> {
  const result = new Map<string, ts.Expression>();
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property)) throw new Error('Unsupported editorial property.');
    const name = property.name;
    if (!ts.isIdentifier(name) && !ts.isStringLiteral(name)) {
      throw new Error('Unsupported editorial key.');
    }
    if (result.has(name.text)) throw new Error('Duplicate editorial property.');
    result.set(name.text, property.initializer);
  }
  return result;
}

function locate(sources: EditorialSources): LocatedField[] {
  const fields: LocatedField[] = [];
  for (const file of editorialFiles) {
    if (file === serviceCardFile || file === serviceTestFile || file === serviceBrowserTestFile)
      continue;
    if (file === 'src/layouts/BaseLayout.astro') {
      const text = sources[file];
      if (text.split(visibleNotice).length !== 2)
        throw new Error('Unsupported review notice structure.');
      const hidden = text.includes(hiddenHomeNotice);
      const needle = hidden ? hiddenHomeNotice : visibleNotice;
      const start = text.indexOf(needle);
      fields.push({
        id: 'home.reviewNotice',
        label:
          'Portada: visibilidad del aviso «Información en revisión»; solo portada, otras páginas conservadas',
        value: hidden ? 'hidden' : 'visible',
        kind: 'visibility',
        file,
        start,
        end: start + needle.length,
      });
      continue;
    }
    const source = ts.createSourceFile(file, sources[file], ts.ScriptTarget.Latest, true);
    // A parse check also rejects malformed, recovered ASTs before reading their literals.
    const diagnostics = ts.transpileModule(sources[file], {
      fileName: file,
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ESNext },
    }).diagnostics;
    if (diagnostics?.some((item) => item.category === ts.DiagnosticCategory.Error)) {
      throw new Error('Invalid editorial source.');
    }
    const add = (
      object: ts.ObjectLiteralExpression,
      prefix: string,
      keys: Record<string, FieldKind>,
    ) => {
      for (const [key, value] of properties(object)) {
        const kind = keys[key];
        if (!kind) continue;
        if (!ts.isStringLiteral(value)) throw new Error('Editable value must be a string literal.');
        fields.push({
          id: `${prefix}.${key}`,
          label: `${prefix}: ${key}`,
          value: value.text,
          kind,
          file,
          start: value.getStart(source),
          end: value.getEnd(),
        });
      }
    };
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      if (!statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        continue;
      }
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
        const name = declaration.name.text;
        const value = declaration.initializer;
        if (file === 'src/data/site-footer.ts' && name === 'municipalContact') {
          if (!ts.isObjectLiteralExpression(value)) throw new Error('Invalid contact registry.');
          add(value, 'contact', {
            name: 'text',
            address: 'text',
            locality: 'text',
            phone: 'phone',
            email: 'email',
            contractingEmail: 'email',
          });
        }
        const home = file === 'src/data/home.ts' && name === 'homeEditorialEntries';
        const services = file === 'src/data/services.ts' && name === 'services';
        if (!home && !services) continue;
        if (!ts.isArrayLiteralExpression(value)) throw new Error('Invalid editorial registry.');
        value.elements.forEach((element, index) => {
          if (!ts.isObjectLiteralExpression(element)) throw new Error('Invalid editorial item.');
          if (home) {
            add(element, `home.${index}`, {
              title: 'text',
              eyebrow: 'text',
              description: 'text',
              linkLabel: 'text',
              href: 'link',
            });
          } else {
            const id = properties(element).get('id');
            if (!id || !ts.isStringLiteral(id) || !/^[a-z0-9-]+$/.test(id.text)) {
              throw new Error('Invalid service identity.');
            }
            add(element, `service.${id.text}`, { name: 'text', summary: 'text', address: 'text' });
          }
        });
      }
    }
  }
  unique(fields.map((field) => field.id));
  if (
    !fields.some((field) => field.id === 'home.0.title') ||
    !fields.some((field) => field.id === 'contact.phone')
  ) {
    throw new Error('Incomplete editorial registry.');
  }
  return fields;
}

export function editorialSnapshot(sources: EditorialSources): EditorialSnapshot {
  const fields = locate(sources).map(({ id, label, value, kind }) => ({ id, label, value, kind }));
  fields.push(...serviceDetailFields(sources));
  const digest = createHash('sha256')
    .update(JSON.stringify(editorialFiles.map((file) => [file, sources[file]])))
    .digest('hex');
  return { sources: { ...sources }, digest, fields };
}

function validateValue(value: string, kind: FieldKind): void {
  if (
    value.length > 1200 ||
    value !== value.trim() ||
    /[<>\u202a-\u202e\u2066-\u2069]/u.test(value) ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  ) {
    throw new Error('Invalid editorial text.');
  }
  if (kind === 'email') {
    address(value);
    if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+$/.test(value))
      throw new Error('Invalid contact email.');
  }
  if (
    kind === 'phone' &&
    (!/^\+?[\d ()-]{7,24}$/.test(value) || !/^\+?\d{7,15}$/.test(value.replace(/[ ()-]/g, '')))
  )
    throw new Error('Invalid phone.');
  // Only existing site routes: no new remote destinations, protocols or tracking parameters.
  if (kind === 'link' && !/^\/[a-z0-9/-]*(?:#[a-z0-9-]+)?$/.test(value)) {
    throw new Error('Invalid editorial link.');
  }
}

/** Prepare sources in memory. The caller must separately validate and write an isolated worktree. */
export function prepareEditorialDraft(
  snapshot: EditorialSnapshot,
  current: EditorialSources,
  input: unknown,
): { decision: EditorialDecision; sources: EditorialSources; changedFiles: EditorialFile[] } {
  const decision = parseEditorialDecision(input);
  if (decision.action !== 'ready') throw new Error('No editable decision.');
  if (editorialSnapshot(current).digest !== snapshot.digest)
    throw new Error('Stale editorial snapshot.');
  const fields = locate(current);
  const serviceOperations: string[] = [];
  const edits: { file: EditorialFile; start: number; end: number; text: string }[] = [];
  for (const change of decision.changes) {
    const special = snapshot.fields.find(
      (field) => field.id === change.fieldId && field.kind === 'service-details',
    );
    if (special) {
      if (
        special.value !== change.expectedValue ||
        special.value === 'shown' ||
        change.newValue !== 'shown'
      )
        throw new Error('Invalid reviewed service operation.');
      serviceOperations.push(special.id);
      continue;
    }
    const field = fields.find((candidate) => candidate.id === change.fieldId);
    if (!field || field.value !== change.expectedValue || field.value === change.newValue) {
      throw new Error('Unknown, stale or unchanged editorial field.');
    }
    validateValue(change.newValue, field.kind);
    if (field.kind === 'visibility') {
      if (!['visible', 'hidden'].includes(change.newValue))
        throw new Error('Invalid visibility value.');
      edits.push({
        file: field.file,
        start: field.start,
        end: field.end,
        text: change.newValue === 'hidden' ? hiddenHomeNotice : visibleNotice,
      });
      continue;
    }
    if (
      field.kind === 'link' &&
      !fields.some((item) => item.kind === 'link' && item.value === change.newValue)
    ) {
      throw new Error('Destination is outside the registered routes.');
    }
    // Phone display and tel: target are a single operation, never two independent model edits.
    if (field.id === 'contact.phone') {
      const source = ts.createSourceFile(
        field.file,
        current[field.file],
        ts.ScriptTarget.Latest,
        true,
      );
      const targets: ts.StringLiteral[] = [];
      const visit = (node: ts.Node) => {
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === 'municipalContact' &&
          node.initializer &&
          ts.isObjectLiteralExpression(node.initializer)
        ) {
          const href = properties(node.initializer).get('phoneHref');
          if (href && ts.isStringLiteral(href)) targets.push(href);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      const target = targets[0];
      if (targets.length !== 1 || !target) throw new Error('Missing phone target.');
      edits.push({
        file: field.file,
        start: target.getStart(source),
        end: target.getEnd(),
        text: JSON.stringify(change.newValue.replace(/[ ()-]/g, '')),
      });
    }
    edits.push({
      file: field.file,
      start: field.start,
      end: field.end,
      text: JSON.stringify(change.newValue),
    });
  }
  let sources = { ...current };
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    sources[edit.file] =
      sources[edit.file].slice(0, edit.start) + edit.text + sources[edit.file].slice(edit.end);
  }
  sources = showReviewedServiceDetails(sources, serviceOperations);
  const after = editorialSnapshot(sources);
  for (const field of after.fields) {
    const intended = decision.changes.find((change) => change.fieldId === field.id)?.newValue;
    const before = snapshot.fields.find((candidate) => candidate.id === field.id)?.value;
    if (
      before === undefined &&
      field.id.endsWith('.address') &&
      serviceOperations.includes(field.id.replace(/\.address$/, '.sourceDetails'))
    )
      continue;
    if (field.value !== (intended ?? before)) throw new Error('Unexpected editorial mutation.');
  }
  return {
    decision,
    sources,
    changedFiles: editorialFiles.filter((file) => sources[file] !== current[file]),
  };
}
