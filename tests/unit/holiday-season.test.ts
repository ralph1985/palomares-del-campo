import { describe, expect, it } from 'vitest';
import { isHolidaySeason } from '../../src/scripts/holiday-season';

describe('temporada navideña de Palomares, hora de Madrid', () => {
  it.each([
    ['2026-12-05T22:59:59Z', false],
    ['2026-12-05T23:00:00Z', true],
    ['2026-12-31T23:00:00Z', true],
    ['2027-01-07T22:59:59Z', true],
    ['2027-01-07T23:00:00Z', false],
    ['2027-07-07T12:00:00Z', false],
    ['2027-12-05T23:00:00Z', true],
    ['2028-01-07T23:00:00Z', false],
  ])('%s → %s', (instant, expected) => {
    expect(isHolidaySeason(new Date(instant))).toBe(expected);
  });
});
