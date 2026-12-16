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
    const id = /TC-\d+\.\d+-\d+/.exec(test.title)?.[0];
    if (!id) return;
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
