const fs = require('fs');
const path = require('path');

// 1. Lire la nouvelle version depuis le package.json racine (mis à jour par npm)
const rootPackage = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const newVersion = rootPackage.version;

console.log(`Synchronisation de la version ${newVersion} vers les sous-paquets...`);

// 2. Fichiers à mettre à jour
const filesToUpdate = [
  { path: path.join(__dirname, 'api/package.json'), indent: 2 },
  { path: path.join(__dirname, 'web/package.json'), indent: 2 },
];

// Lecture + écriture sur le MÊME descripteur de fichier (pas de « existe ? puis lire puis écrire » : course entre vérification et usage).
for (const { path: filePath, indent } of filesToUpdate) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r+');
  } catch {
    console.warn(`⚠ Fichier introuvable : ${path.relative(__dirname, filePath)}`);
    continue;
  }
  try {
    const content = JSON.parse(fs.readFileSync(fd, 'utf8'));
    content.version = newVersion;
    const out = Buffer.from(JSON.stringify(content, null, indent) + '\n', 'utf8');
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, out, 0, out.length, 0);
    console.log(`✓ Mis à jour : ${path.relative(__dirname, filePath)}`);
  } finally {
    fs.closeSync(fd);
  }
}

console.log('Synchronisation terminée.');
