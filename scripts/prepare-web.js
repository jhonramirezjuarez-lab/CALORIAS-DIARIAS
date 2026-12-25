'use strict';

const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');
const wwwDir = path.join(rootDir, 'www');
const filesToCopy = ['index.html', 'styles.css', 'store.js', 'app.js'];

fs.mkdirSync(wwwDir, { recursive: true });

for (const file of filesToCopy) {
  const src = path.join(rootDir, file);
  const dest = path.join(wwwDir, file);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing source file: ${src}`);
  }
  fs.copyFileSync(src, dest);
}

console.log(`Synced ${filesToCopy.length} files to ${wwwDir}`);
