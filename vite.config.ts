import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/**
 * Content-Security-Policy: Die Seite darf nur eigene Dateien laden und nur mit
 * Choosy, der Choosy-Anmeldung (Firebase) und Buy Me a Pie sprechen. Selbst
 * eingeschleuster Code könnte gespeicherte Zugangsdaten so nirgendwo anders
 * hinschicken. Nur im Build – der Dev-Server braucht Inline-Skripte.
 */
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "manifest-src 'self'",
  [
    'connect-src',
    'https://api.choosy-app.com',
    'https://identitytoolkit.googleapis.com',
    'https://securetoken.googleapis.com',
    'https://api.buymeapie.com',
  ].join(' '),
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

function csp(): Plugin {
  return {
    name: 'inject-csp',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
    ],
  };
}

export default defineConfig({
  // Relative Pfade, damit die Seite unter jedem GitHub-Pages-Pfad funktioniert.
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    // Kein modulepreload-Polyfill als Inline-Code (würde die CSP verletzen)
    modulePreload: { polyfill: false },
  },
  plugins: [csp()],
});
