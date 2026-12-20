# IdroPistoia Live

Dashboard mobile-first in stile **carta beige** con toni tenui e leggibili per monitorare i dati ufficiali del **Centro Funzionale Regione Toscana (CFR)**:

- Livelli idrometrici in tempo reale dei fiumi di Pistoia e del bacino Ombrone (espandibile a tutta la Toscana), con soglie 1 e 2, portate, trend e grafici interattivi delle ultime 48 ore.
- Pluviometria e **Rain Rate** stimato su 15 minuti (`mm/h`), cumulate `15' · 1h · 3h · 6h · 12h · 24h · 36h`, tempi di ritorno e ietogrammi 48h.
- Allerte meteo regionali ufficiali CFR con filtro per le zone di Pistoia (`B`, `R1`, `S1`, `A4`) o tutta la Toscana.
- **Geolocalizzazione GPS** ("Trova la mia posizione") + menu a tendina dei comuni per filtrare gli avvisi sulla propria zona e individuare i 3 idrometri e 3 pluviometri più vicini.
- Condivisione rapida su **WhatsApp** con riepilogo live e link pubblico.

## Link pubblico
https://snowcomingsoon.github.io/cfr-pistoia-live/

## Come funziona l'aggiornamento
- I sensori CFR Toscana aggiornano tipicamente ogni 5–15 minuti.
- Un workflow GitHub Actions (`.github/workflows/update-cfr.yml`) esegue `scripts/fetch_cfr.py` ogni 5 minuti e aggiorna `live-cfr.json` sul branch `data`.
- Il browser controlla automaticamente nuovi dati ogni 60 secondi.
- In locale o su Vercel, `/api/cfr` effettua la lettura diretta con cache di 60 secondi.
