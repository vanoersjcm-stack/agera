import react from '@vitejs/plugin-react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * House standard: every data table (`<table className="grid…">`) sits directly in <TableWrap>, which gives it the sticky
 * header, the window-fitted scroll area, sorting, filters, column options and word wrap. The build fails otherwise.
 */
function tableStandard(): Plugin {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : []; });
  return {
    name: 'agera-table-standard',
    buildStart() {
      const problems: string[] = [];
      for (const file of files(join(__dirname, 'src'))) {
        const src = readFileSync(file, 'utf8');
        for (const m of src.matchAll(/<table className=(?:"grid[" ]|\{[^}]*'grid)/g)) {
          if (!/<TableWrap(\s+plain)?>\s*$/.test(src.slice(0, m.index))) problems.push(`${file.slice(__dirname.length + 1)}:${src.slice(0, m.index).split('\n').length}`);
        }
      }
      if (problems.length) this.error(`Tables must be wrapped in <TableWrap> (see src/TableWrap.tsx):\n  ${problems.join('\n  ')}`);
    },
  };
}

// In development the backend runs without API_PREFIX on :3000; the dev server maps /api to it so the
// app uses the same /api paths as behind the production proxy.
export default defineConfig({
  plugins: [react(), tableStandard()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
      // Collabora Online (LibreOffice editor), run locally on :9980. The Host header is kept so Collabora
      // accepts the editor's WebSocket origin (http://localhost:5173), as behind the production proxy.
      '/browser': { target: 'http://localhost:9980', changeOrigin: false },
      '/hosting': { target: 'http://localhost:9980', changeOrigin: false },
      '/cool': { target: 'ws://localhost:9980', ws: true, changeOrigin: false },
    },
  },
});
