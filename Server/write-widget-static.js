/**
 * Write public/widget from the card builder so the package matches the server.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildWidgetResponse,
  sampleVehicle,
  widgetFixture,
  widgetLayout,
  widgetManifest,
  validateWidgetFiles,
} from './widget-card.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'widget');
const response = buildWidgetResponse(sampleVehicle(), 'imperial');
const manifest = widgetManifest(response);
const errors = validateWidgetFiles(widgetLayout, manifest);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
mkdirSync(root, { recursive: true });
writeFileSync(join(root, 'layout.json'), `${JSON.stringify(widgetLayout, null, 2)}\n`);
writeFileSync(join(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(join(root, 'fixture.json'), `${JSON.stringify(widgetFixture(response), null, 2)}\n`);
console.log('wrote', root);
