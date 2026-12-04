import { expect, test } from './fixtures';

test.describe('current affairs sections', () => {
  test('orders every agenda section from newest date to oldest, including filtered results', async ({
    page,
  }) => {
    await page.clock.install({ time: new Date('2026-10-21T10:00:00.000Z') });
    await page.goto('/agenda/');

    const assertNewestFirst = async (selector: string, visibleOnly = false) => {
      const dates = await page
        .locator(selector)
        .evaluateAll(
          (cards, filterHidden) =>
            cards
              .filter((card) => !filterHidden || !card.hasAttribute('hidden'))
              .map((card) => card.getAttribute('data-start-date') ?? ''),
          visibleOnly,
        );
      expect(dates).toEqual([...dates].sort().reverse());
    };

    for (const section of ['upcoming', 'past', 'cancelled']) {
      await assertNewestFirst(`[data-agenda-list="${section}"] [data-agenda-card]`);
    }

    await page.getByRole('combobox', { name: 'Año' }).selectOption('2025');
    await assertNewestFirst('[data-agenda-list="past"] [data-agenda-card]', true);
  });

  test('separa automáticamente las fechas pasadas en un archivo cerrado y mantiene los plazos vigentes', async ({
    page,
  }) => {
    await page.clock.install({ time: new Date('2026-10-21T10:00:00.000Z') });
    await page.goto('/agenda/');

    await expect(page).toHaveTitle(/Agenda/);
    await expect(page.getByRole('heading', { level: 1, name: 'Agenda' })).toBeVisible();
    const upcoming = page.locator('[data-agenda-list="upcoming"]');
    const currentDeadline = upcoming.locator('[data-item-id="municipal:jccm-thermalism-2026"]');
    await expect(currentDeadline).toHaveCount(1);
    const nextUpcomingPage = page
      .getByRole('navigation', { name: 'Páginas de próximas fechas' })
      .getByRole('button', { name: 'Siguiente' });
    for (
      let pageNumber = 1;
      pageNumber < 10 && !(await currentDeadline.isVisible());
      pageNumber += 1
    ) {
      if (!(await nextUpcomingPage.isEnabled())) break;
      await nextUpcomingPage.click();
    }
    await expect(currentDeadline).toBeVisible();
    await expect(currentDeadline).toContainText('Solicitudes del Termalismo JCCM 2026');
    await expect(currentDeadline.locator('a')).toHaveAttribute('href', /1508150/);

    const pastDisclosure = page.locator('details[data-agenda-section="past"]');
    const archivedEvent = pastDisclosure.locator('[data-item-id="municipal:summer-2026-flamenco"]');
    await expect(pastDisclosure).toBeVisible();
    await expect(pastDisclosure).not.toHaveAttribute('open');
    await expect(archivedEvent).toHaveCount(1);
    await expect(archivedEvent).not.toBeVisible();
    await expect(upcoming.locator('[data-item-id="municipal:summer-2026-flamenco"]')).toHaveCount(
      0,
    );

    await pastDisclosure.locator('summary').click();
    const archivePagination = pastDisclosure.getByRole('navigation', {
      name: 'Páginas de fechas pasadas',
    });
    for (
      let pageNumber = 1;
      pageNumber < 10 && !(await archivedEvent.isVisible());
      pageNumber += 1
    ) {
      const nextPage = archivePagination.getByRole('button', { name: 'Siguiente' });
      if (!(await nextPage.isEnabled())) break;
      await nextPage.click();
    }
    await expect(archivedEvent).toBeVisible();
    await expect(archivedEvent.locator('a')).toHaveAttribute('href', /1608976/);

    await page.setViewportSize({ width: 375, height: 812 });
    const widths = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
    }));
    expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  });

  test('shows the empty upcoming state after every dated item expires', async ({ page }) => {
    await page.clock.install({ time: new Date('2030-01-01T10:00:00.000Z') });
    await page.goto('/agenda/');

    const upcomingSection = page.locator('[data-agenda-section="upcoming"]');
    await expect(upcomingSection).toBeVisible();
    await expect(
      upcomingSection.getByText('No hay próximas actividades ni plazos confirmados.'),
    ).toBeVisible();

    const pastDisclosure = page.locator('details[data-agenda-section="past"]');
    await expect(pastDisclosure).toBeVisible();
    await expect(pastDisclosure).not.toHaveAttribute('open');
  });

  test('combines agenda filters, restores them from the URL and paginates the archive', async ({
    page,
  }) => {
    await page.clock.install({ time: new Date('2026-10-21T10:00:00.000Z') });
    await page.goto('/agenda/');

    const search = page.getByRole('searchbox', { name: 'Buscar en toda la agenda' });
    const kind = page.getByRole('combobox', { name: 'Tipo' });
    const category = page.getByRole('combobox', { name: 'Categoría' });
    const year = page.getByRole('combobox', { name: 'Año' });
    await search.fill('dentista');
    await kind.selectOption('service');
    await category.selectOption('Servicio público');
    await year.selectOption('2025');

    const filteredCards = page.locator('[data-agenda-card]:visible');
    await expect(filteredCards).not.toHaveCount(0);
    await expect(page.locator('[data-agenda-results]')).toContainText('fechas encontradas');
    await expect(page.locator('details[data-agenda-section="past"]')).toHaveAttribute('open', '');
    expect(new URL(page.url()).searchParams.get('q')).toBe('dentista');
    expect(new URL(page.url()).searchParams.get('kind')).toBe('service');
    expect(new URL(page.url()).searchParams.get('category')).toBe('Servicio público');
    expect(new URL(page.url()).searchParams.get('year')).toBe('2025');
    for (const card of await filteredCards.all()) {
      await expect(card).toHaveAttribute('data-kind', 'service');
      await expect(card).toHaveAttribute('data-year', '2025');
    }

    await page.reload();
    await expect(search).toHaveValue('dentista');
    await expect(kind).toHaveValue('service');
    await expect(category).toHaveValue('Servicio público');
    await expect(year).toHaveValue('2025');

    await page.getByRole('button', { name: 'Limpiar filtros' }).click();
    await expect(search).toHaveValue('');
    expect(new URL(page.url()).searchParams.has('q')).toBe(false);
    await expect(page.locator('details[data-agenda-section="past"]')).not.toHaveAttribute('open');

    const past = page.locator('details[data-agenda-section="past"]');
    await past.locator('summary').click();
    const pagination = past.getByRole('navigation', { name: 'Páginas de fechas pasadas' });
    await expect(pagination).toBeVisible();
    await pagination.getByRole('button', { name: 'Siguiente' }).click();
    await expect(pagination).toContainText('Página 2 de');
    expect(new URL(page.url()).searchParams.get('pastPage')).toBe('2');
    await page.reload();
    await expect(past).toHaveAttribute('open', '');
    await expect(pagination).toContainText('Página 2 de');
    await expect(pagination.getByRole('button', { name: 'Anterior' })).toBeEnabled();
  });

  test('wraps long URLs in bando cards on narrow screens', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/bandos/');

    const card = page.locator('[data-bando-card]').filter({ hasText: 'Visita Virgen de Lourdes' });
    await expect(card).toBeVisible();
    const widths = await card.evaluate((element) => ({
      card: element.scrollWidth,
      cardClient: element.clientWidth,
      paragraphs: [...element.querySelectorAll('p')].map((paragraph) => ({
        scrollWidth: paragraph.scrollWidth,
        clientWidth: paragraph.clientWidth,
      })),
    }));
    expect(widths.card).toBeLessThanOrEqual(widths.cardClient);
    expect(
      widths.paragraphs.every((paragraph) => paragraph.scrollWidth <= paragraph.clientWidth),
    ).toBe(true);
  });

  test('wraps long source URLs on narrow bando pages', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/bandos/1646075-visita-virgen-de-lourdes-a-nuestro-pueblo');

    await expect(page.locator('.article-content a')).toBeVisible();
    const widths = await page.evaluate(() => {
      const article = document.querySelector<HTMLElement>('.article-shell');
      const link = document.querySelector<HTMLElement>('.article-content a');
      const articleRect = article?.getBoundingClientRect();
      const linkRect = link?.getBoundingClientRect();
      return {
        article: article?.scrollWidth ?? 0,
        articleClient: article?.clientWidth ?? 0,
        linkRight: linkRect?.right ?? 0,
        articleRight: articleRect?.right ?? 0,
      };
    });
    expect(widths.article).toBeLessThanOrEqual(widths.articleClient);
  });

  test('keeps long bando titles within a narrow mobile viewport', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/bandos/1623353-bando-informativo-y-de-agradecimiento/');

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'BANDO INFORMATIVO Y DE AGRADECIMIENTO',
    );
    const widths = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
    }));
    expect(widths.document).toBeLessThanOrEqual(widths.viewport + 1);
  });

  test('renders images and documents attached to a bando', async ({ page }) => {
    const attachmentResponse = page.waitForResponse((response) =>
      response.url().includes('/_image'),
    );
    await page.goto('/bandos/1648341-clase-practica/');
    const imageResponse = await attachmentResponse;

    await expect(page.getByRole('heading', { name: 'Recursos del comunicado' })).toBeVisible();
    const attachedImage = page.locator('.article-attachments img');
    await expect(attachedImage).toBeVisible();
    await expect(attachedImage).toHaveAttribute('alt', /.+/);
    expect(imageResponse.headers()['x-e2e-astro-image']).toBe('fixture');

    await page.goto('/bandos/1658990-horarios-autobus-de-linea/');
    await expect(page.getByRole('heading', { name: 'Recursos del comunicado' })).toBeVisible();
    const documentLinks = page
      .getByRole('region', { name: 'Recursos del comunicado' })
      .getByRole('link');
    const pdfLinks = await documentLinks.all();
    expect(pdfLinks.length).toBeGreaterThan(0);
    for (const link of pdfLinks) {
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href', /\.pdf$/i);
    }
  });

  test('cleans imported labels and preserves known details in clipped source notices', async ({
    page,
  }) => {
    await page.goto('/bandos/1259942-carglass/');

    await expect(page.locator('.article-content')).not.toContainText('Archivo adjunto:');
    await expect(page.locator('meta[name="description"]')).not.toHaveAttribute(
      'content',
      /Archivo adjunto:/,
    );
    await expect(page.getByRole('heading', { name: 'Recursos del comunicado' })).toBeVisible();

    await page.goto('/bandos/1600989-bando-municipal/');
    const articleContent = page.locator('.article-content');
    await expect(articleContent).toContainText(
      'El comunicado está incompleto en esta reproducción. Consulta la publicación original para leerlo completo.',
    );
    await expect(articleContent).not.toContainText('Haga click para ver completo.');
    await expect(articleContent).not.toContainText('Agradecem(...)');

    await page.goto('/bandos/1425221-pago-musicales/');
    await expect(articleContent).toContainText('Ponerse en contacto con Montse');
    await expect(articleContent).toContainText('MUSICAL 11 de diciembre – NINO BRAVO');
    await expect(articleContent).toContainText(
      'El pago deberá hacerse antes del miércoles 8 de octubre.',
    );
    await expect(articleContent).not.toContainText('instrucciones de pago no aparece completo');

    await page.goto(
      '/bandos/1398895-videos-teatro-concejalia-de-cultura-palomares-del-campo-17-08-2025/',
    );
    await expect(page.locator('.article-content')).toContainText('Fea y con gracia');
    await expect(page.locator('.article-content')).toContainText('Hermanos Álvarez Quintero');

    await page.goto('/bandos/1607408-bando-municipal/');
    await expect(articleContent).toContainText('no podrá celebrarse la Escuela de Verano');
    await expect(articleContent).toContainText('27-07-2026');
    await expect(articleContent).toContainText(
      'sin la escuela y sin tiempo para buscar otras alternativas',
    );
    await page.goto('/bandos/1603390-bando-municipal/');
    await expect(page.locator('.article-content')).toContainText('utiliza otro cercano');
    await page.goto('/bandos/1377442-recordatorio-teatro-ambiental/');
    await expect(page.locator('.article-content')).toContainText('Luna, una aprendiz de maga');
    await page.setViewportSize({ width: 375, height: 812 });
    const widths = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
    }));
    expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  });

  test('filters bandos by publication year and restores it from the URL', async ({ page }) => {
    await page.goto('/bandos/');

    const year = page.getByRole('combobox', { name: 'Año' });
    await year.selectOption('2025');
    await expect(page.locator('[data-bando-card]:visible')).not.toHaveCount(0);
    expect(new URL(page.url()).searchParams.get('year')).toBe('2025');

    await page.reload();
    await expect(year).toHaveValue('2025');
    await expect(page.locator('[data-bando-card]:visible')).not.toHaveCount(0);
  });

  test('opens a bando from its card without repeating the summary', async ({ page }) => {
    await page.goto('/bandos/');

    const card = page.getByRole('article').filter({
      has: page.getByRole('heading', { name: 'HORARIOS AUTOBÚS DE LINEA', exact: true }),
    });
    const cardTime = card.locator('time');
    await expect(cardTime).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
    const publishedAt = await cardTime.getAttribute('datetime');
    if (publishedAt === null) throw new Error('Bando card is missing its publication date.');
    const summary = await card.locator('p').innerText();
    const articleLink = card.getByRole('link', {
      name: 'HORARIOS AUTOBÚS DE LINEA',
      exact: true,
    });
    const href = await articleLink.getAttribute('href');
    if (!href) throw new Error('Bando card is missing its article URL.');
    const destination = new URL(href, page.url());

    await articleLink.click({ noWaitAfter: true });
    await page.waitForURL((url) => url.pathname === destination.pathname, {
      waitUntil: 'commit',
      timeout: 3000,
    });

    await expect(
      page.getByRole('heading', { name: 'HORARIOS AUTOBÚS DE LINEA', exact: true }),
    ).toBeVisible();
    await expect(page.locator('.article-content')).toContainText('LUNES');
    await expect(page.locator('.article-content')).not.toContainText(summary);
    await expect(page.locator('[data-page-transition-face]')).toHaveCount(0);
    await expect(page.locator('article time')).toHaveAttribute('datetime', publishedAt);
  });

  test('shows the official poster attachment on the health workshops bando', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/bandos/');
    const title = 'Talleres de Salud y Actividades Comunitarias';
    const card = page.getByRole('article').filter({
      has: page.getByRole('heading', { name: title, exact: true }),
    });

    await card.getByRole('link', { name: title, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();

    const attachments = page.getByRole('region', { name: 'Recursos del comunicado' });
    await expect(
      attachments.getByRole('link', { name: /qCWceCartelconLogoextra-PalomaresdelCampo\.pdf/ }),
    ).toHaveAttribute(
      'href',
      'https://www.bandomovil.com/userFiles/qC/qCWceCartelconLogoextra-PalomaresdelCampo.pdf',
    );
    const viewport = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth + 1);
  });

  test('shows sourced municipal bandos and keeps the old path compatible', async ({ page }) => {
    await page.goto('/bandos/');

    await expect(page).toHaveTitle(/Bandos/);
    await expect(page.getByRole('heading', { level: 1, name: 'Bandos' })).toBeVisible();
    await expect(page.locator('[data-bando-card]')).not.toHaveCount(0);
    await expect(page.getByText('Palomares del Campo Informa').first()).toBeVisible();
    await expect(
      page.getByRole('link', { name: /Ver comunicado original/ }).first(),
    ).toHaveAttribute('href', /https:\/\/www\.bandomovil\.com\//);

    const search = page.getByRole('searchbox', { name: 'Buscar en bandos' });
    await search.fill('autobus linea');
    await expect(page.locator('[data-bando-card]:visible')).not.toHaveCount(0);
    expect(new URL(page.url()).searchParams.get('q')).toBe('autobus linea');

    await search.fill('autobús');
    await expect(page.locator('[data-bando-card]:visible')).not.toHaveCount(0);
    const accentedQueryMatches = await page.locator('[data-bando-card]:visible').count();
    await search.fill('autobus');
    await expect(page.locator('[data-bando-card]:visible')).toHaveCount(accentedQueryMatches);

    await search.fill('plaza de toros');
    await expect(page.locator('[data-bando-card]:visible')).not.toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Limpiar búsqueda' })).toBeVisible();

    await page.getByRole('button', { name: 'Limpiar búsqueda' }).click();
    await expect(search).toHaveValue('');
    expect(new URL(page.url()).searchParams.has('q')).toBe(false);

    await page.goto('/bandos/?q=autobus');
    await expect(search).toHaveValue('autobus');
    await expect(page.locator('[data-bando-card]:visible')).not.toHaveCount(0);

    await search.fill('texto que no existe');
    await expect(page.getByText('No hay bandos que coincidan con estos filtros.')).toBeVisible();
    await search.fill('autobús');

    await page.locator('[data-bando-card]:visible h2 a').first().click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Fuente original:')).toBeVisible();
    await expect(page.getByRole('link', { name: /Palomares del Campo Informa/ })).toBeVisible();

    await page.goto('/avisos/');
    await expect(page).toHaveURL(/\/bandos\/$/);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Explorar' }).click();
    const menu = page.locator('#site-menu');
    await expect(menu.getByRole('link', { name: /Bandos/ })).toHaveAttribute('href', '/bandos/');
    await expect(menu.getByRole('link', { name: /Agenda/ })).toHaveAttribute('href', '/agenda/');
  });
});
