export function formatCr(val: number | undefined, showSign = true): string {
  const num = Number(val ?? 0);
  const abs = Math.abs(num);
  const formatted =
    abs >= 1000
      ? abs.toLocaleString("en-IN", { maximumFractionDigits: 0 })
      : abs.toLocaleString("en-IN", { maximumFractionDigits: 1 });
  const sign = num > 0 ? (showSign ? "+" : "") : num < 0 ? "-" : "";
  return `${sign}₹${formatted} Cr`;
}

export function formatPct(val: number | undefined): string {
  const num = Number(val ?? 0);
  const sign = num > 0 ? "+" : "";
  return `${sign}${num.toFixed(2)}%`;
}

export function formatPrice(val: number | undefined): string {
  return `₹${Number(val ?? 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
