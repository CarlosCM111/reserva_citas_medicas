// Copia las migraciones SQL al directorio compilado.
const fs = require('fs');
const path = require('path');
const origen = path.join(__dirname, '..', 'src', 'infra', 'sql');
const destino = path.join(__dirname, '..', 'dist', 'infra', 'sql');
fs.mkdirSync(destino, { recursive: true });
for (const f of fs.readdirSync(origen)) fs.copyFileSync(path.join(origen, f), path.join(destino, f));
