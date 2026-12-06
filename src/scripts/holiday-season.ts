const madridDate = new Intl.DateTimeFormat('es-ES', {
  timeZone: 'Europe/Madrid',
  month: 'numeric',
  day: 'numeric',
});

export function isHolidaySeason(date: Date): boolean {
  const parts = madridDate.formatToParts(date);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  const day = Number(parts.find((part) => part.type === 'day')?.value);
  return (month === 12 && day >= 6) || (month === 1 && day <= 7);
}
