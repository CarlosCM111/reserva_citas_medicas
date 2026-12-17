/**
 * Reportero propio: una carpeta por caso en resultados/evidencias/TC-x.y-nn/ con el resultado
 * por proyecto y la ruta de la captura, la traza y el video (insumo de la fase de ejecución con evidencias).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

export default class ReporteroEvidencias implements Reporter {
  private base = path.join(__dirname, '..', 'resultados', 'evidencias');
  onTestEnd(test: TestCase, result: TestResult) {
    // Todos los casos que cubre la prueba: los del título (incluido "TC-a y TC-b") y las etiquetas @TC-x.y-nn
    const ids = new Set<string>();
    for (const m of test.title.matchAll(/TC-(\d+\.\d+)-(\d+)((?:\/\d+)*)/g)) for (const n of [m[2], ...m[3].split('/').filter(Boolean)]) ids.add(`TC-${m[1]}-${n.padStart(2, '0')}`);
    for (const tag of test.tags) if (/^@TC-\d+\.\d+-\d+$/.test(tag)) ids.add(tag.slice(1));
    for (const id of ids) this.guardar(id, test, result);
  }
  private guardar(id: string, test: TestCase, result: TestResult) {
    const proyecto = test.parent.project()?.name ?? 'sin-proyecto';
    const dir = path.join(this.base, id);
    fs.mkdirSync(dir, { recursive: true });
    for (const a of result.attachments) {
      if (a.path && fs.existsSync(a.path)) fs.copyFileSync(a.path, path.join(dir, `${proyecto}-${a.name}${path.extname(a.path)}`));
      else if (a.body) fs.writeFileSync(path.join(dir, `${proyecto}-${a.name}.png`), a.body);
    }
    fs.writeFileSync(
      path.join(dir, `${proyecto}.json`),
      JSON.stringify({ caso: id, titulo: test.title, proyecto, estado: result.status, duracionMs: result.duration, error: result.error?.message ?? null, fecha: new Date().toISOString() }, null, 2),
    );
  }
}
