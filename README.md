# Výdaje

Osobní přehled výdajů jako webová aplikace na plochu iPhonu i do prohlížeče na Macu. Umí výpisy z Revolutu (Excel nebo CSV) a z České spořitelny (CSV z George), ruční zápis a více měn s přepočtem podle kurzu ČNB.

Data zůstávají v zařízení. Kdo zapne synchronizaci, posílá je do své databáze Firebase zašifrovaná klíčem, který zařízení neopustí. Jiné adresy zásady zabezpečení stránky (CSP) nedovolí. V tomto repozitáři je jen kód a kurzy ČNB. **Výpisy ani zálohy sem nikdy nenahrávej.**

- `npm start` spustí aplikaci na http://localhost:8080
- `npm test` ověří čtení výpisů, kategorie, kurzy a součty
- `tools/fetch-rates.js` stáhne kurzy; GitHub Actions ho pouští každý pracovní den a pak web nasadí

## Rozložení

Od šířky 900 bodů má aplikace menu vlevo a dva sloupce, od 1180 bodů i detail platby vedle seznamu. Hranice jsou v `app.js` (`wide`, `aside`) i ve `styles.css` a musí zůstat stejné. Zkratky: N nový pohyb, / hledání, ← → měsíc, ↑ ↓ platby, Enter uložit, Esc zavřít.

## Synchronizace

`lib/config.js` obsahuje veřejné identifikátory projektu Firebase, pravidla databáze jsou v `firestore.rules`. Obsah šifruje `lib/vault.js` (AES-256-GCM), pravidla slučování jsou v `lib/merge.js` a přenos v `lib/sync.js`.

Testy potřebují `npm ci`, aplikace sama žádné knihovny nemá.
