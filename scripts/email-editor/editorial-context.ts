import ts from 'typescript';
import { httpsUrl, matching, nonempty } from './validation.ts';

/** Public source metadata for reasoning only; never registers writable fields or fetches URLs. */
export function serviceReferenceContext(text: string) {
  const file = ts.createSourceFile('services.ts', text, ts.ScriptTarget.Latest, true);
  const get = (object: ts.ObjectLiteralExpression, key: string) => {
    const matches = object.properties.filter(
      (p) =>
        ts.isPropertyAssignment(p) &&
        (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
        p.name.text === key,
    );
    if (matches.length > 1) throw new Error('Ambiguous service context.');
    const property = matches[0];
    return property && ts.isPropertyAssignment(property) ? property.initializer : undefined;
  };
  const literal = (node: ts.Expression | undefined) => {
    if (!node || !ts.isStringLiteral(node))
      throw new Error('Service context must use string literals.');
    return nonempty(node.text);
  };
  const registries = file.statements.flatMap((statement) =>
    ts.isVariableStatement(statement) &&
    statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      ? statement.declarationList.declarations.filter(
          (d) => ts.isIdentifier(d.name) && d.name.text === 'services',
        )
      : [],
  );
  if (registries.length !== 1) throw new Error('Missing service context registry.');
  const registry = registries[0]?.initializer;
  if (!registry || !ts.isArrayLiteralExpression(registry))
    throw new Error('Invalid service context registry.');
  return registry.elements.map((element) => {
    if (!ts.isObjectLiteralExpression(element)) throw new Error('Invalid service context entry.');
    const id = matching(literal(get(element, 'id')), /^[a-z0-9-]+$/);
    const status = get(element, 'status');
    const source = get(element, 'source');
    if (source && !ts.isObjectLiteralExpression(source)) throw new Error('Invalid service source.');
    return {
      id,
      status: status ? literal(status) : null,
      source: source
        ? {
            label: get(source, 'label') ? literal(get(source, 'label')) : null,
            url: httpsUrl(literal(get(source, 'url'))),
          }
        : null,
    };
  });
}
