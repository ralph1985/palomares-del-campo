import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York' });

test('muestra la postal local completa al comenzar la temporada en Madrid', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-05T23:00:00Z'));
  await page.goto('/');

  const postcard = page.getByRole('region', { name: 'Felices fiestas, Palomares' });
  await expect(postcard).toBeVisible();
  const image = postcard.getByRole('img', { name: /iglesia de Nuestra Señora/ });
  await expect(image).toBeVisible();
  expect(await image.evaluate((img) => img.getBoundingClientRect().right)).toBeLessThanOrEqual(390);
});

test('fuera de temporada no se muestra ni se descarga, y no aparece en otras páginas', async ({
  page,
}) => {
  const imageRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/palomares-navidad.webp')) imageRequests.push(request.url());
  });

  await page.clock.setFixedTime(new Date('2027-01-07T23:00:00Z'));
  await page.goto('/');
  await expect(page.locator('[data-holiday-postcard]')).toBeHidden();

  await page.clock.setFixedTime(new Date('2026-12-06T10:00:00Z'));
  await page.goto('/sobre-el-pueblo/');
  await expect(page.locator('[data-holiday-postcard]')).toHaveCount(0);
  expect(imageRequests).toEqual([]);
});
