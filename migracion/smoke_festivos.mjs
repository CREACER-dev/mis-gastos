// Compara los festivos calculados localmente contra la API Nager.Date (CO)
await import(new URL('../public/festivos.js', import.meta.url).href);
const festivosDe = globalThis.festivosDe;

let fallos = 0;
for (const anio of [2022, 2023, 2024, 2025, 2026, 2027, 2028, 2029, 2030, 2031]) {
  const r = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${anio}/CO`);
  if (!r.ok) {
    console.log(`${anio}: API respondió ${r.status} — no se pudo verificar`);
    fallos++;
    continue;
  }
  const api = new Set((await r.json()).map((h) => h.date));
  const local = new Set(festivosDe(anio).keys());
  const soloApi = [...api].filter((d) => !local.has(d));
  const soloLocal = [...local].filter((d) => !api.has(d));
  if (!soloApi.length && !soloLocal.length) {
    console.log(`${anio}: OK — ${local.size} festivos idénticos`);
  } else {
    fallos++;
    console.log(`${anio}: DIFERENCIAS  solo-API: ${soloApi.join(', ') || '-'}  ` +
                `solo-local: ${soloLocal.join(', ') || '-'}`);
  }
}
process.exit(fallos ? 1 : 0);
