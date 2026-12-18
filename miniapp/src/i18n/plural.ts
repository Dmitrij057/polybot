/** Russian plural form: plural(5, ["кошелёк", "кошелька", "кошельков"]) → "кошельков". */
export function plural(n: number, forms: readonly [one: string, few: string, many: string]): string {
  const abs = Math.abs(Math.trunc(n));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

/** "3 кошелька" */
export const count = (n: number, forms: readonly [string, string, string]): string => `${n} ${plural(n, forms)}`;
