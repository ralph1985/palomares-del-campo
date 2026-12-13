import ts from 'typescript';

export const serviceTestFile = 'tests/unit/services.test.ts';
export const serviceBrowserTestFile = 'tests/e2e/services-directory.spec.ts';
type Details = Record<string, { address: string; hours?: string }>;
const startMarker = '    // email-editor:reviewed-details:start';
const endMarker = '    // email-editor:reviewed-details:end';
const original = `    expect(
      services.every(
        ({ address, phone, hours }) =>
          address === undefined && phone === undefined && hours === undefined,
      ),
    ).toBe(true);`;
const browserOriginal = `    await expect(page.getByText(/^Dirección:/)).toHaveCount(0);
    await expect(page.getByText(/^Teléfono:/)).toHaveCount(0);
    await expect(page.getByText(/^Horario:/)).toHaveCount(0);`;
function renderBrowser(expected: Details): string {
  return `${startMarker}
    const expectedDetailsFromReviewedSources: Record<string, { address: string; hours?: string }> = ${JSON.stringify(expected)};
    await expect(page.getByText(/^Dirección:/)).toHaveCount(${Object.keys(expected).length});
    await expect(page.getByText(/^Teléfono:/)).toHaveCount(0);
    await expect(page.getByText(/^Horario:/)).toHaveCount(${Object.values(expected).filter((entry) => entry.hours).length});
    for (const [id, expected] of Object.entries(expectedDetailsFromReviewedSources)) {
      const card = page.locator('article[aria-labelledby="service-' + id + '"]');
      await expect(card).toContainText(expected.address);
      await expect(card.getByText('Estado de revisión', { exact: true })).toHaveCount(0);
      await expect(card.locator('.service-card__status')).toHaveText('Abierto');
      await expect(card.getByRole('link')).toBeVisible();
      if (expected.hours) await expect(card).toContainText(expected.hours);
    }
${endMarker}`;
}
function render(expected: Details): string {
  return `${startMarker}
    const expectedDetailsFromReviewedSources: Record<string, { address: string; hours?: string }> = ${JSON.stringify(expected)};
    for (const service of services) {
      const expected = expectedDetailsFromReviewedSources[service.id];
      expect(service.address).toBe(expected?.address);
      expect(service.phone).toBeUndefined();
      expect(service.hours).toBe(expected?.hours);
    }
${endMarker}`;
}
function tokens(text: string): string {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
  const result: { kind: ts.SyntaxKind; value: string }[] = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan())
    result.push({
      kind,
      value:
        kind === ts.SyntaxKind.StringLiteral ? scanner.getTokenValue() : scanner.getTokenText(),
    });
  return JSON.stringify(
    result
      .filter(
        (t, i) =>
          !(
            t.kind === ts.SyntaxKind.CommaToken &&
            [
              ts.SyntaxKind.CloseBraceToken,
              ts.SyntaxKind.CloseBracketToken,
              ts.SyntaxKind.CloseParenToken,
            ].includes(result[i + 1]?.kind ?? ts.SyntaxKind.Unknown)
          ),
      )
      .map((token, index, list) =>
        token.kind === ts.SyntaxKind.StringLiteral &&
        list[index + 1]?.kind === ts.SyntaxKind.ColonToken &&
        /^[A-Za-z_$][\w$]*$/.test(token.value)
          ? { ...token, kind: ts.SyntaxKind.Identifier }
          : token,
      ),
  );
}
/** Fixed test migration: retains every other assertion and checks every service's contact fields. */
export function updateServiceDetailAssertions(
  text: string,
  before: Details,
  after: Details,
  browser = false,
): string {
  const baseline = browser ? browserOriginal : original;
  const renderExpected = browser ? renderBrowser : render;
  if (!Object.keys(before).length) {
    if (text.split(baseline).length !== 2 || text.includes(startMarker) || text.includes(endMarker))
      throw new Error('Unsupported original service assertions.');
    return text.replace(baseline, renderExpected(after));
  }
  const start = text.indexOf(startMarker);
  const end = text.indexOf(endMarker) + endMarker.length;
  if (
    start < 0 ||
    end < endMarker.length ||
    text.indexOf(startMarker, start + 1) !== -1 ||
    text.indexOf(endMarker, end) !== -1 ||
    tokens(text.slice(start, end)) !== tokens(renderExpected(before))
  )
    throw new Error('Service assertions changed manually.');
  return text.slice(0, start) + renderExpected(after) + text.slice(end);
}
