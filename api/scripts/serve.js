#!/usr/bin/env node
/**
 * Superviseur local : lance `dist/main.js` et le RELANCE automatiquement quand
 * il sort avec le code 0 (= « redémarrage demandé » après configuration de la
 * base depuis le panel). Tout autre code d'arrêt (Ctrl+C, crash) stoppe.
 *
 * Utilisé par `npm run start:prod` en local. En Docker, le CMD lance
 * directement `node dist/main.js` et la restart-policy gère le redémarrage,
 * donc ce fichier (dossier scripts/, hors image) n'y est pas utilisé.
 */
const { spawn } = require('child_process');
const { join } = require('path');

const entry = join(__dirname, '..', 'dist', 'main.js');

function run() {
  const child = spawn(process.execPath, [entry], { stdio: 'inherit' });
  child.on('exit', (code, signal) => {
    if (signal) process.exit(0); // Ctrl+C / SIGTERM → on arrête
    if (code === 0) {
      console.log('\n↻ Redémarrage (configuration appliquée)…\n');
      run();
    } else {
      process.exit(code ?? 1);
    }
  });
}

run();
