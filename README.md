# Výdaje

Osobní přehled výdajů jako webová aplikace na plochu iPhonu. Umí výpisy z Revolutu (Excel nebo CSV) a z České spořitelny (CSV z George), ruční zápis a více měn s přepočtem podle kurzu ČNB.

Data zůstávají v zařízení. Kdo zapne synchronizaci, posílá je do své databáze Firebase zašifrovaná klíčem, který zařízení neopustí. Jiné adresy zásady zabezpečení stránky (CSP) nedovolí. V tomto repozitáři je jen kód a kurzy ČNB. **Výpisy ani zálohy sem nikdy nenahrávej.**

- `npm start` spustí aplikaci na http://localhost:8080
- `npm test` ověří čtení výpisů, kategorie, kurzy a součty
- `tools/fetch-rates.js` stáhne kurzy; GitHub Actions ho pouští každý pracovní den a pak web nasadí

## Synchronizace

`lib/config.js` obsahuje veřejné identifikátory projektu Firebase, pravidla databáze jsou v `firestore.rules`. Obsah šifruje `lib/vault.js` (AES-256-GCM), pravidla slučování jsou v `lib/merge.js` a přenos v `lib/sync.js`.

Testy potřebují `npm ci`, aplikace sama žádné knihovny nemá.
