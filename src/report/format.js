export const money = (n, digits = 0) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const moneyExact = (n) => money(n, Number.isInteger(n) ? 0 : 2);
export const pct = (n, total) => (total ? Math.round((n / total) * 100) : 0);
export const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
