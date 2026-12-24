// Copies only public pages into dist/: index.html and every top-level folder that has its own index.html.
// Server code, tests and packages are never published.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
cpSync('index.html', 'dist/index.html');
for (const d of readdirSync('.', { withFileTypes: true })) {
  if (!d.isDirectory() || d.name.startsWith('.') || ['dist', 'node_modules', 'netlify', 'tests'].includes(d.name)) continue;
  if (existsSync(`${d.name}/index.html`)) cpSync(d.name, `dist/${d.name}`, { recursive: true });
}
