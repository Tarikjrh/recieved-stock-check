# Stock check

Checks received stock against a supplier invoice PDF: photos, sizes, and what arrived. Works offline.
There is no build step; the folder is the app.

- Run on this computer: `npm start`, then open http://localhost:4173
- Tests: `npm install`, then `npm test`
- After changing any file, change `VERSION` in `sw.js`, or devices keep the old copy.

Lists and photos are never stored in this repository. They live in the browser and, once connected, in a separate private GitHub repository.

`vendor/` holds pdf.js (Apache 2.0, see `vendor/pdfjs-LICENSE`).
