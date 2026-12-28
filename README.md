# Výdaje

Osobní přehled výdajů jako webová aplikace na plochu iPhonu. Umí výpisy z Revolutu (Excel nebo CSV) a z České spořitelny (CSV z George), ruční zápis a více měn s přepočtem podle kurzu ČNB.

Data zůstávají v zařízení. Aplikace nikam nic neposílá a zásady zabezpečení stránky (CSP) jí to ani nedovolí. V tomto repozitáři je jen kód a kurzy ČNB. **Výpisy ani zálohy sem nikdy nenahrávej.**

- `npm start` spustí aplikaci na http://localhost:8080
- `npm test` ověří čtení výpisů, kategorie, kurzy a součty
- `tools/fetch-rates.js` stáhne kurzy; GitHub Actions ho pouští každý pracovní den a pak web nasadí
